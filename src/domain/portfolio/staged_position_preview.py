"""Ordered, hypothetical spot adjustments; original snapshot facts remain immutable."""

from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_DOWN, Decimal, localcontext
from typing import Any

from domain.common.enums import Market
from domain.common.errors import DataContractError
from domain.instruments.models import Instrument
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import (
    HUNDRED,
    ZERO,
    calculate_position_preview,
    position_preview_precision,
    validate_position_preview_inputs,
)


@dataclass(frozen=True)
class PositionStage:
    price: Decimal
    target_percent: Decimal
    stress_price: Decimal | None = None
    condition: str = ""


def calculate_staged_position_preview(
    snapshot: AccountSnapshot,
    instrument: Instrument,
    *,
    stages: tuple[PositionStage, ...],
    now: datetime,
) -> dict[str, Any]:
    if not 1 <= len(stages) <= 3:
        raise DataContractError("One to three ordered stages are required")
    with localcontext() as context:
        context.prec = position_preview_precision(
            snapshot,
            instrument,
            *(
                value
                for stage in stages
                for value in (stage.price, stage.target_percent, stage.stress_price)
            ),
        )
        return _calculate_staged_position_preview(snapshot, instrument, stages=stages, now=now)


def _calculate_staged_position_preview(
    snapshot: AccountSnapshot,
    instrument: Instrument,
    *,
    stages: tuple[PositionStage, ...],
    now: datetime,
) -> dict[str, Any]:
    for stage in stages:
        if not isinstance(stage.condition, str) or len(stage.condition) > 1000:
            raise DataContractError("Stage condition must be bounded plain text")
        validate_position_preview_inputs(stage.price, stage.target_percent, stage.stress_price)
    # Only the first stage needs the original-snapshot assessment. Later stages
    # calculate from the preceding hypothetical position and balance.
    first = stages[0]
    original = calculate_position_preview(
        snapshot, instrument, price=first.price, target_percent=first.target_percent,
        stress_price=first.stress_price, now=now,
    )
    account = original["account"]
    stage_only_warnings = {
        "ACTION_TRADE_UNIT_UNKNOWN",
        "CASH_AND_FUNDING_UNKNOWN",
        "EXCEEDS_BOOK_CASH_NO_FINANCING",
        "SELLABLE_QUANTITY_UNKNOWN",
        "EXCEEDS_SELLABLE_QUANTITY",
        "RESIDUAL_SHARES_NOT_LIQUIDATED",
    }
    warnings = [code for code in original["warning_codes"] if code not in stage_only_warnings]
    warnings += ["ORDERED_STAGES_ASSUMED_NOT_TRIGGERED", "NEW_SHARES_NOT_ASSUMED_SETTLED"]
    result: dict[str, Any] = {
        "account": account,
        "snapshot_id": snapshot.snapshot_id,
        "instrument_id": instrument.instrument_id,
        "stages": [],
        "execution_effect": False,
        "basis": "ORDERED_ONE_ACCOUNT_HYPOTHETICAL_STAGES",
        "status": "UNAVAILABLE",
        "warning_codes": warnings,
        "total_delta_value": None,
        "final_quantity": None,
        "final_cash": None,
    }
    quantity = account["quantity"]
    net_assets = snapshot.native_net_assets
    remaining = (
        net_assets - account["market_value"]
        if net_assets is not None and account["market_value"] is not None
        else None
    )
    cash = snapshot.native_book_cash
    sellable = account["sellable_quantity"]
    # A proven empty position has no original shares available to sell. Purchased
    # shares never replenish this budget because settlement is unknown.
    if quantity == ZERO:
        sellable = ZERO
    elif sellable is not None and quantity is not None:
        sellable = min(sellable, quantity)
    cumulative = ZERO
    blocked = original["status"] == "UNAVAILABLE"
    for index, stage in enumerate(stages):
        inputs = {
            "price": stage.price,
            "target_percent": stage.target_percent,
            "stress_price": stage.stress_price,
            "condition": stage.condition,
        }
        row: dict[str, Any] = {
            "index": index + 1,
            "inputs": inputs,
            "status": "UNAVAILABLE",
            "before": None,
            "after": None,
            "revalued_nav": None,
            "theoretical_target_quantity": None,
            "theoretical_delta_quantity": None,
            "theoretical_delta_value": None,
            "delta_quantity": None,
            "delta_value": None,
            "total_delta_value": None,
            "cash_deficit": None,
            "original_sellable_remaining": sellable,
            "trade_unit": None,
            "trade_unit_basis": "UNKNOWN",
            "warning_codes": [],
        }
        result["stages"].append(row)
        if blocked:
            row["warning_codes"] = ["PREVIOUS_STAGE_UNAVAILABLE"] if index else warnings
            continue
        assert quantity is not None and remaining is not None
        nav = remaining + quantity * stage.price
        if nav <= ZERO:
            row["warning_codes"] = ["REVALUED_NAV_OR_MARKET_VALUE_INVALID"]
            blocked = True
            continue

        def column(
            q: Decimal,
            cash_value: Decimal | None,
            rest: Decimal,
            stage: PositionStage = stage,
            nav: Decimal = nav,
        ) -> dict[str, Any]:
            loss = (
                q * (stage.price - stage.stress_price) if stage.stress_price is not None else None
            )
            return {
                "quantity": q,
                "market_value": q * stage.price,
                "weight_percent": q * stage.price / nav * HUNDRED,
                "cash": cash_value,
                "remaining_value": rest,
                "stress_loss": loss,
                "stress_percent": loss / nav * HUNDRED if loss is not None else None,
            }

        target = nav * stage.target_percent / HUNDRED / stage.price
        theoretical = target - quantity
        row.update(
            before=column(quantity, cash, remaining),
            revalued_nav=nav,
            theoretical_target_quantity=target,
            theoretical_delta_quantity=theoretical,
            theoretical_delta_value=theoretical * stage.price,
        )
        unit = Decimal(1) if instrument.market is Market.US else None
        if unit is None and theoretical != ZERO:
            row.update(status="THEORETICAL_ONLY", warning_codes=["ACTION_TRADE_UNIT_UNKNOWN"])
            blocked = True
            continue
        delta = (theoretical / unit).to_integral_value(rounding=ROUND_DOWN) * unit if unit else ZERO
        cost = delta * stage.price
        quantity += delta
        remaining -= cost
        cumulative += cost
        cash = cash - cost if cash is not None else None
        stage_warnings = row["warning_codes"]
        if cash is None:
            stage_warnings.append("CASH_AND_FUNDING_UNKNOWN")
        elif cash < ZERO:
            stage_warnings.append("EXCEEDS_BOOK_CASH_NO_FINANCING")
        if delta < ZERO:
            if sellable is None:
                stage_warnings.append("SELLABLE_QUANTITY_UNKNOWN")
            else:
                if -delta > sellable:
                    stage_warnings.append("EXCEEDS_SELLABLE_QUANTITY")
                sellable = max(ZERO, sellable + delta)
        if stage.target_percent == ZERO and quantity > ZERO:
            stage_warnings.append("RESIDUAL_SHARES_NOT_LIQUIDATED")
        row.update(
            status="CALCULATED",
            after=column(quantity, cash, remaining),
            delta_quantity=delta,
            delta_value=cost,
            total_delta_value=cumulative,
            cash_deficit=max(ZERO, -cash) if cash is not None else None,
            original_sellable_remaining=sellable,
            trade_unit=unit,
            trade_unit_basis="US_STANDARD_WHOLE_SHARE_SIMULATION" if unit else "NO_CHANGE",
        )
    if not blocked:
        result.update(
            status="CALCULATED",
            total_delta_value=cumulative,
            final_quantity=quantity,
            final_cash=cash,
        )
    elif any(row["status"] != "UNAVAILABLE" for row in result["stages"]):
        result["status"] = "PARTIAL"
    return result
