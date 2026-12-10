"""Mails of the advisory review (plain text + HTML).

Advisor mails go out from lasa@ (the desk's own Mailer) and carry the
review reference in the subject, [LASA-<ref>]. The invitation says nothing
that identifies the customer: sector, state, loan size and scheme only. The
DPR and the LAS report go out only once the advisor accepts.

Customer and BA mails (both reports ready) go out from las@ like every
other customer mail.
"""

from __future__ import annotations

from datetime import datetime
from html import escape
from zoneinfo import ZoneInfo

from app.schemas.advisory import (
    ACCURACY_LABELS,
    LIKELIHOOD_LABELS,
    PRIORITY_LABELS,
    AdvisoryOpinionView,
)
from app.services.advisory import vocabulary as vocab
from app.services.advisory.matching import Profile
from app.services.mailer import Mail

IST = ZoneInfo("Asia/Kolkata")
BLUE = "#1d4ed8"
GREY = "#6b7280"
_FOOTER = (
    "This is an automated message from LAS Advisory (lasa@integramicro.co.in). "
    "For questions, reply to this email and keep the [LASA-...] code in the subject."
)
_CUSTOMER_FOOTER = "This is an automated message from LAS."


def when(dt: datetime | None) -> str:
    if dt is None:
        return "-"
    return dt.astimezone(IST).strftime("%d %b %Y, %I:%M %p IST")


def rupees(amount: float | None) -> str:
    if amount is None:
        return "-"
    return f"Rs {amount:,.0f}"


def _loan(amount: float | None) -> str:
    if amount is None:
        return "not stated"
    if amount >= 10_000_000:
        return f"Rs {amount / 10_000_000:.2f} crore"
    if amount >= 100_000:
        return f"Rs {amount / 100_000:.2f} lakh"
    return rupees(amount)


def _html(paragraphs: list[str], footer: str = _FOOTER) -> str:
    return (
        '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937;'
        f'line-height:1.5">{"".join(paragraphs)}'
        f'<p style="color:{GREY};font-size:12px">{escape(footer)}</p></div>'
    )


def _table(rows: list[tuple[str, str]]) -> str:
    cells = "".join(
        f'<tr><td style="padding:2px 12px 2px 0;color:{GREY}">{escape(k)}</td>'
        f"<td>{escape(v)}</td></tr>"
        for k, v in rows
    )
    return f"<table>{cells}</table>"


def _button(href: str, label: str, color: str = BLUE) -> str:
    return (
        f'<a href="{escape(href, quote=True)}" style="display:inline-block;'
        f"background:{color};color:#fff;padding:10px 18px;border-radius:6px;"
        f'text-decoration:none;font-weight:bold;margin:4px 8px 4px 0">'
        f"{escape(label)}</a>"
    )


def _list(items: list[str]) -> str:
    return "<ul>" + "".join(f"<li>{escape(i)}</li>" for i in items) + "</ul>"


def _plain(lines: list[str], footer: str = _FOOTER) -> str:
    return "\n".join([*lines, "", footer])


def profile_rows(profile: Profile, service_name: str) -> list[tuple[str, str]]:
    return [
        ("Service", service_name),
        (
            "Sector",
            ", ".join(vocab.label("sectors", s) for s in profile.sectors) or "-",
        ),
        ("Sub-sector", profile.subsector or "-"),
        ("State", vocab.label("states", profile.state) or "-"),
        ("Loan asked", _loan(profile.loan_inr)),
        (
            "Scheme",
            ", ".join(vocab.label("schemes", s) for s in profile.schemes) or "-",
        ),
        ("Bank applied to", vocab.label("banks", profile.bank) or "-"),
    ]


