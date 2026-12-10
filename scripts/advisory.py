"""Operate advisory reviews (user, 2026-12-09). Uses DPR_DATABASE_URL,
DB_SCHEMA and INTAKE_ENCRYPTION_KEY (to read a submitted form).

    python scripts/advisory.py list [--state NEEDS_ATTENTION]
    python scripts/advisory.py show LASA-0123456789     # incl. the internal note
    python scripts/advisory.py reassign LASA-0123456789  # take it from the advisor,
                                                         # match again
    python scripts/advisory.py waive LASA-0123456789     # release the LAS report
                                                         # without an opinion
    python scripts/advisory.py payouts --month 2026-12   # fees per advisor

States: PENDING_MATCH, INVITED, ACCEPTED, SUBMITTED, RELEASED,
NEEDS_ATTENTION, WAIVED. A reassigned review is picked up by the worker on
its next pass (the advisor asked next is someone not asked before).
"""

import argparse
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import get_settings  # noqa: E402
from app.services.advisory import store  # noqa: E402
from app.services.advisory.mail import when  # noqa: E402
from app.services.advisory.opinion import decrypt  # noqa: E402
from app.services.dpr_agentic.jobs import engine_for  # noqa: E402


def _engine():
    s = get_settings()
    if s.dpr_database_url is None:
        sys.exit("advisory: set DPR_DATABASE_URL")
    return engine_for(s.dpr_database_url.get_secret_value(), s.db_schema)


def _review(engine, ref: str) -> store.Review:
    review = store.review_by_ref(engine, ref)
    if review is None:
        sys.exit(f"advisory: no review {ref}")
    return review


def cmd_list(args) -> int:
    for r in store.list_reviews(_engine(), args.state):
        extra = f" ({r.attention_reason})" if r.attention_reason else ""
        print(
            f"{r.ref}  {r.state:<16} {r.service_code:<15} customer {r.person_id} "
            f"v{r.version} attempts {r.attempts} opened {when(r.created_at)}{extra}"
        )
    return 0


def cmd_show(args) -> int:
    engine = _engine()
    r = _review(engine, args.ref)
    print(f"{r.ref}: {r.state}, {r.service_code} v{r.version}, customer {r.person_id}")
    print(f"  profile {r.profile.as_json()}")
    if r.attention_reason:
        print(f"  needs attention: {r.attention_reason}")
    for a in store.assignments_of(engine, r.review_id):
        print(
            f"  {a['code']:<10} {a['tier']:<8} score {a['score']} {a['status']:<15} "
            f"invited {when(a['invited_at'])} accepted {when(a['accepted_at'])} "
            f"submitted {when(a['submitted_at'])}"
            + (f" reason: {a['decline_reason']}" if a["decline_reason"] else "")
        )
    record = store.opinion_of_review(engine, r.review_id)
    if record is not None:
        o = decrypt(get_settings(), record.ciphertext)
        print(
            f"  opinion: analysis {o.accuracy}, sanction {o.likelihood_as_is} -> "
            f"{o.likelihood_after_fixes}, confidence {o.confidence}"
        )
        print(f"  advice: {o.customer_note}")
        if o.internal_note:
            print(f"  internal note: {o.internal_note}")
    return 0


def cmd_reassign(args) -> int:
    engine = _engine()
    r = _review(engine, args.ref)
    if r.state not in ("INVITED", "ACCEPTED", "NEEDS_ATTENTION"):
        sys.exit(f"advisory: {r.ref} is {r.state}; only a live or stuck review moves")
    withdrawn = store.withdraw(engine, r.review_id)
    print(
        f"{r.ref}: back to matching"
        + (f" (assignment {withdrawn} withdrawn)" if withdrawn else "")
    )
    if r.attempts >= get_settings().advisory_max_attempts:
        print(
            "note: ADVISORY_MAX_ATTEMPTS is reached; the worker will stop again "
            "unless it is raised or a new advisor is added"
        )
    return 0


def cmd_waive(args) -> int:
    engine = _engine()
    r = _review(engine, args.ref)
    if not store.waive(engine, r.review_id):
        sys.exit(f"advisory: {r.ref} is {r.state}; nothing to waive")
    print(f"{r.ref}: released without an opinion")
    return 0


def cmd_payouts(args) -> int:
    year, month = (int(x) for x in args.month.split("-"))
    start = date(year, month, 1)
    end = date(year + (month == 12), month % 12 + 1, 1)
    total = 0.0
    for row in store.payouts(_engine(), start, end):
        total += float(row["fees"] or 0)
        print(
            f"{row['code']:<10} {row['name']:<30} {row['email']:<35} "
            f"{row['reviews']:>3} reviews  Rs {float(row['fees'] or 0):,.0f}"
        )
    print(f"total Rs {total:,.0f} for {args.month}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list").add_argument("--state")
    for name in ("show", "reassign", "waive"):
        sub.add_parser(name).add_argument("ref")
    sub.add_parser("payouts").add_argument("--month", required=True)
    args = p.parse_args()
    return {
        "list": cmd_list,
        "show": cmd_show,
        "reassign": cmd_reassign,
        "waive": cmd_waive,
        "payouts": cmd_payouts,
    }[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
