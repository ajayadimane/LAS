"""Customer feedback and grievances (user, 2026-12-02).

A signed-in customer sends feedback (a rating and a note) or raises a
grievance from their dashboard. Both are stored in our Postgres
(`customer_feedback`, migration 018). A grievance is handled first: it gets a
ticket (GRV-<year>-<id>), a priority and a resolve-by time, is emailed to the
support center (`SUPPORT_CENTER_EMAIL`), and the customer is sent an
acknowledgement. Mail is best effort: a failed or unconfigured send is
logged, never loses the saved row.

No admin tool changes `status` yet: support acts on the email.
"""

import asyncio
import base64
import binascii
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html import escape

from sqlalchemy import text

from app.clients.vendor_client import VendorCallContext
from app.core.config import Settings
from app.core.exceptions import AppError
from app.core.logging import get_logger
from app.schemas.customer import CustomerProfile
from app.schemas.feedback import (
    FeedbackCategory,
    FeedbackCreate,
    FeedbackItem,
    FeedbackOptions,
    FeedbackReceipt,
)
from app.services.bd import BdService
from app.services.mailer import Mail, Mailer, MailNotConfiguredError, MailSendError

logger = get_logger(__name__)

PRIORITIES = ("NORMAL", "HIGH", "URGENT")  # lowest to highest

# code -> (label, default priority). Order = order on the form.
GRIEVANCE_CATEGORIES: dict[str, tuple[str, str]] = {
    "PAYMENT": ("Payment or refund", "HIGH"),
    "WRONG_CHARGE": ("Wrong or extra charge", "HIGH"),
    "SERVICE_DELAY": ("Service delay", "NORMAL"),
    "REPORT": ("Report issue", "NORMAL"),
    "DOCUMENTS": ("Document issue", "NORMAL"),
    "BA_CONDUCT": ("Business Associate conduct", "HIGH"),
    "ACCOUNT": ("Account or login", "NORMAL"),
    "OTHER": ("Something else", "NORMAL"),
}

FEEDBACK_AREAS: dict[str, str] = {
    "SERVICES": "Our services",
    "PAYMENTS": "Payments",
    "REPORTS": "Reports",
    "DASHBOARD": "This dashboard",
    "BA_SUPPORT": "Business Associate support",
    "OTHER": "Something else",
}

RATING_LABELS = {1: "Poor", 2: "Fair", 3: "Good", 4: "Very good", 5: "Excellent"}

