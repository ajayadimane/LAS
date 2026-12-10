"""Our contract for the service catalogue, opting in, payment and documents.

Not the vendor's shapes. On the vendor all of this is person custom fields;
see app/services/enrolment.py.
"""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.schemas.common import VendorAck
from app.schemas.document import FileInfo

# pay_now: everything by QR now. pay_later: everything from the pool, the
# customer repays. joining_now (first payment only): the joining fee by QR
# now, the services from the pool.
PaymentMode = Literal["pay_now", "pay_later", "joining_now"]

# Per chosen service code, its details by key:
# {"DPR_ANALYSIS": {"bank_name": "SBI", "project_name": "Dairy unit"}}
ServiceDetails = dict[str, dict[str, str]]
_DETAILS_DESCRIPTION = (
    "What the chosen services ask for (`CatalogService.details`), keyed by "
    "service code, then detail key. Required for every service that has "
    "details, e.g. DPR_ANALYSIS: bank_name and project_name."
)


class ServiceDetailInfo(BaseModel):
    """A detail a service asks for when it is chosen."""

    key: str = Field(examples=["bank_name"])
    label: str = Field(examples=["Bank name"], description="Short, for summaries.")
    max_length: int
    question: str = Field(
        default="",
        description="What the form asks; the label when none is configured.",
    )
    placeholder: str = Field(default="", examples=["e.g. State Bank of India"])
    hint: str = Field(default="", description="One line of help under the field.")

    @model_validator(mode="after")
    def _question_defaults_to_label(self) -> "ServiceDetailInfo":
        if not self.question:
            self.question = self.label
        return self


class ServiceDetailValue(BaseModel):
    key: str
    label: str
    value: str | None = Field(description="null: not given yet.")


class PriceInfo(BaseModel):
    """One fee, priced (app/services/pricing.py). Whole rupees:
    `fee - discount + gst = total`."""

    fee: int = Field(description="Before discount and tax.")
    discount: int = Field(description="Pay now discount; 0 for Pay later.")
    taxable: int = Field(description="fee - discount.")
    gst: int = Field(description="GST on the taxable amount.")
    total: int = Field(description="What is charged.")

    @classmethod
    def of(cls, p) -> "PriceInfo":
        return cls(
            fee=p.fee, discount=p.discount, taxable=p.taxable, gst=p.gst, total=p.total
        )


class Prices(BaseModel):
    """The same fee, priced for each payment mode."""

    pay_now: PriceInfo
    pay_later: PriceInfo


class Pricing(BaseModel):
    """The rates behind every `PriceInfo` (config: GST_PERCENT,
    PAY_NOW_DISCOUNT_PERCENT, PAY_NOW_DISCOUNT_ON_JOINING_FEE)."""

    gst_percent: float
    gst_label: str = Field(examples=["GST"])
    pay_now_discount_percent: float
    pay_now_discount_on_joining_fee: bool


class CatalogService(BaseModel):
    code: str = Field(examples=["GEO_CHECK"])
    name: str
    fee: int = Field(description="Whole rupees, before discount and GST.")
    prices: Prices
    description: str
    external: bool = Field(
        description="Paid and documented on a partner portal, not here."
    )
    portal_url: str | None = None
    details: list[ServiceDetailInfo] = Field(
        default_factory=list,
        description="Asked for when the service is chosen; send with the "
        "payment or request.",
    )
    details_title: str = Field(default="", description="Heading above `details`.")
    details_intro: str = Field(default="", description="Context under the heading.")
    parent: str | None = Field(
        default=None,
        description="A follow-up to this service's ready report (DPR "
        "Reanalysis, DPR Correction): offered only once its report is ready, "
        "never in the normal service list.",
    )
    follow_up: Literal["reanalysis", "correction"] | None = None


class UploadLimits(BaseModel):
    """What a document upload may be (DOCUMENT_MAX_BYTES / DOCUMENT_ALLOWED_TYPES):
    the dashboard checks a file against these before sending it."""

    max_bytes: int
    allowed_types: list[str]


class Catalog(BaseModel):
    """The services the dashboard sells. From our config, not the vendor."""

    joining_fee: int = Field(
        description="One-time fee, whole rupees, before discount and GST."
    )
    joining_fee_prices: Prices
    pricing: Pricing
    uploads: UploadLimits
    report_eta_minutes: int = Field(
        description="A DPR analysis usually takes this long (DPR_REPORT_ETA_MINUTES, "
        "plus ADVISORY_ETA_HOURS when advisors review every report): the "
        "dashboard counts down from the report's `started_at`."
    )
    services: list[CatalogService]


