"""Normalized annual diluted-EPS multiple scenarios; never enterprise value."""

from dataclasses import dataclass
from decimal import ROUND_HALF_EVEN, Decimal, localcontext
from typing import Final

from domain.common.errors import DataContractError

METHOD = "normalized_diluted_eps_pe_v1"


@dataclass(frozen=True)
class ValuationAssumptions:
    normalization_factor: Decimal
    normalization_step: Decimal
    pe_multiple: Decimal
    pe_step: Decimal
    business_model: str
    rationale: str

    def __post_init__(self) -> None:
        values = (
            self.normalization_factor,
            self.normalization_step,
            self.pe_multiple,
            self.pe_step,
        )
        if any(not isinstance(v, Decimal) or not v.is_finite() for v in values):
            raise DataContractError("Assumptions must be finite decimals")
        if self.business_model != "operating_company":
            raise DataContractError("Only ordinary operating companies are supported")
        if not self.rationale.strip() or len(self.rationale) > 2000:
            raise DataContractError("Explain the user assumptions")
        if not 0 <= self.normalization_step < self.normalization_factor <= 5:
            raise DataContractError("Normalization and sensitivity must remain positive and <= 5")
        if self.normalization_factor + self.normalization_step > 5:
            raise DataContractError("Normalization sensitivity exceeds 5")
        if not 0 <= self.pe_step < self.pe_multiple <= 100:
            raise DataContractError("P/E and sensitivity must remain positive and <= 100")
        if self.pe_multiple + self.pe_step > 100:
            raise DataContractError("P/E sensitivity exceeds 100")


def calculate_eps_multiple(eps: Decimal, assumptions: ValuationAssumptions) -> dict[str, object]:
    if not isinstance(eps, Decimal) or not eps.is_finite() or not 0 < eps <= 1_000_000:
        raise DataContractError("Positive annual diluted EPS is required")
    with localcontext() as context:
        context.prec = 40

        def wire(value: Decimal) -> str:
            return format(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_EVEN), "f")

        factors = [
            assumptions.normalization_factor + i * assumptions.normalization_step
            for i in (-1, 0, 1)
        ]
        multiples = [assumptions.pe_multiple + i * assumptions.pe_step for i in (-1, 0, 1)]
        return {
            "method": METHOD,
            "normalized_eps": wire(eps * assumptions.normalization_factor),
            "per_share_value": wire(
                eps * assumptions.normalization_factor * assumptions.pe_multiple
            ),
            "sensitivity": [
                {
                    "normalization_factor": str(f),
                    "pe_multiple": str(m),
                    "per_share_value": wire(eps * f * m),
                }
                for f in factors
                for m in multiples
            ],
            "value_basis": "USD per diluted share; as-reported annual EPS basis",
            "enterprise_value": None,
            "aggregate_equity_value": None,
        }


DCF_METHOD = "operating_cash_less_capex_per_share_dcf_v1"
BANK_BOOK_METHOD: Final = "bank_common_book_price_to_book_v1"
INSURANCE_BOOK_METHOD = "insurance_common_book_price_to_book_v1"
INSURANCE_EX_AOCI_METHOD = "insurance_common_book_excluding_aoci_price_to_book_v1"
REIT_FFO_METHOD = "reit_reported_diluted_ffo_multiple_v1"


def calculate_common_book(
    parent_equity: Decimal,
    preferred: Decimal,
    common_shares: Decimal,
    multiple: Decimal,
    step: Decimal,
    *,
    method: str = BANK_BOOK_METHOD,
    aoci: Decimal | None = None,
) -> dict[str, object]:
    if not all(v.is_finite() for v in (parent_equity, preferred, common_shares, multiple, step)):
        raise DataContractError("Book values and multiples must be finite")
    if not parent_equity > preferred >= 0 or common_shares < 1:
        raise DataContractError("Positive common equity and period-end common shares are required")
    with localcontext() as ctx:
        ctx.prec = 50
        common_equity = parent_equity - preferred
        basis = "USD per fiscal year-end common share; reported common book"
        if method == INSURANCE_EX_AOCI_METHOD:
            if aoci is None or not aoci.is_finite():
                raise DataContractError("Reported accumulated other comprehensive income required")
            common_equity -= aoci
            basis = "USD per fiscal year-end common share; common book excluding all reported AOCI"
        return calculate_reported_multiple(
            common_equity / common_shares, multiple, step, method=method,
            metric_key="common_book_per_share",
            multiple_key="pb_multiple", max_multiple=20,
            basis=basis,
        )


