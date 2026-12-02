"""Our contract for customer feedback and grievances (user, 2026-12-02)."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

Kind = Literal["feedback", "grievance"]
Priority = Literal["URGENT", "HIGH", "NORMAL"]
Status = Literal["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]

MESSAGE_MAX = 2000
GRIEVANCE_MESSAGE_MIN = 20
SUBJECT_MAX = 120


class FeedbackAttachment(BaseModel):
    """One file, base64 in the JSON (like service documents)."""

    filename: str = Field(min_length=1, max_length=200)
    content_type: str = Field(min_length=1, max_length=100)
    data_base64: str = Field(min_length=1)


class FeedbackCreate(BaseModel):
    kind: Kind
    category: str = Field(min_length=1, max_length=50)
    service_code: str | None = Field(default=None, max_length=50)
    # Feedback only: 1 (poor) to 5 (excellent).
    rating: int | None = Field(default=None, ge=1, le=5)
    # Grievance only.
    subject: str | None = Field(default=None, max_length=SUBJECT_MAX)
    message: str = Field(max_length=MESSAGE_MAX)
    # "This is blocking my loan application": raises the priority one level.
    blocking: bool = False
    preferred_contact: Literal["phone", "email"] | None = None
    attachment: FeedbackAttachment | None = None
    # Grievance only: the customer states the details are accurate.
    confirm_accurate: bool = False

    @model_validator(mode="after")
    def _per_kind(self) -> "FeedbackCreate":
        self.message = self.message.strip()
        if self.subject is not None:
            self.subject = self.subject.strip() or None
        if self.kind == "feedback":
            if self.rating is None:
                raise ValueError("Please give a rating from 1 to 5.")
            if not self.message:
                raise ValueError("Please write your feedback.")
        else:
            if not self.subject:
                raise ValueError("Please give your grievance a subject.")
            if len(self.message) < GRIEVANCE_MESSAGE_MIN:
                raise ValueError(
                    f"Please describe the grievance in at least "
                    f"{GRIEVANCE_MESSAGE_MIN} characters."
                )
            if not self.confirm_accurate:
                raise ValueError("Please confirm the details are accurate.")
        return self


class FeedbackReceipt(BaseModel):
    ticket_ref: str
    kind: Kind
    priority: Priority | None = None
    due_at: datetime | None = None
    status: Status = "OPEN"
    # Grievance only: the support center was emailed / the customer was sent
    # an acknowledgement.
    support_notified: bool = False
    acknowledgement_emailed: bool = False


class FeedbackItem(BaseModel):
    ticket_ref: str
    kind: Kind
    category: str
    category_label: str
    service_code: str | None = None
    rating: int | None = None
    subject: str | None = None
    message: str
    priority: Priority | None = None
    blocking: bool = False
    status: Status
    due_at: datetime | None = None
    created_at: datetime
    has_attachment: bool = False
    attachment_name: str | None = None


class FeedbackList(BaseModel):
    items: list[FeedbackItem]


class FeedbackCategory(BaseModel):
    code: str
    label: str
    # Grievance categories only: the priority before "blocking" raises it.
    priority: Priority | None = None


class FeedbackOptions(BaseModel):
    feedback_areas: list[FeedbackCategory]
    grievance_categories: list[FeedbackCategory]
    # Resolve-by hours per priority.
    sla_hours: dict[str, float]
    attachment_max_bytes: int
    attachment_types: list[str]
    message_max: int = MESSAGE_MAX
    grievance_message_min: int = GRIEVANCE_MESSAGE_MIN
    subject_max: int = SUBJECT_MAX
