"""Exact Moomoo market/symbol evidence carried by an Observation revision."""

from collections.abc import Callable, Sequence

from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError
from domain.common.values import parse_instrument_id

_MARKETS = {"US": Market.US, "SH": Market.A_SHARE, "SZ": Market.A_SHARE}
_HISTORICAL_ASSETS = {AssetType.EQUITY, AssetType.ETF, AssetType.INDEX}


def moomoo_revision_symbol(codes: tuple[str, ...]) -> tuple[Market, str] | None:
    if len(codes) != 1:
        return None
    prefix, _, symbol = codes[0].strip().upper().partition(".")
    market = _MARKETS.get(prefix)
    if market is None or not symbol:
        return None
    return market, f"{symbol}.{prefix}" if market is Market.A_SHARE else symbol


def current_moomoo_binding(instrument_id: str | None, codes: tuple[str, ...]) -> str | None:
    if instrument_id is None or not codes:
        return instrument_id
    try:
        _, market, symbol = parse_instrument_id(instrument_id)
    except DataContractError:
        # Older observations may contain HK identities outside the market master.
        _, _, symbol = instrument_id.partition(":HK:")
        if symbol and codes[0].strip().upper() == f"HK.{symbol.upper()}":
            return instrument_id
        return None
    # The desktop adapter selects its first mapped code as the primary binding.
    if moomoo_revision_symbol(codes[:1]) == (market, symbol.upper()):
        return instrument_id
    return None


def moomoo_code_for_instrument(instrument_id: str) -> str | None:
    try:
        _, market, symbol = parse_instrument_id(instrument_id)
    except DataContractError:
        return None
    if market is Market.US:
        return f"US.{symbol.upper()}"
    code, _, prefix = symbol.upper().rpartition(".")
    if market is Market.A_SHARE and code and prefix in {"SH", "SZ"}:
        return f"{prefix}.{code}"
    return None


def resolve_moomoo_binding(
    current_instrument_id: str | None,
    codes: tuple[str, ...],
    find_ids: Callable[[Market, str], Sequence[str]] | None,
) -> str | None:
    current = current_moomoo_binding(current_instrument_id, codes)
    recorded = moomoo_revision_symbol(codes)
    if current is not None or recorded is None or find_ids is None:
        return current
    matches = find_ids(*recorded)
    if len(matches) != 1:
        return None
    asset, market, symbol = parse_instrument_id(matches[0])
    return matches[0] if asset in _HISTORICAL_ASSETS and (market, symbol) == recorded else None