ATTACHMENT_TYPES = {
    "application/pdf": ".pdf",
    "image/png": ".png",
    "image/jpeg": ".jpg",
}
# The file must start with these bytes, whatever the browser says it is.
_MAGIC = {
    "application/pdf": (b"%PDF-",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/jpeg": (b"\xff\xd8\xff",),
}

IST = timezone(timedelta(hours=5, minutes=30))
_FOOTER = "This is an automated message from LAS."


# --- rules --------------------------------------------------------------


def category_label(kind: str, code: str) -> str:
    if kind == "GRIEVANCE":
        return GRIEVANCE_CATEGORIES.get(code, (code, "NORMAL"))[0]
    return FEEDBACK_AREAS.get(code, code)


def priority_for(category: str, blocking: bool) -> str:
    """The category's priority, one level higher if it blocks the loan."""
    base = GRIEVANCE_CATEGORIES[category][1]
    level = PRIORITIES.index(base) + (1 if blocking else 0)
    return PRIORITIES[min(level, len(PRIORITIES) - 1)]


def sla_hours(settings: Settings) -> dict[str, float]:
    return {
        "URGENT": settings.grievance_sla_hours_urgent,
        "HIGH": settings.grievance_sla_hours_high,
        "NORMAL": settings.grievance_sla_hours_normal,
    }


def options(settings: Settings) -> FeedbackOptions:
    return FeedbackOptions(
        feedback_areas=[
            FeedbackCategory(code=c, label=label) for c, label in FEEDBACK_AREAS.items()
        ],
        grievance_categories=[
            FeedbackCategory(code=c, label=label, priority=p)
            for c, (label, p) in GRIEVANCE_CATEGORIES.items()
        ],
        sla_hours=sla_hours(settings),
        attachment_max_bytes=settings.feedback_attachment_max_bytes,
        attachment_types=list(ATTACHMENT_TYPES),
    )


@dataclass(frozen=True)
class Attachment:
    filename: str
    content_type: str
    data: bytes


def decode_attachment(body: FeedbackCreate, max_bytes: int) -> Attachment | None:
    a = body.attachment
    if a is None:
        return None
    content_type = a.content_type.lower().strip()
    if content_type == "image/jpg":
        content_type = "image/jpeg"
    if content_type not in ATTACHMENT_TYPES:
        raise AppError(
            400, "ATTACHMENT_TYPE_NOT_ALLOWED", "Attach a PDF, PNG or JPG file."
        )
    # base64 is 4/3 the size: refuse an obviously oversized body before decoding.
    if len(a.data_base64) > (max_bytes * 4) // 3 + 8:
        raise _too_large(max_bytes)
    try:
        data = base64.b64decode(a.data_base64, validate=True)
    except (binascii.Error, ValueError):
        raise AppError(
            400, "ATTACHMENT_INVALID", "The attached file could not be read."
        ) from None
    if not data:
        raise AppError(400, "ATTACHMENT_INVALID", "The attached file is empty.")
    if len(data) > max_bytes:
        raise _too_large(max_bytes)
    if not data.startswith(_MAGIC[content_type]):
        raise AppError(
            400,
            "ATTACHMENT_TYPE_NOT_ALLOWED",
            "The attached file is not the PDF or image it claims to be.",
        )
    name = _safe_filename(a.filename, ATTACHMENT_TYPES[content_type])
    return Attachment(name, content_type, data)


def _too_large(max_bytes: int) -> AppError:
    mb = max_bytes / (1024 * 1024)
    return AppError(
        400, "ATTACHMENT_TOO_LARGE", f"The attached file is larger than {mb:g} MB."
    )


def _safe_filename(name: str, ext: str) -> str:
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    cleaned = "".join(ch for ch in base if ch.isalnum() or ch in " ._-()").strip(" .")
    cleaned = cleaned[:120] or "attachment"
    return cleaned if "." in cleaned else cleaned + ext


# --- store --------------------------------------------------------------


@dataclass(frozen=True)
class Record:
    kind: str  # FEEDBACK | GRIEVANCE
    person_id: str
    broker_id: str | None
    category: str
    service_code: str | None
    rating: int | None
    subject: str | None
    message: str
    priority: str | None
    blocking: bool
    preferred_contact: str | None
    attachment: Attachment | None
    due_at: datetime | None
    created_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))


def save(engine, rec: Record) -> tuple[int, str]:
    """Store it and give it its ticket number, in one transaction."""
    prefix = "GRV" if rec.kind == "GRIEVANCE" else "FBK"
    a = rec.attachment
    with engine.begin() as conn:
        feedback_id = int(
            conn.execute(
                text("""
                    INSERT INTO customer_feedback (kind, person_id, broker_id,
                        category, service_code, rating, subject, message,
                        priority, blocking, preferred_contact, attachment_name,
                        attachment_type, attachment, due_at, created_at,
                        updated_at)
                    VALUES (:kind, :person_id, :broker_id, :category,
                        :service_code, :rating, :subject, :message, :priority,
                        :blocking, :preferred_contact, :attachment_name,
                        :attachment_type, :attachment, :due_at, :created_at,
                        :created_at)
                    RETURNING feedback_id
                """),
                {
                    "kind": rec.kind,
                    "person_id": rec.person_id,
                    "broker_id": rec.broker_id,
                    "category": rec.category,
                    "service_code": rec.service_code,
                    "rating": rec.rating,
                    "subject": rec.subject,
                    "message": rec.message,
                    "priority": rec.priority,
                    "blocking": rec.blocking,
                    "preferred_contact": rec.preferred_contact,
                    "attachment_name": a.filename if a else None,
                    "attachment_type": a.content_type if a else None,
                    "attachment": a.data if a else None,
                    "due_at": rec.due_at,
                    "created_at": rec.created_at,
                },
            ).scalar_one()
        )
        ticket = f"{prefix}-{rec.created_at.astimezone(IST).year}-{feedback_id:06d}"
        conn.execute(
            text(
                "UPDATE customer_feedback SET ticket_ref = :t WHERE feedback_id = :id"
            ),
            {"t": ticket, "id": feedback_id},
        )
    return feedback_id, ticket


