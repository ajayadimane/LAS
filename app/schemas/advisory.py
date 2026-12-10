"""The advisory opinion: what an external advisor (retired banker) says about
a DPR and its LAS analysis (app/services/advisory/; user, 2026-12-09).

`AdvisoryOpinion` is the whole form as submitted (stored encrypted).
`AdvisoryOpinionView` is what the customer and the BA see: no internal note,
and the advisor named only if ADVISORY_SHOW_ADVISOR_NAME.
"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

Accuracy = Literal["CORRECT", "MOSTLY_CORRECT", "PARTLY_CORRECT", "INCORRECT"]
Likelihood = Literal["HIGH", "MEDIUM", "LOW", "UNLIKELY"]
Confidence = Literal["HIGH", "MEDIUM", "LOW"]
FindingVerdict = Literal["AGREE", "DISAGREE", "UNSURE"]
ImprovementArea = Literal["DPR", "DOCUMENTS", "FINANCIALS", "ANALYSIS"]
ImprovementPriority = Literal["MUST", "SHOULD"]

ACCURACY_LABELS: dict[str, str] = {
    "CORRECT": "Correct",
    "MOSTLY_CORRECT": "Mostly correct",
    "PARTLY_CORRECT": "Partly correct",
    "INCORRECT": "Incorrect",
}
LIKELIHOOD_LABELS: dict[str, str] = {
    "HIGH": "High",
    "MEDIUM": "Medium",
    "LOW": "Low",
    "UNLIKELY": "Unlikely",
}
CONFIDENCE_LABELS: dict[str, str] = {"HIGH": "High", "MEDIUM": "Medium", "LOW": "Low"}
VERDICT_LABELS: dict[str, str] = {
    "AGREE": "Agree",
    "DISAGREE": "Disagree",
    "UNSURE": "Unsure",
}
AREA_LABELS: dict[str, str] = {
    "DPR": "DPR",
    "DOCUMENTS": "Documents",
    "FINANCIALS": "Financials",
    "ANALYSIS": "Analysis",
}
PRIORITY_LABELS: dict[str, str] = {"MUST": "Must fix", "SHOULD": "Should fix"}


class FindingReview(BaseModel):
    finding_id: str = Field(max_length=100)
    title: str = Field(max_length=300)
    verdict: FindingVerdict
    comment: str = Field(default="", max_length=1000)


class Improvement(BaseModel):
    area: ImprovementArea
    priority: ImprovementPriority
    text: str = Field(min_length=1, max_length=500)


class AdvisoryOpinion(BaseModel):
    # A. Declaration
    no_conflict: bool
    confidential: bool
    # B. The LAS analysis
    accuracy: Accuracy
    finding_reviews: list[FindingReview] = Field(default_factory=list, max_length=200)
    missed_issues: str = Field(default="", max_length=3000)
    # C. Loan prospects
    likelihood_as_is: Likelihood
    likelihood_after_fixes: Likelihood
    sanctionable_amount_inr: float | None = Field(default=None, ge=0)
    key_risks: str = Field(default="", max_length=3000)
    # D. Improvements
    improvements: list[Improvement] = Field(default_factory=list, max_length=10)
    # E. Banks and schemes (bank/scheme tags from advisory/vocabulary.py)
    suitable_banks: list[str] = Field(default_factory=list, max_length=30)
    other_banks: str = Field(default="", max_length=300)
    best_bank: str = Field(default="", max_length=100)
    best_bank_reason: str = Field(default="", max_length=1000)
    suitable_schemes: list[str] = Field(default_factory=list, max_length=20)
    other_schemes: str = Field(default="", max_length=300)
    banks_to_avoid: str = Field(default="", max_length=1000)
    # F. Recommendation
    customer_note: str = Field(min_length=1, max_length=2000)
    internal_note: str = Field(default="", max_length=3000)
    # G. Meta
    confidence: Confidence
    hours_spent: float | None = Field(default=None, ge=0, le=200)


class AdvisoryReviewer(BaseModel):
    """Who reviewed it, as shown to the customer and the BA."""

    label: str = Field(
        description='"An LAS Expert Panel banker, ex-SBI, 30 years", or the '
        "advisor's name when ADVISORY_SHOW_ADVISOR_NAME is on."
    )
    former_bank: str | None = None
    years_experience: int | None = None


class AdvisoryOpinionView(BaseModel):
    """The opinion as the customer and the BA see it, beside the LAS report."""

    reference: str = Field(description="The review reference, LASA-<10 hex>.")
    version: int = Field(description="The report version this opinion is about.")
    reviewed_at: datetime
    reviewer: AdvisoryReviewer
    accuracy: Accuracy
    accuracy_label: str
    finding_reviews: list[FindingReview]
    missed_issues: str
    likelihood_as_is: Likelihood
    likelihood_after_fixes: Likelihood
    sanctionable_amount_inr: float | None
    key_risks: str
    improvements: list[Improvement]
    suitable_banks: list[str] = Field(description="Bank names, ready to show.")
    best_bank: str
    best_bank_reason: str
    suitable_schemes: list[str] = Field(description="Scheme names, ready to show.")
    banks_to_avoid: str
    customer_note: str
    confidence: Confidence
    has_pdf: bool
