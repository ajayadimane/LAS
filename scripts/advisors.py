"""Manage the advisor panel (advisory review; user, 2026-12-09).

The `advisors` table is the source of truth; edit it with this script, not
raw SQL: every value is checked first (a misspelt sector tag would silently
take an advisor out of matching). Uses DPR_DATABASE_URL and DB_SCHEMA.

    python scripts/advisors.py vocabulary                 # allowed tags
    python scripts/advisors.py list
    python scripts/advisors.py add ADV-001 --name "R. Rao" --email rao@example.com \\
        --tier PRIMARY --sectors DAIRY,AGRICULTURE --banks SBI,CANARA \\
        --states KARNATAKA --fee 1500 --former-bank SBI --years 32
    python scripts/advisors.py edit ADV-001 --fee 1800 --max-open 3
    python scripts/advisors.py leave ADV-001 --from 2026-12-20 --until 2027-01-05
    python scripts/advisors.py leave ADV-001 --clear
    python scripts/advisors.py deactivate ADV-001        # / activate
    python scripts/advisors.py import-csv deploy/advisors.example.csv
    python scripts/advisors.py export-csv advisors.csv
    python scripts/advisors.py rate LASA-0123456789 4     # ops rating 1-5
    python scripts/advisors.py explain LASA-0123456789    # who would be chosen

Tags in CSV and on the command line are separated by , ; or |.
"""

import argparse
import csv
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.config import get_settings  # noqa: E402
from app.services.advisory import admin, store  # noqa: E402
from app.services.advisory import vocabulary as vocab  # noqa: E402
from app.services.advisory.mail import IST  # noqa: E402
from app.services.advisory.matching import rank, rejection  # noqa: E402
from app.services.dpr_agentic.jobs import engine_for  # noqa: E402

OPTION_FIELDS = {
    "name": "name",
    "email": "email",
    "phone": "phone",
    "tier": "tier",
    "former_bank": "former_bank",
    "years": "years_experience",
    "sectors": "sectors",
    "schemes": "schemes",
    "banks": "banks",
    "states": "states",
    "min_loan": "min_loan_inr",
    "max_loan": "max_loan_inr",
    "fee": "fee_inr",
    "max_open": "max_open_reviews",
    "notes": "notes",
}


def _engine():
    s = get_settings()
    if s.dpr_database_url is None:
        sys.exit("advisors: set DPR_DATABASE_URL")
    return engine_for(s.dpr_database_url.get_secret_value(), s.db_schema)


def _fail(errors: dict[str, str], where: str = "") -> None:
    for field, message in errors.items():
        print(f"advisors: {where}{field}: {message}", file=sys.stderr)


def _save(engine, code: str, raw: dict, *, creating: bool, where: str = "") -> bool:
    code = code.strip().upper()
    if not admin.valid_code(code):
        _fail({"code": f"{code!r}: 2-32 of A-Z, 0-9, - or _"}, where)
        return False
    exists = store.get_advisor(engine, code) is not None
    if creating is None:  # import: create or update
        creating = not exists
    elif creating and exists:
        _fail({"code": f"{code} exists already (use edit)"}, where)
        return False
    elif not creating and not exists:
        _fail({"code": f"{code} not found (use add)"}, where)
        return False
    fields, errors = admin.validate(raw, creating=creating)
    if errors:
        _fail(errors, where)
        return False
    _id, created = store.upsert_advisor(engine, code, fields)
    print(f"{'added' if created else 'updated'} {code}")
    return True


def cmd_vocabulary(_args, _engine_unused=None) -> int:
    for kind in admin.TAG_KINDS:
        print(f"{kind}: {', '.join(sorted(vocab.VOCABULARY[kind]))}")
    return 0


def cmd_list(_args) -> int:
    engine = _engine()
    for a in store.load_advisors(engine):
        leave = ""
        if a.unavailable_from or a.unavailable_until:
            leave = (
                f" leave {a.unavailable_from or '...'}..{a.unavailable_until or '...'}"
            )
        rating = f"{a.rating_avg:.1f}" if a.rating_avg is not None else "new"
        print(
            f"{a.code:<10} {a.tier:<8} {'active' if a.is_active else 'INACTIVE':<8} "
            f"{a.name} <{a.email}> fee Rs {a.fee_inr:,.0f} rating {rating} "
            f"done {a.reviews_completed} timeouts {a.timeouts} "
            f"open {a.open_reviews}/{a.max_open_reviews} "
            f"sectors {','.join(a.sectors)}{leave}"
        )
    return 0


def _raw_from_options(args) -> dict:
    return {
        field: getattr(args, opt)
        for opt, field in OPTION_FIELDS.items()
        if getattr(args, opt, None) is not None
    }


def cmd_add(args) -> int:
    return (
        0 if _save(_engine(), args.code, _raw_from_options(args), creating=True) else 1
    )


def cmd_edit(args) -> int:
    raw = _raw_from_options(args)
    if not raw:
        sys.exit("advisors: nothing to change")
    return 0 if _save(_engine(), args.code, raw, creating=False) else 1