def invite(
    *,
    advisor_name: str,
    ref: str,
    profile: Profile,
    service_name: str,
    fee_inr: float,
    accept_by: datetime,
    submit_hours: float,
    link: str,
) -> Mail:
    rows = [
        *profile_rows(profile, service_name),
        ("Your fee", rupees(fee_inr)),
        ("Please answer by", when(accept_by)),
        ("Time to review", f"{submit_hours:g} hours after you accept"),
    ]
    intro = (
        "A DPR and its LAS analysis report need an expert review. Could you take "
        "it? The customer's documents are sent only after you accept."
    )
    text = [
        f"Dear {advisor_name},",
        "",
        intro,
        "",
        *[f"{k}: {v}" for k, v in rows],
        "",
        f"Accept or decline here: {link}",
        "If we do not hear from you by the time above, we will ask another advisor.",
    ]
    html = [
        f"<p>Dear {escape(advisor_name)},</p>",
        f"<p>{escape(intro)}</p>",
        _table(rows),
        "<p>" + _button(link, "Accept or decline") + "</p>",
        f'<p style="color:{GREY}">If we do not hear from you by '
        f"{escape(when(accept_by))}, we will ask another advisor.</p>",
    ]
    return Mail(
        to="",
        subject=f"[{ref}] Review request: {service_name}, "
        f"{', '.join(vocab.label('sectors', s) for s in profile.sectors) or 'DPR'}",
        text=_plain(text),
        html=_html(html),
        auto_submitted=True,
    )


def documents(
    *,
    advisor_name: str,
    ref: str,
    service_name: str,
    form_link: str,
    submit_by: datetime,
    dpr_attached: bool,
    attachments: tuple[tuple[str, str, bytes], ...],
) -> Mail:
    attached = (
        "The DPR and the LAS analysis report are attached."
        if dpr_attached
        else "The LAS analysis report is attached. The DPR is too large to attach: "
        "download it from the form page."
    )
    text = [
        f"Dear {advisor_name},",
        "",
        f"Thank you for taking this review ({service_name}). {attached}",
        "",
        f"Please fill the advisory form by {when(submit_by)}: {form_link}",
        "The form page also has both documents to download.",
        "",
        "Please keep these documents confidential and delete them once your review "
        "is submitted.",
    ]
    html = [
        f"<p>Dear {escape(advisor_name)},</p>",
        f"<p>Thank you for taking this review ({escape(service_name)}). "
        f"{escape(attached)}</p>",
        f"<p>Please fill the advisory form by <b>{escape(when(submit_by))}</b>.</p>",
        "<p>" + _button(form_link, "Open the advisory form") + "</p>",
        "<p>The form page also has both documents to download.</p>",
        f'<p style="color:{GREY}">Please keep these documents confidential and '
        "delete them once your review is submitted.</p>",
    ]
    return Mail(
        to="",
        subject=f"[{ref}] Documents and advisory form: {service_name}",
        text=_plain(text),
        html=_html(html),
        auto_submitted=True,
        attachments=attachments,
    )


def reminder(
    *, advisor_name: str, ref: str, form_link: str, submit_by: datetime
) -> Mail:
    line = (
        f"A reminder: your advisory review {ref} is due by {when(submit_by)}. After "
        "that it goes to another advisor."
    )
    return Mail(
        to="",
        subject=f"[{ref}] Reminder: advisory form due {when(submit_by)}",
        text=_plain([f"Dear {advisor_name},", "", line, "", f"Form: {form_link}"]),
        html=_html(
            [
                f"<p>Dear {escape(advisor_name)},</p>",
                f"<p>{escape(line)}</p>",
                "<p>" + _button(form_link, "Open the advisory form") + "</p>",
            ]
        ),
        auto_submitted=True,
    )


_WITHDRAWN_WHY = {
    "ACCEPT_TIMEOUT": "We did not hear back in time, so we have asked another advisor.",
    "SUBMIT_TIMEOUT": "The review time has passed, so we have asked another advisor. "
    "Please delete the documents we sent.",
    "WITHDRAWN": "Our team has reassigned it. Please delete any documents we sent.",
}


def withdrawn(*, advisor_name: str, ref: str, why: str) -> Mail:
    line = f"The advisory review {ref} is no longer with you. " + _WITHDRAWN_WHY.get(
        why, _WITHDRAWN_WHY["WITHDRAWN"]
    )
    return Mail(
        to="",
        subject=f"[{ref}] Review reassigned",
        text=_plain([f"Dear {advisor_name},", "", line, "", "Thank you."]),
        html=_html(
            [
                f"<p>Dear {escape(advisor_name)},</p>",
                f"<p>{escape(line)}</p>",
                "<p>Thank you.</p>",
            ]
        ),
        auto_submitted=True,
    )