def calculate_reported_multiple(
    value: Decimal,
    multiple: Decimal,
    step: Decimal,
    *,
    method: str,
    metric_key: str,
    multiple_key: str,
    max_multiple: int,
    basis: str,
) -> dict[str, object]:
    if not value.is_finite() or not 0 < value <= 1_000_000:
        raise DataContractError("A supported positive per-share value is required")
    if not 0 <= step < multiple or multiple + step > max_multiple:
        raise DataContractError(f"All multiples must remain positive and at most {max_multiple}")
    with localcontext() as ctx:
        ctx.prec = 50
        def wire(value: Decimal) -> str:
            return format(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_EVEN), "f")

        return {
            "method": method,
            metric_key: wire(value),
            "per_share_value": wire(value * multiple),
            "sensitivity": [
                {multiple_key: str(case), "per_share_value": wire(value * case)}
                for case in (multiple - step, multiple, multiple + step)
            ],
            "value_basis": basis,
            "enterprise_value": None,
            "aggregate_equity_value": None,
        }


def calculate_cash_flow_dcf(
    operating_cash: Decimal,
    capex: Decimal,
    shares: Decimal,
    *,
    growth_percent: Decimal,
    discount_percent: Decimal,
    terminal_percent: Decimal,
) -> dict[str, object]:
    """Five annual equity cash flows with an explicitly assumed zero net borrowing policy."""
    if any(not v.is_finite() or v.adjusted() > 24 for v in (operating_cash, capex, shares)):
        raise DataContractError("Cash-flow facts exceed the supported range")
    if not operating_cash > capex >= 0 or shares < 1:
        raise DataContractError("Positive cash after capital spending and shares are required")
    if not (
        -50 <= growth_percent <= 50
        and -5 <= terminal_percent <= 5
        and 1 < discount_percent <= 50
        and discount_percent - 1 > terminal_percent + 1
    ):
        raise DataContractError("All sensitivity cases require discount above terminal growth")

    with localcontext() as ctx:
        ctx.prec = 50
        initial = (operating_cash - capex) / shares
        annual = [initial * (1 + growth_percent / 100) ** year for year in range(1, 6)]

        def wire(value: Decimal) -> str:
            return format(value.quantize(Decimal("0.0001"), rounding=ROUND_HALF_EVEN), "f")

        def value(discount: Decimal, terminal: Decimal) -> str:
            factor = 1 + discount / 100
            terminal_value = annual[-1] * (1 + terminal / 100) / ((discount - terminal) / 100)
            pv = sum(cash / factor**year for year, cash in enumerate(annual, start=1))
            return wire(pv + terminal_value / factor**5)

        return {
            "method": DCF_METHOD,
            "starting_cash_per_share": wire(initial),
            "annual_cash_per_share": [wire(cash) for cash in annual],
            "per_share_value": value(discount_percent, terminal_percent),
            "value_basis": "USD per fiscal year-end common share; constant share-count scenario",
            "sensitivity": [
                {
                    "discount_percent": str(d),
                    "terminal_percent": str(g),
                    "per_share_value": value(d, g),
                }
                for d in (discount_percent - 1, discount_percent, discount_percent + 1)
                for g in (terminal_percent - 1, terminal_percent, terminal_percent + 1)
            ],
            "enterprise_value": None,
            "aggregate_equity_value": None,
        }
