"""Shared provider-envelope helpers for tool coordinators.

Coordinators aggregate Router execution results into ToolEnvelope values with
the same rules everywhere: worst-freshness across provider metas, deduplicated
warning codes with a domain-specific message, and redacted error mapping for
router failures and exceptions. Only that shared shape lives here; anything
coordinator-specific stays local.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from application.dto.error_mapper import to_error_info_from_exception
from application.dto.provider_routing import ProviderResultMeta, RouterExecutionResult
from application.dto.tool_envelope import SourceReference, ToolEnvelope, WarningInfo
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.secret_redactor import SecretRedactor
from domain.common.enums import Freshness, Market, SourceRole, VendorId
from domain.common.errors import DataContractError
from domain.common.ids import EntityIdPrefix
from domain.portfolio.models import AccountSnapshot

FRESHNESS_ORDER = {
    Freshness.FRESH: 0,
    Freshness.DELAYED: 1,
    Freshness.STALE: 2,
    Freshness.UNKNOWN: 3,
}


def provider_sources(*metas: ProviderResultMeta | None) -> tuple[SourceReference, ...]:
    return tuple(
        SourceReference(
            name=meta.vendor.value,
            role=meta.role,
            retrieved_at=meta.fetched_at,
            data_delay_seconds=meta.data_delay_seconds,
        )
        for meta in metas if meta is not None
    )


def account_snapshot_sources(snapshots: tuple[AccountSnapshot, ...]) -> tuple[SourceReference, ...]:
    """Describe each saved account provider in encounter order at its latest receipt."""
    primary = {VendorId.SCHWAB, VendorId.MOOMOO}
    return tuple(
        SourceReference(
            name=vendor.value,
            role=SourceRole.PRIMARY if vendor in primary else SourceRole.SUPPLEMENTAL,
            retrieved_at=max(item.fetched_at for item in snapshots if item.provider is vendor),
        )
        for vendor in dict.fromkeys(item.provider for item in snapshots)
    )


@dataclass(frozen=True, slots=True)
class ToolResponses:
    """Per-coordinator policy. Request IDs and timestamps stay local to each call."""

    clock: Clock
    ids: IdGenerator
    redactor: SecretRedactor
    market: Market | None = None

    def begin(self, requested: datetime | None = None) -> tuple[str, datetime]:
        return self.ids.new(EntityIdPrefix.REQ), requested or self.clock.now()

    def failure[T](
        self,
        request_id: str,
        as_of: datetime,
        exc: BaseException,
        *,
        fetched_at: datetime | None = None,
        warnings: tuple[WarningInfo, ...] = (),
    ) -> ToolEnvelope[T]:
        error = to_error_info_from_exception(exc, self.redactor)
        return ToolEnvelope.failure(
            request_id=request_id,
            market=self.market,
            as_of=as_of,
            fetched_at=fetched_at or self.clock.now(),
            errors=(error,),
            warnings=warnings,
        )


@dataclass(frozen=True, slots=True)
class USRouterResponses(ToolResponses):
    """US research and context requests require an observed effective time."""

    market: Market = field(default=Market.US, init=False)
    warning_message: str

    def begin(self, requested: datetime | None = None) -> tuple[str, datetime]:
        now = self.clock.now()
        if requested and requested > now:
            raise DataContractError("as_of must not be in the future")
        return self.ids.new(EntityIdPrefix.REQ), requested or now

    def success[T](
        self, request_id: str, as_of: datetime, data: T,
        results: tuple[RouterExecutionResult[object], ...],
        *, extra_codes: tuple[str, ...] = (),
    ) -> ToolEnvelope[T]:
        metas = tuple(result.meta for result in results if result.meta is not None)
        codes = [warning.code for result in results for warning in result.warnings]
        codes.extend(extra_codes)
        codes.extend("FALLBACK_US_SOURCE" for meta in metas if meta.role is SourceRole.FALLBACK)
        warnings = tuple(
            WarningInfo(code=code, message=self.warning_message) for code in dict.fromkeys(codes)
        )
        fetched_at = max((meta.fetched_at for meta in metas), default=self.clock.now())
        freshness = max(
            (meta.freshness for meta in metas), key=FRESHNESS_ORDER.__getitem__,
            default=Freshness.UNKNOWN,
        )
        return ToolEnvelope.success(
            request_id=request_id,
            market=self.market,
            as_of=as_of,
            fetched_at=fetched_at,
            freshness=freshness,
            sources=provider_sources(*dict.fromkeys(metas)),
            data=data,
            degraded=bool(warnings),
            warnings=warnings,
        )

    def router_failure[T](
        self, request_id: str, as_of: datetime, result: RouterExecutionResult[object],
    ) -> ToolEnvelope[T]:
        return self.failure(
            request_id, as_of, result.error or RuntimeError("router failure"),
            warnings=result.warnings,
        )
