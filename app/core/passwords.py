"""Temporary passwords for logins we create on a customer's behalf."""

import secrets

# No 0/O, 1/l/I: the BD may read the password out or copy it by hand.
_UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ"
_LOWER = "abcdefghijkmnopqrstuvwxyz"
_DIGITS = "23456789"
_SYMBOLS = "@#$%"
_ALL = _UPPER + _LOWER + _DIGITS + _SYMBOLS


def temporary_password(length: int = 12, *, numeric: bool = False) -> str:
    """A random password with at least one character of each class, or
    (`numeric`) digits only (user, 2026-12-01: easy to type on a phone).

    Uses `secrets`, never `random`. Never log the result.
    """
    if numeric:
        if length < 4:
            raise ValueError("length must be at least 4")
        while True:
            p = "".join(secrets.choice("0123456789") for _ in range(length))
            if not _trivial(p):
                return p
    if length < 4:
        raise ValueError("length must be at least 4")
    chars = [secrets.choice(cls) for cls in (_UPPER, _LOWER, _DIGITS, _SYMBOLS)]
    chars += [secrets.choice(_ALL) for _ in range(length - len(chars))]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def _trivial(digits: str) -> bool:
    """One repeated digit, or a run up or down (1234..., 9876...)."""
    steps = {int(b) - int(a) for a, b in zip(digits, digits[1:], strict=False)}
    return steps <= {0} or steps == {1} or steps == {-1}
