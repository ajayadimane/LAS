"""The advisory desk: walks every report through its expert review
(user, 2026-12-09). Run by the intake worker loop after the intake pass.

One tick:
  1. new reports       a review per rendered report version of a reviewed
                       service (ADVISORY_SERVICES, since ADVISORY_REQUIRED_FROM)
  2. lapsed            invitations not answered in ADVISORY_ACCEPT_HOURS and
                       accepted reviews not submitted in ADVISORY_SUBMIT_HOURS
                       go back to matching; the advisor is told
  3. matching          choose the next advisor (matching.choose) and send
                       the anonymised invitation from lasa@; nobody left or
                       ADVISORY_MAX_ATTEMPTS reached = NEEDS_ATTENTION
  4. documents         once accepted: DPR + LAS report + form link
  5. reminders         halfway through the review time
  6. submitted         render the opinion PDF, release (the report gate opens
                       and the wallet sync picks the report up), thank the
                       advisor, alert ops if they found the analysis wrong
  7. ops               mail ADVISORY_OPS_EMAIL about reviews needing a person

Mail is never retried blindly: a failed invitation is undone (the advisor
was never asked), a failed documents mail or reminder is tried again on the
next tick.
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime

from app.clients.vendor_client import VendorClient
from app.core.config import ServiceConfig, Settings
from app.core.logging import get_logger
from app.services.admin_session import AdminSession
from app.services.advisory import links, store
from app.services.advisory import mail as templates
from app.services.advisory.matching import choose, profile_from_snapshot
from app.services.advisory.opinion import view as opinion_view
from app.services.advisory.render import opinion_html, render_pdf
from app.services.bd import BdService
from app.services.documents import StoredFile, custom_field_values, decode_file
from app.services.dpr_agentic.report_store import get_report_pdf
from app.services.intake.vendor_session import IntakeVendorSession
from app.services.mailer import Mail, Mailer, MailNotConfiguredError, MailSendError
from app.services.service_fields import ServiceFields

logger = get_logger(__name__)

DISAGREEMENT = {"PARTLY_CORRECT", "INCORRECT"}


def advisory_mailer(settings: Settings) -> Mailer:
    """A Mailer that sends as lasa@ with its own SMTP login."""
    return Mailer(
        settings.model_copy(
            update={
                "mail_from": settings.advisory_mail_from,
                "mail_from_name": settings.advisory_mail_from_name,
                "smtp_username": settings.advisory_smtp_username
                or settings.advisory_mail_from,
                "smtp_password": settings.advisory_smtp_password,
            }
        )
    )


class AdvisoryDesk:
    def __init__(
        self,
        engine,
        settings: Settings,
        client: VendorClient | None,
        mailer: Mailer,
        *,
        today=None,
    ) -> None:
        self._engine = engine
        self._settings = settings
        self._mailer = mailer
        self._client = client
        self._session = IntakeVendorSession(client, settings) if client else None
        self._bd = (
            BdService(client, settings, AdminSession(client, settings))
            if client
            else None
        )
        # Tests freeze "today" for the leave check.
        self._today = today

    async def _db(self, fn, *args, **kwargs):
        return await asyncio.to_thread(fn, self._engine, *args, **kwargs)

    def _service(self, code: str) -> ServiceConfig | None:
        return next((s for s in self._settings.services if s.code == code), None)

    def _service_name(self, code: str) -> str:
        svc = self._service(code)
        return svc.name if svc else code

    async def _send(self, to: str, mail: Mail) -> bool:
        try:
            await self._mailer.send(replace(mail, to=to))
        except (MailNotConfiguredError, MailSendError) as exc:
            logger.warning(
                "advisory_mail_not_sent subject=%r error=%s",
                mail.subject,
                type(exc).__name__,
            )
            return False
        return True

    # -- the loop ----------------------------------------------------------------

    async def tick(self) -> dict[str, int]:
        counts: dict[str, int] = {}

        def add(key: str, n: int = 1) -> None:
            if n:
                counts[key] = counts.get(key, 0) + n

        add("ADVISORY_NEW", await self._discover())
        add("ADVISORY_LAPSED", await self._expire())
        add("ADVISORY_INVITED", await self._match())
        add("ADVISORY_DOCUMENTS_SENT", await self._send_documents())
        add("ADVISORY_REMINDED", await self._remind())
        add("ADVISORY_RELEASED", await self._release_submitted())
        add("ADVISORY_OPS_ALERTED", await self._alert_ops())
        return counts

    # 1. new reports
    async def _discover(self) -> int:
        s = self._settings
        assert s.advisory_required_from is not None
        found = await self._db(
            store.artifacts_without_review,
            s.advisory_services,
            s.advisory_required_from,
        )
        created = 0
        for artifact in found:
            person_id = store.person_of(artifact.source_reference)
            code = store.code_of(artifact.source_reference)
            if not person_id or not code:
                continue
            snapshot = None
            if artifact.cam_snapshot:
                try:
                    from app.services.dpr_agentic.cam_snapshot import CAMSnapshot

                    snapshot = CAMSnapshot.model_validate_json(artifact.cam_snapshot)
                except Exception:  # noqa: BLE001 - match on nothing rather than stall
                    logger.warning(
                        "advisory_snapshot_unreadable run_id=%s", artifact.run_id
                    )
            profile = profile_from_snapshot(snapshot)
            review_id = await self._db(
                store.insert_review, artifact, person_id, code, profile
            )
            if review_id is not None:
                created += 1
                logger.info(
                    "advisory_review_opened review_id=%s run_id=%s code=%s",
                    review_id,
                    artifact.run_id,
                    code,
                )
        return created

    # 2. lapsed
    async def _expire(self) -> int:
        lapsed = await self._db(store.expire_due)
        for assignment_id, status in lapsed:
            a = await self._db(store.load_assignment, assignment_id)
            if a is None:
                continue
            logger.info(
                "advisory_assignment_lapsed assignment_id=%s status=%s advisor=%s",
                assignment_id,
                status,
                a.advisor_code,
            )
            await self._send(
                a.advisor_email,
                templates.withdrawn(
                    advisor_name=a.advisor_name, ref=a.review.ref, why=status
                ),
            )
        return len(lapsed)

    # 3. matching
    async def _match(self) -> int:
        s = self._settings
        waiting = await self._db(store.reviews_in_state, "PENDING_MATCH")
        if not waiting:
            return 0
        if not self._mailer.configured or not s.intake_public_base_url:
            # Without mail or links an advisor could never answer: wait,
            # instead of burning through the panel.
            logger.warning(
                "advisory_cannot_invite reviews=%s mail_configured=%s public_url=%s",
                len(waiting),
                self._mailer.configured,
                bool(s.intake_public_base_url),
            )
            return 0
        invited = 0
        advisors = await self._db(store.load_advisors)
        today = self._today or datetime.now(templates.IST).date()
        for review in waiting:
            if review.attempts >= s.advisory_max_attempts:
                await self._db(
                    store.needs_attention,
                    review.review_id,
                    f"{review.attempts} advisors asked, none took it",
                )
                continue
            tried, tried_primary = await self._db(
                store.tried_advisors, review.review_id
            )
            candidate = choose(
                advisors,
                review.profile,
                weights=s.advisory_score_weights,
                sla_hours=s.advisory_submit_hours,
                today=today,
                tried=tried,
                tried_primary=tried_primary,
                max_fee=s.advisory_max_fee_inr,
            )
            if candidate is None:
                await self._db(
                    store.needs_attention,
                    review.review_id,
                    "no available advisor matches this report",
                )
                continue
            made = await self._db(
                store.create_assignment,
                review.review_id,
                candidate,
                s.advisory_accept_hours,
            )
            if made is None:
                continue
            assignment_id, token_id = made
            a = await self._db(store.load_assignment, assignment_id)
            assert a is not None
            link = links.url(s, links.make_token(s, token_id), "invite")
            assert link is not None
            mail = templates.invite(
                advisor_name=a.advisor_name,
                ref=review.ref,
                profile=review.profile,
                service_name=self._service_name(review.service_code),
                fee_inr=a.fee_inr,
                accept_by=a.accept_by,
                submit_hours=s.advisory_submit_hours,
                link=link,
            )
            if not await self._send(a.advisor_email, mail):
                # Never asked: undo, so a mail outage does not use up advisors.
                await self._db(store.undo_assignment, assignment_id)
                continue
            # Counted so the next review in this pass sees the new load.
            advisors = [
                replace(
                    x, open_reviews=x.open_reviews + 1, last_assigned_at=a.invited_at
                )
                if x.advisor_id == a.advisor_id
                else x
                for x in advisors
            ]
            invited += 1
            logger.info(
                "advisory_invited review=%s advisor=%s tier=%s score=%s",
                review.ref,
                a.advisor_code,
                a.tier,
                candidate.score,
            )
        return invited

    # 4. documents
    async def fetch_dpr(self, review: store.Review) -> StoredFile | None:
        """The DPR the report was made from, read from the customer's wallet
        document field (the staged upload is gone once analysis ends)."""
        svc = self._service(review.service_code)
        if svc is None or self._session is None or self._bd is None:
            return None
        try:
            ctx = await self._session.context()
            _person, body = await self._bd.person(review.person_id, ctx)
        except Exception:  # noqa: BLE001 - reported as "not available"
            logger.exception("advisory_dpr_fetch_failed review=%s", review.ref)
            return None
        raw = custom_field_values(body).get(ServiceFields.of(svc).doc)
        if not raw or raw.strip().upper() == "NA":
            return None
        return decode_file(raw, f"DPR-{review.ref}.pdf")

    async def fetch_report_pdf(self, review: store.Review) -> bytes | None:
        return await self._db(
            get_report_pdf, review.source_reference, version=review.version
        )

    async def _send_documents(self) -> int:
        s = self._settings
        sent = 0
        for a in await self._db(store.documents_due):
            if a.submit_by is None:
                continue
            attachments: list[tuple[str, str, bytes]] = []
            report_pdf = await self.fetch_report_pdf(a.review)
            if report_pdf:
                attachments.append(
                    (f"LAS-report-{a.review.ref}.pdf", "application/pdf", report_pdf)
                )
            dpr = await self.fetch_dpr(a.review)
            dpr_attached = bool(dpr and len(dpr.data) <= s.advisory_attach_max_bytes)
            if dpr and dpr_attached:
                attachments.append(
                    (dpr.name or f"DPR-{a.review.ref}.pdf", dpr.content_type, dpr.data)
                )
            link = links.url(s, links.make_token(s, a.token_id), "form")
            if link is None:
                continue
            mail = templates.documents(
                advisor_name=a.advisor_name,
                ref=a.review.ref,
                service_name=self._service_name(a.review.service_code),
                form_link=link,
                submit_by=a.submit_by,
                dpr_attached=dpr_attached,
                attachments=tuple(attachments),
            )
            if await self._send(a.advisor_email, mail):
                await self._db(store.mark_documents_sent, a.assignment_id)
                sent += 1
        return sent

    # 5. reminders
    async def _remind(self) -> int:
        s = self._settings
        reminded = 0
        for a in await self._db(store.reminders_due, s.advisory_reminder_at_fraction):
            link = links.url(s, links.make_token(s, a.token_id), "form")
            if link is None or a.submit_by is None:
                continue
            if await self._send(
                a.advisor_email,
                templates.reminder(
                    advisor_name=a.advisor_name,
                    ref=a.review.ref,
                    form_link=link,
                    submit_by=a.submit_by,
                ),
            ):
                await self._db(store.mark_reminded, a.assignment_id)
                reminded += 1
        return reminded

    # 6. submitted
    async def _customer_name(self, person_id: str) -> str:
        if self._session is None or self._bd is None:
            return person_id
        try:
            ctx = await self._session.context()
            person, _ = await self._bd.person(person_id, ctx)
        except Exception:  # noqa: BLE001 - the PDF just shows the id
            return person_id
        return (
            " ".join(p for p in (person.first_name, person.last_name) if p) or person_id
        )

    async def _release_submitted(self) -> int:
        released = 0
        for review in await self._db(store.reviews_in_state, "SUBMITTED"):
            record = await self._db(store.opinion_of_review, review.review_id)
            if record is None:
                continue
            view = opinion_view(self._settings, record)
            html = opinion_html(
                view,
                service_name=self._service_name(review.service_code),
                customer=await self._customer_name(review.person_id),
            )
            pdf = await asyncio.to_thread(render_pdf, html)
            if not await self._db(store.release, review.review_id, pdf):
                continue
            released += 1
            logger.info(
                "advisory_released review=%s accuracy=%s pdf=%s",
                review.ref,
                record.accuracy,
                pdf is not None,
            )
            await self._send(
                record.advisor_email,
                templates.thanks(advisor_name=record.advisor_name, ref=review.ref),
            )
            if record.accuracy in DISAGREEMENT and self._settings.advisory_ops_email:
                await self._send(
                    self._settings.advisory_ops_email,
                    templates.ops_disagreement(
                        ref=review.ref,
                        person_id=review.person_id,
                        service_name=self._service_name(review.service_code),
                        accuracy=record.accuracy,
                        advisor=record.advisor_name,
                    ),
                )
        return released

    # 7. ops
    async def _alert_ops(self) -> int:
        alerted = 0
        for review in await self._db(store.attention_unnotified):
            reason = review.attention_reason or "unknown"
            logger.warning(
                "advisory_needs_attention review=%s reason=%s", review.ref, reason
            )
            to = self._settings.advisory_ops_email
            if to:
                sent = await self._send(
                    to,
                    templates.ops_attention(
                        ref=review.ref,
                        person_id=review.person_id,
                        service_name=self._service_name(review.service_code),
                        reason=reason,
                    ),
                )
                if not sent:
                    continue
                alerted += 1
            await self._db(store.mark_ops_notified, review.review_id)
        return alerted
