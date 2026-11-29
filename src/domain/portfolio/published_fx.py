"""Historic reference rates from the dated original EU Official Journal issue."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, localcontext
from zoneinfo import ZoneInfo

from domain.common.time import require_aware_datetime

REFERENCE_CURRENCIES = frozenset({"EUR", "USD", "CNY", "HKD"})
JOURNAL_ZONE = ZoneInfo("Europe/Brussels")
MAX_FIX_AGE_DAYS = 7


@dataclass(frozen=True, slots=True)
class PublishedFx:
    document: str
    source_url: str
    sha256: str
    rate_date: date
    published_on: date
    observed_at: datetime
    units_per_eur: tuple[tuple[str, Decimal], ...]

    def source_receipt(self) -> dict[str, object]:
        return {
            "version": self.sha256,
            "document": self.document,
            "source_url": self.source_url,
            "rate_date": self.rate_date,
            "published_on": self.published_on,
            "observed_at": self.observed_at,
            "units_per_eur": {"EUR": Decimal(1), **dict(self.units_per_eur)},
        }

    def convert(self, amount: Decimal, currency: str, target: str) -> Decimal | None:
        rates = dict(self.units_per_eur)
        rates["EUR"] = Decimal(1)
        if currency not in rates or target not in rates:
            return None
        with localcontext() as ctx:
            # Keep precision through the return calculation, including fractional cents.
            ctx.prec = max(50, len(amount.as_tuple().digits) + 32)
            return amount * rates[target] / rates[currency]


@dataclass(frozen=True, slots=True)
class PublishedFxCoverage:
    rates: Mapping[date, PublishedFx]
    gaps: Mapping[date, str]

    def visible(self, day: date) -> PublishedFx | None:
        notice = self.rates.get(day)
        if (
            notice is not None
            and notice.rate_date <= notice.published_on < day
            and (day - notice.rate_date).days <= MAX_FIX_AGE_DAYS
        ):
            return notice
        return None


def publication_day(at: datetime) -> date:
    return require_aware_datetime(at, field_name="event_at").astimezone(JOURNAL_ZONE).date()
