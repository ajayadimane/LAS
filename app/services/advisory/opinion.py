"""Encrypting a submitted opinion, and the customer/BA view of it."""

from app.core.config import Settings
from app.schemas.advisory import (
    ACCURACY_LABELS,
    AdvisoryOpinion,
    AdvisoryOpinionView,
    AdvisoryReviewer,
)
from app.services.advisory import store
from app.services.advisory import vocabulary as vocab


def encrypt(settings: Settings, opinion: AdvisoryOpinion) -> bytes:
    return store.fernet(settings).encrypt(opinion.model_dump_json().encode())


def decrypt(settings: Settings, ciphertext: bytes) -> AdvisoryOpinion:
    return AdvisoryOpinion.model_validate_json(
        store.fernet(settings).decrypt(ciphertext)
    )


def reviewer(settings: Settings, record: store.Opinion) -> AdvisoryReviewer:
    if settings.advisory_show_advisor_name:
        label = record.advisor_name
        extra = [
            x
            for x in (
                f"ex-{record.former_bank}" if record.former_bank else None,
                f"{record.years_experience} years" if record.years_experience else None,
            )
            if x
        ]
        if extra:
            label += " (" + ", ".join(extra) + ")"
    else:
        parts = ["An LAS Expert Panel banker"]
        if record.former_bank:
            parts.append(f"ex-{record.former_bank}")
        if record.years_experience:
            parts.append(f"{record.years_experience} years")
        label = ", ".join(parts)
    return AdvisoryReviewer(
        label=label,
        former_bank=record.former_bank,
        years_experience=record.years_experience,
    )


def _names(kind: str, tags: list[str], other: str) -> list[str]:
    names = [vocab.label(kind, t) for t in tags if t != "OTHER"]
    if other.strip():
        names += [p.strip() for p in other.split(",") if p.strip()]
    return names


def view(settings: Settings, record: store.Opinion) -> AdvisoryOpinionView:
    o = decrypt(settings, record.ciphertext)
    best = (
        vocab.label("banks", o.best_bank) if o.best_bank in vocab.BANKS else o.best_bank
    )
    return AdvisoryOpinionView(
        reference=record.ref,
        version=record.version,
        reviewed_at=record.created_at,
        reviewer=reviewer(settings, record),
        accuracy=o.accuracy,
        accuracy_label=ACCURACY_LABELS[o.accuracy],
        finding_reviews=o.finding_reviews,
        missed_issues=o.missed_issues,
        likelihood_as_is=o.likelihood_as_is,
        likelihood_after_fixes=o.likelihood_after_fixes,
        sanctionable_amount_inr=o.sanctionable_amount_inr,
        key_risks=o.key_risks,
        improvements=o.improvements,
        suitable_banks=_names("banks", o.suitable_banks, o.other_banks),
        best_bank=best,
        best_bank_reason=o.best_bank_reason,
        suitable_schemes=_names("schemes", o.suitable_schemes, o.other_schemes),
        banks_to_avoid=o.banks_to_avoid,
        customer_note=o.customer_note,
        confidence=o.confidence,
        has_pdf=record.pdf is not None,
    )
