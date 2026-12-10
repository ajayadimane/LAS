"""BD dashboard routes."""

import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse

from app.api.deps import (
    core_db_engine,
    get_app_settings,
    get_authenticated_context,
    get_bd_service,
    get_enrolment_service,
    get_otp_service,
    require_bd,
)
from app.api.uploads import file_response, read_upload
from app.clients.vendor_client import VendorCallContext
from app.core.config import Settings
from app.core.exceptions import AppError, error_details
from app.schemas.advisory import AdvisoryOpinionView
from app.schemas.bd import (
    BdCustomer,
    BdCustomerList,
    CreateCustomerRequest,
    CreateCustomerResponse,
    CreateLoginResponse,
    OpenWalletResponse,
    UpdateAddressRequest,
    UpdateCustomerResponse,
    UpdateEmailRequest,
)
from app.schemas.enrolment import (
    AuthorizeRequest,
    ConfirmDuesRequest,
    ConfirmDuesResponse,
    CustomerServices,
    DocumentUploadResponse,
    DueItem,
    DuesResponse,
    PaymentRequest,
    PaymentResponse,
)
from app.services.bd import BdService, CustomerIncompleteError, CustomerNotFoundError
from app.services.dpr_agentic.document_queue import (
    name_override_details,
    upload_and_queue_analysis,
)
from app.services.dpr_agentic.report_http import (
    resolve_advisory,
    resolve_annexures,
    resolve_findings,
    resolve_report,
    resolve_report_pdf,
    resolve_summary,
    resolve_versions,
)
from app.services.dpr_agentic.schemas import AnalysisResult, Finding
from app.services.dues import (
    outstanding,
    owed_by_customer,
    requeue_report_sync,
    settle,
)
from app.services.enrolment import (
    DocumentLockedError,
    DocumentNotAllowedError,
    DocumentNotStoredError,
    DprCheckUnavailableError,
    DprNotAcceptedError,
    EnrolmentService,
    PaymentNotAllowedError,
    PaymentOutcomeUnknownError,
    PaymentRequestError,
    UnknownServiceError,
)
from app.services.otp import OtpService

router = APIRouter(prefix="/bd", tags=["bd"])


def get_bd_id(
    broker_id: str | None = Query(
        default=None,
        description="The BD id saved at login. Defaults to the token's user; "
        "if sent, it must be that user.",
    ),
    token_user: str = Depends(require_bd),
) -> str:
    """The signed-in BD's id, which is the brokerId of their customers.

    The vendor does not check that a brokerId belongs to the token, so we do.
    Keycloak lowercases usernames, hence the case-insensitive comparison; the
    id is passed on as the dashboard saved it.
    """
    if broker_id is not None and broker_id.casefold() != token_user.casefold():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only see your own customers.",
        )
    return broker_id or token_user


