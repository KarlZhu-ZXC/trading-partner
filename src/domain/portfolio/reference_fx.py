"""Current reference-rate display of a native budget, rounded only at presentation."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_EVEN, Decimal, localcontext

from domain.common.errors import DataContractError


@dataclass(frozen=True, slots=True)
class ReferenceFx:
    rate_date: date
    observed_at: datetime
    usd_per_eur: Decimal
    cny_per_eur: Decimal
    hkd_per_eur: Decimal | None = None

    def convert(self, amount: Decimal | None, currency: str, target: str) -> Decimal | None:
        rates = {"USD": self.usd_per_eur, "CNY": self.cny_per_eur, "EUR": Decimal(1)}
        if self.hkd_per_eur is not None:
            rates["HKD"] = self.hkd_per_eur
        if currency not in rates or target not in rates:
            raise DataContractError("Unsupported reference currency")
        if amount is None:
            return None
        with localcontext() as ctx:
            ctx.prec = max(40, amount.adjusted() + 32, len(amount.as_tuple().digits) + 32)
            return (amount * rates[target] / rates[currency]).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_EVEN
            )
