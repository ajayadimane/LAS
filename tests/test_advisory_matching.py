"""Choosing the advisor for a report (app/services/advisory/matching.py):
pure functions, no database."""

from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace

from app.services.advisory import vocabulary as vocab
from app.services.advisory.matching import (
    Advisor,
    Profile,
    choose,
    profile_from_snapshot,
    rank,
    rejection,
)

TODAY = date(2026, 12, 9)
WEIGHTS = {"expertise": 35, "rating": 25, "turnaround": 20, "fee": 10, "capacity": 10}
DAIRY_KA = Profile(
    sectors=("DAIRY",),
    schemes=("PMEGP",),
    bank="SBI",
    state="KARNATAKA",
    loan_inr=2_500_000,
)


def adv(advisor_id: int, **over) -> Advisor:
    base = dict(
        advisor_id=advisor_id,
        code=f"ADV-{advisor_id:03d}",
        name=f"Advisor {advisor_id}",
        email=f"a{advisor_id}@example.com",
        tier="PRIMARY",
        sectors=("DAIRY",),
        fee_inr=1500.0,
        max_open_reviews=2,
    )
    base.update(over)
    return Advisor(**base)


def _rank(advisors, profile=DAIRY_KA, **kw):
    return rank(advisors, profile, weights=WEIGHTS, sla_hours=24, today=TODAY, **kw)


# --- hard filters ---------------------------------------------------------------


def test_each_hard_filter_says_why():
    def why(a, **kw):
        return rejection(
            a,
            DAIRY_KA,
            today=TODAY,
            tried=kw.get("tried", set()),
            max_fee=kw.get("max_fee"),
        )

    assert why(adv(1)) is None
    assert why(adv(1, is_active=False)) == "inactive"
    assert why(adv(1), tried={1}) == "already asked"
    assert (
        why(
            adv(
                1,
                unavailable_from=date(2026, 12, 1),
                unavailable_until=date(2026, 12, 20),
            )
        )
        == "on leave"
    )
    assert why(adv(1, open_reviews=2)) == "fully booked"
    assert why(adv(1, fee_inr=5000), max_fee=3000) == "fee above cap"
    assert why(adv(1, sectors=("TEXTILES",))) == "sector not covered"
    assert why(adv(1, min_loan_inr=5_000_000)) == "loan below range"
    assert why(adv(1, max_loan_inr=1_000_000)) == "loan above range"


def test_a_general_advisor_covers_any_sector():
    assert (
        rejection(
            adv(1, sectors=("GENERAL",)),
            DAIRY_KA,
            today=TODAY,
            tried=set(),
            max_fee=None,
        )
        is None
    )


def test_leave_with_one_open_end():
    started = adv(1, unavailable_from=date(2026, 12, 1))
    returns = adv(2, unavailable_until=date(2026, 12, 8))
    assert rejection(started, DAIRY_KA, today=TODAY, tried=set(), max_fee=None)
    assert rejection(returns, DAIRY_KA, today=TODAY, tried=set(), max_fee=None) is None


def test_nothing_known_about_the_report_lets_every_available_advisor_in():
    assert [
        c.advisor.advisor_id
        for c in _rank([adv(1, sectors=("TEXTILES",))], profile=Profile())
    ] == [1]


# --- the score ------------------------------------------------------------------


def test_expertise_rating_and_speed_win():
    expert = adv(
        1,
        schemes=("PMEGP",),
        banks=("SBI",),
        states=("KARNATAKA",),
        rating_avg=4.8,
        avg_turnaround_hours=6,
        reviews_completed=10,
    )
    plain = adv(2, rating_avg=3.0, avg_turnaround_hours=20, reviews_completed=10)
    ranked = _rank([plain, expert])
    assert [c.advisor.advisor_id for c in ranked] == [1, 2]
    assert ranked[0].score > ranked[1].score
    assert set(ranked[0].breakdown) == set(WEIGHTS)
    assert abs(sum(ranked[0].breakdown.values()) - ranked[0].score) < 0.05


def test_timeouts_cost_turnaround_points():
    reliable = adv(1, reviews_completed=10, avg_turnaround_hours=12)
    flaky = adv(2, reviews_completed=5, timeouts=5, avg_turnaround_hours=12)
    by_id = {c.advisor.advisor_id: c for c in _rank([reliable, flaky])}
    assert by_id[1].breakdown["turnaround"] > by_id[2].breakdown["turnaround"]


def test_the_cheaper_advisor_gets_the_fee_points():
    by_id = {
        c.advisor.advisor_id: c
        for c in _rank([adv(1, fee_inr=1000), adv(2, fee_inr=3000)])
    }
    assert by_id[1].breakdown["fee"] == 10.0
    assert by_id[2].breakdown["fee"] == 0.0


def test_ties_go_to_whoever_waited_longest():
    recent = adv(1, last_assigned_at=datetime(2026, 12, 8, tzinfo=timezone.utc))
    waited = adv(2, last_assigned_at=datetime(2026, 11, 1, tzinfo=timezone.utc))
    never = adv(3)
    assert [c.advisor.advisor_id for c in _rank([recent, waited, never])] == [3, 2, 1]


def test_primaries_come_before_reserves_even_with_a_lower_score():
    reserve = adv(
        1,
        tier="RESERVE",
        rating_avg=5.0,
        schemes=("PMEGP",),
        banks=("SBI",),
        states=("KARNATAKA",),
    )
    primary = adv(2, rating_avg=2.0)
    assert [c.advisor.advisor_id for c in _rank([reserve, primary])] == [2, 1]


