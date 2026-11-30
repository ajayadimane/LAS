"""The LAS team uploads a corrected DPR (DPR Correction, a follow-up to a
ready DPR Analysis report; app/services/corrections.py).

Mounted off app.main, outside the dashboard's /api/v1 surface, like the
intake API: there is no admin screen yet. Off (404) unless
DPR_CORRECTION_API_KEY is set; scripts/deliver_dpr_correction.py does the
same without the API. In production the reverse proxy should also restrict
this path. Writes to iWallet as the intake vendor account.
"""

import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status

from app.api.deps import core_db_engine, get_app_settings
from app.api.uploads import read_upload
from app.core.config import Settings
from app.core.logging import get_logger
from app.services.bd import CustomerNotFoundError
from app.services.corrections import CorrectionDesk
from app.services.enrolment import DocumentNotAllowedError
from app.services.intake.vendor_session import IntakeNotConfiguredError

logger = get_logger(__name__)

router = APIRouter(prefix="/internal/v1/dpr-corrections", tags=["internal-dpr"])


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


@router.put("/{person_id}/deliverable")
async def deliver(
    person_id: str,
    request: Request,
    filename: str = Query(min_length=1, max_length=255),
    x_correction_key: str | None = Header(default=None),
    settings: Settings = Depends(get_app_settings),
) -> dict:
    """The corrected DPR (raw body, the usual document types and size) for a
    customer whose DPR Correction is paid. It goes into their DPR_Correction_Doc
    field, the round is "Delivered", and the customer and BD are emailed."""
    _check_key(request, x_correction_key, settings)
    file = await read_upload(request, filename, settings)
    desk = CorrectionDesk(
        request.app.state.vendor_client,
        settings,
        request.app.state.mailer,
        dues_engine=core_db_engine(request),
    )
    try:
        view, emailed = await desk.deliver(person_id, file)
    except CustomerNotFoundError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Customer not found.") from None
    except DocumentNotAllowedError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from None
    except IntakeNotConfiguredError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from None
    return {
        "person_id": person_id,
        "status": view.status,
        "round": view.round,
        "emails_sent": emailed,
    }
