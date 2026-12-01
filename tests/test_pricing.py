"""Fee + GST, with a Pay now discount (app/services/pricing.py)."""

from app.core.config import ServiceConfig, Settings
from app.services.pricing import Price, joining_price, quote, service_price


def _settings(**kw) -> Settings:
    return Settings(_env_file=None, **kw)


GEO = ServiceConfig(code="GEO", name="Geo", fee=500)
DPR = ServiceConfig(code="DPR", name="DPR", fee=1000)


def test_pay_later_is_the_fee_plus_gst():
    p = service_price(DPR, "pay_later", _settings())
    assert (p.fee, p.discount, p.taxable, p.gst, p.total) == (1000, 0, 1000, 180, 1180)


def test_pay_now_discounts_the_fee_before_gst():
    p = service_price(DPR, "pay_now", _settings())
    assert (p.fee, p.discount, p.taxable, p.gst, p.total) == (1000, 100, 900, 162, 1062)


def test_the_joining_fee_is_taxed_and_rounded_half_up_but_not_discounted():
    s = _settings()
    # 295 * 18% = 53.1 -> 53
    assert joining_price("pay_now", s) == Price(295, 0, 53)
    assert joining_price("pay_later", s).total == 348


def test_the_joining_fee_discount_is_a_setting():
    s = _settings(pay_now_discount_on_joining_fee=True)
    # 295 - 29.5 -> 30 off = 265; 265 * 18% = 47.7 -> 48
    assert joining_price("pay_now", s) == Price(295, 30, 48)
    assert joining_price("pay_later", s) == Price(295, 0, 53)


def test_rates_come_from_config():
    s = _settings(gst_percent=12, pay_now_discount_percent=0)
    assert service_price(DPR, "pay_now", s).total == 1120
    assert service_price(DPR, "pay_later", s).total == 1120


def test_a_quote_sums_its_lines():
    s = _settings()
    q = quote([GEO, DPR], "pay_now", s, first_payment=True)
    assert q.amount == 531 + 1062 + 348
    assert q.total == Price(500 + 1000 + 295, 50 + 100, 81 + 162 + 53)
    assert quote([GEO], "pay_later", s, first_payment=False).amount == 590


def test_the_catalog_lists_both_prices(client):
    body = client.get("/api/v1/services").json()
    assert body["pricing"] == {
        "gst_percent": 18,
        "gst_label": "GST",
        "pay_now_discount_percent": 10,
        "pay_now_discount_on_joining_fee": False,
    }
    assert body["joining_fee_prices"]["pay_later"]["total"] == 348
    geo = next(x for x in body["services"] if x["code"] == "GEO_CHECK")
    assert geo["prices"]["pay_now"]["total"] == 531
    assert geo["prices"]["pay_later"]["total"] == 590


def test_joining_now_prices_the_joining_fee_now_and_the_services_later():
    s = _settings()
    q = quote([GEO, DPR], "joining_now", s, first_payment=True)
    assert (q.paid_now, q.paid_later) == (348, 590 + 1180)
    # Without a joining fee left to pay it is plain Pay later.
    q = quote([GEO], "joining_now", s, first_payment=False)
    assert (q.choice, q.paid_now, q.paid_later) == ("pay_later", 0, 590)
