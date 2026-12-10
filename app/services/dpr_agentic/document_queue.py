"""Shared "store the document and queue its analysis" logic.

Used by both the customer's self-service upload
(PUT /customer/services/{code}/document-with-analysis) and the BD's upload on
a customer's behalf (PUT /bd/customers/{id}/services/{code}/document-with-
analysis) -- same gate, same staging, same rate limit. Never runs analysis
inline; scripts/dpr_worker.py picks it up later.

Raises UnknownServiceError / CustomerNotFoundError / DocumentNotAllowedError
(its subclass DprNotAcceptedError when the DPR itself is refused: unreadable,
not a DPR, or not the customer's -- see ownership.py) / DprCheckUnavailableError
from app.services.enrolment, exactly like the plain (non-analysis) upload
endpoints -- the caller catches them the same way it already does for every
other route in app/api/v1/customer.py and app/api/v1/bd.py.
"""

import hashlib
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Request, status

from app.api.uploads import read_upload
from app.clients.vendor_client import VendorCallContext
from app.core.config import Settings
from app.services.documents import StoredFile
from app.services.enrolment import DocumentNotAllowedError, EnrolmentService


def _project_context(svc, values: dict[str, str]) -> dict[str, str]:
    """The service's details as {key: value} (e.g. bank_name), skipping
    unset ones ("NA" or empty, as everywhere else)."""
    out = {}
    for detail in getattr(svc, "details", None) or []:
        value = (values.get(detail.field_id) or "").strip()
        if value and value.casefold() != "na":
            out[detail.key] = value
    return out


def _analysed_before(engine, refs: list[str], sha: str) -> bool:
    """This exact file was analysed (or is being analysed) under the service
    or its parent. A FAILED run does not count: uploading the same file again
    is the retry, and queue_analysis requeues that run (requeue_failed)."""
    from sqlalchemy import text

    with engine.connect() as conn:
        return (
            conn.execute(
                text(
                    "SELECT 1 FROM dpr_analysis_runs WHERE source_reference = "
                    "ANY(:refs) AND document_sha256 = :sha "
                    "AND status <> 'FAILED'"
                ),
                {"refs": refs, "sha": sha},
            ).first()
            is not None
        )


def queue_analysis(
    engine,
    settings: Settings,
    *,
    person_id: str,
    code: str,
    file: StoredFile,
    project_context: dict[str, str],
    wallet_status: str,
    wallet_error: str | None = None,
    wallet_reference: str | None = None,
    name_override_by: str | None = None,
) -> tuple[str, str | None]:
    """Queue the DPR analysis of a document already in hand; returns
    (analysis_status, run_id). Shared by the upload endpoints above and the
    email intake (app/services/intake/processor.py). NOT_QUEUED without the
    DPR database or staging key; RATE_LIMITED past the per-customer daily cap;
    ALREADY_ANALYSED when this exact document was already analysed (its run
    is COMPLETED; re-uploading a FAILED one queues it again).
    `name_override_by` ('customer' / 'bd:<id>'): the DPR does not name the
    customer and they confirmed it anyway; recorded on the run (None clears).
    Never runs analysis inline: scripts/dpr_worker.py picks it up."""
    key = settings.dpr_staging_encryption_key
    if engine is None or key is None:
        return "NOT_QUEUED", None
    from app.services.dpr_agentic.branch_status import (
        init_branches,
        mark_wallet_retry,
        mark_wallet_stored,
    )
    from app.services.dpr_agentic.jobs import (
        get_run,
        requeue_failed,
        set_name_override,
        submit_capped,
    )
    from app.services.dpr_agentic.upload_staging import stage_upload

    # Per-customer cap, across all their services -- never blocks the
    # Wallet write, only whether analysis gets queued. Counted and inserted
    # atomically (jobs.submit_capped).
    source_ref = f"wallet-person-custom-field:{person_id}:{code}"
    submitted = submit_capped(
        engine,
        cap_prefix=f"wallet-person-custom-field:{person_id}:%",
        since=datetime.now(timezone.utc) - timedelta(hours=24),
        limit=settings.dpr_agentic_daily_submission_limit,
        service_request_id=f"{person_id}:{code}",
        document_sha256=hashlib.sha256(file.data).hexdigest(),
        source_reference=source_ref,
    )
    if submitted is None:
        return "RATE_LIMITED", None
    run_id, created = submitted
    if not created:
        # The same document again: its run already exists (idempotency key).
        existing = get_run(engine, run_id) or {}
        state = existing.get("status")
        if state == "COMPLETED":
            # Already analysed: nothing to stage, the report is there.
            return "ALREADY_ANALYSED", run_id
        if state == "RUNNING":
            # In progress, and it still has its staged bytes.
            return "QUEUED", run_id
        if state == "FAILED" and not requeue_failed(engine, run_id):
            return "QUEUED", run_id  # requeued concurrently by another upload
        # FAILED (now requeued) or QUEUED: (re)stage below. A QUEUED run
        # with no staged bytes (stage_upload failed last time) is never
        # listed for a worker until they are there.
    set_name_override(engine, run_id, name_override_by)
    init_branches(engine, run_id)
    stage_upload(
        engine,
        run_id,
        file,
        key.get_secret_value().encode(),
        project_context=project_context,
    )
    if wallet_status == "STORED":
        mark_wallet_stored(engine, run_id, wallet_reference or source_ref)
    else:
        mark_wallet_retry(
            engine,
            run_id,
            wallet_error or "UNKNOWN",
            datetime.now(timezone.utc) + timedelta(minutes=5),
        )
    return "QUEUED", run_id


