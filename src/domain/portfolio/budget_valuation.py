"""Common saved-account valuation used by simultaneous budgets and independent alternatives."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal

from domain.common.enums import AssetType, Market, VendorId
from domain.common.errors import DataContractError
from domain.instruments.models import Instrument
from domain.portfolio.enums import AccountPositionSide
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import positions_complete

ZERO = Decimal(0)
UNVERIFIED_FUNDS_CURRENCY = "MOOMOO_FUNDS_REPORT_CURRENCY_UNVERIFIED"


def budget_book_cash(snapshot: AccountSnapshot) -> Decimal | None:
    if UNVERIFIED_FUNDS_CURRENCY not in snapshot.warning_codes:
        return snapshot.cash
    if snapshot.funds_details is None:
        return None
    return next(
        (row.cash for row in snapshot.funds_details.native_cash
         if row.currency == snapshot.base_currency.upper()),
        None,
    )


def require_positive_decimal(value: Decimal) -> None:
    if (
        type(value) is not Decimal
        or not value.is_finite()
        or value <= ZERO
        or value.adjusted() > 15
        or int(value.as_tuple().exponent) < -12
        or len(value.as_tuple().digits) > 28
    ):
        raise DataContractError("Expected a bounded positive decimal")


@dataclass(frozen=True, slots=True)
class BudgetValuation:
    """One shared hypothetical price, without inventing an account transaction."""

    instrument: Instrument
    price: Decimal

    def __post_init__(self) -> None:
        if not isinstance(self.instrument, Instrument):
            raise DataContractError("A budget valuation requires an exact Instrument")
        require_positive_decimal(self.price)


def snapshot_warnings(snapshot: AccountSnapshot, now: datetime) -> list[str]:
    warnings: list[str] = []
    if now - snapshot.account_as_of > timedelta(days=1):
        warnings.append("ACCOUNT_SNAPSHOT_OLDER_THAN_24H")
    if snapshot.open_orders:
        warnings.append("OPEN_ORDERS_NOT_ASSUMED_FILLED")
    if snapshot.provider not in {VendorId.SCHWAB, VendorId.MOOMOO} or any(
        "OPEN_ORDER" in code for code in snapshot.warning_codes
    ):
        warnings.append("OPEN_ORDER_COVERAGE_UNKNOWN")
    if any(p.instrument_id.startswith("option:") for p in snapshot.positions):
        warnings.append("OPTIONS_NOT_REVALUED_OR_RISK_ASSESSED")
    return warnings


def budget_instrument_supported(instrument: Instrument) -> bool:
    return instrument.asset_type in {AssetType.EQUITY, AssetType.ETF} and instrument.market in {
        Market.US, Market.A_SHARE,
    }


def revalued_nav(
    snapshot: AccountSnapshot, valuations: dict[str, BudgetValuation], now: datetime
) -> tuple[Decimal | None, list[str]]:
    """Value held instruments once at the shared prices, preserving missing-data reasons."""
    blockers: list[str] = []
    if any(not budget_instrument_supported(b.instrument) for b in valuations.values()):
        blockers.append("INSTRUMENT_OUT_OF_SCOPE")
    if any(
        b.instrument.currency.upper() != snapshot.base_currency.upper() for b in valuations.values()
    ) or any(p.currency.upper() != snapshot.base_currency.upper() for p in snapshot.positions):
        blockers.append("CURRENCY_MISMATCH_NO_FX")
    if any(p.side is not AccountPositionSide.LONG for p in snapshot.positions):
        blockers.append("SHORT_POSITION_OUT_OF_SCOPE")
    if (
        not positions_complete(snapshot)
        or any(not positions_complete(snapshot, b.instrument) for b in valuations.values())
        or (snapshot.degraded and not snapshot.warning_codes)
    ):
        blockers.append("POSITION_COVERAGE_UNKNOWN")
    if snapshot.net_assets is None or UNVERIFIED_FUNDS_CURRENCY in snapshot.warning_codes:
        blockers.append("NET_ASSETS_UNAVAILABLE")
    if any(p.market_value is None for p in snapshot.positions):
        blockers.append("POSITION_MARKET_VALUE_UNAVAILABLE")
    if any(p.market_value is not None and p.market_value < ZERO for p in snapshot.positions):
        blockers.append("REVALUED_NAV_OR_MARKET_VALUE_INVALID")
    if (
        snapshot.account_as_of > now
        or snapshot.fetched_at > now
        or any(
            p.market_price_at is not None and p.market_price_at > now for p in snapshot.positions
        )
    ):
        blockers.append("ACCOUNT_SNAPSHOT_IN_FUTURE")
    if blockers:
        return None, blockers
    assert snapshot.net_assets is not None
    holdings = {p.instrument_id: p for p in snapshot.positions}
    nav = snapshot.net_assets
    for key, valuation in valuations.items():
        position = holdings.get(key)
        if position is not None:
            assert position.market_value is not None
            nav += position.quantity * valuation.price - position.market_value
    if nav <= ZERO:
        return None, ["REVALUED_NAV_OR_MARKET_VALUE_INVALID"]
    return nav, []
