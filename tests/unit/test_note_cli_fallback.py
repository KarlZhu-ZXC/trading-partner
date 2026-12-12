from __future__ import annotations

import asyncio
import json
import os
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from application.ports.agent_model_provider import ModelRequest, ModelResponse, ModelToolCall
from application.services.external_note_interpretation_service import (
    ExternalNoteInterpretationService,
)
from domain.common.errors import (
    DataContractError,
    ProviderAuthenticationError,
    ProviderNotConfigured,
    ProviderRateLimitError,
    ProviderRequestRejectedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteRevision
from infrastructure.config.opencode import OpenCodeModelProfile
from infrastructure.providers.llm.opencode_cli import OpenCodeCliNoteProvider
from infrastructure.system.clock import SystemClock
from infrastructure.system.id_generator import Uuid7IdGenerator

_APPROVED_CLI = OpenCodeModelProfile(cli_output_tokens=8000)


def _request() -> ModelRequest:
    return ModelRequest(
        messages=({"role": "user", "content": "synthetic private text"},),
        tools=(
            {
                "type": "function",
                "function": {
                    "name": "submit_note_interpretation",
                    "parameters": {"type": "object"},
                },
            },
        ),
    )


def _events(text: str = "{}", *, stop: bool = True) -> bytes:
    events = [{"type": "text", "part": {"text": text}}]
    if stop:
        events.append({"type": "step_finish", "part": {"reason": "stop"}})
    return "\n".join(json.dumps(x) for x in events).encode()


@pytest.mark.asyncio
async def test_cli_isolates_storage_credentials_and_sends_private_text_only_on_stdin(monkeypatch):
    monkeypatch.setenv("OPENCODE_API_KEY", "secret-test-key")
    monkeypatch.setenv("OPENCODE_SERVER_PASSWORD", "secret-test-password")
    monkeypatch.setenv("OPENCODE_CONFIG_CONTENT", "unsafe inherited config")
    provider = OpenCodeCliNoteProvider(model="space-bunny-free", profile=_APPROVED_CLI)
    roots = []

    async def run(args, payload, root, env, timeout):
        roots.append(root)
        assert root.stat().st_mode & 0o077 == 0
        assert "OPENCODE_API_KEY" not in env
        assert "OPENCODE_SERVER_PASSWORD" not in env
        assert env["OPENCODE_TEST_HOME"] == str(root)
        assert all(
            env[f"XDG_{k}_HOME"].startswith(str(root)) for k in ("CONFIG", "DATA", "CACHE", "STATE")
        )
        config = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        assert config["permission"] == {"*": "ask"}
        assert config["mcp"] == {}
        assert config["share"] == "disabled"
        assert config["small_model"] == "opencode/space-bunny-free"
        assert "--auto" not in args
        assert "synthetic private text" not in " ".join(args)
        if args == ("--version",):
            return b"1.18.21\n"
        assert b"synthetic private text" in payload
        return _events()

    monkeypatch.setattr(provider, "_run", run)
    response = await provider.complete(_request())
    assert response.model == "space-bunny-free"
    assert response.tool_calls[0].name == "submit_note_interpretation"
    assert response.tool_calls[0].arguments == "{}"
    assert all(not p.exists() for p in roots)


@pytest.mark.asyncio
async def test_old_cli_never_receives_note_content(monkeypatch):
    provider = OpenCodeCliNoteProvider(model="space-bunny-free", profile=_APPROVED_CLI)
    calls = []

    async def run(args, payload, *rest):
        calls.append(payload)
        return b"1.17.9\n"

    monkeypatch.setattr(provider, "_run", run)
    with pytest.raises(ProviderNotConfigured):
        await provider.complete(_request())
    assert calls == [b""]


@pytest.mark.parametrize(
    "model", ["big-pickle", "muse-spark-1.3-contributor-free", "gpt-6-sol", "../bad"]
)
def test_cli_rejects_models_outside_private_note_allowlist(model):
    with pytest.raises(DataContractError):
        OpenCodeCliNoteProvider(model=model, profile=_APPROVED_CLI)


@pytest.mark.parametrize(
    "event,error",
    [
        (
            {"type": "error", "error": {"data": {"statusCode": 429, "message": "private text"}}},
            ProviderRateLimitError,
        ),
        (
            {"type": "error", "error": {"data": {"statusCode": 403, "message": "private text"}}},
            ProviderAuthenticationError,
        ),
        (
            {"type": "error", "error": {"data": {"message": "private text"}}},
            ProviderUnavailableError,
        ),
    ],
)
def test_cli_diagnostics_do_not_copy_provider_content(event, error):
    provider = OpenCodeCliNoteProvider(model="space-bunny-free", profile=_APPROVED_CLI)
    with pytest.raises(error) as caught:
        provider._response(json.dumps(event).encode())
    assert "private text" not in str(caught.value)
    details = caught.value.details
    assert details["stage"] == "model"
    assert details["failure_kind"] == "upstream_error"
    assert details["partial_output"] is False
    assert set(details) <= {
        "stage",
        "failure_kind",
        "partial_output",
        "status_code",
        "cli_error_type",
    }
    assert "private text" not in json.dumps(details)


def test_cli_rejects_partial_output_and_tool_operations():
    from domain.common.errors import ProviderRequestRejectedError

    provider = OpenCodeCliNoteProvider(model="space-bunny-free", profile=_APPROVED_CLI)
    with pytest.raises(ProviderUnavailableError):
        provider._response(_events(stop=False))
    with pytest.raises(ProviderRequestRejectedError) as caught:
        provider._response(b'{"type":"tool_use","part":{"tool":"bash","input":"private text"}}')
    assert caught.value.details == {
        "stage": "response",
        "failure_kind": "tool_operation",
        "partial_output": False,
    }
    assert caught.value.retryable is False
    assert "private text" not in json.dumps(caught.value.details)


def test_free_client_policy_error_keeps_reason_without_misreporting_credentials():
    provider = OpenCodeCliNoteProvider(model="deepseek-v4.1-flash-free", profile=_APPROVED_CLI)
    event = {
        "type": "error",
        "error": {
            "name": "APIError",
            "data": {
                "statusCode": 403,
                "message": (
                    "OpenCode's free tier can only be used from within OpenCode; private input"
                ),
            },
        },
    }
    with pytest.raises(ProviderRequestRejectedError) as caught:
        provider._response(json.dumps(event).encode())
    assert caught.value.details["access_reason"] == "FREE_TIER_RESTRICTION"
    assert "private input" not in str(caught.value.details)
    assert caught.value.retryable is False
    assert "private text" not in json.dumps(caught.value.details)


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel", [False, True])
async def test_cli_timeout_and_cancellation_reap_the_child(tmp_path, cancel):
    import sys

    provider = OpenCodeCliNoteProvider(
        model="space-bunny-free", profile=_APPROVED_CLI, executable=sys.executable
    )
    pid_file = tmp_path / "child.pid"
    code = f'import os,time;open({str(pid_file)!r},"w").write(str(os.getpid()));time.sleep(30)'
    task = asyncio.create_task(
        provider._run(("-c", code), b"", tmp_path, dict(os.environ), 0.5 if not cancel else 10)
    )
    for _ in range(100):
        if pid_file.exists():
            break
        await asyncio.sleep(0.01)
    assert pid_file.exists()
    if cancel:
        task.cancel()
    with pytest.raises(asyncio.CancelledError if cancel else ProviderTimeoutError):
        await task
    with pytest.raises(ProcessLookupError):
        os.kill(int(pid_file.read_text()), 0)


def _payload(wrong_author=False) -> dict:
    return {
        "change_relation": "NEW_THREAD",
        "material_change_summary": "首次解析",
        "viewpoints": [
            {
                "speaker_kind": "USER",
                "speaker_label": "WRONG" if wrong_author else "USER",
                "source_block_ordinals": [0],
                "summary": "只观察",
                "holding_horizon": "UNKNOWN",
                "direction": "UNKNOWN",
                "structure": "未给出",
            }
        ],
        "user_scenarios": [
            {
                "scenario": s,
                "action": "NO_ACTION",
                "condition": "原文未给出",
                "confirmation": "原文未给出",
                "loss_boundary": "原文未给出",
            }
            for s in ("UPSIDE", "SIDEWAYS", "PULLBACK", "INVALIDATION")
        ],
        "catalysts": [],
        "key_levels": [],
        "missing_evidence": [],
        "contradictions": [],
        "suggested_next_step": "NO_ACTION",
    }


def _revision():
    now = datetime.now(UTC)
    return ExternalNoteRevision(
        note_revision_id="external_note_revision_synthetic",
        note_id="external_note_synthetic",
        version=1,
        content_sha256="a" * 64,
        source_revision_key="synthetic",
        title="Synthetic",
        summary="",
        full_body="本人：四种情景只观察，不操作。",
        coverage=NoteCoverage.FULL,
        source_timestamp=now,
        observed_at=now,
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=(),
    )


class Provider:
    def __init__(self, error=None, wrong_author=False):
        self.error = error
        self.wrong_author = wrong_author
        self.requests = []

    async def complete(self, request):
        self.requests.append(request)
        if self.error:
            raise self.error
        return ModelResponse(
            tool_calls=(
                ModelToolCall(
                    id="synthetic_call",
                    name="submit_note_interpretation",
                    arguments=json.dumps(_payload(self.wrong_author)),
                ),
            )
        )


def _service(provider, name="opencode_go", fallback=None):
    return ExternalNoteInterpretationService(
        provider,
        provider_name=name,
        model="space-bunny-free" if name == "opencode_cli" else "deepseek-flash",
        reasoning_effort="provider_default" if name == "opencode_cli" else "max",
        clock=SystemClock(),
        id_generator=Uuid7IdGenerator(),
        fallback=fallback,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        ProviderRateLimitError("safe"),
        ProviderTimeoutError("safe"),
        ProviderUnavailableError("safe"),
        None,
    ],
)
async def test_fallback_preserves_context_validates_output_and_records_actual_source(error):
    primary = Provider(error=error, wrong_author=error is None)
    backup = Provider()
    service = _service(primary, fallback=_service(backup, "opencode_cli"))
    context = {"owner_clarifications": ["synthetic clarification"]}
    result = await service.analyze(_revision(), None, interpretation_context=context)
    assert result.status == "SUCCEEDED"
    assert result.provider == "opencode_cli"
    assert result.model == "space-bunny-free"
    assert result.reasoning_effort == "provider_default"
    assert len(backup.requests) == 1
    assert backup.requests[0].reasoning_effort is None
    assert backup.requests[0].session_id == primary.requests[0].session_id
    assert (
        json.loads(backup.requests[0].messages[1]["content"])["interpretation_context"] == context
    )
    assert len(primary.requests) == (2 if error is None else 1)


