"""What a service costs (user, 2026-11-30).

    fee                       (config: ServiceConfig.fee, JOINING_FEE; before tax)
  - Pay now discount          (PAY_NOW_DISCOUNT_PERCENT of the fee; Pay later: 0)
  = taxable
  + GST                       (GST_PERCENT of the taxable amount)
  = total                     (what is charged, transferred and owed)

Every line (each service, the joining fee) is priced and rounded to whole
rupees on its own (half up), and a payment is the sum of its lines, so the
dashboard, the emails, the pool transfer and the Pay later dues always agree.
The joining fee gets the discount only if PAY_NOW_DISCOUNT_ON_JOINING_FEE.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from app.core.config import ServiceConfig, Settings

Mode = Literal["pay_now", "pay_later"]


@dataclass(frozen=True)
class Price:
    fee: int
    discount: int
    gst: int

    @property
    def taxable(self) -> int:
        return self.fee - self.discount

    @property
    def total(self) -> int:
        return self.taxable + self.gst

    def __add__(self, other: "Price") -> "Price":
        return Price(
            self.fee + other.fee,
            self.discount + other.discount,
            self.gst + other.gst,
        )


ZERO = Price(0, 0, 0)


def _percent(amount: int, percent: float) -> int:
    value = Decimal(amount) * Decimal(str(percent)) / Decimal(100)
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def price(
    fee: int, mode: Mode, settings: Settings, *, discountable: bool = True
) -> Price:
    discount = (
        _percent(fee, settings.pay_now_discount_percent)
        if mode == "pay_now" and discountable
        else 0
    )
    return Price(fee, discount, _percent(fee - discount, settings.gst_percent))


def service_price(service: ServiceConfig, mode: Mode, settings: Settings) -> Price:
    return price(service.fee, mode, settings)


def joining_price(mode: Mode, settings: Settings) -> Price:
    return price(
        settings.joining_fee,
        mode,
        settings,
        discountable=settings.pay_now_discount_on_joining_fee,
    )


@dataclass(frozen=True)
class Quote:
    """One payment: its services, plus the joining fee on the first."""

    services: tuple[tuple[ServiceConfig, Price], ...]
    joining: Price

    @property
    def total(self) -> Price:
        out = self.joining
        for _, p in self.services:
            out = out + p
        return out

    @property
    def amount(self) -> int:
        return self.total.total


def quote(
    services: Iterable[ServiceConfig],
    mode: Mode,
    settings: Settings,
    *,
    first_payment: bool,
) -> Quote:
    return Quote(
        services=tuple((s, service_price(s, mode, settings)) for s in services),
        joining=joining_price(mode, settings) if first_payment else ZERO,
    )