@router.get("/customers", response_model=BdCustomerList)
async def list_customers(
    request: Request,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    enrolment: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> BdCustomerList:
    """The customers registered under the signed-in BD, each with what they
    still owe for Pay later services (`amount_due`)."""
    listing, fields = await service.customers_and_fields(bd_id, ctx)
    due = await owed_by_customer(enrolment, core_db_engine(request), fields)
    for c in listing.customers:
        c.amount_due = due.get(c.person_id or "", 0)
    return listing


@router.get("/customers/{person_id}", response_model=BdCustomer)
async def get_customer(
    person_id: str,
    request: Request,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    enrolment: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> BdCustomer:
    """One of the signed-in BD's customers.

    404 both when the person does not exist and when they belong to another
    broker, so the response does not reveal which.
    """
    try:
        customer, fields = await service.customer_and_fields(person_id, bd_id, ctx)
    except CustomerNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found."
        ) from None
    due = await owed_by_customer(
        enrolment, core_db_engine(request), {person_id: fields}
    )
    customer.amount_due = due.get(person_id, 0)
    return customer


@router.post(
    "/customers",
    response_model=CreateCustomerResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_customer(
    payload: CreateCustomerRequest,
    response: Response,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    otp: OtpService = Depends(get_otp_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> CreateCustomerResponse:
    """Register a customer under the signed-in BD, open their wallet and
    create their login.

    Needs `mobile_otp_token` and `email_otp_token` from `/otp/verify`
    (purpose `register`, person_id = the mobile) while OTP_REQUIRED is on;
    400 `OTP_VERIFICATION_REQUIRED` otherwise.

    201 once the customer is registered, even if a later step failed: check
    `wallet_opened` and `login_created`, and retry with
    `POST /customers/{person_id}/wallet` or `/login`. A registration failure
    (e.g. 409, already registered) is an error.
    """
    for channel, value, token in (
        ("mobile", payload.mobile_number, payload.mobile_otp_token),
        ("email", str(payload.email_address), payload.email_otp_token),
    ):
        otp.require_proof(
            token,
            channel=channel,
            value=value,
            purpose="register",
            person_id=payload.mobile_number,
            user_id=bd_id,
        )
    # The body carries the customer's temporary password.
    response.headers["Cache-Control"] = "no-store"
    return await service.create_customer(payload, bd_id, ctx)


@router.post("/customers/{person_id}/wallet", response_model=OpenWalletResponse)
async def open_wallet(
    person_id: str,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> OpenWalletResponse:
    """Open (or confirm) the wallet of one of the signed-in BD's customers."""
    try:
        return await service.open_wallet(person_id, bd_id, ctx)
    except CustomerNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found."
        ) from None


@router.post("/customers/{person_id}/login", response_model=CreateLoginResponse)
async def create_login(
    person_id: str,
    response: Response,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> CreateLoginResponse:
    """Create (or confirm) the login of one of the signed-in BD's customers.

    The generated password is in the response, once.
    """
    # The body carries a password: no proxy or browser may keep it.
    response.headers["Cache-Control"] = "no-store"
    try:
        return await service.create_login(person_id, bd_id, ctx)
    except CustomerNotFoundError:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Customer not found."
        ) from None
    except CustomerIncompleteError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from None


# -- editing ----------------------------------------------------------------
# One route per vendor update, so each change succeeds or fails on its own.


@router.put("/customers/{person_id}/email", response_model=UpdateCustomerResponse)
async def update_email(
    person_id: str,
    payload: UpdateEmailRequest,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    otp: OtpService = Depends(get_otp_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> UpdateCustomerResponse:
    """Change a customer's email (person record only, not their login).

    Needs `email_otp_token` for the new email (`/otp/verify`, purpose
    `update`) while OTP_REQUIRED is on.
    """
    otp.require_proof(
        payload.email_otp_token,
        channel="email",
        value=str(payload.email_address),
        purpose="update",
        person_id=person_id,
        user_id=bd_id,
    )
    try:
        return await service.update_email(person_id, payload, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None


@router.put("/customers/{person_id}/address", response_model=UpdateCustomerResponse)
async def update_address(
    person_id: str,
    payload: UpdateAddressRequest,
    bd_id: str = Depends(get_bd_id),
    service: BdService = Depends(get_bd_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> UpdateCustomerResponse:
    """Replace a customer's postal address."""
    try:
        return await service.update_address(person_id, payload, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None


# -- services, payment, documents ---------------------------------------------

_NOT_FOUND = HTTPException(status.HTTP_404_NOT_FOUND, "Customer not found.")


def _unknown_service(code: str) -> HTTPException:
    return HTTPException(
        status.HTTP_404_NOT_FOUND,
        f"'{code}' is not a service that can be paid for or documented here.",
    )


@router.get("/customers/{person_id}/services", response_model=CustomerServices)
async def get_customer_services(
    person_id: str,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> CustomerServices:
    """The customer's opted services, payment and document state."""
    try:
        return await service.customer_services(person_id, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None


@router.post(
    "/customers/{person_id}/payment",
    response_model=PaymentResponse,
    responses={502: {"description": "PAYMENT_OUTCOME_UNKNOWN: do not retry."}},
)
async def pay(
    person_id: str,
    payload: PaymentRequest,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> PaymentResponse | JSONResponse:
    """Opt the customer into services and record or make the payment.

    `pay_now`: call once the BD has confirmed the QR payment was received.
    `pay_later`: needs both consents; moves the amount from the pool to the
    main account. 409 if the customer has already paid or a payment is in
    progress. A 502 with code PAYMENT_OUTCOME_UNKNOWN means the transfer may
    have happened: never retry it, contact support with the reference.
    """
    try:
        return await service.pay(person_id, payload, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError as exc:
        raise _unknown_service(str(exc)) from None
    except PaymentRequestError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from None
    except PaymentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
    except PaymentOutcomeUnknownError as exc:
        return outcome_unknown_response(exc)


def outcome_unknown_response(exc: PaymentOutcomeUnknownError) -> JSONResponse:
    """502 PAYMENT_OUTCOME_UNKNOWN: the transfer may have happened."""
    return JSONResponse(
        status_code=status.HTTP_502_BAD_GATEWAY,
        content={
            "error": {
                **error_details(exc.cause),
                "status": status.HTTP_502_BAD_GATEWAY,
                "code": "PAYMENT_OUTCOME_UNKNOWN",
                "message": "We could not confirm whether the payment went "
                "through. Do not try again: contact support and quote the "
                "reference below.",
            }
        },
    )


@router.post(
    "/customers/{person_id}/services/{code}/authorize",
    response_model=PaymentResponse,
    responses={502: {"description": "PAYMENT_OUTCOME_UNKNOWN: do not retry."}},
)
async def authorize_request(
    person_id: str,
    code: str,
    payload: AuthorizeRequest,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> PaymentResponse | JSONResponse:
    """Authorize a service the customer requested themselves.

    Pay later: `bd_consent` (standing guarantor) is required, and the pool
    transfer runs now. Pay now: confirms the customer's QR payment arrived.
    """
    try:
        return await service.authorize(person_id, code, payload.bd_consent, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError:
        raise _unknown_service(code) from None
    except PaymentRequestError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from None
    except PaymentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
    except PaymentOutcomeUnknownError as exc:
        return outcome_unknown_response(exc)


@router.post(
    "/customers/{person_id}/services/{code}/decline",
    response_model=CustomerServices,
)
async def decline_request(
    person_id: str,
    code: str,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> CustomerServices:
    """Decline a service the customer requested. Nothing is charged."""
    try:
        return await service.decline(person_id, code, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError:
        raise _unknown_service(code) from None
    except PaymentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None


@router.put(
    "/customers/{person_id}/services/{code}/document",
    response_model=DocumentUploadResponse,
)
async def upload_document(
    person_id: str,
    code: str,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    settings: Settings = Depends(get_app_settings),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> DocumentUploadResponse:
    """Upload the document for one opted, paid service. Body is the raw file;
    it is stored base64-encoded in the service's custom field."""
    file = await read_upload(request, filename, settings)
    try:
        return await service.upload_document(person_id, code, file, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError:
        raise _unknown_service(code) from None
    except DocumentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None


@router.put(
    "/customers/{person_id}/services/{code}/document-with-analysis",
    status_code=status.HTTP_202_ACCEPTED,
)
async def upload_document_with_analysis(
    person_id: str,
    code: str,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    accept_name_mismatch: bool = Query(
        False,
        description=(
            "Yes to 'this DPR does not name the customer: analyse it anyway?'. "
            "Honoured only once the service is paid (Pay now, or Pay later "
            "settled); otherwise 409 DPR_NAME_MISMATCH again."
        ),
    ),
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    settings: Settings = Depends(get_app_settings),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """Store the document for one of this BD's customers and queue its DPR
    analysis -- same gate and staging as the customer's own
    `document-with-analysis`, just on the customer's behalf. Never runs
    analysis inline; scripts/dpr_worker.py picks it up later. Poll
    `GET /customers/{person_id}/services/{code}/report` for status."""
    try:
        return await upload_and_queue_analysis(
            request,
            filename,
            person_id,
            code,
            bd_id,
            service,
            settings,
            ctx,
            accept_name_mismatch=accept_name_mismatch,
        )
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError:
        raise _unknown_service(code) from None
    except DprNotAcceptedError as exc:
        raise AppError(
            status.HTTP_409_CONFLICT,
            f"DPR_{exc.reason}",
            str(exc),
            name_override_details(exc),
        ) from None
    except DprCheckUnavailableError as exc:
        raise AppError(
            status.HTTP_503_SERVICE_UNAVAILABLE, "DPR_CHECK_UNAVAILABLE", exc.message
        ) from None
    except DocumentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None


@router.get("/customers/{person_id}/services/{code}/document")
async def download_document(
    person_id: str,
    code: str,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> Response:
    try:
        return file_response(await service.document(person_id, code, bd_id, ctx))
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    except UnknownServiceError:
        raise _unknown_service(code) from None
    except DocumentNotStoredError:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "No document uploaded for this service."
        ) from None
    except DocumentLockedError:
        # DPR Correction bought with Pay later: the corrected DPR opens once
        # the customer has paid (the BD confirms it, as for reports).
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            {
                "detail": "Available once the customer has paid for it.",
                "reasons": ["CUSTOMER_PAYMENT_DUE"],
            },
        ) from None


def _dpr_engine(request: Request, settings: Settings):
    if not settings.dpr_agentic_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    engine = request.app.state.dpr_engine
    if engine is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "DPR report storage is not configured"
        )
    return engine


@router.get(
    "/customers/{person_id}/services/{code}/report", response_model=AnalysisResult
)
async def get_report(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    format: Literal["json", "pdf"] = Query(default="json"),
    version: int | None = Query(default=None, ge=1),
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> AnalysisResult | Response:
    """The DPR analysis report for one of this BD's customers, once it may
    be released -- the latest version by default, or a specific `version`.
    Always re-checks payment against the vendor at call time.
    `?format=pdf` serves the pre-rendered six-page CAM report stored
    alongside that version; it is never rendered on this request."""
    engine = _dpr_engine(request, settings)
    if format == "pdf":
        return await resolve_report_pdf(
            engine=engine,
            person_id=person_id,
            code=code,
            broker_id=bd_id,
            service=service,
            ctx=ctx,
            version=version,
            not_found=_NOT_FOUND,
            unknown_service=_unknown_service,
        )
    return await resolve_report(
        engine=engine,
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        response=response,
        version=version,
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )


@router.get(
    "/customers/{person_id}/services/{code}/advisory",
    response_model=AdvisoryOpinionView,
)
async def get_advisory(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    format: Literal["json", "pdf"] = Query(default="json"),
    version: int | None = Query(default=None, ge=1),
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> AdvisoryOpinionView | Response:
    """The expert banker's review of this customer's DPR report (advisory
    review), released with the report. 404 = this report has none."""
    result = await resolve_advisory(
        engine=_dpr_engine(request, settings),
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        settings=settings,
        version=version,
        as_pdf=format == "pdf",
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get(
    "/customers/{person_id}/services/{code}/report/findings",
    response_model=list[Finding],
)
async def get_report_findings(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    version: int | None = Query(default=None, ge=1),
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> list[Finding]:
    """Just the findings from the same gated report as `.../report`."""
    engine = _dpr_engine(request, settings)
    return await resolve_findings(
        engine=engine,
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        response=response,
        version=version,
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )


@router.get("/customers/{person_id}/services/{code}/report/annexures")
async def get_report_annexures(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    version: int | None = Query(default=None, ge=1),
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> dict:
    """Annexure B: project cost, means of finance, financial ratios and
    per-scenario break-even calculations, each with its full trace, for the
    same gated report as `.../report`."""
    engine = _dpr_engine(request, settings)
    return await resolve_annexures(
        engine=engine,
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        response=response,
        version=version,
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )


@router.get("/customers/{person_id}/services/{code}/report/summary")
async def get_report_summary(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    version: int | None = Query(default=None, ge=1),
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> dict:
    """Dashboard status card (Section 17): readiness status, Must/Should/
    Good finding counts, a short financial overview and an outstanding-
    items count -- for the same gated report as `.../report`."""
    engine = _dpr_engine(request, settings)
    return await resolve_summary(
        engine=engine,
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        response=response,
        version=version,
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )


@router.get(
    "/customers/{person_id}/services/{code}/report/versions",
    response_model=list[int],
)
async def get_report_versions(
    person_id: str,
    code: str,
    request: Request,
    response: Response,
    bd_id: str = Depends(get_bd_id),
    settings: Settings = Depends(get_app_settings),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> list[int]:
    """Every version number ever stored for this service, oldest first."""
    engine = _dpr_engine(request, settings)
    return await resolve_versions(
        engine=engine,
        person_id=person_id,
        code=code,
        broker_id=bd_id,
        service=service,
        ctx=ctx,
        response=response,
        not_found=_NOT_FOUND,
        unknown_service=_unknown_service,
    )


# -- Pay later: the customer pays afterwards; the BD confirms receipt -------------


@router.get("/customers/{person_id}/dues", response_model=DuesResponse)
async def customer_dues(
    person_id: str,
    request: Request,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> DuesResponse:
    """What this customer still owes for Pay later services. Their reports
    stay locked (CUSTOMER_PAYMENT_DUE) for the customer and the BD until
    the BD confirms the customer paid."""
    try:
        items = await outstanding(
            service, core_db_engine(request), person_id, bd_id, ctx
        )
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    return DuesResponse(
        person_id=person_id,
        dues=[DueItem(code=i.code, name=i.name, amount=i.amount) for i in items],
        total=sum(i.amount for i in items),
    )


@router.post("/customers/{person_id}/dues/confirm", response_model=ConfirmDuesResponse)
async def confirm_customer_paid(
    person_id: str,
    payload: ConfirmDuesRequest,
    request: Request,
    bd_id: str = Depends(get_bd_id),
    service: EnrolmentService = Depends(get_enrolment_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> ConfirmDuesResponse:
    """The BD confirms the customer has paid (no money moves here; the QR is
    a placeholder until a real payment confirmation exists). Unlocks their
    reports; the held-back report PDF is written to the wallet shortly."""
    engine = core_db_engine(request)
    if engine is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Database unavailable."
        )
    try:
        items = await outstanding(service, engine, person_id, bd_id, ctx)
    except CustomerNotFoundError:
        raise _NOT_FOUND from None
    due = [i.code for i in items]
    if payload.services is not None:
        unknown = [c for c in payload.services if c not in due]
        if unknown:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Nothing is owed for: " + ", ".join(unknown) + ".",
            )
        due = list(payload.services)
    settled = await asyncio.to_thread(settle, engine, person_id, due, bd_id)
    if settled:
        await asyncio.to_thread(requeue_report_sync, engine, person_id, settled)
    return ConfirmDuesResponse(person_id=person_id, settled=settled)