def count_today(engine, person_id: str) -> int:
    with engine.connect() as conn:
        return int(
            conn.execute(
                text("""
                    SELECT count(*) FROM customer_feedback
                    WHERE person_id = :pid AND created_at > now() - interval '1 day'
                """),
                {"pid": person_id},
            ).scalar_one()
        )


def list_for_person(engine, person_id: str, limit: int = 50) -> list[FeedbackItem]:
    """Newest first. Never reads the attachment bytes."""
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT ticket_ref, kind, category, service_code, rating, subject,
                    message, priority, blocking, status, due_at, created_at,
                    attachment_name
                FROM customer_feedback
                WHERE person_id = :pid
                ORDER BY created_at DESC, feedback_id DESC
                LIMIT :limit
            """),
            {"pid": person_id, "limit": limit},
        ).mappings()
        return [
            FeedbackItem(
                ticket_ref=r["ticket_ref"],
                kind=r["kind"].lower(),
                category=r["category"],
                category_label=category_label(r["kind"], r["category"]),
                service_code=r["service_code"],
                rating=r["rating"],
                subject=r["subject"],
                message=r["message"],
                priority=r["priority"],
                blocking=r["blocking"],
                status=r["status"],
                due_at=r["due_at"],
                created_at=r["created_at"],
                has_attachment=r["attachment_name"] is not None,
                attachment_name=r["attachment_name"],
            )
            for r in rows
        ]


def _mark(engine, feedback_id: int, column: str) -> None:
    assert column in ("support_notified", "ack_sent")
    with engine.begin() as conn:
        conn.execute(
            text(
                f"UPDATE customer_feedback SET {column} = TRUE, updated_at = now() "  # noqa: S608 -- column is from a fixed pair
                "WHERE feedback_id = :id"
            ),
            {"id": feedback_id},
        )


def mark_support_notified(engine, feedback_id: int) -> None:
    _mark(engine, feedback_id, "support_notified")


def mark_ack_sent(engine, feedback_id: int) -> None:
    _mark(engine, feedback_id, "ack_sent")


# --- mail ---------------------------------------------------------------


def _when(dt: datetime | None) -> str:
    if dt is None:
        return "-"
    return dt.astimezone(IST).strftime("%a %d %b %Y, %I:%M %p IST")


def _name(profile: CustomerProfile) -> str:
    return " ".join(p for p in (profile.first_name, profile.last_name) if p) or "-"


def _mobile(profile: CustomerProfile) -> str:
    if not profile.mobile_number:
        return "-"
    code = profile.mobile_country_code
    return (
        f"+{code.lstrip('+')} {profile.mobile_number}"
        if code
        else profile.mobile_number
    )


def _email(profile: CustomerProfile) -> str | None:
    """The customer's email, or None if unset ("NA" = not set at the vendor)."""
    e = (profile.email_address or "").strip()
    return e if e and e.upper() != "NA" and "@" in e else None


_PRIORITY_COLOUR = {"URGENT": "#b91c1c", "HIGH": "#c2410c", "NORMAL": "#1d4ed8"}


