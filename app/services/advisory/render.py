"""The advisory opinion as a PDF, for the customer and the BA (no internal
note). Rendered once by the worker after submission, with WeasyPrint in a
spawned subprocess under a hard timeout (report_store's helper): a hang in
WeasyPrint must never stall the worker loop."""

from __future__ import annotations

from pathlib import Path

from jinja2 import Environment, FileSystemLoader, StrictUndefined, select_autoescape

from app.core.logging import get_logger
from app.schemas.advisory import (
    AREA_LABELS,
    CONFIDENCE_LABELS,
    LIKELIHOOD_LABELS,
    PRIORITY_LABELS,
    VERDICT_LABELS,
    AdvisoryOpinionView,
)
from app.services.advisory.mail import rupees, when

logger = get_logger(__name__)

TEMPLATES = Path(__file__).resolve().parents[2] / "templates" / "advisory"
_env = Environment(
    loader=FileSystemLoader(TEMPLATES),
    autoescape=select_autoescape(["html", "j2"]),
    undefined=StrictUndefined,
    trim_blocks=True,
    lstrip_blocks=True,
)


def opinion_html(view: AdvisoryOpinionView, *, service_name: str, customer: str) -> str:
    return _env.get_template("opinion.html.j2").render(
        v=view,
        service_name=service_name,
        customer=customer,
        reviewed_at=when(view.reviewed_at),
        sanctionable=rupees(view.sanctionable_amount_inr)
        if view.sanctionable_amount_inr is not None
        else None,
        likelihood=LIKELIHOOD_LABELS,
        confidence=CONFIDENCE_LABELS,
        verdicts=VERDICT_LABELS,
        areas=AREA_LABELS,
        priorities=PRIORITY_LABELS,
    )


def _render_worker(html: str, conn) -> None:
    """Spawned-subprocess entry point (module level, so spawn can import it)."""
    try:
        from weasyprint import HTML

        conn.send(("ok", HTML(string=html).write_pdf()))
    except Exception as exc:  # noqa: BLE001 - reported to the parent
        conn.send(("error", repr(exc)))
    finally:
        conn.close()


def render_pdf(html: str, timeout_seconds: float = 120.0) -> bytes | None:
    """The PDF bytes, or None if rendering failed or timed out (the opinion
    is then released without a PDF; the JSON view still works)."""
    from app.services.dpr_agentic.report_store import _run_in_subprocess_with_timeout

    status, payload = _run_in_subprocess_with_timeout(
        _render_worker, (html,), timeout_seconds=timeout_seconds
    )
    if status == "ok" and isinstance(payload, bytes) and payload.startswith(b"%PDF-"):
        return payload
    logger.warning("advisory_pdf_render_failed status=%s detail=%s", status, payload)
    return None
