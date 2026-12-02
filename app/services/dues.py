"""What a customer still owes for services paid by Pay later
(migrations/015_pay_later_dues.sql).

Pay later: the pool pays at once and the BD stands guarantor, but the
customer still owes it. Until the BD confirms receipt, the service's report
is locked for the customer and the BD (app/services/dpr_agentic/
report_service.py) and its PDF is not written to the wallet
(app/services/intake/processor.py:_sync_reports).

A Pay later service with no row counts as due -- fail closed. Synchronous
SQLAlchemy; async callers use asyncio.to_thread.
"""

from dataclasses import dataclass

from sqlalchemy import text


@dataclass(frozen=True)
class Due:
    service_code: str
    amount: int | None
    status: str


def record_dues(
    engine,
    person_id: str,
    amounts: dict[str, int],
    transfer_txn: str | None,
) -> None:
    """A Pay later payment went through: these services are now owed. A
    service already settled stays settled."""
    with engine.begin() as conn:
        for code, amount in amounts.items():
            conn.execute(
                text("""
                    INSERT INTO pay_later_dues
                        (person_id, service_code, amount, transfer_txn)
                    VALUES (:p, :c, :a, :t)
                    ON CONFLICT (person_id, service_code) DO UPDATE
                      SET amount = EXCLUDED.amount, transfer_txn = EXCLUDED.transfer_txn
                      WHERE pay_later_dues.status = 'DUE'
                """),
                {"p": person_id, "c": code, "a": amount, "t": transfer_txn},
            )


def is_settled(engine, person_id: str, code: str) -> bool:
    """True only once the BD has confirmed the customer paid."""
    with engine.connect() as conn:
        return (
            conn.execute(
                text(
                    "SELECT 1 FROM pay_later_dues WHERE person_id = :p "
                    "AND service_code = :c AND status = 'SETTLED'"
                ),
                {"p": person_id, "c": code},
            ).first()
            is not None
        )


def due_status(engine, person_id: str, code: str) -> str | None:
    """'DUE', 'SETTLED', or None (no row)."""
    with engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT status FROM pay_later_dues WHERE person_id = :p "
                "AND service_code = :c"
            ),
            {"p": person_id, "c": code},
        ).scalar_one_or_none()


def view_due_code(view) -> str:
    """A CustomerService's key here: `<code>#<round>` for a repeatable
    follow-up (each round owed on its own), else the code."""
    return f"{view.code}#{view.round}" if view.round else view.code


def is_owed(engine, person_id: str, view, settings) -> bool:
    """The customer still owes this service's latest payment, so its result
    (report, corrected DPR) stays locked.

    A repeatable follow-up's round is owed while its row says DUE: its pay
    mode may already name the next round's request. Any other Pay later
    service is owed until SETTLED -- no row counts as owed (fail closed)."""
    if view.round:
        return due_status(engine, person_id, view_due_code(view)) == "DUE"
    pay_later = (view.payment_mode or "").casefold() == (
        settings.payment_mode_pay_later.casefold()
    )
    return pay_later and not is_settled(engine, person_id, view.code)


def dues_for(engine, person_id: str) -> list[Due]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT service_code, amount, status FROM pay_later_dues "
                "WHERE person_id = :p ORDER BY service_code"
            ),
            {"p": person_id},
        ).all()
    return [Due(r[0], r[1], r[2]) for r in rows]


def settle(engine, person_id: str, codes: list[str], settled_by: str) -> list[str]:
    """Mark these services paid by the customer (creating the row for a
    Pay later service recorded before dues existed). Returns the codes that
    changed from due to settled."""
    changed: list[str] = []
    with engine.begin() as conn:
        for code in codes:
            row = conn.execute(
                text("""
                    INSERT INTO pay_later_dues (person_id, service_code, status,
                        settled_at, settled_by)
                    VALUES (:p, :c, 'SETTLED', now(), :by)
                    ON CONFLICT (person_id, service_code) DO UPDATE
                      SET status = 'SETTLED', settled_at = now(), settled_by = :by
                      WHERE pay_later_dues.status = 'DUE'
                    RETURNING service_code
                """),
                {"p": person_id, "c": code, "by": settled_by},
            ).first()
            if row is not None:
                changed.append(code)
    return changed


