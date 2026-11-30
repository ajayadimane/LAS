"""DPR Reanalysis and DPR Correction, follow-ups to a ready report
(app/services/sub_services.py). The BD's routes are under
/bd/customers/{person_id}/sub-services, the customer's under
/customer/sub-services."""

from collections.abc import Awaitable
from typing import TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse

from app.api.deps import (
    get_app_settings,
    get_authenticated_context,
    get_sub_service_service,
    require_customer,
)
from app.api.uploads import file_response, read_upload
from app.api.v1.bd import get_bd_id, outcome_unknown_response
from app.clients.vendor_client import VendorCallContext
from app.core.config import Settings
from app.schemas.enrolment import AuthorizeRequest
from app.schemas.sub_services import (
    SubServiceOrder,
    SubServiceOrderRequest,
    SubServiceOrderResponse,
    SubServices,
    SubServiceUploadResponse,
)
from app.services.bd import CustomerNotFoundError
from app.services.enrolment import (
    PaymentNotAllowedError,
    PaymentOutcomeUnknownError,
    PaymentRequestError,
    UnknownServiceError,
)
from app.services.sub_services import (
    AnalysisRateLimitedError,
    AnalysisUnavailableError,
    OrderNotFoundError,
    OrderNotReadyError,
    SubServiceDueError,
    SubServiceService,
)

bd_router = APIRouter(prefix="/bd", tags=["bd"])
customer_router = APIRouter(prefix="/customer", tags=["customer"])

T = TypeVar("T")

_OUTCOME_UNKNOWN = {502: {"description": "PAYMENT_OUTCOME_UNKNOWN: do not retry."}}


async def _call(work: Awaitable[T], customer_missing: str) -> T | JSONResponse:
    """The service's errors as HTTP answers, the same for both dashboards."""
    try:
        return await work
    except CustomerNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, customer_missing) from None
    except OrderNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found.") from None
    except UnknownServiceError as exc:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"'{exc}' is not a sub-service offered here."
        ) from None
    except PaymentRequestError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from None
    except (PaymentNotAllowedError, OrderNotReadyError) as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
    except AnalysisRateLimitedError as exc:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, str(exc)) from None
    except AnalysisUnavailableError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from None
    except SubServiceDueError:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            {
                "detail": "Available once the customer has paid for it.",
                "reasons": ["CUSTOMER_PAYMENT_DUE"],
            },
        ) from None
    except PaymentOutcomeUnknownError as exc:
        return outcome_unknown_response(exc)


_BD_MISSING = "Customer not found."
_ME_MISSING = "Your customer record was not found."


# -- the BD, for one of their customers ----------------------------------------


@bd_router.get("/customers/{person_id}/sub-services", response_model=SubServices)
async def bd_sub_services(
    person_id: str,
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """What can be ordered (once the DPR Analysis report is ready) and every
    order so far."""
    return await _call(service.overview(person_id, bd_id, ctx), _BD_MISSING)


@bd_router.post(
    "/customers/{person_id}/sub-services/orders",
    response_model=SubServiceOrderResponse,
    responses=_OUTCOME_UNKNOWN,
)
async def bd_order(
    person_id: str,
    payload: SubServiceOrderRequest,
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """Order and pay. `pay_now`: once the QR payment has arrived. `pay_later`:
    both consents; the pool transfer runs now. 502 PAYMENT_OUTCOME_UNKNOWN:
    never retry."""
    return await _call(service.order(person_id, payload, bd_id, ctx), _BD_MISSING)


@bd_router.post(
    "/customers/{person_id}/sub-services/orders/{order_id}/authorize",
    response_model=SubServiceOrderResponse,
    responses=_OUTCOME_UNKNOWN,
)
async def bd_authorize(
    person_id: str,
    order_id: int,
    payload: AuthorizeRequest,
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """Authorize the customer's own order (Pay later: stand guarantor)."""
    return await _call(
        service.authorize(person_id, order_id, payload.bd_consent, bd_id, ctx),
        _BD_MISSING,
    )


@bd_router.post(
    "/customers/{person_id}/sub-services/orders/{order_id}/decline",
    response_model=SubServiceOrder,
)
async def bd_decline(
    person_id: str,
    order_id: int,
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    return await _call(service.decline(person_id, order_id, bd_id, ctx), _BD_MISSING)


@bd_router.put(
    "/customers/{person_id}/sub-services/orders/{order_id}/document",
    response_model=SubServiceUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def bd_upload_revised(
    person_id: str,
    order_id: int,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    settings: Settings = Depends(get_app_settings),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """DPR Reanalysis: the revised DPR (raw body). Its analysis becomes the
    next version of the DPR Analysis report."""
    file = await read_upload(request, filename, settings)
    return await _call(
        service.upload_revised(person_id, order_id, file, bd_id, ctx), _BD_MISSING
    )


@bd_router.get("/customers/{person_id}/sub-services/orders/{order_id}/document")
async def bd_corrected_dpr(
    person_id: str,
    order_id: int,
    bd_id: str = Depends(get_bd_id),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> Response:
    """DPR Correction: the corrected DPR, once delivered (and paid)."""
    return await _download(
        service.corrected_dpr(person_id, order_id, bd_id, ctx), _BD_MISSING
    )


# -- the customer, for themselves -------------------------------------------------


@customer_router.get("/sub-services", response_model=SubServices)
async def my_sub_services(
    me: str = Depends(require_customer),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    return await _call(service.overview(me, None, ctx), _ME_MISSING)


@customer_router.post(
    "/sub-services/orders",
    response_model=SubServiceOrderResponse,
    responses=_OUTCOME_UNKNOWN,
)
async def my_order(
    payload: SubServiceOrderRequest,
    me: str = Depends(require_customer),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    """Ask for it. It waits for your BD to authorize (Pay later: they stand
    guarantor; Pay now: they confirm your payment arrived)."""
    return await _call(service.request(me, payload, ctx), _ME_MISSING)


@customer_router.put(
    "/sub-services/orders/{order_id}/document",
    response_model=SubServiceUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def my_upload_revised(
    order_id: int,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    me: str = Depends(require_customer),
    service: SubServiceService = Depends(get_sub_service_service),
    settings: Settings = Depends(get_app_settings),
    ctx: VendorCallContext = Depends(get_authenticated_context),
):
    file = await read_upload(request, filename, settings)
    return await _call(
        service.upload_revised(me, order_id, file, None, ctx), _ME_MISSING
    )


@customer_router.get("/sub-services/orders/{order_id}/document")
async def my_corrected_dpr(
    order_id: int,
    me: str = Depends(require_customer),
    service: SubServiceService = Depends(get_sub_service_service),
    ctx: VendorCallContext = Depends(get_authenticated_context),
) -> Response:
    return await _download(service.corrected_dpr(me, order_id, None, ctx), _ME_MISSING)


async def _download(work, customer_missing: str) -> Response:
    file = await _call(work, customer_missing)
    return file_response(file)
