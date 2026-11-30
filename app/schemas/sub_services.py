"""Follow-ups to a ready report: DPR Reanalysis and DPR Correction
(app/services/sub_services.py)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.common import VendorAck
from app.schemas.enrolment import PaymentMode

SubServiceKind = Literal["reanalysis", "correction"]
OrderStatus = Literal[
    "AWAITING_BD",
    "PROCESSING",
    "PAID",
    "ANALYSING",
    "IN_PROGRESS",
    "COMPLETED",
    "DECLINED",
]


class SubServiceOrder(BaseModel):
    order_id: int
    code: str
    name: str
    kind: SubServiceKind
    status: OrderStatus
    mode: PaymentMode
    amount: int = Field(description="Whole rupees, as charged.")
    transaction_id: str | None = Field(
        default=None, description="The pool transfer, for Pay later."
    )
    requested_by: Literal["BD", "CUSTOMER"]
    created_at: datetime
    completed_at: datetime | None = None
    file_name: str | None = Field(
        default=None,
        description="Reanalysis: the revised DPR. Correction: the corrected DPR.",
    )
    payment_due: bool = Field(
        default=False,
        description="Pay later and the customer has not paid yet: its result "
        "(the new report version or the corrected DPR) stays locked until the "
        "BD confirms receipt.",
    )
    can_upload: bool = Field(
        default=False, description="Reanalysis: the revised DPR can be uploaded now."
    )
    can_download: bool = Field(
        default=False, description="Correction: the corrected DPR can be downloaded."
    )
    analysis_failed: bool = Field(
        default=False,
        description="Reanalysis: the last upload could not be analysed; upload again.",
    )


class SubServiceOffer(BaseModel):
    code: str
    name: str
    fee: int
    description: str
    kind: SubServiceKind
    parent: str
    open_order: SubServiceOrder | None = None


class SubServices(BaseModel):
    person_id: str
    available: bool = Field(
        description="The parent report is ready, so these can be ordered."
    )
    reason: str | None = Field(
        default=None, description="Why they cannot be ordered yet."
    )
    offers: list[SubServiceOffer]
    orders: list[SubServiceOrder] = Field(
        default_factory=list, description="Every order, newest first."
    )


class SubServiceOrderRequest(BaseModel):
    code: str
    mode: PaymentMode
    bd_consent: bool = False
    customer_consent: bool = False


class SubServiceOrderResponse(BaseModel):
    order: SubServiceOrder
    transfer: VendorAck | None = None
    status_recorded: bool = Field(
        default=True,
        description="False: the money moved but recording it failed; support "
        "must finish it by hand (never pay again).",
    )


class SubServiceUploadResponse(BaseModel):
    order: SubServiceOrder
    analysis_status: Literal["QUEUED"]