def cmd_leave(args) -> int:
    if args.clear:
        raw = {"unavailable_from": "", "unavailable_until": ""}
    else:
        if not (args.start or args.until):
            sys.exit("advisors: give --from and/or --until, or --clear")
        raw = {
            "unavailable_from": args.start or "",
            "unavailable_until": args.until or "",
        }
    return 0 if _save(_engine(), args.code, raw, creating=False) else 1


def cmd_active(args, active: bool) -> int:
    return (
        0 if _save(_engine(), args.code, {"is_active": active}, creating=False) else 1
    )


def cmd_import(args) -> int:
    engine = _engine()
    ok = failed = 0
    with open(args.file, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        unknown = set(reader.fieldnames or ()) - set(admin.CSV_COLUMNS)
        if unknown:
            sys.exit(f"advisors: unknown CSV columns: {', '.join(sorted(unknown))}")
        if "code" not in (reader.fieldnames or ()):
            sys.exit("advisors: the CSV needs a 'code' column")
        for line, row in enumerate(reader, start=2):
            code = (row.pop("code") or "").strip()
            raw = {k: v for k, v in row.items() if v is not None}
            if _save(engine, code, raw, creating=None, where=f"line {line}: "):
                ok += 1
            else:
                failed += 1
    print(f"import: {ok} saved, {failed} refused")
    return 1 if failed else 0


def cmd_export(args) -> int:
    rows = store.advisor_rows(_engine())
    with open(args.file, "w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(admin.CSV_COLUMNS))
        writer.writeheader()
        for row in rows:
            out = {}
            for col in admin.CSV_COLUMNS:
                value = row.get(col)
                if isinstance(value, list):
                    value = ";".join(value)
                elif isinstance(value, bool):
                    value = "yes" if value else "no"
                out[col] = "" if value is None else value
            writer.writerow(out)
    print(f"export: {len(rows)} advisors to {args.file}")
    return 0


def cmd_rate(args) -> int:
    if not 1 <= args.rating <= 5:
        sys.exit("advisors: rating is 1 to 5")
    engine = _engine()
    review = store.review_by_ref(engine, args.ref)
    if review is None:
        sys.exit(f"advisors: no review {args.ref}")
    if not store.rate(engine, review.review_id, args.rating):
        sys.exit(f"advisors: {args.ref} has no opinion to rate yet")
    print(f"rated {review.ref}: {args.rating}")
    return 0


def cmd_explain(args) -> int:
    s = get_settings()
    engine = _engine()
    review = store.review_by_ref(engine, args.ref)
    if review is None:
        sys.exit(f"advisors: no review {args.ref}")
    advisors = store.load_advisors(engine)
    tried, _ = store.tried_advisors(engine, review.review_id)
    today = datetime.now(IST).date()
    print(f"{review.ref} {review.service_code} profile {review.profile.as_json()}")
    for c in rank(
        advisors,
        review.profile,
        weights=s.advisory_score_weights,
        sla_hours=s.advisory_submit_hours,
        today=today,
        tried=tried,
        max_fee=s.advisory_max_fee_inr,
    ):
        parts = " ".join(f"{k}={v}" for k, v in c.breakdown.items())
        print(
            f"  {c.advisor.code:<10} {c.advisor.tier:<8} score {c.score:6.2f}  {parts}"
        )
    for a in advisors:
        why = rejection(
            a, review.profile, today=today, tried=tried, max_fee=s.advisory_max_fee_inr
        )
        if why:
            print(f"  {a.code:<10} not eligible: {why}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("vocabulary")
    sub.add_parser("list")
    for name in ("add", "edit"):
        q = sub.add_parser(name)
        q.add_argument("code")
        q.add_argument("--name")
        q.add_argument("--email")
        q.add_argument("--phone")
        q.add_argument("--tier", choices=["PRIMARY", "RESERVE"])
        q.add_argument("--former-bank", dest="former_bank")
        q.add_argument("--years")
        q.add_argument("--sectors")
        q.add_argument("--schemes")
        q.add_argument("--banks")
        q.add_argument("--states")
        q.add_argument("--min-loan", dest="min_loan")
        q.add_argument("--max-loan", dest="max_loan")
        q.add_argument("--fee")
        q.add_argument("--max-open", dest="max_open")
        q.add_argument("--notes")
    q = sub.add_parser("leave")
    q.add_argument("code")
    q.add_argument("--from", dest="start")
    q.add_argument("--until")
    q.add_argument("--clear", action="store_true")
    for name in ("activate", "deactivate"):
        sub.add_parser(name).add_argument("code")
    sub.add_parser("import-csv").add_argument("file")
    sub.add_parser("export-csv").add_argument("file")
    q = sub.add_parser("rate")
    q.add_argument("ref")
    q.add_argument("rating", type=int)
    sub.add_parser("explain").add_argument("ref")
    args = p.parse_args()
    return {
        "vocabulary": cmd_vocabulary,
        "list": cmd_list,
        "add": cmd_add,
        "edit": cmd_edit,
        "leave": cmd_leave,
        "activate": lambda a: cmd_active(a, True),
        "deactivate": lambda a: cmd_active(a, False),
        "import-csv": cmd_import,
        "export-csv": cmd_export,
        "rate": cmd_rate,
        "explain": cmd_explain,
    }[args.cmd](args)


if __name__ == "__main__":
    sys.exit(main())
