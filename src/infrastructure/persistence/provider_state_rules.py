"""Persistence-boundary rules shared by the SQL and in-memory provider stores."""

from __future__ import annotations

import json

from application.dto.provider_state import CacheEntry, ProviderHealthSnapshot
from application.ports.secret_redactor import SecretRedactor
from domain.common.enums import CircuitState, DataCategory, HealthState, VendorId
from domain.common.errors import DataContractError
from domain.common.time import require_aware_datetime
from domain.providers.cache_key import require_cache_key_matches_fields


def validated_cache_payload(key: str, entry: CacheEntry, secret_redactor: SecretRedactor) -> str:
    # Key must be valid v1 and field-coherent with entry (no key echo).
    require_cache_key_matches_fields(
        key,
        entry_key=entry.key,
        market=entry.market,
        category=entry.category,
        instrument_id=entry.instrument_id,
        as_of=entry.as_of,
    )
    # Re-validate aware timestamps at the persistence boundary.
    require_aware_datetime(entry.as_of, field_name="as_of")
    require_aware_datetime(entry.fetched_at, field_name="fetched_at")
    require_aware_datetime(entry.expires_at, field_name="expires_at")

    redact_error_type: str | None = None
    redacted: str | None = None
    try:
        redacted = secret_redactor.redact_text(entry.payload_json)
    except Exception as exc:  # noqa: BLE001 — safe typed wrap
        redact_error_type = type(exc).__name__
    if redact_error_type is not None:
        raise DataContractError(
            "payload_json redaction failed",
            details={"field": "payload_json", "error_type": redact_error_type},
        )
    assert redacted is not None

    json_error_type: str | None = None
    try:
        json.loads(redacted)
    except json.JSONDecodeError as exc:
        json_error_type = type(exc).__name__
    if json_error_type is not None:
        raise DataContractError(
            "payload_json must remain valid JSON after redaction",
            details={"field": "payload_json", "error_type": json_error_type},
        )
    return redacted


def initial_health_snapshot(
    vendor: VendorId, category: DataCategory
) -> ProviderHealthSnapshot:
    return ProviderHealthSnapshot(
        vendor=vendor,
        category=category,
        state=HealthState.OK,
        success_count=0,
        failure_count=0,
        last_success_at=None,
        last_failure_at=None,
        last_error_code=None,
        circuit_state=CircuitState.CLOSED,
    )


def project_health_state(
    *, current: HealthState, circuit: CircuitState
) -> HealthState:
    """Apply circuit observation projection rules without wiping call history.

    - OPEN → health state at least ERROR
    - HALF_OPEN → if not ERROR then DEGRADED
    - CLOSED → leave call-result health state unchanged
    """
    if circuit is CircuitState.OPEN:
        return HealthState.ERROR
    if circuit is CircuitState.HALF_OPEN:
        if current is HealthState.ERROR:
            return HealthState.ERROR
        return HealthState.DEGRADED
    # CLOSED: do not automatically erase recent success/failure projection.
    return current
