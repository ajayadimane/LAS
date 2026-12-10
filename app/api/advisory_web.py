"""The advisor's pages, opened from lasa@ mails (user, 2026-12-09):

  GET  /advisory/invite/{token}           the anonymised request: accept / decline
  POST /advisory/invite/{token}/accept
  POST /advisory/invite/{token}/decline
  GET  /advisory/form/{token}             the advisory form (once accepted)
  POST /advisory/form/{token}             submit it (once)
  GET  /advisory/form/{token}/dpr         the customer's DPR (while accepted)
  GET  /advisory/form/{token}/report.pdf  the LAS report (while accepted)

The signed token names an assignment; what it may do depends on that
assignment's state, so links of a declined, lapsed or withdrawn assignment do
nothing. Accept and decline are POSTs behind a page, so a mail scanner
fetching the link cannot accept for the advisor. HTML pages, off /api/v1,
like the lead form (app/api/leads_web.py); bodies parsed by hand (urlencoded).
"""

from __future__ import annotations

import asyncio
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, Response
from jinja2 import Environment, FileSystemLoader, StrictUndefined, select_autoescape

from app.api.deps import core_db_engine, get_app_settings
from app.core.config import Settings
from app.core.logging import get_logger
from app.services.advisory import form as advisory_form
from app.services.advisory import links, store
from app.services.advisory.mail import IST, profile_rows, rupees, when
from app.services.advisory.opinion import encrypt
from app.services.dpr_agentic.report_store import get_report, get_report_pdf

logger = get_logger(__name__)

router = APIRouter(prefix="/advisory", tags=["advisory"], include_in_schema=False)

_env = Environment(
    loader=FileSystemLoader(
        Path(__file__).resolve().parents[1] / "templates" / "advisory"
    ),
    autoescape=select_autoescape(["html", "j2"]),
    undefined=StrictUndefined,
    trim_blocks=True,
    lstrip_blocks=True,
)
_NO_STORE = {"Cache-Control": "no-store", "X-Robots-Tag": "noindex"}
MAX_BODY = 200_000


def _page(template: str, status: int = 200, **ctx) -> HTMLResponse:
    html = _env.get_template(template).render(**ctx)
    return HTMLResponse(html, status_code=status, headers=_NO_STORE)


def _message(
    title: str,
    lines: list[str],
    status: int = 200,
    link: str = "",
    link_label: str = "",
) -> HTMLResponse:
    return _page(
        "message.html.j2",
        status,
        title=title,
        lines=lines,
        link=link,
        link_label=link_label,
    )


def _closed() -> HTMLResponse:
    return _message(
        "This link is no longer open",
        [
            "This review request has closed: it was answered, it lapsed, or it was "
            "reassigned. Thank you.",
            "If you think this is a mistake, reply to the email you received.",
        ],
        status=404,
    )


def _unavailable() -> HTMLResponse:
    return _message("Please try again later", ["The service is not available."], 503)


def _service_name(settings: Settings, code: str) -> str:
    return next((s.name for s in settings.services if s.code == code), code)


async def _assignment(request: Request, settings: Settings, token: str):
    """(engine, assignment) for a valid link; (engine, None) otherwise."""
    engine = core_db_engine(request)
    if engine is None or not settings.advisory_enabled:
        return None, None
    token_id = links.read_token(settings, token)
    if token_id is None:
        return engine, None
    return engine, await asyncio.to_thread(store.assignment_by_token, engine, token_id)


async def _posted(request: Request) -> dict[str, list[str]]:
    body = (await request.body())[:MAX_BODY].decode("utf-8", "replace")
    return parse_qs(body, keep_blank_values=True)


def _now() -> datetime:
    return datetime.now(timezone.utc)


# -- invitation ----------------------------------------------------------------------


