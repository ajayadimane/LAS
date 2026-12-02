"""USD -> INR exchange rate for pricing DPR runs in rupees (run_cost.to_inr).

Read from a public reference-rate feed (DPR_USD_TO_INR_SOURCE_URL, default
Frankfurter: ECB reference rates, no API key, updated once per working day;
nothing about us or our users is sent). The DPR worker refreshes it at most
every DPR_USD_TO_INR_REFRESH_HOURS and keeps the last good rate in memory.

usd_to_inr() is what a run is priced at:
- the live rate, while it is younger than DPR_USD_TO_INR_MAX_AGE_HOURS;
- else the fixed DPR_USD_TO_INR (the fallback), which may be unset = None,
  and then the run stores cost_usd only, as before.
A failed fetch never fails a run: it is logged and the old rate stays.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

import httpx

from app.core.logging import get_logger

logger = get_logger(__name__)


@dataclass
class _Cached:
    rate: float
    fetched_at: float  # time.monotonic()
    as_of: str | None  # the feed's own date for the rate


_cache: _Cached | None = None
_last_attempt: float | None = None


def _parse_rate(body: dict) -> float:
    """Frankfurter / exchangerate-host style: {"rates": {"INR": 92.5}}."""
    rate = float(body["rates"]["INR"])
    if not 1 <= rate <= 1000:  # a broken feed, not a currency move
        raise ValueError(f"implausible USD->INR rate {rate}")
    return rate


async def refresh_usd_to_inr(http: httpx.AsyncClient, settings) -> None:
    """Fetch the rate if it is due. Cheap to call on every poll."""
    global _cache, _last_attempt
    url = getattr(settings, "dpr_usd_to_inr_source_url", "") or ""
    if not url:
        return
    now = time.monotonic()
    every = float(settings.dpr_usd_to_inr_refresh_hours) * 3600
    if _last_attempt is not None and now - _last_attempt < every:
        return
    _last_attempt = now
    started = time.monotonic()
    try:
        resp = await http.get(url, timeout=10.0)
        resp.raise_for_status()
        body = resp.json()
        rate = _parse_rate(body)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "fx_rate_fetch_failed error=%s keeping=%s",
            type(exc).__name__,
            _cache.rate if _cache else None,
        )
        return
    _cache = _Cached(rate=rate, fetched_at=now, as_of=body.get("date"))
    logger.info(
        "fx_rate_fetched usd_to_inr=%s as_of=%s duration_ms=%d",
        rate,
        _cache.as_of,
        (time.monotonic() - started) * 1000,
    )


def usd_to_inr(settings) -> float | None:
    """The rate to price a run at now: live if fresh, else the fixed one."""
    if _cache is not None:
        max_age = float(settings.dpr_usd_to_inr_max_age_hours) * 3600
        if time.monotonic() - _cache.fetched_at <= max_age:
            return _cache.rate
    return getattr(settings, "dpr_usd_to_inr", None)


def reset() -> None:
    """Forget the cached rate (tests)."""
    global _cache, _last_attempt
    _cache = None
    _last_attempt = None