@pytest.mark.asyncio
async def test_invalid_fallback_author_is_never_accepted():
    backup = Provider(wrong_author=True)
    result = await _service(
        Provider(error=ProviderRateLimitError("safe")), fallback=_service(backup, "opencode_cli")
    ).analyze(_revision(), None)
    assert result.status == "FAILED"
    assert result.provider == "opencode_cli"
    assert result.error_code == "NOTE_INTERPRETATION_ATTRIBUTION_LABEL_CHANGED"
    assert len(backup.requests) == 2


@pytest.mark.asyncio
async def test_primary_success_auth_failure_and_cancellation_do_not_fallback():
    for error, status in [(None, "SUCCEEDED"), (ProviderAuthenticationError("safe"), "FAILED")]:
        backup = Provider()
        result = await _service(
            Provider(error=error), fallback=_service(backup, "opencode_cli")
        ).analyze(_revision(), None)
        assert result.status == status
        assert not backup.requests
    backup = Provider()
    with pytest.raises(asyncio.CancelledError):
        await _service(
            Provider(error=asyncio.CancelledError()), fallback=_service(backup, "opencode_cli")
        ).analyze(_revision(), None)
    assert not backup.requests


@pytest.mark.parametrize(
    "enabled, secondary, expected_chain",
    [
        (False, "second-free", ()),
        (True, None, ("first-free",)),
        (True, "first-free", ("first-free",)),
        (True, "second-free", ("first-free", "second-free")),
    ],
)
def test_composition_enables_only_explicit_note_fallback(enabled, secondary, expected_chain):
    from composition_root.external_notes import build_external_note_services
    from domain.common.enums import AppEnvironment, LogLevel
    from infrastructure.config.settings import AppSettings

    settings = AppSettings(
        _env_file=None,
        app_name="tp",
        app_env=AppEnvironment.TEST,
        log_level=LogLevel.INFO,
        mcp_server_name="tp",
        default_timezone="UTC",
        provider_timeout_seconds=1,
        database_url="sqlite:///:memory:",
        opencode_enabled=True,
        opencode_go_api_key="test-key",
        opencode_model_profiles={
            candidate: _APPROVED_CLI for candidate in ("first-free", secondary) if candidate
        },
        external_note_analysis_model="configured-note-model",
        moomoo_notes_remote_enabled=False,
        external_note_cli_fallback_enabled=enabled,
        external_note_cli_fallback_model="first-free",
        external_note_cli_secondary_fallback_model=secondary,
        provider_proxy_url="http://proxy.invalid:3128",
    )
    bundle = build_external_note_services(
        settings=settings,
        repository=Mock(),
        review_repository=Mock(),
        research_uow_factory=Mock(),
        instruments=Mock(),
        account_snapshots=Mock(),
        monitors=Mock(),
        clock=SystemClock(),
        id_generator=Uuid7IdGenerator(),
        resilience=Mock(),
    )
    fallback = bundle.service._interpretation._fallback
    for expected_model in expected_chain:
        assert fallback is not None
        assert fallback._provider.model == expected_model
        assert fallback._provider._proxy_url == "http://proxy.invalid:3128"
        fallback = fallback._fallback
    assert fallback is None


