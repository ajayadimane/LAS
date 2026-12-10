"""The advisory form: what the page shows, and turning a posted form into an
AdvisoryOpinion (or errors to show next to the fields).

Everything posted is treated as hostile: unknown choices are refused, text
is trimmed and capped, and lists are bounded, before pydantic checks again.
"""

from __future__ import annotations

from dataclasses import dataclass

from pydantic import ValidationError

from app.schemas.advisory import (
    ACCURACY_LABELS,
    AREA_LABELS,
    CONFIDENCE_LABELS,
    LIKELIHOOD_LABELS,
    PRIORITY_LABELS,
    VERDICT_LABELS,
    AdvisoryOpinion,
    FindingReview,
    Improvement,
)
from app.services.advisory import vocabulary as vocab

MAX_IMPROVEMENTS = 10
MAX_FINDINGS = 60


@dataclass(frozen=True)
class FormFinding:
    finding_id: str
    title: str
    severity: str


def findings_of(report) -> list[FormFinding]:
    """The LAS findings the advisor gives a verdict on (F1, F2, ...)."""
    if report is None:
        return []
    order = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}
    items = sorted(report.findings, key=lambda f: order.get(f.severity, 5))
    return [
        FormFinding(f"F{i + 1}", f.title[:300], f.severity)
        for i, f in enumerate(items[:MAX_FINDINGS])
    ]


CHOICES = {
    "accuracy": ACCURACY_LABELS,
    "likelihood": LIKELIHOOD_LABELS,
    "confidence": CONFIDENCE_LABELS,
    "verdict": VERDICT_LABELS,
    "area": AREA_LABELS,
    "priority": PRIORITY_LABELS,
    "banks": vocab.BANK_LABELS,
    "schemes": vocab.SCHEME_LABELS,
}


def _one(posted: dict[str, list[str]], key: str, cap: int = 3000) -> str:
    values = posted.get(key) or [""]
    return values[0].replace("\r\n", "\n").strip()[:cap]


def _choice(
    posted: dict[str, list[str]], key: str, allowed: dict[str, str]
) -> str | None:
    v = _one(posted, key, 50)
    return v if v in allowed else None


def empty_values(findings: list[FormFinding]) -> dict:
    return {
        "no_conflict": False,
        "confidential": False,
        "accuracy": "",
        "missed_issues": "",
        "likelihood_as_is": "",
        "likelihood_after_fixes": "",
        "sanctionable_amount_inr": "",
        "key_risks": "",
        "suitable_banks": [],
        "other_banks": "",
        "best_bank": "",
        "best_bank_reason": "",
        "suitable_schemes": [],
        "other_schemes": "",
        "banks_to_avoid": "",
        "customer_note": "",
        "internal_note": "",
        "confidence": "",
        "hours_spent": "",
        "findings": {f.finding_id: {"verdict": "", "comment": ""} for f in findings},
        "improvements": [
            {"area": "", "priority": "", "text": ""} for _ in range(MAX_IMPROVEMENTS)
        ],
    }


