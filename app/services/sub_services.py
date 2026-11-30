"""Follow-ups to a ready report (user, 2026-11-30): DPR Reanalysis and DPR
Correction (`Settings.sub_services`, migrations/017_dpr_sub_service_orders.sql).

Offered once the parent service (DPR Analysis) is "Report ready". Each is an
order in our Postgres, not vendor custom fields: the vendor never adds a new
field to an existing person, so no customer with a ready report could use one.

Payment is the same as for a service (app/services/enrolment.py), no joining
fee. Pay now: the BD confirms the QR payment arrived. Pay later: both
consents, then the pool transfer (`EnrolmentService._transfer`, never
retried); the order is PROCESSING before any money moves, a refused transfer
(4xx) undoes it, an unknown outcome (5xx, timeout) leaves it PROCESSING and
blocks further sub-service payments for that customer. A customer's own
order waits for their BD (AWAITING_BD) to authorize -- stand guarantor -- or
decline.

Pay later is owed by the customer (app/services/dues.py), as the due code
`<CODE>#<order_id>`: until the BD confirms receipt, the order's result is
locked -- the new report version (report_service._gate, and its PDF is held
back from the wallet) or the corrected DPR.

Reanalysis: the revised DPR is analysed under the parent's report, so it
becomes the next version (v2, v3, ...) beside the earlier ones; the 5 a day
per customer cap applies. Correction: the LAS team uploads the corrected DPR
(scripts/deliver_dpr_correction.py or PUT /internal/v1/dpr-corrections/...);
the customer and the BD are emailed.

Synchronous SQLAlchemy for the table; async callers use asyncio.to_thread.
One open order per customer and sub-service (a partial unique index).
"""

from __future__ import annotations

import asyncio
import hashlib
from dataclasses import dataclass
from datetime import datetime
from html import escape

from sqlalchemy import text

from app.clients.vendor_client import VendorCallContext
from app.core.config import ServiceConfig, Settings, SubServiceConfig
from app.core.exceptions import VendorError
from app.core.logging import get_logger
from app.schemas.common import VendorAck
from app.schemas.enrolment import PaymentMode
from app.schemas.sub_services import (
    SubServiceOffer,
    SubServiceOrder,
    SubServiceOrderRequest,
    SubServiceOrderResponse,
    SubServices,
    SubServiceUploadResponse,
)
from app.services.documents import StoredFile, custom_field_values
from app.services.enrolment import (
    EnrolmentService,
    PaymentNotAllowedError,
    PaymentOutcomeUnknownError,
    PaymentRequestError,
    UnknownServiceError,
)
from app.services.service_fields import same

logger = get_logger(__name__)

# Statuses an order can be paid in; a Pay later one is owed from then on.
PAID_STATUSES = ("PAID", "ANALYSING", "IN_PROGRESS", "COMPLETED")
OPEN_STATUSES = ("AWAITING_BD", "PROCESSING", "PAID", "ANALYSING", "IN_PROGRESS")
WALLET_REFERENCE = "dpr-sub-service-order:{}"


class OrderNotFoundError(LookupError):
    """No such order for this customer (404)."""


class OrderNotReadyError(ValueError):
    """The order is not in a state for this (409)."""


class AnalysisRateLimitedError(Exception):
    """The customer's daily analysis cap is reached (429)."""


class AnalysisUnavailableError(Exception):
    """Analysis is off or not configured here (503)."""


class SubServiceDueError(Exception):
    """Pay later, not paid by the customer yet: the result is locked (403)."""


# -- the table ----------------------------------------------------------------


@dataclass(frozen=True)
class Order:
    order_id: int
    person_id: str
    code: str
    parent_code: str
    status: str
    pay_mode: str
    amount: int
    transfer_txn: str | None
    requested_by: str
    broker_id: str | None
    run_id: str | None
    file_name: str | None
    file_content_type: str | None
    has_file: bool
    customer_email: str | None
    created_at: datetime
    completed_at: datetime | None

    @property
    def due_code(self) -> str:
        """Its key in pay_later_dues."""
        return f"{self.code}#{self.order_id}"


_COLUMNS = (
    "order_id, person_id, code, parent_code, status, pay_mode, amount, "
    "transfer_txn, requested_by, broker_id, run_id::text, file_name, "
    "file_content_type, file_data IS NOT NULL, customer_email, created_at, "
    "completed_at"
)