@router.get("/invite/{token}", response_class=HTMLResponse)
async def invite_page(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> HTMLResponse:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if a is None:
        return _closed()
    if a.status == "ACCEPTED":
        return _message(
            "You have accepted this review",
            ["The documents and the form are on their way to your inbox."],
            link=f"../form/{token}",
            link_label="Open the advisory form",
        )
    if a.status != "INVITED" or a.accept_by <= _now():
        return _closed()
    rows = [
        *profile_rows(a.review.profile, _service_name(settings, a.review.service_code)),
        ("Your fee", rupees(a.fee_inr)),
        ("Please answer by", when(a.accept_by)),
        (
            "Time to review",
            f"{settings.advisory_submit_hours:g} hours after you accept",
        ),
    ]
    return _page(
        "invite.html.j2",
        ref=a.review.ref,
        advisor_name=a.advisor_name,
        rows=rows,
        accept_action=f"{token}/accept",
        decline_action=f"{token}/decline",
        today=datetime.now(IST).date().isoformat(),
    )


@router.post("/invite/{token}/accept", response_class=HTMLResponse)
async def accept(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> HTMLResponse:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if a is None:
        return _closed()
    ok = await asyncio.to_thread(
        store.accept, engine, a.token_id, settings.advisory_submit_hours
    )
    if not ok and a.status != "ACCEPTED":  # a second click is fine
        return _closed()
    logger.info("advisory_accepted review=%s advisor=%s", a.review.ref, a.advisor_code)
    return _message(
        "Thank you for accepting",
        [
            "We are emailing you the DPR, the LAS analysis report and the form now. "
            f"Please submit the form within {settings.advisory_submit_hours:g} hours.",
            "You can also start right away:",
        ],
        link=f"../../form/{token}",
        link_label="Open the advisory form",
    )


def _parse_until(raw: str) -> date | None:
    try:
        until = date.fromisoformat(raw.strip())
    except ValueError:
        return None
    today = datetime.now(IST).date()
    if until < today or until > today + timedelta(days=366):
        return None
    return until


@router.post("/invite/{token}/decline", response_class=HTMLResponse)
async def decline(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> HTMLResponse:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if a is None:
        return _closed()
    posted = await _posted(request)
    reason = (posted.get("reason") or [""])[0].strip()[:300]
    until = _parse_until((posted.get("until") or [""])[0])
    if not await asyncio.to_thread(store.decline, engine, a.token_id, reason, until):
        return _closed()
    logger.info(
        "advisory_declined review=%s advisor=%s until=%s",
        a.review.ref,
        a.advisor_code,
        until,
    )
    lines = ["Thank you for letting us know. We will ask another advisor."]
    if until:
        lines.append(f"We will not send you new requests until {until:%d %b %Y}.")
    return _message("Request declined", lines)


# -- the form --------------------------------------------------------------------------


def _open_for_form(a) -> bool:
    return (
        a is not None
        and a.status == "ACCEPTED"
        and a.submit_by
        and a.submit_by > _now()
    )


async def _render_form(
    engine,
    settings: Settings,
    a,
    token: str,
    values: dict,
    errors: dict,
    status: int = 200,
    fresh: bool = False,
) -> HTMLResponse:
    report = await asyncio.to_thread(
        get_report, engine, a.review.source_reference, version=a.review.version
    )
    findings = advisory_form.findings_of(report)
    if not values:
        values = advisory_form.empty_values(findings)
    return _page(
        "form.html.j2",
        status,
        ref=a.review.ref,
        version=a.review.version,
        service_name=_service_name(settings, a.review.service_code),
        submit_by=when(a.submit_by),
        rows=profile_rows(
            a.review.profile, _service_name(settings, a.review.service_code)
        ),
        dpr_url=f"{token}/dpr",
        report_url=f"{token}/report.pdf",
        findings=findings,
        values=values,
        errors=errors,
        choices=advisory_form.CHOICES,
        fresh=fresh,
    )


def _already_submitted() -> HTMLResponse:
    return _message(
        "Opinion received",
        ["We have your advisory opinion for this review. Thank you."],
    )


@router.get("/form/{token}", response_class=HTMLResponse)
async def form_page(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> HTMLResponse:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if a is not None and a.status == "SUBMITTED":
        return _already_submitted()
    if a is not None and a.status == "INVITED" and a.accept_by > _now():
        return _message(
            "Please accept the review first",
            ["The form opens once you accept the review request."],
            link=f"../invite/{token}",
            link_label="See the request",
        )
    if not _open_for_form(a):
        return _closed()
    return await _render_form(engine, settings, a, token, {}, {}, fresh=True)


@router.post("/form/{token}", response_class=HTMLResponse)
async def submit_form(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> HTMLResponse:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if a is not None and a.status == "SUBMITTED":
        return _already_submitted()
    if not _open_for_form(a):
        return _closed()
    report = await asyncio.to_thread(
        get_report, engine, a.review.source_reference, version=a.review.version
    )
    findings = advisory_form.findings_of(report)
    opinion, errors, values = advisory_form.parse(await _posted(request), findings)
    if opinion is None:
        return await _render_form(
            engine, settings, a, token, values, errors, status=422
        )
    review_id = await asyncio.to_thread(
        store.submit,
        engine,
        a.token_id,
        opinion.accuracy,
        opinion.likelihood_as_is,
        encrypt(settings, opinion),
    )
    if review_id is None:
        return _closed()
    logger.info(
        "advisory_submitted review=%s advisor=%s accuracy=%s",
        a.review.ref,
        a.advisor_code,
        opinion.accuracy,
    )
    return _message(
        "Thank you, your opinion has been submitted",
        [
            "The customer will receive it together with the LAS analysis report.",
            "Please delete the documents we sent you.",
        ],
    )


# -- documents ----------------------------------------------------------------


def _download(data: bytes, name: str, content_type: str) -> Response:
    safe = "".join(c for c in name if c.isalnum() or c in "-_.") or "document"
    return Response(
        content=data,
        media_type=content_type,
        headers={**_NO_STORE, "Content-Disposition": f'attachment; filename="{safe}"'},
    )


@router.get("/form/{token}/report.pdf")
async def report_pdf(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> Response:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if not _open_for_form(a):
        return _closed()
    pdf = await asyncio.to_thread(
        get_report_pdf, engine, a.review.source_reference, version=a.review.version
    )
    if pdf is None:
        return _message(
            "The report PDF is not available",
            ["Please reply to the email you received and we will send it."],
            status=503,
        )
    return _download(pdf, f"LAS-report-{a.review.ref}.pdf", "application/pdf")


@router.get("/form/{token}/dpr")
async def dpr(
    token: str, request: Request, settings: Settings = Depends(get_app_settings)
) -> Response:
    engine, a = await _assignment(request, settings, token)
    if engine is None:
        return _unavailable()
    if not _open_for_form(a):
        return _closed()
    desk = getattr(request.app.state, "advisory_desk", None)
    file = await desk.fetch_dpr(a.review) if desk is not None else None
    if file is None:
        return _message(
            "The DPR is not available right now",
            ["Please try again in a few minutes, or reply to the email you received."],
            status=503,
        )
    logger.info(
        "advisory_dpr_downloaded review=%s advisor=%s", a.review.ref, a.advisor_code
    )
    return _download(
        file.data, file.name or f"DPR-{a.review.ref}.pdf", file.content_type
    )
