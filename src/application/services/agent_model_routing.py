"""Model identity, reasoning effort validation and provider routing."""

from __future__ import annotations

import re
from collections.abc import Mapping

from application.dto.agent import (
    AgentTurnRequest,
)
from application.ports.agent_model_provider import (
    AgentModelProvider,
)
from domain.common.errors import (
    DataContractError,
    ProviderRateLimitError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)

_SAFE_MODEL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$")
_AUTO_COMPLEX_PATTERN = re.compile(
    r"(?:thesis|trade\s*plan|plan|portfolio|multi[- ]?asset|monitor|web|search|research|"
    r"position|risk|compare|comparison|deep|执行|下单|持仓|组合|多资产|研究|计划|论点|监控|网页|搜索|风险)",
    re.IGNORECASE,
)
_ACTION_PATTERN = re.compile(
    r"(?:buy|sell|order|execute|confirm|place|trade|prepare_action|propose|create|revise|"
    r"update|add|remove|archive|acknowledge|resolve|下单|买入|卖出|执行|确认|提出|创建|"
    r"修订|更新|加入|添加|移除|归档|拒绝|撤回|解决)",
    re.IGNORECASE,
)


class AgentModelRouting:
    """Selection policy; the runtime still owns attempt accounting and retry gates."""

    def __init__(self, models: Mapping[str, AgentModelProvider], default_model_id: str):
        self._models = models
        self._default_model_id = default_model_id

    @staticmethod
    def _configured_reasoning_efforts(
        model_provider: AgentModelProvider,
    ) -> tuple[str, ...] | None:
        """Return configured effort choices, or ``None`` for legacy test adapters."""

        configured = getattr(model_provider, "configured_reasoning_efforts", None)
        if configured is not None:
            return tuple(configured)
        config = getattr(model_provider, "config", None)
        if config is None:
            return None
        mode = getattr(config, "reasoning_mode", "none")
        if mode == "thinking":
            return ("high", "max")
        if mode == "effort":
            return ("low", "medium", "high", "max")
        return ()

    @staticmethod
    def native_web_search_enabled(model_provider: AgentModelProvider) -> bool:
        """Enable native Web Search by default only when the route supports it."""

        config = getattr(model_provider, "config", None)
        return getattr(config, "native_web_search", "disabled") == "responses_web_search"

    async def resolve_model_selection(
        self,
        model_provider: AgentModelProvider,
        requested_model: str | None,
        reasoning_effort: str | None,
    ) -> str | None:
        """Resolve a catalog-backed model name and reject client-side tampering."""

        config = getattr(model_provider, "config", None)
        configured_model = getattr(config, "model", None) or getattr(
            model_provider,
            "model",
            None,
        )
        selected_model = requested_model or configured_model
        if selected_model is not None and (
            not isinstance(selected_model, str)
            or _SAFE_MODEL_NAME.fullmatch(selected_model) is None
        ):
            raise DataContractError("Agent model selection is unavailable")

        catalog_efforts: tuple[str, ...] = ()
        if selected_model is not None and selected_model != configured_model:
            list_models = getattr(model_provider, "list_models", None)
            if not callable(list_models):
                raise DataContractError("Agent model selection is unavailable")
            catalog = await list_models()
            match = next(
                (
                    item
                    for item in getattr(catalog, "models", ())
                    if getattr(item, "id", None) == selected_model
                ),
                None,
            )
            if match is None:
                raise DataContractError("Agent model selection is unavailable")
            catalog_efforts = tuple(getattr(match, "reasoning_efforts", ()))
            if getattr(match, "reasoning_supported", None) is False:
                allowed_efforts: tuple[str, ...] | None = ()
            else:
                allowed_efforts = catalog_efforts or self._configured_reasoning_efforts(
                    model_provider
                )
        else:
            allowed_efforts = self._configured_reasoning_efforts(model_provider)

        if (
            reasoning_effort is not None
            and allowed_efforts is not None
            and reasoning_effort not in allowed_efforts
        ):
            raise DataContractError("Agent reasoning effort is unavailable")
        return selected_model

    @staticmethod
    def is_action_intent(content: str) -> bool:
        return _ACTION_PATTERN.search(content) is not None

    def _auto_provider_id(self, content: str) -> tuple[str, str]:
        """Choose a deterministic fast/strong route for ``model_id=auto``."""

        default_id = self._default_model_id
        if _AUTO_COMPLEX_PATTERN.search(content) is not None or len(content) > 180:
            return default_id, "auto_complex_default"
        fast_candidates = (
            provider_id
            for provider_id in self._models
            if provider_id != default_id
            and (
                provider_id.casefold() in {"deepseek", "fast", "flash"}
                or any(marker in provider_id.casefold() for marker in ("fast", "flash", "mini"))
            )
        )
        fast_id = next(fast_candidates, None)
        if fast_id is None:
            for provider_id in self._models:
                if provider_id != default_id:
                    fast_id = provider_id
                    break
        if fast_id is None:
            return default_id, "auto_simple_default"
        return fast_id, "auto_simple_fast"

    def select_provider(
        self,
        request: AgentTurnRequest,
    ) -> tuple[str, AgentModelProvider, str, bool]:
        requested_id = request.model_id
        if requested_id == "auto" and self._default_model_id == "agy":
            return "agy", self._models["agy"], "auto_bound_account", False
        if requested_id == "auto":
            provider_id, reason = self._auto_provider_id(request.content)
            provider = self._models.get(provider_id)
            if provider is None:
                raise DataContractError("Agent model selection is unavailable")
            return provider_id, provider, reason, True
        provider_id = requested_id or self._default_model_id
        provider = self._models.get(provider_id)
        if provider is None:
            raise DataContractError("Agent model selection is unavailable")
        return provider_id, provider, "manual_provider", False

    @staticmethod
    def fallback_allowed(error: BaseException) -> bool:
        return isinstance(
            error,
            (ProviderTimeoutError, ProviderRateLimitError, ProviderUnavailableError),
        )