class CustomerService(BaseModel):
    """One in-house service, for one customer. Statuses are the vendor's raw
    values ("NA" arrives as null)."""

    code: str
    name: str
    fee: int = Field(description="Before discount and GST.")
    prices: Prices
    opted: bool
    requested: bool = Field(
        default=False,
        description="The customer asked for it themselves; waiting for the BD.",
    )
    status: str | None = Field(
        default=None, description="Lifecycle, e.g. Opted, Docs uploaded, Approved."
    )
    payment_status: str | None = Field(default=None, examples=["Paid"])
    payment_mode: str | None = Field(default=None, examples=["Pay later"])
    transaction_id: str | None = Field(
        default=None, description="The pool transfer, for pay later."
    )
    document: FileInfo | None = Field(
        default=None, description="The uploaded document, if any. No bytes."
    )
    can_upload: bool = Field(
        description="Paid, and not yet approved: a document may be uploaded."
    )
    details: list[ServiceDetailValue] = Field(
        default_factory=list, description="What was given when it was chosen."
    )
    parent: str | None = Field(
        default=None,
        description="A follow-up to this service's ready report (DPR "
        "Reanalysis, DPR Correction): offered only once its report is ready, "
        "never in the normal service list.",
    )
    follow_up: Literal["reanalysis", "correction"] | None = None
    analysed: bool = Field(
        default=False,
        description="Its document is analysed into a report (DPR Analysis, DPR "
        "Reanalysis): upload it with `document-with-analysis` so the analysis "
        "is queued at once.",
    )
    round: int | None = Field(
        default=None,
        description="Repeatable follow-ups: the latest order (1, 2, ...); the "
        "other fields describe it. Its due code is `<code>#<round>`.",
    )


class CustomerServices(BaseModel):
    """Where one customer is in opting, payment and documents.

    The three customer-level statuses are the summary the dashboard filters
    on; "NA" arrives as null.
    """

    person_id: str
    services: list[CustomerService]
    payment_status: str | None = None
    payment_mode: str | None = None
    doc_status: str | None = None
    first_payment: bool = Field(
        description="Nothing paid yet: the next payment includes the joining fee."
    )
    payment_in_progress: bool = Field(
        description="A pay-later transfer was started and its outcome is not "
        "recorded. Needs support to reconcile; no new payment is allowed."
    )


class PaymentRequest(BaseModel):
    """Opt into services and pay for them: the first time, or adding more.

    Only services not yet opted may be listed. The joining fee is charged on
    the first payment only.
    """

    services: list[str] = Field(
        min_length=1,
        description="Codes of the in-house services to opt into. Partner-portal "
        "services are paid there and are rejected here.",
        examples=[["DPR_ANALYSIS", "GEO_CHECK"]],
    )
    mode: PaymentMode = Field(
        description="joining_now is allowed on the first payment only."
    )
    bd_consent: bool = Field(
        default=False, description="Pay later and joining_now: the BA agrees."
    )
    customer_consent: bool = Field(
        default=False,
        description="Pay later and joining_now: the customer agrees.",
    )
    details: ServiceDetails = Field(
        default_factory=dict,
        description=_DETAILS_DESCRIPTION,
        examples=[{"DPR_ANALYSIS": {"bank_name": "SBI", "project_name": "Dairy"}}],
    )


class PaymentResponse(BaseModel):
    person_id: str
    mode: PaymentMode
    services: list[str]
    amount: int = Field(
        description="Whole rupees charged, GST included: the services, plus "
        "the joining fee on the first payment only, less any Pay now discount."
    )
    joining_fee: int = Field(
        description="The part of `amount` that is the joining fee (with GST)."
    )
    breakdown: PriceInfo = Field(description="`amount`, broken down.")
    paid_now: int = Field(
        default=0, description="The part of `amount` collected by QR now."
    )
    paid_later: int = Field(
        default=0,
        description="The part of `amount` paid from the pool; the customer "
        "repays it later.",
    )
    payment_status: str = Field(description="As written to Payment_Status.")
    transfer: VendorAck | None = Field(
        default=None,
        description="Pay later: the pool-to-main transfer. Quote its ids to support.",
    )
    status_recorded: bool = Field(
        default=True,
        description="False if the transfer succeeded but marking the customer "
        "paid did not. The money has moved: do not pay again; contact support.",
    )


class ServiceRequest(BaseModel):
    """A signed-in customer opting into services themselves."""

    services: list[str] = Field(min_length=1, examples=[["GEO_CHECK"]])
    mode: PaymentMode
    customer_consent: bool = Field(
        default=False, description="Pay later only: the customer promises to pay."
    )
    details: ServiceDetails = Field(
        default_factory=dict, description=_DETAILS_DESCRIPTION
    )


class ServiceRequestResponse(BaseModel):
    person_id: str
    mode: PaymentMode
    services: list[str]
    amount: int = Field(
        description="Whole rupees with GST and any Pay now discount, as it "
        "stands now (joining fee included if nothing has been paid yet)."
    )
    breakdown: PriceInfo = Field(description="`amount`, broken down.")
    awaiting_bd: bool = Field(
        description="True: the BD must authorize before anything is charged."
    )
    payment: PaymentResponse | None = None


class AuthorizeRequest(BaseModel):
    bd_consent: bool = Field(
        default=False,
        description="Pay later: the BD stands guarantor for the customer's fee.",
    )


class DocumentUploadResponse(BaseModel):
    person_id: str
    code: str
    document: FileInfo
    doc_status: str = Field(description="As written to Doc_Status.")


# -- Pay later: what the customer still owes (app/services/dues.py) ----------------


class DueItem(BaseModel):
    code: str
    name: str
    amount: int = Field(description="Whole rupees owed for this service, GST included.")


class DuesResponse(BaseModel):
    """Pay later services the customer has not paid for yet. Their reports
    stay locked (reason CUSTOMER_PAYMENT_DUE) until the BD confirms."""

    person_id: str
    dues: list[DueItem]
    total: int


class ConfirmDuesRequest(BaseModel):
    services: list[str] | None = Field(
        default=None, description="Service codes the customer paid for; omit = all."
    )


class ConfirmDuesResponse(BaseModel):
    person_id: str
    settled: list[str] = Field(description="Services now marked paid by the customer.")