def _order(row) -> Order:
    return Order(*row)


def insert_order(
    engine,
    *,
    person_id: str,
    sub: SubServiceConfig,
    status: str,
    pay_mode: PaymentMode,
    requested_by: str,
    broker_id: str | None,
    customer_email: str | None,
) -> Order | None:
    """None: this customer already has an open order for it."""
    with engine.begin() as conn:
        row = conn.execute(
            text(f"""
                INSERT INTO dpr_sub_service_orders (person_id, code, parent_code,
                    status, pay_mode, amount, requested_by, broker_id,
                    customer_email)
                VALUES (:p, :c, :parent, :s, :m, :a, :by, :b, :e)
                ON CONFLICT (person_id, code)
                    WHERE status NOT IN ('COMPLETED', 'DECLINED') DO NOTHING
                RETURNING {_COLUMNS}
            """),
            {
                "p": person_id,
                "c": sub.code,
                "parent": sub.parent,
                "s": status,
                "m": pay_mode,
                "a": sub.fee,
                "by": requested_by,
                "b": broker_id,
                "e": customer_email,
            },
        ).first()
    return _order(row) if row else None


def get_order(engine, order_id: int) -> Order | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(f"SELECT {_COLUMNS} FROM dpr_sub_service_orders WHERE order_id = :id"),
            {"id": order_id},
        ).first()
    return _order(row) if row else None


def orders_for(engine, person_id: str) -> list[Order]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                f"SELECT {_COLUMNS} FROM dpr_sub_service_orders WHERE person_id = :p "
                "ORDER BY created_at DESC, order_id DESC"
            ),
            {"p": person_id},
        ).all()
    return [_order(r) for r in rows]


def transition(
    engine, order_id: int, from_status: tuple[str, ...], to_status: str, **changes
) -> Order | None:
    """Move the order on, only from one of `from_status` (None: it was not
    in one of them -- someone else got there first). `changes` are column
    values to set too."""
    sets = ["status = :to", "updated_at = now()"]
    if to_status == "COMPLETED":
        sets.append("completed_at = now()")
    sets += [f"{column} = :{column}" for column in changes]
    with engine.begin() as conn:
        row = conn.execute(
            text(f"""
                UPDATE dpr_sub_service_orders SET {", ".join(sets)}
                WHERE order_id = :id AND status = ANY(:from)
                RETURNING {_COLUMNS}
            """),
            {"id": order_id, "from": list(from_status), "to": to_status, **changes},
        ).first()
    return _order(row) if row else None


def delete_order(engine, order_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("DELETE FROM dpr_sub_service_orders WHERE order_id = :id"),
            {"id": order_id},
        )


def processing_exists(engine, person_id: str) -> bool:
    with engine.connect() as conn:
        return (
            conn.execute(
                text(
                    "SELECT 1 FROM dpr_sub_service_orders WHERE person_id = :p "
                    "AND status = 'PROCESSING'"
                ),
                {"p": person_id},
            ).first()
            is not None
        )


def correction_file(engine, order_id: int) -> StoredFile | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT file_name, file_content_type, file_data "
                "FROM dpr_sub_service_orders WHERE order_id = :id "
                "AND file_data IS NOT NULL"
            ),
            {"id": order_id},
        ).first()
    if row is None:
        return None
    return StoredFile(name=row[0], content_type=row[1], data=bytes(row[2]))


def awaiting_bd(engine, person_ids: list[str]) -> dict[str, list[Order]]:
    """Customers' own orders waiting for their BD, by customer."""
    if not person_ids:
        return {}
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                f"SELECT {_COLUMNS} FROM dpr_sub_service_orders "
                "WHERE person_id = ANY(:ids) AND status = 'AWAITING_BD' "
                "ORDER BY created_at"
            ),
            {"ids": person_ids},
        ).all()
    out: dict[str, list[Order]] = {}
    for row in rows:
        order = _order(row)
        out.setdefault(order.person_id, []).append(order)
    return out


def run_status(engine, run_id: str) -> str | None:
    with engine.connect() as conn:
        return conn.execute(
            text("SELECT status FROM dpr_analysis_runs WHERE run_id = :id"),
            {"id": run_id},
        ).scalar_one_or_none()


def _is_owed(engine, order: Order) -> bool:
    from app.services.dues import is_settled

    return (
        order.pay_mode == "pay_later"
        and order.status in PAID_STATUSES
        and not is_settled(engine, order.person_id, order.due_code)
    )