def support_mail(
    to: str,
    ticket: str,
    rec: Record,
    profile: CustomerProfile,
    service_name: str | None,
) -> Mail:
    priority = rec.priority or "NORMAL"
    category = category_label("GRIEVANCE", rec.category)
    contact = {"phone": "Phone", "email": "Email"}.get(rec.preferred_contact or "", "-")
    rows = [
        ("Ticket", ticket),
        (
            "Priority",
            priority + (" (blocking the loan application)" if rec.blocking else ""),
        ),
        ("Resolve by", _when(rec.due_at)),
        ("Category", category),
        ("Service", service_name or "-"),
        ("Customer", _name(profile)),
        ("Customer id", profile.person_id),
        ("Mobile", _mobile(profile)),
        ("Email", _email(profile) or "-"),
        ("Business Associate id", profile.broker_id or "-"),
        ("Preferred contact", contact),
        ("Raised at", _when(rec.created_at)),
        ("Attachment", rec.attachment.filename if rec.attachment else "-"),
    ]
    subject_line = rec.subject or category
    text_body = "\n".join(
        [
            f"A customer raised a {priority} priority grievance on the LAS dashboard.",
            "",
            *(f"{k}: {v}" for k, v in rows),
            "",
            f"Subject: {subject_line}",
            "",
            rec.message,
            "",
            "Please contact the customer and resolve this by the time above."
            + (
                " Reply to this mail to write to the customer."
                if _email(profile)
                else ""
            ),
            "",
            _FOOTER,
        ]
    )
    table = "".join(
        f"<tr><td style='padding:3px 16px 3px 0;color:#6b7280;white-space:nowrap'>"
        f"{escape(k)}</td><td>{escape(v)}</td></tr>"
        for k, v in rows
    )
    colour = _PRIORITY_COLOUR.get(priority, "#1d4ed8")
    html = (
        '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">'
        f'<p><span style="display:inline-block;padding:2px 10px;border-radius:999px;'
        f'background:{colour};color:#fff;font-weight:bold;font-size:12px">'
        f"{escape(priority)}</span> Grievance <b>{escape(ticket)}</b></p>"
        f"<table>{table}</table>"
        f"<p style='margin-top:16px'><b>{escape(subject_line)}</b></p>"
        '<p style="white-space:pre-wrap;border-left:3px solid #e5e7eb;'
        'padding-left:12px">'
        f"{escape(rec.message)}</p>"
        "<p>Please contact the customer and resolve this by "
        f"<b>{escape(_when(rec.due_at))}</b>.</p>"
        f'<p style="color:#6b7280;font-size:12px">{_FOOTER}</p></div>'
    )
    tag = {"URGENT": "[URGENT] ", "HIGH": "[HIGH] "}.get(priority, "")
    return Mail(
        to=to,
        subject=(
            f"{tag}Grievance {ticket}: {category} - "
            f"{_name(profile)} ({_mobile(profile)})"
        ),
        text=text_body,
        html=html,
        auto_submitted=True,
        reply_to=_email(profile),
        attachments=(
            (
                (
                    rec.attachment.filename,
                    rec.attachment.content_type,
                    rec.attachment.data,
                ),
            )
            if rec.attachment
            else ()
        ),
    )


def ack_mail(to: str, ticket: str, rec: Record, profile: CustomerProfile) -> Mail:
    hello = f"Hello {profile.first_name}," if profile.first_name else "Hello,"
    subject_line = rec.subject or category_label("GRIEVANCE", rec.category)
    lines = [
        f'We have received your grievance "{subject_line}". Your ticket number '
        f"is {ticket}.",
        "Our support team will contact you and aim to resolve it by "
        f"{_when(rec.due_at)}.",
        "Please quote the ticket number if you contact us about it. You can see "
        "its status under Feedback & grievance on your dashboard.",
    ]
    return Mail(
        to=to,
        subject=f"LAS: grievance {ticket} received",
        text="\n\n".join(
            [hello, *lines, "Regards,\nLAS Support, Integra Micro", _FOOTER]
        ),
        html=(
            '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">'
            f"<p>{escape(hello)}</p>"
            + "".join(f"<p>{escape(line)}</p>" for line in lines)
            + "<p>Regards,<br>LAS Support, Integra Micro</p>"
            f'<p style="color:#6b7280;font-size:12px">{_FOOTER}</p></div>'
        ),
        auto_submitted=True,
    )


# --- service ------------------------------------------------------------


