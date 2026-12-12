"""Container access, redaction and validated capability invocations for Console routes."""

from __future__ import annotations

from typing import Any, cast

from fastapi import HTTPException, Request

from bootstrap import ApplicationContainer
from interfaces.capabilities import (
    CapabilityConfirmationRequiredError,
    CapabilityNotFoundError,
    CompactCapabilityRegistry,
)
from interfaces.shared.result_compaction import compact_mcp_result


def _container(request: Request) -> ApplicationContainer:
    return cast(ApplicationContainer, request.app.state.container)


def _registry(request: Request) -> CompactCapabilityRegistry:
    return cast(CompactCapabilityRegistry, request.app.state.capability_registry)


def _sanitized_error(request: Request, error: Exception) -> str:
    return _container(request).context.secret_redactor.redact_text(str(error))


async def _invoke_capability(
    request: Request,
    tool_name: str,
    arguments: dict[str, Any],
    *,
    confirmation: str | None = None,
    preserve_full_result: bool = False,
) -> Any:
    try:
        if preserve_full_result:
            return await _registry(request).invoke_uncompacted(
                tool_name,
                arguments,
                confirmation=confirmation,
            )
        result = await _registry(request).invoke_uncompacted(
            tool_name, arguments, confirmation=confirmation,
        )
        return compact_mcp_result(result, capability=tool_name, arguments=arguments)
    except CapabilityNotFoundError:
        raise HTTPException(
            status_code=404,
            detail="MCP tool is not in the vNext surface",
        ) from None
    except CapabilityConfirmationRequiredError:
        raise HTTPException(
            status_code=409,
            detail="Capability requires an explicit matching confirmation",
        ) from None
    except Exception as error:
        raise HTTPException(
            status_code=422,
            detail=_sanitized_error(request, error),
        ) from None
