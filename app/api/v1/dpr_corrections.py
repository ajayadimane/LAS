"""The LAS team uploads a corrected DPR (DPR Correction, a follow-up to a
ready DPR Analysis report; app/services/sub_services.py).

Mounted off app.main, outside the dashboard's /api/v1 surface, like the
intake API: there is no admin screen yet. Off (404) unless
DPR_CORRECTION_API_KEY is set; scripts/deliver_dpr_correction.py does the
same without the API. In production the reverse proxy should also restrict
this path.
"""

import asyncio
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status

from app.api.deps import core_db_engine, get_app_settings
from app.core.config import Settings
from app.core.logging import get_logger
from app.services.documents import StoredFile
from app.services.sub_services import (
    OrderNotFoundError,
    OrderNotReadyError,
    deliver_correction,
    send_correction_ready,
)

logger = get_logger(__name__)

router = APIRouter(prefix="/internal/v1/dpr-corrections", tags=["internal-dpr"])

# A corrected DPR comes back as a PDF or a Word file.
CORRECTED_DPR_TYPES = (
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
)


def _check_key(request: Request, sent: str | None, settings: Settings) -> None:
    key = settings.dpr_correction_api_key
    if key is None or not key.get_secret_value():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    if sent and secrets.compare_digest(sent, key.get_secret_value()):
        return
    logger.warning(
        "dpr_correction_key_rejected client_ip=%s",
        request.client.host if request.client else "unknown",
    )
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Forbidden")


@router.put("/{order_id}/deliverable")
async def deliver(
    order_id: int,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    x_correction_key: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    """The corrected DPR (raw body) for an order in progress. The order is
    then done and the customer and BD are emailed."""
    _check_key(request, x_correction_key, settings)
    engine = core_db_engine(request)
    if engine is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Database unavailable."
        )
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip()
    if content_type not in CORRECTED_DPR_TYPES:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "Send the corrected DPR as " + " or ".join(CORRECTED_DPR_TYPES) + ".",
        )
    data = b""
    async for chunk in request.stream():
        data += chunk
        if len(data) > settings.dpr_correction_max_bytes:
            raise HTTPException(
                status.HTTP_413_CONTENT_TOO_LARGE,
                f"File is larger than {settings.dpr_correction_max_bytes} bytes.",
            )
    if not data:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The file is empty.")
    file = StoredFile(name=filename, content_type=content_type, data=data)
    try:
        order = await asyncio.to_thread(deliver_correction, engine, order_id, file)
    except OrderNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Order not found.") from None
    except OrderNotReadyError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
    emailed = await send_correction_ready(request.app.state.mailer, settings, order)
    return {"order_id": order.order_id, "status": order.status, "emails_sent": emailed}