def parse(
    posted: dict[str, list[str]], findings: list[FormFinding]
) -> tuple[AdvisoryOpinion | None, dict[str, str], dict]:
    """(opinion or None, errors by field, values to show the form again)."""
    errors: dict[str, str] = {}
    values = empty_values(findings)
    for key in (
        "missed_issues",
        "key_risks",
        "other_banks",
        "best_bank_reason",
        "other_schemes",
        "banks_to_avoid",
        "internal_note",
    ):
        values[key] = _one(posted, key)
    values["customer_note"] = _one(posted, "customer_note", 2000)
    values["no_conflict"] = bool(_one(posted, "no_conflict", 10))
    values["confidential"] = bool(_one(posted, "confidential", 10))
    if not (values["no_conflict"] and values["confidential"]):
        errors["declaration"] = "Please confirm both statements to submit."

    for key, table in (
        ("accuracy", ACCURACY_LABELS),
        ("likelihood_as_is", LIKELIHOOD_LABELS),
        ("likelihood_after_fixes", LIKELIHOOD_LABELS),
        ("confidence", CONFIDENCE_LABELS),
    ):
        v = _choice(posted, key, table)
        values[key] = v or ""
        if v is None:
            errors[key] = "Please choose one."

    amount = _one(posted, "sanctionable_amount_inr", 20).replace(",", "")
    values["sanctionable_amount_inr"] = amount
    sanctionable: float | None = None
    if amount:
        try:
            sanctionable = float(amount)
            if sanctionable < 0:
                raise ValueError
        except ValueError:
            errors["sanctionable_amount_inr"] = (
                "Enter an amount in rupees, or leave it empty."
            )

    hours = _one(posted, "hours_spent", 10)
    values["hours_spent"] = hours
    hours_spent: float | None = None
    if hours:
        try:
            hours_spent = float(hours)
            if not 0 <= hours_spent <= 200:
                raise ValueError
        except ValueError:
            errors["hours_spent"] = "Enter the hours as a number, or leave it empty."

    banks = [b for b in (posted.get("suitable_banks") or []) if b in vocab.BANK_LABELS][
        :30
    ]
    schemes = [
        s for s in (posted.get("suitable_schemes") or []) if s in vocab.SCHEME_LABELS
    ][:20]
    values["suitable_banks"] = banks
    values["suitable_schemes"] = schemes
    best = _one(posted, "best_bank", 100)
    values["best_bank"] = best

    reviews: list[FindingReview] = []
    for f in findings:
        verdict = _choice(posted, f"finding_{f.finding_id}_verdict", VERDICT_LABELS)
        comment = _one(posted, f"finding_{f.finding_id}_comment", 1000)
        values["findings"][f.finding_id] = {
            "verdict": verdict or "",
            "comment": comment,
        }
        if verdict is None:
            errors[f"finding_{f.finding_id}"] = "Agree, disagree or unsure?"
            continue
        reviews.append(
            FindingReview(
                finding_id=f.finding_id, title=f.title, verdict=verdict, comment=comment
            )
        )

    improvements: list[Improvement] = []
    for i in range(MAX_IMPROVEMENTS):
        area = _one(posted, f"imp_{i}_area", 20)
        priority = _one(posted, f"imp_{i}_priority", 20)
        body = _one(posted, f"imp_{i}_text", 500)
        values["improvements"][i] = {"area": area, "priority": priority, "text": body}
        if not body:
            continue
        if area not in AREA_LABELS or priority not in PRIORITY_LABELS:
            errors[f"imp_{i}"] = "Choose the area and the priority."
            continue
        improvements.append(Improvement(area=area, priority=priority, text=body))

    if not values["customer_note"]:
        errors["customer_note"] = "Please write your advice to the customer."

    if errors:
        return None, errors, values
    try:
        opinion = AdvisoryOpinion(
            no_conflict=True,
            confidential=True,
            accuracy=values["accuracy"],
            finding_reviews=reviews,
            missed_issues=values["missed_issues"],
            likelihood_as_is=values["likelihood_as_is"],
            likelihood_after_fixes=values["likelihood_after_fixes"],
            sanctionable_amount_inr=sanctionable,
            key_risks=values["key_risks"],
            improvements=improvements,
            suitable_banks=banks,
            other_banks=values["other_banks"][:300],
            best_bank=best,
            best_bank_reason=values["best_bank_reason"][:1000],
            suitable_schemes=schemes,
            other_schemes=values["other_schemes"][:300],
            banks_to_avoid=values["banks_to_avoid"][:1000],
            customer_note=values["customer_note"],
            internal_note=values["internal_note"],
            confidence=values["confidence"],
            hours_spent=hours_spent,
        )
    except ValidationError:
        return (
            None,
            {"form": "Some answers could not be read; please check them."},
            values,
        )
    return opinion, {}, values
