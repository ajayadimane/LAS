"""Checking advisor details before they reach the table (scripts/advisors.py).

The advisors table is the source of truth and is edited through the CLI,
not raw SQL: these checks stop a misspelt tag, a bad email or an impossible
loan range from silently taking an advisor out of matching.
"""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation

from app.services.advisory import vocabulary as vocab

CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,31}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TAG_KINDS = ("sectors", "schemes", "banks", "states")
CSV_COLUMNS = (
    "code",
    "name",
    "email",
    "phone",
    "tier",
    "former_bank",
    "years_experience",
    "sectors",
    "schemes",
    "banks",
    "states",
    "min_loan_inr",
    "max_loan_inr",
    "fee_inr",
    "max_open_reviews",
    "is_active",
    "unavailable_from",
    "unavailable_until",
    "notes",
)
_TRUE = {"1", "true", "yes", "y", "active"}
_FALSE = {"0", "false", "no", "n", "inactive"}


def split_tags(raw) -> list[str]:
    """ "DAIRY; poultry | Fisheries" -> ["DAIRY", "POULTRY", "FISHERIES"]."""
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        items = [str(x) for x in raw]
    else:
        items = re.split(r"[;,|]", str(raw))
    out: list[str] = []
    for item in items:
        tag = re.sub(r"[\s-]+", "_", item.strip()).upper()
        if tag and tag not in out:
            out.append(tag)
    return out


def _money(raw, field: str, errors: dict[str, str]) -> Decimal | None:
    text = str(raw).replace(",", "").strip()
    if not text:
        return None
    try:
        value = Decimal(text)
    except InvalidOperation:
        errors[field] = f"not a number: {raw!r}"
        return None
    if value < 0:
        errors[field] = "must not be negative"
        return None
    return value


def _int(raw, field: str, errors: dict[str, str], minimum: int = 0) -> int | None:
    text = str(raw).strip()
    if not text:
        return None
    try:
        value = int(text)
    except ValueError:
        errors[field] = f"not a whole number: {raw!r}"
        return None
    if value < minimum:
        errors[field] = f"must be at least {minimum}"
        return None
    return value


def _date(raw, field: str, errors: dict[str, str]) -> date | None:
    text = str(raw).strip()
    if not text:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        errors[field] = f"not a date (YYYY-MM-DD): {raw!r}"
        return None


def validate(raw: dict, *, creating: bool) -> tuple[dict, dict[str, str]]:
    """(fields for store.upsert_advisor, errors by field). Only keys present
    in `raw` (and not None) are returned, so an edit changes only what it
    names; empty strings clear optional values."""
    errors: dict[str, str] = {}
    out: dict = {}

    def given(key: str) -> bool:
        return key in raw and raw[key] is not None

    for key in ("name", "email"):
        if creating and not (given(key) and str(raw[key]).strip()):
            errors[key] = "required"
    if given("name"):
        name = str(raw["name"]).strip()
        if name:
            out["name"] = name[:200]
    if given("email"):
        email = str(raw["email"]).strip().lower()
        if email and not EMAIL_RE.match(email):
            errors["email"] = f"not an email address: {raw['email']!r}"
        elif email:
            out["email"] = email
    if given("phone"):
        out["phone"] = str(raw["phone"]).strip()[:30] or None
    if given("tier"):
        tier = str(raw["tier"]).strip().upper() or "PRIMARY"
        if tier not in ("PRIMARY", "RESERVE"):
            errors["tier"] = "PRIMARY or RESERVE"
        else:
            out["tier"] = tier
    if given("former_bank"):
        out["former_bank"] = str(raw["former_bank"]).strip()[:100] or None
    if given("notes"):
        out["notes"] = str(raw["notes"]).strip()[:2000] or None
    if given("years_experience"):
        out["years_experience"] = _int(
            raw["years_experience"], "years_experience", errors
        )
    if given("max_open_reviews"):
        value = _int(raw["max_open_reviews"], "max_open_reviews", errors, minimum=1)
        if value is not None:
            out["max_open_reviews"] = value
    for key in ("min_loan_inr", "max_loan_inr"):
        if given(key):
            out[key] = _money(raw[key], key, errors)
    if given("fee_inr"):
        fee = _money(raw["fee_inr"], "fee_inr", errors)
        out["fee_inr"] = fee if fee is not None else Decimal(0)
    for key in ("unavailable_from", "unavailable_until"):
        if given(key):
            out[key] = _date(raw[key], key, errors)
    if given("is_active"):
        flag = str(raw["is_active"]).strip().lower()
        if flag in _TRUE or flag == "":
            out["is_active"] = True
        elif flag in _FALSE:
            out["is_active"] = False
        else:
            errors["is_active"] = "yes or no"
    for kind in TAG_KINDS:
        if given(kind):
            tags = split_tags(raw[kind])
            bad = vocab.invalid_tags(kind, tags)
            if bad:
                errors[kind] = (
                    f"unknown {kind}: {', '.join(bad)} "
                    "(see: python scripts/advisors.py vocabulary)"
                )
            else:
                out[kind] = tags
    if creating and "sectors" not in errors and not out.get("sectors"):
        errors["sectors"] = "at least one sector (or GENERAL)"

    lo, hi = out.get("min_loan_inr"), out.get("max_loan_inr")
    if lo is not None and hi is not None and lo > hi:
        errors["max_loan_inr"] = "smaller than min_loan_inr"
    start, end = out.get("unavailable_from"), out.get("unavailable_until")
    if start and end and start > end:
        errors["unavailable_until"] = "before unavailable_from"
    return out, errors


def valid_code(code: str) -> bool:
    return bool(CODE_RE.match(code or ""))