def run_payment_due(engine, run_id: str | None) -> bool:
    """The run analyses a reanalysis order the customer has not paid for
    yet: its report version stays locked (report_service._gate) and its PDF
    is held back from the wallet (intake processor)."""
    if engine is None or not run_id:
        return False
    with engine.connect() as conn:
        row = conn.execute(
            text(f"SELECT {_COLUMNS} FROM dpr_sub_service_orders WHERE run_id = :id"),
            {"id": run_id},
        ).first()
    return row is not None and _is_owed(engine, _order(row))


def run_for_version(engine, source_reference: str, version: int) -> str | None:
    with engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT run_id::text FROM dpr_report_artifacts "
                "WHERE source_reference = :ref AND version = :v"
            ),
            {"ref": source_reference, "v": version},
        ).scalar_one_or_none()


def order_for_run(engine, run_id: str) -> Order | None:
    with engine.connect() as conn:
        row = conn.execute(
            text(f"SELECT {_COLUMNS} FROM dpr_sub_service_orders WHERE run_id = :id"),
            {"id": run_id},
        ).first()
    return _order(row) if row else None


@dataclass(frozen=True)
class OrderDue:
    code: str  # the due code, <CODE>#<order_id>
    name: str
    amount: int


def order_dues(engine, settings: Settings, person_id: str) -> list[OrderDue]:
    """Pay later orders the customer has not paid for yet
    (app/services/dues.py: outstanding)."""
    names = {s.code: s.name for s in settings.sub_services}
    return [
        OrderDue(o.due_code, names.get(o.code, o.code), o.amount)
        for o in orders_for(engine, person_id)
        if _is_owed(engine, o)
    ]


def parent_of(engine, due_code: str) -> str | None:
    """The parent service of an order's due code, for re-syncing its report."""
    _, _, order_id = due_code.partition("#")
    if not order_id.isdigit():
        return None
    order = get_order(engine, int(order_id))
    return order.parent_code if order else None


def deliver_correction(engine, order_id: int, file: StoredFile) -> Order:
    """The LAS team's corrected DPR: stored, and the order is done."""
    order = get_order(engine, order_id)
    if order is None:
        raise OrderNotFoundError(order_id)
    if order.status != "IN_PROGRESS":
        raise OrderNotReadyError(
            f"Order {order_id} is {order.status}, not waiting for a corrected DPR."
        )
    done = transition(
        engine,
        order_id,
        ("IN_PROGRESS",),
        "COMPLETED",
        file_name=file.name,
        file_content_type=file.content_type,
        file_data=file.data,
    )
    if done is None:
        raise OrderNotReadyError(f"Order {order_id} changed meanwhile; try again.")
    logger.info(
        "dpr_correction_delivered order_id=%s person_id=%s bytes=%s",
        order_id,
        order.person_id,
        len(file.data),
    )
    return done


# -- the corrected-DPR mail -----------------------------------------------------


def correction_ready_mails(settings: Settings, order: Order) -> list:
    """To the customer (their email when ordered) and to the BD (their
    INTAKE_BD_SENDERS address, if any). Nothing is attached: the corrected
    DPR is downloaded from the dashboard, where Pay later dues still apply."""
    from app.services.mailer import Mail

    bd_address = next(
        (
            address
            for address, bd in settings.intake_bd_senders.items()
            if order.broker_id and bd.casefold() == order.broker_id.casefold()
        ),
        None,
    )
    name = next(
        (s.name for s in settings.sub_services if s.code == order.code), order.code
    )
    mails = []
    for to, whose in ((order.customer_email, "your"), (bd_address, "your customer's")):
        if not to:
            continue
        line = (
            f"The corrected DPR for {whose} {name} order is ready. "
            "Sign in to the LAS dashboard to download it."
        )
        if whose != "your":
            line = (
                f"The corrected DPR for customer {order.person_id} is ready "
                f"({name}, order {order.order_id}). Download it from their "
                "page on the LAS dashboard."
            )
        mails.append(
            Mail(
                to=to,
                subject="Your corrected DPR is ready"
                if whose == "your"
                else f"Corrected DPR ready: customer {order.person_id}",
                text=line,
                html=f"<p>{escape(line)}</p>",
                auto_submitted=True,
            )
        )
    return mails


