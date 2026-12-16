"""Transport-neutral grouped capability registration helpers."""

from __future__ import annotations

import inspect
import json
from copy import deepcopy
from dataclasses import dataclass, field
from functools import partial, reduce, wraps
from operator import or_
from typing import Annotated, Any, Literal, cast, get_type_hints

from pydantic import BaseModel, ConfigDict, Field, ValidationError, create_model

from interfaces.capabilities.policy import CapabilityEffect, CapabilityPolicy
from interfaces.capabilities.registry import (
    CapabilityRegistrar,
    CompactOperationDescriptor,
)
from interfaces.capabilities.schemas import exact_schema
from interfaces.mcp.validation import tool_input_invalid_envelope
from interfaces.shared.durable_reads import run_sync_read
from interfaces.shared.subject_transport import legacy_subject_transport


@dataclass(frozen=True, slots=True)
class VariantSpec:
    operation: str
    adapter: Any
    fields: tuple[str, ...] = ()
    adapter_operation: str | None = None
    overrides: dict[str, object] = field(default_factory=dict)
    extra_fields: dict[str, tuple[object, object]] = field(default_factory=dict)
    adapter_operation_field: str | None = None


def _spec(
    operation: str,
    adapter: Any,
    fields: tuple[str, ...] = (),
    *,
    adapter_operation: str | None = None,
    overrides: dict[str, object] | None = None,
    extra_fields: dict[str, tuple[object, object]] | None = None,
    adapter_operation_field: str | None = None,
) -> VariantSpec:
    if "operation" in fields or "operation" in (extra_fields or {}):
        raise ValueError("operation is reserved for the compact operation discriminator")
    return VariantSpec(
        operation=operation,
        adapter=adapter,
        fields=fields,
        adapter_operation=adapter_operation,
        overrides=overrides or {},
        extra_fields=extra_fields or {},
        adapter_operation_field=adapter_operation_field,
    )


def _adapter_fields(adapter: Any) -> dict[str, Any]:
    hints = get_type_hints(adapter, include_extras=True)
    definitions: dict[str, Any] = {}
    for parameter in inspect.signature(adapter).parameters.values():
        if parameter.kind in {
            inspect.Parameter.VAR_POSITIONAL,
            inspect.Parameter.VAR_KEYWORD,
        }:
            raise TypeError("variadic compact adapters are unsupported")
        annotation = hints.get(parameter.name, Any)
        default = ... if parameter.default is inspect.Parameter.empty else parameter.default
        definitions[parameter.name] = (annotation, default)
    model = create_model(
        f"{adapter.__name__}_arguments",
        __config__=ConfigDict(extra="forbid"),
        **definitions,
    )
    return cast(dict[str, Any], model.model_fields)


def _variant_model(
    compact_tool_name: str, spec: VariantSpec, source_fields: dict[str, Any]
) -> type[BaseModel]:
    definitions: dict[str, Any] = {
        "operation": (Literal[spec.operation], ...),
    }
    for name in spec.fields:
        source_field = source_fields.get(name)
        if source_field is None:
            raise RuntimeError(f"compact adapter field is missing: {spec.adapter.__name__}.{name}")
        copied = deepcopy(source_field)
        # The compact tool description and closed operation literals carry routing
        # guidance. Repeating legacy prose in every union variant inflates tools/list
        # without adding validation value; constraints and defaults stay intact.
        copied.title = None
        copied.description = None
        copied.examples = None
        definitions[name] = (copied.annotation, copied)
    definitions.update(spec.extra_fields)
    model_name = "".join(
        part.capitalize() for part in f"{compact_tool_name}_{spec.operation}_request".split("_")
    )
    return create_model(
        model_name,
        __config__=ConfigDict(extra="forbid"),
        **definitions,
    )


def _adapter_arguments(
    spec: VariantSpec, model: type[BaseModel], arguments: dict[str, Any]
) -> dict[str, Any]:
    """Use the same closed model and defaults for validation and invocation."""
    request = model.model_validate({"operation": spec.operation, **arguments})
    translated = request.model_dump(mode="python")
    translated.pop("operation", None)
    if spec.adapter_operation_field is not None:
        translated["operation"] = translated.pop(spec.adapter_operation_field)
    elif spec.adapter_operation is not None:
        translated["operation"] = spec.adapter_operation
    translated.update(spec.overrides)
    return translated


async def _call_adapter(
    adapter: Any, policy: CapabilityPolicy, /, *args: Any, **kwargs: Any
) -> Any:
    result = (
        await run_sync_read(adapter, *args, **kwargs)
        if policy.effect is CapabilityEffect.READ_DURABLE
        and not inspect.iscoroutinefunction(adapter)
        else adapter(*args, **kwargs)
    )
    resolved = await result if inspect.isawaitable(result) else result
    return legacy_subject_transport(resolved)