def thanks(*, advisor_name: str, ref: str) -> Mail:
    line = (
        f"We have received your advisory opinion for {ref}. Thank you. Please "
        "delete the documents we sent you."
    )
    return Mail(
        to="",
        subject=f"[{ref}] Opinion received, thank you",
        text=_plain([f"Dear {advisor_name},", "", line]),
        html=_html([f"<p>Dear {escape(advisor_name)},</p>", f"<p>{escape(line)}</p>"]),
        auto_submitted=True,
    )


def ops_attention(*, ref: str, person_id: str, service_name: str, reason: str) -> Mail:
    lines = [
        f"Review {ref} ({service_name}, customer {person_id}) needs a person: "
        f"{reason}.",
        "The customer and the BA cannot see the report until it is reviewed or waived.",
        f"Reassign: python scripts/advisory.py reassign {ref}",
        f"Release without an opinion: python scripts/advisory.py waive {ref}",
    ]
    return Mail(
        to="",
        subject=f"[{ref}] Advisory review needs attention",
        text=_plain(lines),
        html=_html([f"<p>{escape(line)}</p>" for line in lines]),
        auto_submitted=True,
    )


def ops_disagreement(
    *, ref: str, person_id: str, service_name: str, accuracy: str, advisor: str
) -> Mail:
    line = (
        f"Advisor {advisor} rated the LAS analysis in review {ref} ({service_name}, "
        f"customer {person_id}) as '{ACCURACY_LABELS.get(accuracy, accuracy)}'. Both "
        "reports have been released to the customer; please look at the opinion."
    )
    return Mail(
        to="",
        subject=f"[{ref}] Advisor disagrees with the LAS analysis",
        text=_plain([line, "", f"Details: python scripts/advisory.py show {ref}"]),
        html=_html([f"<p>{escape(line)}</p>"]),
        auto_submitted=True,
    )


# -- customer / BA -----------------------------------------------------------------


def summary_lines(view: AdvisoryOpinionView) -> tuple[list[str], list[str]]:
    """The opinion's headline for a mail: (text lines, HTML parts)."""
    rows = [
        ("Reviewed by", view.reviewer.label),
        ("LAS analysis", view.accuracy_label),
        ("Chance of sanction now", LIKELIHOOD_LABELS[view.likelihood_as_is]),
        ("After the fixes", LIKELIHOOD_LABELS[view.likelihood_after_fixes]),
    ]
    if view.suitable_banks:
        rows.append(("Suitable banks", ", ".join(view.suitable_banks)))
    must = [i.text for i in view.improvements if i.priority == "MUST"][:3]
    text = ["", "Expert banker review:", *[f"  {k}: {v}" for k, v in rows]]
    html = ["<p><b>Expert banker review</b></p>", _table(rows)]
    if must:
        label = PRIORITY_LABELS["MUST"]
        text += [f"  {label}:", *[f"    - {m}" for m in must]]
        html += [f"<p>{escape(label)}:</p>", _list(must)]
    return text, html


def customer_reports_ready(
    *,
    who: str,
    service_name: str,
    view: AdvisoryOpinionView | None,
    attachments: tuple[tuple[str, str, bytes], ...],
) -> Mail:
    intro = (
        f"Your {service_name} report is ready, together with the opinion of an "
        "experienced banker who reviewed your DPR and our analysis."
        if view is not None
        else f"Your {service_name} report is ready."
    )
    text = [f"Dear {who},", "", intro]
    html = [f"<p>Dear {escape(who)},</p>", f"<p>{escape(intro)}</p>"]
    if view is not None:
        t, h = summary_lines(view)
        text += t
        html += h
        if view.customer_note:
            text += ["", "The banker's advice:", view.customer_note]
            html += [
                "<p><b>The banker's advice</b></p>",
                f"<p>{escape(view.customer_note)}</p>",
            ]
    tail = (
        "Both reports are attached and on your LAS dashboard."
        if attachments
        else "Sign in to your LAS dashboard to read them."
    )
    text += ["", tail]
    html.append(f"<p>{escape(tail)}</p>")
    return Mail(
        to="",
        subject=f"Your {service_name} report and expert review are ready"
        if view is not None
        else f"Your {service_name} report is ready",
        text=_plain(text, _CUSTOMER_FOOTER),
        html=_html(html, _CUSTOMER_FOOTER),
        auto_submitted=True,
        attachments=attachments,
    )