# --- primary, then an equivalent reserve ------------------------------------------


def _choose(advisors, tried=frozenset(), tried_primary=False):
    return choose(
        advisors,
        DAIRY_KA,
        weights=WEIGHTS,
        sla_hours=24,
        today=TODAY,
        tried=set(tried),
        tried_primary=tried_primary,
    )


def test_the_best_primary_is_asked_first():
    advisors = [adv(1), adv(2, tier="RESERVE"), adv(3, sectors=("TEXTILES",))]
    assert _choose(advisors).advisor.advisor_id == 1


def test_after_a_primary_declines_an_equivalent_reserve_is_asked():
    advisors = [
        adv(1),
        adv(2),  # another primary
        adv(3, tier="RESERVE"),
        adv(4, tier="RESERVE", sectors=("TEXTILES",)),  # not equivalent
    ]
    assert _choose(advisors, tried={1}, tried_primary=True).advisor.advisor_id == 3


def test_no_equivalent_reserve_falls_back_to_another_primary():
    advisors = [adv(1), adv(2), adv(3, tier="RESERVE", sectors=("TEXTILES",))]
    assert _choose(advisors, tried={1}, tried_primary=True).advisor.advisor_id == 2


def test_no_primary_available_goes_straight_to_a_reserve():
    advisors = [adv(1, is_active=False), adv(2, tier="RESERVE")]
    assert _choose(advisors).advisor.advisor_id == 2


def test_nobody_left_is_none():
    assert _choose([adv(1)], tried={1}, tried_primary=True) is None


# --- the report's profile -----------------------------------------------------------


def test_the_profile_is_read_from_the_cam_snapshot():
    snapshot = SimpleNamespace(
        project_profile=SimpleNamespace(
            business_sector="Dairy",
            business_subsector="Milk chilling centre",
            project_purpose="Set up a dairy unit with 20 cows",
            scheme_claimed="PMEGP with CGTMSE cover",
            lending_bank="State Bank of India, Mandya branch",
            project_location="Mandya, Karnataka",
        ),
        means_of_finance=SimpleNamespace(
            requested_loan=SimpleNamespace(amount=Decimal("18.5"), unit="lakh")
        ),
    )
    p = profile_from_snapshot(snapshot)
    assert "DAIRY" in p.sectors
    assert p.schemes == ("PMEGP", "CGTMSE")
    assert p.bank == "SBI"
    assert p.state == "KARNATAKA"
    assert p.loan_inr == 1_850_000
    assert Profile.from_json(p.as_json()) == p


def test_no_snapshot_is_an_empty_profile():
    assert profile_from_snapshot(None) == Profile()


def test_vocabulary_keywords_match_at_word_starts():
    assert vocab.bank_tag("Bank of India") == "BOI"
    assert vocab.bank_tag("State Bank of India") == "SBI"
    assert vocab.bank_tag("Karnataka Gramin Bank") == "RRB"
    assert vocab.bank_tag("Producers co") is None  # "uco" inside a word
    assert vocab.state_tag("Itanagar, Arunachal Pradesh") == "ARUNACHAL_PRADESH"
    assert vocab.sector_tags("Garment manufacturing") == ["MANUFACTURING", "TEXTILES"]
    assert vocab.invalid_tags("sectors", ["DAIRY", "Dairy", "MILK"]) == [
        "Dairy",
        "MILK",
    ]


# --- advisor details checked before the table (scripts/advisors.py) ---------------


def test_a_new_advisor_needs_name_email_and_a_known_sector():
    from app.services.advisory.admin import validate

    _, errors = validate({"name": "", "email": "x", "sectors": "MILK"}, creating=True)
    assert set(errors) == {"name", "email", "sectors"}
    fields, errors = validate(
        {
            "name": " R. Rao ",
            "email": "Rao@Example.com",
            "sectors": "dairy; animal husbandry",
            "banks": "SBI|canara",
            "states": "Karnataka, all india",
            "fee_inr": "1,500",
            "min_loan_inr": "200000",
            "max_loan_inr": "5000000",
            "tier": "reserve",
            "is_active": "yes",
        },
        creating=True,
    )
    assert errors == {}
    assert fields["email"] == "rao@example.com"
    assert fields["sectors"] == ["DAIRY", "ANIMAL_HUSBANDRY"]
    assert fields["states"] == ["KARNATAKA", "ALL_INDIA"]
    assert fields["tier"] == "RESERVE"
    assert str(fields["fee_inr"]) == "1500"


def test_an_edit_changes_only_what_it_names_and_ranges_must_make_sense():
    from app.services.advisory.admin import validate

    fields, errors = validate({"max_open_reviews": "3"}, creating=False)
    assert (fields, errors) == ({"max_open_reviews": 3}, {})
    _, errors = validate(
        {
            "min_loan_inr": "500",
            "max_loan_inr": "100",
            "unavailable_from": "2026-12-20",
            "unavailable_until": "2026-12-01",
        },
        creating=False,
    )
    assert set(errors) == {"max_loan_inr", "unavailable_until"}


def test_eta_in_words():
    from app.services.eta import eta_text

    assert eta_text(30) == "about 30 minutes"
    assert eta_text(90) == "about 90 minutes"
    assert eta_text(30 + 48 * 60) == "about 48 hours"
    assert eta_text(48 * 60) == "about 48 hours"
    assert eta_text(5 * 24 * 60) == "about 5 days"
