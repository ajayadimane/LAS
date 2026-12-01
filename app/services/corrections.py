"""The LAS team's side of DPR Correction (a follow-up to a ready DPR
Analysis report; user, 2026-11-30): which corrections are waiting, and
delivering the corrected DPR into the customer's iWallet field.

There is no admin screen and no LAS user token, so these sign in as the
intake vendor account (INTAKE_VENDOR_USER_ID, a BD account), like the email
intake worker. Used by PUT /internal/v1/dpr-corrections/... and
scripts/deliver_dpr_correction.py.
"""

from dataclasses import dataclass
from html import escape

from app.clients.vendor_client import VendorClient
from app.core.config import ServiceConfig, Settings
from app.core.logging import get_logger
from app.schemas.enrolment import CustomerService
from app.services.admin_session import AdminSession
from app.services.bd import BdService
from app.services.documents import StoredFile
from app.services.enrolment import EnrolmentService
from app.services.intake.vendor_session import IntakeVendorSession
from app.services.mailer import Mail, Mailer, MailNotConfiguredError, MailSendError
from app.services.service_fields import same

logger = get_logger(__name__)


def correction_service(settings: Settings) -> ServiceConfig:
    for s in settings.services:
        if s.follow_up == "correction":
            return s
    raise LookupError("No DPR Correction service is configured.")


@dataclass(frozen=True)
class Waiting:
    broker_id: str
    person_id: str
    name: str
    status: str | None


class CorrectionDesk:
    def __init__(
        self,
        client: VendorClient,
        settings: Settings,
        mailer: Mailer | None,
        dues_engine=None,
    ) -> None:
        self._settings = settings
        self._mailer = mailer
        self._session = IntakeVendorSession(client, settings)
        self._bd = BdService(client, settings, AdminSession(client, settings))
        self._enrolment = EnrolmentService(
            client, settings, self._bd, dues_engine=dues_engine
        )

    async def waiting(self, broker_ids: list[str]) -> list[Waiting]:
        """Paid corrections not delivered yet, across these BDs' customers."""
        code = correction_service(self._settings).code
        ctx = await self._session.context()
        out: list[Waiting] = []
        for broker_id in broker_ids:
            listing = await self._bd.customers(broker_id, ctx)
            for c in listing.customers:
                for s in c.services:
                    if s.code == code and same(
                        s.status, self._settings.service_opted_value
                    ):
                        name = " ".join(p for p in (c.first_name, c.last_name) if p)
                        out.append(Waiting(broker_id, c.person_id, name, s.status))
        return out

    async def deliver(
        self, person_id: str, file: StoredFile
    ) -> tuple[CustomerService, int]:
        """Store the corrected DPR; email the customer and their BD. Returns
        the service as it now is and how many mails went out."""
        service = correction_service(self._settings)
        ctx = await self._session.context()
        view = await self._enrolment.deliver_correction(
            person_id, service.code, file, ctx
        )
        person, _ = await self._bd.person(person_id, ctx)
        sent = await self._notify(person, service, view)
        return view, sent

    async def _notify(self, person, service: ServiceConfig, view) -> int:
        """Best effort: a failed send never fails the delivery."""
        if self._mailer is None:
            return 0
        bd_address = next(
            (
                address
                for address, bd in self._settings.intake_bd_senders.items()
                if person.broker_id and bd.casefold() == person.broker_id.casefold()
            ),
            None,
        )
        who = " ".join(p for p in (person.first_name, person.last_name) if p)
        mails = []
        if person.email_address:
            line = (
                f"Your corrected DPR ({service.name}) is ready. Sign in to the LAS "
                "dashboard to download it."
            )
            mails.append((person.email_address, "Your corrected DPR is ready", line))
        if bd_address:
            line = (
                f"The corrected DPR for your customer {who or person.person_id} "
                f"({person.person_id}) is ready. Download it from their page on the "
                "LAS dashboard."
            )
            mails.append(
                (bd_address, f"Corrected DPR ready: {who or person.person_id}", line)
            )
        sent = 0
        for to, subject, line in mails:
            try:
                await self._mailer.send(
                    Mail(
                        to=to,
                        subject=subject,
                        text=line,
                        html=f"<p>{escape(line)}</p>",
                        auto_submitted=True,
                    )
                )
                sent += 1
            except (MailNotConfiguredError, MailSendError) as exc:
                logger.warning(
                    "dpr_correction_mail_not_sent person_id=%s error=%s",
                    person.person_id,
                    type(exc).__name__,
                )
        return sent