class FeedbackService:
    def __init__(
        self, settings: Settings, bd: BdService, mailer: Mailer | None, engine
    ) -> None:
        self._settings = settings
        self._bd = bd
        self._mailer = mailer
        self._engine = engine

    async def submit(
        self, me: str, ctx: VendorCallContext, body: FeedbackCreate
    ) -> FeedbackReceipt:
        s = self._settings
        grievance = body.kind == "grievance"
        kind = "GRIEVANCE" if grievance else "FEEDBACK"
        valid = GRIEVANCE_CATEGORIES if grievance else FEEDBACK_AREAS
        if body.category not in valid:
            raise AppError(400, "UNKNOWN_CATEGORY", "Please choose a category.")
        service_name = None
        if body.service_code:
            match = next((x for x in s.services if x.code == body.service_code), None)
            if match is None:
                raise AppError(
                    400, "UNKNOWN_SERVICE", "Please choose one of our services."
                )
            service_name = match.name
        attachment = decode_attachment(body, s.feedback_attachment_max_bytes)

        # Reads the person with the customer's own token: proves the token to
        # the vendor (its claims are read unverified) and names the customer.
        profile = await self._bd.profile(me, ctx)

        if (
            await asyncio.to_thread(count_today, self._engine, me)
            >= s.feedback_daily_limit
        ):
            raise AppError(
                429,
                "FEEDBACK_LIMIT_REACHED",
                "You have sent the most we accept in one day. "
                "Please try again tomorrow.",
            )

        now = datetime.now(timezone.utc)
        priority = priority_for(body.category, body.blocking) if grievance else None
        rec = Record(
            kind=kind,
            person_id=me,
            broker_id=profile.broker_id,
            category=body.category,
            service_code=body.service_code,
            rating=None if grievance else body.rating,
            subject=body.subject if grievance else None,
            message=body.message,
            priority=priority,
            blocking=body.blocking if grievance else False,
            preferred_contact=body.preferred_contact if grievance else None,
            attachment=attachment,
            due_at=now + timedelta(hours=sla_hours(s)[priority]) if priority else None,
            created_at=now,
        )
        feedback_id, ticket = await asyncio.to_thread(save, self._engine, rec)
        logger.info(
            "feedback_saved ticket=%s kind=%s priority=%s category=%s",
            ticket,
            kind,
            priority,
            rec.category,
        )

        receipt = FeedbackReceipt(
            ticket_ref=ticket,
            kind=body.kind,
            priority=priority,
            due_at=rec.due_at,
        )
        if grievance:
            receipt.support_notified = await self._notify_support(
                feedback_id, ticket, rec, profile, service_name
            )
            receipt.acknowledgement_emailed = await self._acknowledge(
                feedback_id, ticket, rec, profile
            )
        return receipt

    async def mine(self, me: str) -> list[FeedbackItem]:
        return await asyncio.to_thread(list_for_person, self._engine, me)

    async def _send(self, mail: Mail, what: str, ticket: str) -> bool:
        if self._mailer is None:
            logger.warning(
                "feedback_mail_skipped what=%s ticket=%s reason=no_mailer", what, ticket
            )
            return False
        try:
            await self._mailer.send(mail)
        except MailNotConfiguredError:
            logger.warning(
                "feedback_mail_skipped what=%s ticket=%s reason=smtp_not_configured",
                what,
                ticket,
            )
            return False
        except MailSendError as exc:
            logger.warning(
                "feedback_mail_failed what=%s ticket=%s error=%s", what, ticket, exc
            )
            return False
        return True

    async def _notify_support(
        self,
        feedback_id: int,
        ticket: str,
        rec: Record,
        profile: CustomerProfile,
        service_name: str | None,
    ) -> bool:
        to = self._settings.support_center_email
        if not to:
            logger.warning(
                "grievance_not_mailed ticket=%s reason=SUPPORT_CENTER_EMAIL_unset",
                ticket,
            )
            return False
        sent = await self._send(
            support_mail(to, ticket, rec, profile, service_name), "support", ticket
        )
        if sent:
            await asyncio.to_thread(mark_support_notified, self._engine, feedback_id)
        return sent

    async def _acknowledge(
        self, feedback_id: int, ticket: str, rec: Record, profile: CustomerProfile
    ) -> bool:
        to = _email(profile)
        if to is None:
            return False
        sent = await self._send(
            ack_mail(to, ticket, rec, profile), "acknowledgement", ticket
        )
        if sent:
            await asyncio.to_thread(mark_ack_sent, self._engine, feedback_id)
        return sent