def requeue_report_sync(engine, person_id: str, codes: list[str]) -> int:
    """After the customer paid: write the held-back report PDF to the wallet
    (and email the BD) on the intake worker's next pass."""
    # A repeatable service's due is per round (<CODE>#<round>); its report
    # is the service's own.
    services = {c.partition("#")[0] for c in codes}
    refs = [f"wallet-person-custom-field:{person_id}:{c}" for c in services]
    with engine.begin() as conn:
        return conn.execute(
            text("""
                UPDATE dpr_report_wallet_sync
                SET status = 'PENDING', attempts = 0, next_attempt_at = now(),
                    updated_at = now()
                WHERE source_reference = ANY(:refs) AND outcome = 'LOCKED_DUE'
            """),
            {"refs": refs},
        ).rowcount


# -- the async view the API and the intake worker share --------------------------


@dataclass(frozen=True)
class Outstanding:
    code: str
    name: str
    amount: int


async def outstanding(
    enrolment, engine, person_id: str, broker_id, ctx
) -> list[Outstanding]:
    """Pay later services this customer has not paid for yet. `broker_id`
    None = the customer themselves (person_id is the token's user)."""
    import asyncio

    view = await enrolment.customer_services(person_id, broker_id, ctx)
    settings = enrolment._settings  # noqa: SLF001
    recorded = (
        {
            d.service_code: d
            for d in await asyncio.to_thread(dues_for, engine, person_id)
        }
        if engine is not None
        else {}
    )
    return owed(view.services, recorded, settings)


def owed(services, recorded: dict[str, Due], settings) -> list[Outstanding]:
    """The rule: which of these services (CustomerService views) the customer
    still owes, given their pay_later_dues rows by due code. Shared by
    outstanding() (one customer) and owed_by_customer() (the BD's list)."""
    out: list[Outstanding] = []
    for s in services:
        if not (
            s.opted
            and (s.payment_mode or "").casefold()
            == settings.payment_mode_pay_later.casefold()
        ):
            continue
        code = view_due_code(s)
        row = recorded.get(code)
        if row is not None and row.status == "SETTLED":
            continue
        if s.round and row is None:
            # A round's Pay later is always recorded when paid; no row = an
            # earlier round paid now, nothing owed.
            continue
        # No recorded amount: the service's full Pay later price.
        amount = (
            row.amount
            if row is not None and row.amount is not None
            else s.prices.pay_later.total
        )
        out.append(Outstanding(code, s.name, amount))
    return out


def dues_for_many(engine, person_ids: list[str]) -> dict[str, dict[str, Due]]:
    """Every listed customer's pay_later_dues rows, by person and due code,
    in one query."""
    if not person_ids:
        return {}
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT person_id, service_code, amount, status FROM pay_later_dues "
                "WHERE person_id = ANY(:ids)"
            ),
            {"ids": list(person_ids)},
        ).all()
    out: dict[str, dict[str, Due]] = {}
    for r in rows:
        out.setdefault(r[0], {})[r[1]] = Due(r[1], r[2], r[3])
    return out


async def owed_by_customer(
    enrolment, engine, fields_by_person: dict[str, dict[str, str]]
) -> dict[str, int]:
    """What each customer still owes (whole rupees, 0 = nothing), from the
    custom fields already read for the BD's list: no vendor call, one
    query. Without a database every Pay later service counts as owed, as in
    outstanding() (fail closed)."""
    import asyncio

    recorded = (
        await asyncio.to_thread(dues_for_many, engine, list(fields_by_person))
        if engine is not None
        else {}
    )
    return {
        pid: sum(
            o.amount
            for o in owed(
                enrolment.services_view(values),
                recorded.get(pid, {}),
                enrolment._settings,
            )  # noqa: SLF001
        )
        for pid, values in fields_by_person.items()
    }
