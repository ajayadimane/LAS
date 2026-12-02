"""app/clients/fx_client.py: live USD->INR with a fixed-rate fallback."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
import pytest
import respx

from app.clients import fx_client

URL = "https://fx.test/v1/latest?base=USD&symbols=INR"


def _settings(**over):
    base = dict(
        dpr_usd_to_inr_source_url=URL,
        dpr_usd_to_inr_refresh_hours=6.0,
        dpr_usd_to_inr_max_age_hours=72.0,
        dpr_usd_to_inr=88.0,
    )
    base.update(over)
    return SimpleNamespace(**base)


@pytest.fixture(autouse=True)
def _reset():
    fx_client.reset()
    yield
    fx_client.reset()


def _refresh(settings):
    async def go():
        async with httpx.AsyncClient() as http:
            await fx_client.refresh_usd_to_inr(http, settings)

    asyncio.run(go())


@respx.mock
def test_live_rate_replaces_fixed_one():
    respx.get(URL).respond(
        json={
            "amount": 1.0,
            "base": "USD",
            "date": "2026-12-01",
            "rates": {"INR": 92.5},
        }
    )
    s = _settings()
    assert fx_client.usd_to_inr(s) == 88.0  # nothing fetched yet
    _refresh(s)
    assert fx_client.usd_to_inr(s) == 92.5


@respx.mock
def test_refresh_is_throttled():
    route = respx.get(URL).respond(json={"rates": {"INR": 92.5}})
    s = _settings()
    _refresh(s)
    _refresh(s)
    assert route.call_count == 1


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503),
        httpx.Response(200, json={"rates": {}}),
        httpx.Response(200, json={"rates": {"INR": 0.01}}),
        httpx.Response(200, text="not json"),
    ],
)
def test_bad_feed_falls_back_to_fixed_rate(response):
    respx.get(URL).mock(return_value=response)
    s = _settings()
    _refresh(s)
    assert fx_client.usd_to_inr(s) == 88.0


@respx.mock
def test_failed_refresh_keeps_last_good_rate(monkeypatch):
    route = respx.get(URL)
    route.side_effect = [
        httpx.Response(200, json={"rates": {"INR": 92.5}}),
        httpx.ConnectError("down"),
    ]
    s = _settings(dpr_usd_to_inr_refresh_hours=0.000001)
    _refresh(s)
    _refresh(s)
    assert route.call_count == 2
    assert fx_client.usd_to_inr(s) == 92.5


@respx.mock
def test_stale_live_rate_falls_back(monkeypatch):
    respx.get(URL).respond(json={"rates": {"INR": 92.5}})
    s = _settings(dpr_usd_to_inr_max_age_hours=1.0)
    _refresh(s)
    real = fx_client.time.monotonic
    monkeypatch.setattr(fx_client.time, "monotonic", lambda: real() + 2 * 3600)
    assert fx_client.usd_to_inr(s) == 88.0


def test_no_source_url_means_fixed_rate_only():
    s = _settings(dpr_usd_to_inr_source_url="", dpr_usd_to_inr=None)
    _refresh(s)  # no HTTP call at all (respx not active: would raise if made)
    assert fx_client.usd_to_inr(s) is None