async def _invoke_variant(
    spec: VariantSpec,
    model: type[BaseModel],
    arguments: dict[str, Any],
    *,
    capability: str,
    policy: CapabilityPolicy,
) -> Any:
    try:
        translated = _adapter_arguments(spec, model, arguments)
    except ValidationError as error:
        return tool_input_invalid_envelope(tool=capability, operation=spec.operation, error=error)
    return await _call_adapter(spec.adapter, policy, **translated)


def _flat_request_model(
    name: str, variants: tuple[VariantSpec, ...], fields_by_adapter: dict[Any, dict[str, Any]]
) -> type[BaseModel]:
    """Compact discovery hints. Invocation still validates the exact operation."""
    operation_type = Literal.__getitem__(tuple(spec.operation for spec in variants))
    definitions: dict[str, Any] = {"operation": (operation_type, ...)}
    candidates: dict[str, list[Any]] = {}
    for spec in variants:
        source_fields = fields_by_adapter[spec.adapter]
        for field_name in spec.fields:
            source_field = source_fields.get(field_name)
            if source_field is None:
                raise RuntimeError(
                    f"compact adapter field is missing: {spec.adapter.__name__}.{field_name}"
                )
            candidates.setdefault(field_name, []).append(source_field)
        for field_name, definition in spec.extra_fields.items():
            candidates.setdefault(field_name, []).append(definition)

    for field_name, fields in sorted(candidates.items()):
        if all(hasattr(item, "annotation") for item in fields):
            schemas = {
                json.dumps(
                    cast(Any, item).asdict(),
                    default=str,
                    sort_keys=True,
                    separators=(",", ":"),
                )
                for item in fields
            }
            if len(schemas) == 1:
                copied = deepcopy(fields[0])
                copied.default = None
                copied.title = None
                copied.description = None
                copied.examples = None
                definitions[field_name] = (copied.annotation, copied)
                continue
        definitions[field_name] = (Any, None)

    return create_model(
        "".join(part.capitalize() for part in f"{name}_request".split("_")),
        __config__=ConfigDict(extra="forbid"),
        **definitions,
    )


def _register_dispatch_tool(
    registry: CapabilityRegistrar,
    *,
    name: str,
    description: str,
    variants: tuple[VariantSpec, ...],
    policy: CapabilityPolicy,
    flat: bool = False,
) -> None:
    # Adapter closures own their application graph. Keep field inspection local to registration.
    fields = {
        adapter: _adapter_fields(adapter)
        for adapter in dict.fromkeys(spec.adapter for spec in variants)
    }
    bindings = {
        spec.operation: (spec, _variant_model(name, spec, fields[spec.adapter]))
        for spec in variants
    }
    if len(bindings) != len(variants):
        raise ValueError(f"Duplicate operation in {name}")
    request_type: Any
    if flat:
        request_type = _flat_request_model(name, variants, fields)
    else:
        union = reduce(or_, (model for _, model in bindings.values()))
        request_type = Annotated[union, Field(discriminator="operation")]

    async def dispatch(request: Any) -> Any:
        spec, model = bindings[request.operation]
        return await _invoke_variant(
            spec,
            model,
            request.model_dump(mode="python", exclude_unset=flat),
            capability=name,
            policy=policy,
        )

    dispatch.__name__ = name
    dispatch.__doc__ = description
    dispatch.__annotations__ = {"request": request_type, "return": Any}
    registry.add_capability(
        dispatch,
        name=name,
        description=description,
        policy=policy,
        register_direct=False,
    )
    for spec, model in bindings.values():
        registry.register_operation(
            CompactOperationDescriptor(
                capability=name,
                operation=spec.operation,
                description=f"{description} Operation: {spec.operation}.",
                schema=exact_schema(model.model_json_schema()),
                policy=policy,
            ),
            partial(_invoke_variant, spec, model, capability=name, policy=policy),
            partial(_adapter_arguments, spec, model),
        )


_register_flat_dispatch_tool = partial(_register_dispatch_tool, flat=True)


def _copy_handler(
    registry: CapabilityRegistrar,
    *,
    adapter: Any,
    target_name: str | None = None,
    policy: CapabilityPolicy,
) -> None:
    @wraps(adapter)
    async def legacy_transport_adapter(*args: Any, **kwargs: Any) -> Any:
        return await _call_adapter(adapter, policy, *args, **kwargs)

    registry.add_capability(
        legacy_transport_adapter,
        name=target_name or adapter.__name__,
        description=inspect.getdoc(adapter) or "",
        policy=policy,
    )


def _all_fields(adapter: Any, *, exclude: tuple[str, ...] = ()) -> tuple[str, ...]:
    return tuple(name for name in inspect.signature(adapter).parameters if name not in exclude)


def _full_spec(operation: str, adapter: Any) -> VariantSpec:
    """Explicitly expose the complete adapter signature, including future fields."""
    return _spec(operation, adapter, _all_fields(adapter))