async def send_correction_ready(mailer, settings: Settings, order: Order) -> int:
    """Best effort: a failed send never fails the delivery. Returns how many
    went out."""
    from app.services.mailer import MailNotConfiguredError, MailSendError

    sent = 0
    for mail in correction_ready_mails(settings, order):
        try:
            await mailer.send(mail)
            sent += 1
        except (MailNotConfiguredError, MailSendError) as exc:
            logger.warning(
                "dpr_correction_mail_not_sent order_id=%s error=%s",
                order.order_id,
                type(exc).__name__,
            )
    return sent


# -- the service the routes use -------------------------------------------------


class SubServiceService:
    def __init__(self, enrolment: EnrolmentService, engine, settings: Settings) -> None:
        self._enrolment = enrolment
        self._engine = engine
        self._settings = settings

    def _db(self):
        if self._engine is None:
            raise AnalysisUnavailableError("Database unavailable.")
        return self._engine

    def _sub(self, code: str) -> SubServiceConfig:
        for s in self._settings.sub_services:
            if s.code == code:
                return s
        raise UnknownServiceError(code)

    async def _person(
        self, person_id: str, broker_id: str | None, ctx: VendorCallContext
    ):
        """(person, custom field values); `broker_id` None = the customer
        themselves. CustomerNotFoundError if not this BD's."""
        bd = self._enrolment._bd  # noqa: SLF001
        if broker_id is None:
            person, body = await bd.person(person_id, ctx)
        else:
            person, body = await bd.owned_person(person_id, broker_id, ctx)
        return person, custom_field_values(body)

    def _parent_ready(self, values, parent_code: str) -> tuple[bool, ServiceConfig]:
        parent = self._enrolment._service(parent_code)  # noqa: SLF001
        view = self._enrolment._view(values, parent)  # noqa: SLF001
        return same(view.status, self._settings.service_report_ready_value), parent

    def _view(self, order: Order) -> SubServiceOrder:
        sub = next(
            (s for s in self._settings.sub_services if s.code == order.code), None
        )
        kind = sub.kind if sub else "correction"
        due = _is_owed(self._engine, order)
        return SubServiceOrder(
            order_id=order.order_id,
            code=order.code,
            name=sub.name if sub else order.code,
            kind=kind,
            status=order.status,
            mode=order.pay_mode,
            amount=order.amount,
            transaction_id=order.transfer_txn,
            requested_by=order.requested_by,
            created_at=order.created_at,
            completed_at=order.completed_at,
            file_name=order.file_name,
            payment_due=due,
            can_upload=kind == "reanalysis" and order.status == "PAID",
            can_download=kind == "correction"
            and order.status == "COMPLETED"
            and order.has_file
            and not due,
            analysis_failed=kind == "reanalysis"
            and order.status == "PAID"
            and order.file_name is not None,
        )

    async def _aview(self, order: Order) -> SubServiceOrder:
        return await asyncio.to_thread(self._view, order)

    def _refresh(self, order: Order) -> Order:
        """A reanalysis's run finished: COMPLETED, or back to PAID (upload
        again) if it failed."""
        if order.status != "ANALYSING" or not order.run_id:
            return order
        state = run_status(self._engine, order.run_id)
        if state == "COMPLETED":
            return (
                transition(self._engine, order.order_id, ("ANALYSING",), "COMPLETED")
                or order
            )
        if state == "FAILED":
            logger.warning(
                "dpr_reanalysis_failed order_id=%s run_id=%s",
                order.order_id,
                order.run_id,
            )
            return (
                transition(
                    self._engine, order.order_id, ("ANALYSING",), "PAID", run_id=None
                )
                or order
            )
        return order

    # -- reading ---------------------------------------------------------------

    async def overview(
        self, person_id: str, broker_id: str | None, ctx: VendorCallContext
    ) -> SubServices:
        _, values = await self._person(person_id, broker_id, ctx)
        engine = self._db()

        def read() -> list[Order]:
            return [self._refresh(o) for o in orders_for(engine, person_id)]

        orders = await asyncio.to_thread(read)
        views = await asyncio.to_thread(lambda: [self._view(o) for o in orders])
        by_code = {v.code: v for v in views if v.status in OPEN_STATUSES}
        available = True
        reason = None
        offers = []
        for sub in self._settings.sub_services:
            ready, parent = self._parent_ready(values, sub.parent)
            if not ready:
                available = False
                reason = f"Available once the {parent.name} report is ready."
            offers.append(
                SubServiceOffer(
                    code=sub.code,
                    name=sub.name,
                    fee=sub.fee,
                    description=sub.description,
                    kind=sub.kind,
                    parent=sub.parent,
                    open_order=by_code.get(sub.code),
                )
            )
        return SubServices(
            person_id=person_id,
            available=available,
            reason=reason,
            offers=offers,
            orders=views,
        )

    # -- ordering and paying -------------------------------------------------------

    def _next_status(self, code: str) -> str:
        """Where a paid order goes: reanalysis waits for the revised DPR,
        correction goes to the LAS team."""
        return "PAID" if self._sub(code).kind == "reanalysis" else "IN_PROGRESS"

    async def _check_can_pay(self, person_id: str, values) -> None:
        if self._enrolment._in_progress(values) or await asyncio.to_thread(  # noqa: SLF001
            processing_exists, self._db(), person_id
        ):
            raise PaymentNotAllowedError(
                "A payment for this customer is still being processed. "
                "Contact support before trying again."
            )

    async def order(
        self,
        person_id: str,
        req: SubServiceOrderRequest,
        broker_id: str,
        ctx: VendorCallContext,
    ) -> SubServiceOrderResponse:
        """The BD orders it for their customer and records or makes the payment."""
        sub = self._sub(req.code)  # UnknownServiceError
        if req.mode == "pay_later" and not (req.bd_consent and req.customer_consent):
            raise PaymentRequestError(
                "Pay later needs the consent of both the BD and the customer."
            )
        person, values = await self._person(person_id, broker_id, ctx)
        ready, parent = self._parent_ready(values, sub.parent)
        if not ready:
            raise PaymentNotAllowedError(
                f"{sub.name} is available once the {parent.name} report is ready."
            )
        await self._check_can_pay(person_id, values)
        order = await self._insert(
            person_id,
            sub,
            "PROCESSING" if req.mode == "pay_later" else self._next_status(sub.code),
            req.mode,
            "BD",
            broker_id,
            person.email_address,
        )
        if req.mode == "pay_now":
            logger.info(
                "sub_service_paid person_id=%s order_id=%s code=%s mode=pay_now "
                "amount=%s",
                person_id,
                order.order_id,
                sub.code,
                order.amount,
            )
            return SubServiceOrderResponse(order=await self._aview(order))
        return await self._charge(order, ctx, undo="delete")

    async def _insert(
        self, person_id, sub, status, mode, by, broker_id, email
    ) -> Order:
        order = await asyncio.to_thread(
            lambda: insert_order(
                self._db(),
                person_id=person_id,
                sub=sub,
                status=status,
                pay_mode=mode,
                requested_by=by,
                broker_id=broker_id,
                customer_email=email,
            )
        )
        if order is None:
            raise PaymentNotAllowedError(
                f"There is already an open {sub.name} order for this customer."
            )
        return order

    async def _charge(
        self, order: Order, ctx: VendorCallContext, *, undo: str
    ) -> SubServiceOrderResponse:
        """Pay later: the order is PROCESSING. Transfer (never retried), then
        record the due and move it on. `undo` on a refused transfer: "delete"
        (the BD's own order) or "await" (back to the customer's request)."""
        engine = self._db()
        try:
            transfer: VendorAck = await self._enrolment._transfer(order.amount, ctx)  # noqa: SLF001
        except VendorError as exc:
            if 400 <= exc.http_status < 500:
                logger.warning(
                    "sub_service_transfer_refused order_id=%s amount=%s status=%s "
                    "code=%r",
                    order.order_id,
                    order.amount,
                    exc.http_status,
                    exc.error_code,
                )
                if undo == "delete":
                    await asyncio.to_thread(delete_order, engine, order.order_id)
                else:
                    await asyncio.to_thread(
                        transition,
                        engine,
                        order.order_id,
                        ("PROCESSING",),
                        "AWAITING_BD",
                    )
                if exc.http_status == 401:
                    raise VendorError(
                        502,
                        error_code="TRANSFER_NOT_PERMITTED",
                        error_message="The vendor refused the transfer (401)",
                        transaction_id=exc.transaction_id,
                        correlation_id=exc.correlation_id,
                        method=exc.method,
                        path=exc.path,
                    ) from exc
                raise
            logger.error(
                "sub_service_transfer_outcome_unknown order_id=%s person_id=%s "
                "amount=%s "
                "status=%s txn=%s -- left PROCESSING; reconcile with the vendor "
                "before any retry",
                order.order_id,
                order.person_id,
                order.amount,
                exc.http_status,
                exc.transaction_id,
            )
            raise PaymentOutcomeUnknownError(exc) from exc

        logger.info(
            "sub_service_transfer_done order_id=%s person_id=%s amount=%s "
            "txn=%s corr=%s",
            order.order_id,
            order.person_id,
            order.amount,
            transfer.transaction_id,
            transfer.correlation_id,
        )
        try:
            from app.services.dues import record_dues

            await asyncio.to_thread(
                record_dues,
                engine,
                order.person_id,
                {order.due_code: order.amount},
                transfer.transaction_id,
            )
        except Exception:  # never fail a payment that went through
            logger.exception("pay_later_due_not_recorded order_id=%s", order.order_id)
        try:
            done = await asyncio.to_thread(
                transition,
                engine,
                order.order_id,
                ("PROCESSING",),
                self._next_status(order.code),
                transfer_txn=transfer.transaction_id,
            )
        except Exception:
            done = None
        if done is None:
            logger.error(
                "sub_service_payment_not_recorded order_id=%s transfer_txn=%s -- money "
                "moved; set the order to %s by hand",
                order.order_id,
                transfer.transaction_id,
                self._next_status(order.code),
            )
            return SubServiceOrderResponse(
                order=await self._aview(order), transfer=transfer, status_recorded=False
            )
        return SubServiceOrderResponse(order=await self._aview(done), transfer=transfer)

    async def request(
        self, person_id: str, req: SubServiceOrderRequest, ctx: VendorCallContext
    ) -> SubServiceOrderResponse:
        """A signed-in customer orders it. Waits for their BD (AWAITING_BD),
        except Pay now while `customer_pay_now_needs_confirmation` is off."""
        sub = self._sub(req.code)
        if req.mode == "pay_later" and not req.customer_consent:
            raise PaymentRequestError("Pay later needs your consent to pay later.")
        person, values = await self._person(person_id, None, ctx)
        ready, parent = self._parent_ready(values, sub.parent)
        if not ready:
            raise PaymentNotAllowedError(
                f"{sub.name} is available once your {parent.name} report is ready."
            )
        await self._check_can_pay(person_id, values)
        settled_now = (
            req.mode == "pay_now"
            and not self._settings.customer_pay_now_needs_confirmation
        )
        order = await self._insert(
            person_id,
            sub,
            self._next_status(sub.code) if settled_now else "AWAITING_BD",
            req.mode,
            "CUSTOMER",
            person.broker_id,
            person.email_address,
        )
        logger.info(
            "sub_service_requested person_id=%s order_id=%s code=%s mode=%s",
            person_id,
            order.order_id,
            sub.code,
            req.mode,
        )
        return SubServiceOrderResponse(order=await self._aview(order))

    async def _owned_order(
        self, person_id: str, order_id: int, broker_id: str | None, ctx
    ) -> tuple[Order, dict]:
        _, values = await self._person(person_id, broker_id, ctx)
        order = await asyncio.to_thread(get_order, self._db(), order_id)
        if order is None or order.person_id != person_id:
            raise OrderNotFoundError(order_id)
        return order, values

    async def authorize(
        self,
        person_id: str,
        order_id: int,
        bd_consent: bool,
        broker_id: str,
        ctx: VendorCallContext,
    ) -> SubServiceOrderResponse:
        """The BD authorizes the customer's order: Pay later = stands
        guarantor and the transfer runs now; Pay now = the payment arrived."""
        order, values = await self._owned_order(person_id, order_id, broker_id, ctx)
        if order.status != "AWAITING_BD":
            raise OrderNotReadyError("This order is not waiting for authorization.")
        if order.pay_mode == "pay_later" and not bd_consent:
            raise PaymentRequestError(
                "Authorizing pay later means standing guarantor: give your consent."
            )
        await self._check_can_pay(person_id, values)
        to = (
            "PROCESSING"
            if order.pay_mode == "pay_later"
            else self._next_status(order.code)
        )
        moved = await asyncio.to_thread(
            transition, self._db(), order_id, ("AWAITING_BD",), to, broker_id=broker_id
        )
        if moved is None:
            raise OrderNotReadyError("This order is not waiting for authorization.")
        logger.info(
            "sub_service_authorized person_id=%s order_id=%s mode=%s broker_id=%s",
            person_id,
            order_id,
            order.pay_mode,
            broker_id,
        )
        if order.pay_mode == "pay_now":
            return SubServiceOrderResponse(order=await self._aview(moved))
        return await self._charge(moved, ctx, undo="await")

    async def decline(
        self, person_id: str, order_id: int, broker_id: str, ctx: VendorCallContext
    ) -> SubServiceOrder:
        order, _ = await self._owned_order(person_id, order_id, broker_id, ctx)
        moved = await asyncio.to_thread(
            transition,
            self._db(),
            order.order_id,
            ("AWAITING_BD",),
            "DECLINED",
            broker_id=broker_id,
        )
        if moved is None:
            raise OrderNotReadyError("This order is not waiting for authorization.")
        logger.info(
            "sub_service_declined person_id=%s order_id=%s broker_id=%s",
            person_id,
            order_id,
            broker_id,
        )
        return await self._aview(moved)

    # -- results ---------------------------------------------------------------

    async def upload_revised(
        self,
        person_id: str,
        order_id: int,
        file: StoredFile,
        broker_id: str | None,
        ctx: VendorCallContext,
    ) -> SubServiceUploadResponse:
        """Reanalysis: queue the revised DPR's analysis under the parent's
        report, so it becomes the next version."""
        from app.services.dpr_agentic.document_queue import (
            _project_context,
            queue_analysis,
        )
        from app.services.dpr_agentic.report_service import source_reference

        s = self._settings
        if not s.dpr_agentic_enabled or not s.dpr_agentic_gemini_api_key:
            raise AnalysisUnavailableError("DPR analysis is not available.")
        order, values = await self._owned_order(person_id, order_id, broker_id, ctx)
        if self._sub(order.code).kind != "reanalysis" or order.status != "PAID":
            raise OrderNotReadyError("This order is not waiting for a revised DPR.")
        engine = self._db()
        sha = hashlib.sha256(file.data).hexdigest()
        ref = source_reference(person_id, order.parent_code)

        def seen() -> bool:
            with engine.connect() as conn:
                return (
                    conn.execute(
                        text(
                            "SELECT 1 FROM dpr_analysis_runs "
                            "WHERE source_reference = :r "
                            "AND document_sha256 = :s"
                        ),
                        {"r": ref, "s": sha},
                    ).first()
                    is not None
                )

        if await asyncio.to_thread(seen):
            raise OrderNotReadyError(
                "This exact DPR was analysed already. Upload the revised DPR."
            )
        parent = self._enrolment._service(order.parent_code)  # noqa: SLF001
        status, run_id = await asyncio.to_thread(
            lambda: queue_analysis(
                engine,
                s,
                person_id=person_id,
                code=order.parent_code,
                file=file,
                project_context=_project_context(parent, values),
                wallet_status="STORED",
                wallet_reference=WALLET_REFERENCE.format(order.order_id),
            )
        )
        if status == "RATE_LIMITED":
            raise AnalysisRateLimitedError(
                "This customer has reached today's limit of "
                f"{s.dpr_agentic_daily_submission_limit} analyses. Try again tomorrow."
            )
        if status != "QUEUED" or run_id is None:
            raise AnalysisUnavailableError("DPR analysis is not available.")
        moved = await asyncio.to_thread(
            transition,
            engine,
            order.order_id,
            ("PAID",),
            "ANALYSING",
            run_id=run_id,
            file_name=file.name,
        )
        logger.info(
            "dpr_reanalysis_queued order_id=%s person_id=%s run_id=%s",
            order.order_id,
            person_id,
            run_id,
        )
        return SubServiceUploadResponse(
            order=await self._aview(moved or order), analysis_status="QUEUED"
        )

    async def corrected_dpr(
        self,
        person_id: str,
        order_id: int,
        broker_id: str | None,
        ctx: VendorCallContext,
    ) -> StoredFile:
        order, _ = await self._owned_order(person_id, order_id, broker_id, ctx)
        if self._sub(order.code).kind != "correction" or order.status != "COMPLETED":
            raise OrderNotReadyError("The corrected DPR is not ready yet.")
        engine = self._db()
        if await asyncio.to_thread(_is_owed, engine, order):
            raise SubServiceDueError(order.due_code)
        file = await asyncio.to_thread(correction_file, engine, order_id)
        if file is None:
            raise OrderNotReadyError("The corrected DPR is not ready yet.")
        return file
