"""Who reviews a report: hard filters, then a 0-100 score (pure functions).

Hard filters (never picked if any fails): active; not on leave today; fewer
open reviews than their maximum; not already asked for this review; their
sectors cover the report's (or they are GENERAL); the loan is within their
range; their fee is within ADVISORY_MAX_FEE_INR.

Score, weights from ADVISORY_SCORE_WEIGHTS (default 35/25/20/10/10):
  expertise   sector (most), then subsector words, scheme, bank, state
  rating      the 1-5 ops rating (new advisors count as 3.5)
  turnaround  average accept-to-submit hours against the SLA, less for
              the share of reviews that timed out
  fee         cheaper is better, relative to the other candidates
  capacity    spare review slots

PRIMARY advisors first; RESERVE ones only when no primary passes the filters
(the desk asks a reserve after a primary declines or times out). Ties go to
whoever was assigned least recently, so work is spread.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal

from app.services.advisory import vocabulary as vocab

NEW_ADVISOR_RATING = 3.5


@dataclass(frozen=True)
class Advisor:
    advisor_id: int
    code: str
    name: str
    email: str
    tier: str
    sectors: tuple[str, ...] = ()
    schemes: tuple[str, ...] = ()
    banks: tuple[str, ...] = ()
    states: tuple[str, ...] = ()
    min_loan_inr: float | None = None
    max_loan_inr: float | None = None
    fee_inr: float = 0.0
    max_open_reviews: int = 2
    is_active: bool = True
    unavailable_from: date | None = None
    unavailable_until: date | None = None
    rating_avg: float | None = None
    avg_turnaround_hours: float | None = None
    reviews_completed: int = 0
    timeouts: int = 0
    last_assigned_at: datetime | None = None
    former_bank: str | None = None
    years_experience: int | None = None
    # Live: invitations + accepted reviews not finished yet.
    open_reviews: int = 0


@dataclass(frozen=True)
class Profile:
    """What the report is about, in vocabulary tags (no customer identity)."""

    sectors: tuple[str, ...] = ()
    subsector: str | None = None
    schemes: tuple[str, ...] = ()
    bank: str | None = None
    state: str | None = None
    loan_inr: float | None = None

    def as_json(self) -> dict:
        return {
            "sectors": list(self.sectors),
            "subsector": self.subsector,
            "schemes": list(self.schemes),
            "bank": self.bank,
            "state": self.state,
            "loan_inr": self.loan_inr,
        }

    @classmethod
    def from_json(cls, data: dict | None) -> Profile:
        d = data or {}
        loan = d.get("loan_inr")
        return cls(
            sectors=tuple(d.get("sectors") or ()),
            subsector=d.get("subsector"),
            schemes=tuple(d.get("schemes") or ()),
            bank=d.get("bank"),
            state=d.get("state"),
            loan_inr=float(loan) if loan is not None else None,
        )


@dataclass(frozen=True)
class Candidate:
    advisor: Advisor
    score: float
    breakdown: dict[str, float] = field(default_factory=dict)


_UNIT = {"absolute": Decimal(1), "lakh": Decimal(100_000), "crore": Decimal(10_000_000)}


def _rupees(money) -> float | None:
    if money is None:
        return None
    try:
        return float(Decimal(money.amount) * _UNIT.get(money.unit, Decimal(1)))
    except Exception:  # noqa: BLE001 - a malformed amount just means "unknown"
        return None


def profile_from_snapshot(snapshot) -> Profile:
    """The matching profile of a stored CAM snapshot (None = nothing known)."""
    if snapshot is None:
        return Profile()
    p = snapshot.project_profile
    mof = snapshot.means_of_finance
    loan = _rupees(mof.requested_loan) if mof else None
    return Profile(
        sectors=tuple(
            vocab.sector_tags(
                p.business_sector, p.business_subsector, p.project_purpose
            )
        ),
        subsector=p.business_subsector,
        schemes=tuple(vocab.scheme_tags(p.scheme_claimed)),
        bank=vocab.bank_tag(p.lending_bank),
        state=vocab.state_tag(p.project_location),
        loan_inr=loan,
    )


def unavailable(advisor: Advisor, today: date) -> bool:
    start, end = advisor.unavailable_from, advisor.unavailable_until
    if start is None and end is None:
        return False
    if start is None:
        return today <= end  # type: ignore[operator]
    if end is None:
        return today >= start
    return start <= today <= end


def rejection(
    advisor: Advisor,
    profile: Profile,
    *,
    today: date,
    tried: set[int],
    max_fee: float | None,
) -> str | None:
    """Why this advisor cannot take this review, or None if they can."""
    if not advisor.is_active:
        return "inactive"
    if advisor.advisor_id in tried:
        return "already asked"
    if unavailable(advisor, today):
        return "on leave"
    if advisor.open_reviews >= advisor.max_open_reviews:
        return "fully booked"
    if max_fee is not None and advisor.fee_inr > max_fee:
        return "fee above cap"
    if profile.sectors and vocab.GENERAL not in advisor.sectors:
        if not set(profile.sectors) & set(advisor.sectors):
            return "sector not covered"
    loan = profile.loan_inr
    if loan is not None:
        if advisor.min_loan_inr is not None and loan < advisor.min_loan_inr:
            return "loan below range"
        if advisor.max_loan_inr is not None and loan > advisor.max_loan_inr:
            return "loan above range"
    return None


def _expertise(advisor: Advisor, profile: Profile) -> float:
    """0-1. Sector overlap is most of it; GENERAL is half a sector match."""
    points = 0.0
    if profile.sectors:
        overlap = set(profile.sectors) & set(advisor.sectors)
        if overlap:
            points += 0.5 * len(overlap) / len(profile.sectors)
        elif vocab.GENERAL in advisor.sectors:
            points += 0.25
    else:
        points += 0.25  # nothing to match on: everyone is equal here
    if profile.subsector and advisor.sectors:
        # A sector named in the subsector text too ("Dairy - milk chilling").
        sub = set(vocab.sector_tags(profile.subsector))
        if sub & set(advisor.sectors):
            points += 0.1
    if profile.schemes and set(profile.schemes) & set(advisor.schemes):
        points += 0.15
    if profile.bank and profile.bank in advisor.banks:
        points += 0.15
    if profile.state and (
        profile.state in advisor.states or vocab.ALL_STATES in advisor.states
    ):
        points += 0.1
    return min(points, 1.0)


def _rating(advisor: Advisor) -> float:
    r = advisor.rating_avg if advisor.rating_avg is not None else NEW_ADVISOR_RATING
    return max(0.0, min((r - 1) / 4, 1.0))


def _turnaround(advisor: Advisor, sla_hours: float) -> float:
    """1 = finishes at once, 0 = uses the whole SLA; minus up to 0.5 for
    the share of their reviews that timed out."""
    base = 0.6  # unknown yet
    if advisor.avg_turnaround_hours is not None and sla_hours > 0:
        base = max(0.0, 1 - advisor.avg_turnaround_hours / sla_hours)
    done = advisor.reviews_completed + advisor.timeouts
    if done:
        base -= 0.5 * advisor.timeouts / done
    return max(0.0, min(base, 1.0))


def _fee(advisor: Advisor, lowest: float, highest: float) -> float:
    if highest <= lowest:
        return 1.0
    return 1 - (advisor.fee_inr - lowest) / (highest - lowest)


def _capacity(advisor: Advisor) -> float:
    if advisor.max_open_reviews <= 0:
        return 0.0
    return max(0.0, 1 - advisor.open_reviews / advisor.max_open_reviews)


def rank(
    advisors: list[Advisor],
    profile: Profile,
    *,
    weights: dict[str, float],
    sla_hours: float,
    today: date,
    tried: set[int] | None = None,
    max_fee: float | None = None,
) -> list[Candidate]:
    """Every advisor who passes the filters, best first, primaries before
    reserves. Empty = nobody can take it."""
    tried = tried or set()
    eligible = [
        a
        for a in advisors
        if rejection(a, profile, today=today, tried=tried, max_fee=max_fee) is None
    ]
    if not eligible:
        return []
    fees = [a.fee_inr for a in eligible]
    lowest, highest = min(fees), max(fees)
    w = {
        k: float(weights.get(k, 0.0))
        for k in ("expertise", "rating", "turnaround", "fee", "capacity")
    }
    total_weight = sum(w.values()) or 1.0
    out: list[Candidate] = []
    for a in eligible:
        parts = {
            "expertise": _expertise(a, profile),
            "rating": _rating(a),
            "turnaround": _turnaround(a, sla_hours),
            "fee": _fee(a, lowest, highest),
            "capacity": _capacity(a),
        }
        breakdown = {
            k: round(100 * w[k] * v / total_weight, 2) for k, v in parts.items()
        }
        out.append(Candidate(a, round(sum(breakdown.values()), 2), breakdown))

    def key(c: Candidate):
        last = c.advisor.last_assigned_at
        return (
            0 if c.advisor.tier == "PRIMARY" else 1,
            -c.score,
            last.timestamp() if last else float("-inf"),
            c.advisor.advisor_id,
        )

    return sorted(out, key=key)


def choose(
    advisors: list[Advisor],
    profile: Profile,
    *,
    weights: dict[str, float],
    sla_hours: float,
    today: date,
    tried: set[int],
    tried_primary: bool,
    max_fee: float | None = None,
) -> Candidate | None:
    """The advisor to ask next. After a primary declined or timed out
    (`tried_primary`), the next is an equivalent reserve -- someone passing
    the same filters -- and only if no reserve can, another primary."""
    ranked = rank(
        advisors,
        profile,
        weights=weights,
        sla_hours=sla_hours,
        today=today,
        tried=tried,
        max_fee=max_fee,
    )
    if not ranked:
        return None
    if tried_primary:
        reserves = [c for c in ranked if c.advisor.tier == "RESERVE"]
        if reserves:
            return reserves[0]
    return ranked[0]
