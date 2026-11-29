"""Shared synthetic instruments, saved account and budget service for portfolio previews."""

from dataclasses import replace
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

from application.services.portfolio_budget_service import PortfolioBudgetService
from domain.common.enums import AssetType, Market, VendorId
from domain.instruments.models import Instrument
from domain.portfolio.budget_preview import BudgetBuy
from domain.portfolio.enums import AccountEnvironment, AccountPositionSide
from domain.portfolio.models import AccountPosition, AccountSnapshot

D = Decimal
NOW = datetime(2026, 10, 23, tzinfo=UTC)
ONE = Instrument(
    "equity:US:BUD1",
    "BUD1",
    "Synthetic One",
    Market.US,
    "NASDAQ",
    "USD",
    "America/New_York",
    AssetType.EQUITY,
)
TWO = replace(
    ONE, instrument_id="etf:US:BUD2", symbol="BUD2", name="Synthetic Two", asset_type=AssetType.ETF
)


def holding(instrument=ONE, quantity="10", price="100"):
    return AccountPosition(
        instrument.instrument_id,
        AccountPositionSide.LONG,
        D(quantity),
        None,
        None,
        None,
        D(price),
        NOW,
        D(quantity) * D(price),
        None,
        None,
        instrument.currency,
    )


def snapshot(**changes):
    return replace(
        AccountSnapshot(
            "snapshot_budget_synthetic",
            "synthetic-budget",
            VendorId.SCHWAB,
            AccountEnvironment.REAL,
            "USD",
            NOW,
            NOW,
            D("1500"),
            None,
            D("10000"),
            None,
            (holding(), holding(TWO, "20", "50")),
            (),
            False,
            (),
        ),
        **changes,
    )


def buy(instrument=ONE, price="100", quantity="10"):
    return BudgetBuy(instrument, D(price), D(quantity))


def service_fixture():
    snapshots, uow = Mock(), MagicMock()
    snapshots.latest_accounts.return_value = (snapshot(),)
    snapshots.get_account.return_value = snapshot()
    snapshots.get_accounts.return_value = {snapshot().snapshot_id: snapshot()}
    instruments = {i.instrument_id: i for i in (ONE, TWO)}
    uow.__enter__.return_value = uow
    uow.instruments.get_by_id.side_effect = instruments.get
    uow.instruments.find_by_symbol.return_value = (ONE,)
    uow.instruments.search_name.return_value = (ONE, TWO)
    service = PortfolioBudgetService(snapshots, lambda: uow, SimpleNamespace(now=lambda: NOW))
    return service, snapshots, uow


def payload(**changes):
    return {
        "snapshot_id": "snapshot_budget_synthetic",
        "provider": "schwab",
        "environment": "real",
        "account_ref": "synthetic-budget",
        "items": [{"instrument_id": ONE.instrument_id, "price": "100", "quantity": "2"}],
        **changes,
    }