def gemini_for_upload_check(http_client, settings: Settings):
    """The Gemini client the upload check OCRs scanned pages with: the
    worker's model, so the worker reuses the cached page text."""
    from app.services.dpr_agentic.gemini import GeminiAgentClient

    return GeminiAgentClient(
        http_client,
        settings.dpr_agentic_gemini_api_key.get_secret_value(),
        settings.dpr_agentic_gemini_model,
    )


NAME_OVERRIDE_CONFIRM = "CONFIRM"
NAME_OVERRIDE_PAY_NOW_REQUIRED = "PAY_NOW_REQUIRED"


def name_override_state(
    engine, person_id: str, view, settings: Settings
) -> tuple[str, int | None, str]:
    """May the uploader analyse a DPR that does not name the customer?
    (user, 2026-12-10). Only a customer who has paid: Pay now, or Pay later
    with the dues settled -> CONFIRM (ask yes/no). Pay later still owed (no
    dues row counts as owed, fail closed; joining_now is stored as Pay later)
    -> PAY_NOW_REQUIRED, with the amount owed for this service when known:
    settling it by QR (the BA confirms receipt) makes it CONFIRM. The last
    item is the service's key in /dues (`code`, or `code#round`), which the
    BA's "customer has paid" confirms."""
    from app.services.dues import dues_for, is_owed, view_due_code

    key = view_due_code(view)
    pay_later = (view.payment_mode or "").casefold() == (
        settings.payment_mode_pay_later.casefold()
    )
    if engine is None:
        # No dues record to read: a Pay later service cannot be shown paid.
        owed = pay_later or bool(view.round)
        state = NAME_OVERRIDE_PAY_NOW_REQUIRED if owed else NAME_OVERRIDE_CONFIRM
        return state, None, key
    if not is_owed(engine, person_id, view, settings):
        return NAME_OVERRIDE_CONFIRM, None, key
    amount = next(
        (d.amount for d in dues_for(engine, person_id) if d.service_code == key),
        None,
    )
    return NAME_OVERRIDE_PAY_NOW_REQUIRED, amount, key


def name_override_details(exc) -> dict | None:
    """`error.details` for a refused dashboard DPR upload: whether the
    uploader may go ahead (CONFIRM) or must pay now first (PAY_NOW_REQUIRED,
    with the amount owed). None for any other refusal."""
    if getattr(exc, "override", None) is None:
        return None
    return {
        "override": exc.override,
        "amount_due": exc.amount_due,
        "due_service": getattr(exc, "due_service", None),
    }


def _name_mismatch_message(state: str, name: str, amount: int | None) -> str:
    who = name or "the customer"
    if state == NAME_OVERRIDE_CONFIRM:
        return (
            f"This DPR does not mention {who}, the customer's registered name. "
            "Do you still want to go ahead with the analysis of this DPR?"
        )
    price = f"₹{amount:,} " if amount else ""
    return (
        f"This DPR does not mention {who}, the customer's registered name. "
        "Analysing another person's DPR is available only with Pay now. "
        f"Pay {price}now and start the analysis of this DPR?"
    )


async def check_dpr_upload(
    request: Request,
    file: StoredFile,
    person_id: str,
    person,
    settings: Settings,
    *,
    allow_name_mismatch: bool = False,
):
    """ownership.validate_dpr_upload for a dashboard upload."""
    from app.services.dpr_agentic.ownership import validate_dpr_upload

    return await validate_dpr_upload(
        file.data,
        file.name,
        person_id=person_id,
        first_name=person.first_name,
        last_name=person.last_name,
        settings=settings,
        gemini=gemini_for_upload_check(request.app.state.gemini_http_client, settings),
        engine=request.app.state.dpr_engine,
        allow_name_mismatch=allow_name_mismatch,
    )


