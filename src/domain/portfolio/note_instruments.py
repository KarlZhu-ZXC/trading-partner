"""Conservative, labelled option-symbol context; never an execution contract."""

from domain.common.errors import InvalidInstrument
from domain.instruments.normalize import read_us_option_series


def recorded_option_series(instrument_id: str) -> dict[str, str] | None:
    """Describe the saved code independently of which equity a contract relates to."""
    if not instrument_id.startswith("option:US:"):
        return None
    try:
        series = read_us_option_series(
            instrument_id.removeprefix("option:US:"), allow_compact_ledger=True,
        )
    except InvalidInstrument:
        return None
    return {
        "option_root": series.root,
        "expiration_date": series.expiration.isoformat(),
        "option_type": series.option_type,
        "strike": str(series.strike),
    }


def option_symbol_context(instrument_id: str, underlying_id: str) -> dict[str, object] | None:
    parts = underlying_id.split(":", 2)
    if len(parts) != 3 or parts[0] not in {"equity", "etf"} or parts[1] != "US":
        return None
    # A numeric root requires a saved underlying relation, even when its series is readable.
    if any(char.isdigit() for char in parts[2]):
        return None
    fields = recorded_option_series(instrument_id)
    if fields is None or fields["option_root"] != parts[2]:
        return None
    return {
        **fields,
        "underlying_instrument_id": underlying_id,
        "identity_basis": "CANONICAL_SYMBOL_DERIVED_UNVERIFIED",
        "terms_basis": "SYMBOL_HINTS_ONLY",
        "multiplier": None,
        "delta": None,
        "warning_codes": ["OPTION_CONTRACT_METADATA_UNVERIFIED"],
    }