@pytest.mark.asyncio
async def test_deepseek_note_route_repairs_without_replaying_private_reasoning(monkeypatch):
    from composition_root import external_notes
    from domain.common.enums import AppEnvironment, LogLevel, VendorId
    from infrastructure.config.settings import AppSettings
    from infrastructure.providers.llm import OpenAICompatibleModelProvider

    calls = []

    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert request.url.host == "api.deepseek.com"
        assert request.url.path == "/chat/completions"
        assert payload["model"] == "configured-deepseek"
        assert payload["thinking"] == {"type": "enabled"}
        assert payload["reasoning_effort"] == "high"
        assert payload["max_tokens"] == 8000
        assert [item["function"]["name"] for item in payload["tools"]] == [
            "submit_note_interpretation"
        ]
        assert all(item["role"] in {"system", "user"} for item in payload["messages"])
        if len(calls) == 2:
            assert "NOTE_INTERPRETATION_SCHEMA_MISSING" in payload["messages"][-1]["content"]
        return httpx.Response(200, json={"choices": [{
            "finish_reason": "tool_calls",
            "message": {"reasoning_content": "Private reasoning", "tool_calls": [{
                "id": "call_synthetic",
                "type": "function",
                "function": {
                    "name": "submit_note_interpretation",
                    "arguments": "{}" if len(calls) == 1 else json.dumps(_payload()),
                },
            }]},
        }]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(
            external_notes, "OpenAICompatibleModelProvider",
            lambda config, **kwargs: OpenAICompatibleModelProvider(config, client=client, **kwargs),
        )
        settings = AppSettings(
            _env_file=None, app_name="tp", app_env=AppEnvironment.TEST, log_level=LogLevel.INFO,
            mcp_server_name="tp", default_timezone="UTC", provider_timeout_seconds=1,
            database_url="sqlite:///:memory:", moomoo_notes_remote_enabled=False,
            external_note_analysis_provider="deepseek",
            external_note_analysis_max_output_tokens=8000,
            deepseek_api_key="test-deepseek-key", deepseek_model="configured-deepseek",
            opencode_enabled=False, opencode_go_api_key="inactive-key",
            external_note_review_model="inactive-model", external_note_cli_fallback_enabled=True,
        )
        bundle = external_notes.build_external_note_services(
            settings=settings, repository=Mock(), review_repository=Mock(),
            research_uow_factory=Mock(), instruments=Mock(), account_snapshots=Mock(),
            monitors=Mock(), clock=SystemClock(), id_generator=Uuid7IdGenerator(),
            resilience=Mock(acquire=AsyncMock()),
        )
        service = bundle.service._interpretation
        assert service is not None and service._fallback is None
        assert bundle.review_provider is None
        result = await service.analyze(_revision(), None)
    assert len(calls) == 2
    assert result.status == "SUCCEEDED"
    assert result.provider == VendorId.DEEPSEEK.value
    assert result.reasoning_effort == "high"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "beam_error, invalid_author, last_error, expected_model, expected_status",
    [
        (None, False, None, "beam-free", "SUCCEEDED"),
        (ProviderTimeoutError("safe"), False, None, "deepseek-v4.1-flash-free", "SUCCEEDED"),
        (None, True, None, "deepseek-v4.1-flash-free", "SUCCEEDED"),
        (ProviderAuthenticationError("safe"), False, None, "beam-free", "FAILED"),
        (ProviderNotConfigured("safe"), False, None, "beam-free", "FAILED"),
        (asyncio.CancelledError(), False, None, "beam-free", "CANCELLED"),
        (
            ProviderTimeoutError("safe"),
            False,
            ProviderUnavailableError("safe"),
            "deepseek-v4.1-flash-free",
            "FAILED",
        ),
    ],
)
async def test_composed_chain_automatically_selects_last_successful_stage(
    monkeypatch, beam_error, invalid_author, last_error, expected_model, expected_status
):
    from composition_root import external_notes
    from domain.common.enums import AppEnvironment, LogLevel
    from infrastructure.config.settings import AppSettings

    providers = {
        "gpt-6-luna": Provider(error=ProviderUnavailableError("safe")),
        "beam-free": Provider(error=beam_error, wrong_author=invalid_author),
        "deepseek-v4.1-flash-free": Provider(error=last_error),
    }
    monkeypatch.setattr(
        external_notes, "OpenCodeGoModelProvider", lambda config, **_: providers[config.model]
    )
    monkeypatch.setattr(
        external_notes, "OpenCodeCliNoteProvider", lambda *, model, **_: providers[model]
    )
    settings = AppSettings(
        _env_file=None,
        app_name="tp",
        app_env=AppEnvironment.TEST,
        log_level=LogLevel.INFO,
        mcp_server_name="tp",
        default_timezone="UTC",
        provider_timeout_seconds=1,
        database_url="sqlite:///:memory:",
        opencode_enabled=True,
        opencode_go_api_key="test-key",
        opencode_model_profiles={
            "beam-free": _APPROVED_CLI,
            "deepseek-v4.1-flash-free": _APPROVED_CLI,
        },
        external_note_analysis_model="gpt-6-luna",
        external_note_analysis_reasoning_effort="high",
        external_note_review_model="gpt-6-luna",
        external_note_cli_fallback_enabled=True,
        external_note_cli_fallback_model="beam-free",
        external_note_cli_secondary_fallback_model="deepseek-v4.1-flash-free",
        moomoo_notes_remote_enabled=False,
    )
    bundle = external_notes.build_external_note_services(
        settings=settings,
        repository=Mock(),
        review_repository=Mock(),
        research_uow_factory=Mock(),
        instruments=Mock(),
        account_snapshots=Mock(),
        monitors=Mock(),
        clock=SystemClock(),
        id_generator=Uuid7IdGenerator(),
        resilience=Mock(acquire=AsyncMock()),
    )
    service = bundle.service._interpretation
    context = {"owner_clarifications": ["synthetic local-only clarification"]}
    previous = '{"summary":"previous unchanged"}'
    if expected_status == "CANCELLED":
        with pytest.raises(asyncio.CancelledError):
            await service.analyze(_revision(), previous, interpretation_context=context)
    else:
        result = await service.analyze(_revision(), previous, interpretation_context=context)
        assert result.status == expected_status
        assert result.model == expected_model
        assert result.provider == "opencode_cli"
        assert result.reasoning_effort == "provider_default"
    assert len(providers["gpt-6-luna"].requests) == 1
    assert len(providers["beam-free"].requests) == (2 if invalid_author else 1)
    assert len(providers["deepseek-v4.1-flash-free"].requests) == (
        1 if expected_model == "deepseek-v4.1-flash-free" else 0
    )
    first = providers["gpt-6-luna"].requests[0]
    for provider in providers.values():
        if provider.requests:
            request = provider.requests[0]
            assert request.session_id == first.session_id
            assert request.messages == first.messages
    assert first.reasoning_effort == "high"


@pytest.mark.asyncio
@pytest.mark.parametrize("effort, expected", [(None, "max"), ("high", "high")])
async def test_composed_note_effort_reaches_luna_wire_request(monkeypatch, effort, expected):
    from composition_root import external_notes
    from domain.common.enums import AppEnvironment, LogLevel
    from infrastructure.config.settings import AppSettings
    from infrastructure.providers.llm.opencode_go import OpenCodeGoModelProvider

    calls = []

    async def handler(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert request.url.path.endswith("/responses")
        assert payload["model"] == "gpt-6-luna"
        assert payload["reasoning"]["effort"] == expected
        assert "max_output_tokens" not in payload
        return httpx.Response(
            200,
            json={
                "model": "gpt-6-luna",
                "status": "completed",
                "output": [
                    {
                        "type": "function_call",
                        "call_id": "test_call",
                        "name": "submit_note_interpretation",
                        "arguments": json.dumps(_payload()),
                    }
                ],
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        monkeypatch.setattr(
            external_notes,
            "OpenCodeGoModelProvider",
            lambda config, **kwargs: OpenCodeGoModelProvider(config, client=client, **kwargs),
        )
        bundle = external_notes.build_external_note_services(
            settings=AppSettings(
                _env_file=None,
                app_name="tp",
                app_env=AppEnvironment.TEST,
                log_level=LogLevel.INFO,
                mcp_server_name="tp",
                default_timezone="UTC",
                provider_timeout_seconds=1,
                database_url="sqlite:///:memory:",
                opencode_enabled=True,
                opencode_go_api_key="test-key",
                opencode_model_profiles={
                    "gpt-6-luna": OpenCodeModelProfile(protocol="responses"),
                    "beam-free": _APPROVED_CLI,
                },
                external_note_analysis_model="gpt-6-luna",
                external_note_analysis_reasoning_effort=effort,
                external_note_cli_fallback_enabled=True,
                external_note_cli_fallback_model="beam-free",
                moomoo_notes_remote_enabled=False,
            ),
            repository=Mock(),
            review_repository=Mock(),
            research_uow_factory=Mock(),
            instruments=Mock(),
            account_snapshots=Mock(),
            monitors=Mock(),
            clock=SystemClock(),
            id_generator=Uuid7IdGenerator(),
            resilience=Mock(acquire=AsyncMock()),
        )
        service = bundle.service._interpretation
        result = await service.analyze(_revision(), None)
    assert len(calls) == 1
    assert result.status == "SUCCEEDED"
    assert result.model == "gpt-6-luna"
    assert result.reasoning_effort == expected
    assert service._fallback._model == "beam-free"
    assert service._fallback._reasoning_effort == "provider_default"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "code",
    [
        'import sys;print("partial synthetic response");sys.exit(1)',
        'import sys;sys.stdout.write("x" * 2100000);sys.stdout.flush()',
    ],
)
async def test_cli_rejects_failed_processes_and_bounded_output(tmp_path, code):
    import sys

    provider = OpenCodeCliNoteProvider(
        model="space-bunny-free", profile=_APPROVED_CLI, executable=sys.executable
    )
    with pytest.raises(ProviderUnavailableError):
        await provider._run(("-c", code), b"", tmp_path, dict(os.environ), 5)


def test_cli_uses_configured_provider_proxy_and_preserves_explicit_ca(monkeypatch):
    proxy = "http://test-user:test-password@proxy.invalid:3128"
    monkeypatch.setenv("HTTPS_PROXY", "http://ambient.invalid:7890")
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setenv("no_proxy", "opencode.ai")
    monkeypatch.setenv("NODE_EXTRA_CA_CERTS", "/owner/custom-ca.pem")
    monkeypatch.setenv("NODE_TLS_REJECT_UNAUTHORIZED", "0")
    provider = OpenCodeCliNoteProvider(
        model="deepseek-v4.1-flash-free", profile=_APPROVED_CLI, proxy_url=proxy
    )
    env = provider._environment()
    for key in ("HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"):
        assert env[key] == proxy
    assert env["NO_PROXY"] == "localhost,127.0.0.1,::1"
    assert env["no_proxy"] == "localhost,127.0.0.1,::1"
    assert env["NODE_EXTRA_CA_CERTS"] == "/owner/custom-ca.pem"
    assert "NODE_TLS_REJECT_UNAUTHORIZED" not in env


def test_cli_keeps_ambient_proxy_when_no_provider_override(monkeypatch):
    monkeypatch.setenv("HTTPS_PROXY", "http://ambient.invalid:7890")
    monkeypatch.setenv("NO_PROXY", "localhost")
    env = OpenCodeCliNoteProvider(model="cat-jam-free", profile=_APPROVED_CLI)._environment()
    assert env["HTTPS_PROXY"] == "http://ambient.invalid:7890"
    assert env["NO_PROXY"] == "localhost"


@pytest.mark.parametrize("proxy", ["socks5://proxy.invalid:1234", "not-a-url"])
def test_cli_rejects_invalid_proxy_without_echoing_it(proxy):
    with pytest.raises(DataContractError) as caught:
        OpenCodeCliNoteProvider(model="cat-jam-free", profile=_APPROVED_CLI, proxy_url=proxy)
    assert proxy not in str(caught.value)


def test_cli_marks_tls_failures_without_blind_retries_or_raw_error_content(caplog):
    provider = OpenCodeCliNoteProvider(model="deepseek-v4.1-flash-free", profile=_APPROVED_CLI)
    event = {
        "type": "error",
        "error": {
            "name": "UnknownError",
            "data": {
                "message": "unknown certificate verification error",
                "body": "synthetic private text",
                "url": "https://user:password@private.invalid",
            },
        },
    }
    with pytest.raises(ProviderUnavailableError) as caught:
        provider._response(json.dumps(event).encode())
    assert caught.value.details == {
        "stage": "model",
        "failure_kind": "tls_verification",
        "partial_output": False,
        "cli_error_type": "UnknownError",
    }
    assert caught.value.retryable is False
    assert "synthetic private text" not in caplog.text
    assert "password" not in caplog.text


@pytest.mark.parametrize(
    "status,error",
    [
        (400, ProviderRequestRejectedError),
        (404, ProviderRequestRejectedError),
        (408, ProviderTimeoutError),
        (504, ProviderTimeoutError),
        (503, ProviderUnavailableError),
    ],
)
def test_cli_preserves_safe_http_status_and_rejection_type(status, error):
    provider = OpenCodeCliNoteProvider(model="cat-jam-free", profile=_APPROVED_CLI)
    event = {"type": "error", "error": {"name": "APIError", "data": {"statusCode": status}}}
    with pytest.raises(error) as caught:
        provider._response(json.dumps(event).encode())
    assert caught.value.details["status_code"] == status
    assert caught.value.retryable is (status >= 500 or status == 408)


def test_cli_distinguishes_incomplete_output_from_upstream_errors():
    provider = OpenCodeCliNoteProvider(model="cat-jam-free", profile=_APPROVED_CLI)
    with pytest.raises(ProviderUnavailableError) as caught:
        provider._response(_events(stop=False))
    assert caught.value.details == {
        "stage": "response",
        "failure_kind": "incomplete_output",
        "partial_output": True,
    }
    assert caught.value.retryable is False


@pytest.mark.asyncio
@pytest.mark.parametrize("budget", [8000, 32000])
async def test_cli_uses_configured_output_budget(monkeypatch, budget):
    model = "configured-free"
    provider = OpenCodeCliNoteProvider(
        model=model, profile=OpenCodeModelProfile(cli_output_tokens=budget)
    )

    async def run(args, payload, root, env, timeout):
        config = json.loads(env["OPENCODE_CONFIG_CONTENT"])
        assert config["provider"]["opencode"]["models"][model]["limit"]["output"] == budget
        assert timeout <= 300
        return b"1.18.21\n" if args == ("--version",) else _events()

    monkeypatch.setattr(provider, "_run", run)
    await provider.complete(_request())


def test_cli_records_token_exhaustion_without_accepting_partial_json():
    provider = OpenCodeCliNoteProvider(model="deepseek-v4.1-flash-free", profile=_APPROVED_CLI)
    events = [
        {"type": "text", "part": {"text": '{"change_relation":'}},
        {"type": "step_finish", "part": {"reason": "length"}},
    ]
    with pytest.raises(ProviderUnavailableError) as caught:
        provider._response("\n".join(json.dumps(e) for e in events).encode())
    assert caught.value.details == {
        "stage": "response",
        "failure_kind": "token_limit",
        "partial_output": True,
        "finish_reason": "length",
    }
    assert caught.value.retryable is False