async def upload_and_queue_analysis(
    request: Request,
    filename: str,
    person_id: str,
    code: str,
    broker_id: str | None,
    service: EnrolmentService,
    settings: Settings,
    ctx: VendorCallContext,
    *,
    accept_name_mismatch: bool = False,
) -> dict:
    """`accept_name_mismatch`: the uploader answered "yes, analyse it anyway"
    to a DPR that does not name the customer. Honoured only when
    name_override_state() says CONFIRM; otherwise the mismatch is refused
    again (DprNotAcceptedError with `override` / `amount_due` set)."""
    if not settings.dpr_agentic_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if not settings.dpr_agentic_gemini_api_key:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "DPR model is not configured"
        )

    # Validate eligibility before spending any effort on an unauthorized or
    # unpaid service. Existing API is the authority.
    svc = service._service(code)  # noqa: SLF001 - UnknownServiceError
    person, values = await service._person_and_values(  # noqa: SLF001
        person_id, broker_id, ctx
    )
    view = service._view(values, svc)  # noqa: SLF001
    if not view.can_upload:
        raise DocumentNotAllowedError("Document upload is not currently authorized")

    file = await read_upload(request, filename, settings)
    source_ref = f"wallet-person-custom-field:{person_id}:{code}"
    engine = request.app.state.dpr_engine
    # DPR Reanalysis: the parent's bank and project (not asked again), and a
    # revised DPR -- the very file analysed before would only repeat a report.
    context_svc = service._service(svc.parent) if svc.parent else svc  # noqa: SLF001
    if svc.parent and engine is not None:
        sha = hashlib.sha256(file.data).hexdigest()
        refs = [source_ref, f"wallet-person-custom-field:{person_id}:{svc.parent}"]
        if _analysed_before(engine, refs, sha):
            raise DocumentNotAllowedError(
                "This exact DPR was analysed already. Upload the revised DPR."
            )

    # Is this DPR readable, a DPR, and the customer's own? Checked before the
    # Wallet write and the queue, so a refused file is neither stored nor
    # counted against the daily cap (DprNotAcceptedError -> 409 with reason;
    # DprCheckUnavailableError -> 503). Only for a service whose document is
    # a DPR analysed into a report (DPR Analysis, DPR Reanalysis): the BD
    # dashboard sends every service's upload here, Doc Verification's
    # quotation included.
    name_override_by = None
    if svc.reports:
        from app.services.dpr_agentic.ownership import registered_name
        from app.services.enrolment import DprNotAcceptedError

        # A DPR that does not name the customer may still be analysed, with
        # their consent, once they have paid (user, 2026-12-10).
        override, amount_due, due_service = name_override_state(
            engine, person_id, view, settings
        )
        try:
            match = await check_dpr_upload(
                request,
                file,
                person_id,
                person,
                settings,
                allow_name_mismatch=(
                    accept_name_mismatch and override == NAME_OVERRIDE_CONFIRM
                ),
            )
        except DprNotAcceptedError as exc:
            if exc.reason == "NAME_MISMATCH":
                name = registered_name(person.first_name, person.last_name)
                refused = DprNotAcceptedError(
                    exc.reason, _name_mismatch_message(override, name, amount_due)
                )
                refused.override = override
                refused.amount_due = amount_due
                refused.due_service = due_service
                raise refused from None
            raise
        if match is not None and not match.found:
            name_override_by = f"bd:{broker_id}" if broker_id else "customer"

    # A Wallet failure must never block analysis of the bytes we already
    # have in hand.
    try:
        await service.upload_document(person_id, code, file, broker_id, ctx)
        wallet_status, wallet_error, wallet_reference = "STORED", None, source_ref
    except Exception as exc:  # noqa: BLE001 - recorded, never blocks analysis
        wallet_status = "FAILED"
        wallet_error = type(exc).__name__
        wallet_reference = None

    analysis_status, run_id = queue_analysis(
        engine,
        settings,
        person_id=person_id,
        code=code,
        file=file,
        project_context=_project_context(context_svc, values),
        wallet_status=wallet_status,
        wallet_error=wallet_error,
        wallet_reference=wallet_reference,
        name_override_by=name_override_by,
    )

    return {
        "wallet_storage_status": wallet_status,
        "wallet_error": wallet_error,
        "analysis_status": analysis_status,
        "report_status": "NOT_PUBLISHED",
        "run_id": run_id,
    }
