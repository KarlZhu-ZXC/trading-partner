"""Settlement and warning propagation for routed product components."""

from __future__ import annotations

from collections.abc import Awaitable, Mapping

from application.dto.provider_routing import RouterExecutionResult
from application.dto.tool_envelope import WarningInfo
from domain.common.enums import DataCriticality
from domain.common.errors import ProviderUnavailableError, TradingPartnerError


async def settle_router_component[T](
    awaitable: Awaitable[RouterExecutionResult[T]],
) -> RouterExecutionResult[T]:
    """Turn a component exception into a typed result without cancelling siblings.

    Product services choose required/optional semantics and the deterministic
    component-order error after every scheduled operation has settled.
    """
    try:
        return await awaitable
    except TradingPartnerError as exc:
        return RouterExecutionResult(
            value=None,
            ok=False,
            criticality=DataCriticality.OPTIONAL,
            meta=None,
            attempts=(),
            warnings=(),
            error=exc,
        )
    except Exception:
        return RouterExecutionResult(
            value=None,
            ok=False,
            criticality=DataCriticality.OPTIONAL,
            meta=None,
            attempts=(),
            warnings=(),
            error=ProviderUnavailableError(
                "Unexpected A-share component failure",
                details={"error_type": "unexpected_component_failure"},
            ),
        )



PUBLICATION_WARNING_MESSAGES: Mapping[str, str] = {
    "PUBLICATION_TIME_UNKNOWN_EXCLUDED": "Records with unknown publication time excluded",
}


def merge_router_warnings(
    warnings: list[WarningInfo],
    result: RouterExecutionResult[object],
    *,
    meta_messages: Mapping[str, str] = PUBLICATION_WARNING_MESSAGES,
) -> None:
    """Keep router warning order and elevate only explicitly recognized metadata codes."""
    for warning in result.warnings:
        if warning not in warnings:
            warnings.append(warning)
    if result.meta is None:
        return
    for code in result.meta.warnings:
        message = meta_messages.get(code)
        if message is not None and not any(warning.code == code for warning in warnings):
            warnings.append(WarningInfo(code=code, message=message, details={}))
