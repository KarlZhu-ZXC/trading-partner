from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest

from composition_root.external_notes import build_external_note_services
from domain.common.enums import VendorId
from domain.common.errors import (
    ConfigurationError,
    DataContractError,
    ProviderRateLimitError,
    ProviderRequestRejectedError,
)
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteRevision
from infrastructure.config.agy import AgyNoteConfig
from infrastructure.config.settings import AppSettings
from infrastructure.providers.llm import agy_cli
from infrastructure.system.clock import SystemClock
from infrastructure.system.id_generator import Uuid7IdGenerator

_MODEL = "gemini-4-neon-low"
_PIN = hashlib.sha256(b"sample@example.invalid").hexdigest()


def _settings(**changes):
    return AppSettings(
        _env_file=None,
        app_name="test",
        app_env="test",
        log_level="INFO",
        mcp_server_name="test",
        default_timezone="UTC",
        provider_timeout_seconds=1,
        database_url="sqlite:///:memory:",
        moomoo_notes_remote_enabled=False,
        external_note_analysis_provider="deepseek",
        deepseek_api_key="fake-key",
        external_note_analysis_reasoning_effort="high",
        **dict(
            {
                "external_note_agy_account_sha256": _PIN,
                "external_note_agy_model": _MODEL,
                "external_note_agy_executable": Path("/fake/agy"),
            },
            **changes,
        ),
    )


def _bundle():
    resilience = Mock(acquire=AsyncMock())
    return build_external_note_services(
        settings=_settings(),
        repository=Mock(),
        review_repository=Mock(),
        research_uow_factory=Mock(),
        account_snapshots=Mock(),
        instruments=Mock(),
        monitors=Mock(),
        clock=SystemClock(),
        id_generator=Uuid7IdGenerator(),
        resilience=resilience,
    ), resilience


def _revision():
    now = datetime.now(UTC)
    return ExternalNoteRevision(
        note_revision_id="synthetic_revision",
        note_id="synthetic_note",
        version=1,
        content_sha256="a" * 64,
        source_revision_key="synthetic_key",
        title="test",
        summary="",
        full_body="本人：虚构样本只观察。",
        coverage=NoteCoverage.FULL,
        observed_at=now,
        source_timestamp=now,
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=(),
    )


def _reply(payload, model=_MODEL, step="agent_response", status="SUCCESS"):
    return b"\n".join(
        json.dumps(row).encode()
        for row in [
            {"event": "init", "init": {"model": model}},
            {"event": "step_update", "step_update": {"step_type": step}},
            {"event": "result", "result": {"status": status, "structured_output": payload}},
        ]
    )


def _answer():
    return {
        "change_relation": "NEW_THREAD",
        "material_change_summary": "观察",
        "viewpoints": [
            {
                "speaker_kind": "USER",
                "speaker_label": "USER",
                "source_block_ordinals": [0],
                "summary": "观察",
                "holding_horizon": "UNKNOWN",
                "direction": "UNKNOWN",
                "structure": "未知",
            }
        ],
        "user_scenarios": [
            {
                "scenario": s,
                "action": "NO_ACTION",
                "condition": "观察",
                "confirmation": "未知",
                "loss_boundary": "未知",
            }
            for s in ("UPSIDE", "SIDEWAYS", "PULLBACK", "INVALIDATION")
        ],
        "catalysts": [],
        "key_levels": [],
        "missing_evidence": [],
        "contradictions": [],
        "suggested_next_step": "WATCH",
    }


def test_approved_agy_route_only_overrides_first_pass():
    settings = _settings(external_note_agy_model="gemini-4-hydrogen-medium")
    cfg = settings.resolved_external_note_analysis_config
    assert isinstance(cfg, AgyNoteConfig)
    assert cfg.reasoning_effort == "medium"
    assert settings.resolved_external_note_review_config is None
    assert _PIN not in repr(cfg) and _PIN not in repr(settings)
    assert (
        _settings(external_note_analysis_enabled=False).resolved_external_note_analysis_config
        is None
    )
    assert (
        _settings(external_note_agy_model="").resolved_external_note_analysis_config.model
        == "deepseek-v4-flash"
    )
    for bad in (
        dict(external_note_agy_account_sha256=""),
        dict(external_note_agy_model="auto"),
        dict(external_note_agy_executable=Path("agy")),
    ):
        with pytest.raises(ConfigurationError):
            _ = _settings(**bad).resolved_external_note_analysis_config


@pytest.mark.asyncio
async def test_bound_cli_preserves_context_and_repairs_author_without_replaying_output(
    monkeypatch, tmp_path
):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("HTTPS_PROXY", "http://fake:api@proxy.invalid")
    monkeypatch.setenv("GEMINI_API_KEY", "synthetic-secret")
    provider, resilience = _bundle()
    dirs = []
    prompts = []

    async def run(exe, args, payload, root, env, timeout, **kwargs):
        assert exe == "/fake/agy"
        assert "HTTPS_PROXY" not in env and "GEMINI_API_KEY" not in env
        assert root.stat().st_mode & 0o077 == 0
        if args == ("login", "--status"):
            assert payload == b""
            dirs.append(root)
            return b"Signed in: Sample@Example.invalid"
        assert dirs[-1] == root
        assert "虚构样本" not in str(args)
        assert "--sandbox" in args and "--disable-slash-commands" in args
        options = json.loads(args[args.index("--settings") + 1])
        assert not options["useG1Credits"]
        assert {"mcp(*)", "read_file(*)", "command(*)", "write_file(*)"} <= set(
            options["permissions"]["deny"]
        )
        assert args[args.index("--model") + 1] == _MODEL
        prompt = json.loads(payload)["message"]["content"]
        assert all(x in prompt for x in ("虚构样本", "old-fact", "clarified"))
        assert "private failed response" not in prompt
        prompts.append(prompt)
        answer = _answer()
        if len(prompts) == 1:
            answer["viewpoints"][0].update(
                speaker_kind="NAMED_PERSON", summary="private failed response"
            )
        return _reply(answer)

    monkeypatch.setattr(agy_cli, "run_note_cli", run)
    result = await provider.service._interpretation.analyze(
        _revision(),
        '{"previous":"old-fact"}',
        interpretation_context={"clarification": "clarified"},
    )
    assert (result.status, result.provider, result.model, result.reasoning_effort) == (
        "SUCCEEDED",
        "agy",
        _MODEL,
        "low",
    )
    assert len(prompts) == len(dirs) == 2 and all(not path.exists() for path in dirs)
    resilience.acquire.assert_awaited_with(VendorId.AGY, "llm.complete")


@pytest.mark.asyncio
async def test_account_switch_or_unsafe_hooks_prevent_dispatch(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    provider, _ = _bundle()
    runner = AsyncMock(return_value=b"other@example.invalid")
    monkeypatch.setattr(agy_cli, "run_note_cli", runner)
    first = await provider.service._interpretation.analyze(_revision(), None)
    assert first.error_code == "PROVIDER_AUTHENTICATION_ERROR"
    assert runner.await_count == 1 and runner.await_args.args[2] == b""
    hooks = tmp_path / ".gemini/config/hooks.json"
    hooks.parent.mkdir(parents=True)
    hooks.write_text("{}")
    second = await provider.service._interpretation.analyze(_revision(), None)
    assert second.error_code == "PROVIDER_NOT_CONFIGURED"
    assert runner.await_count == 1


def test_provider_rejects_wrong_model_tool_events_and_invalid_or_truncated_streams():
    provider = agy_cli.AgyCliNoteProvider(_settings().resolved_external_note_analysis_config)
    for raw in (
        _reply({}, model="other"),
        _reply({}, step="tool"),
        _reply({}) + b"\n" + _reply({}),
    ):
        with pytest.raises(ProviderRequestRejectedError):
            provider._decode(raw)
    for raw in (b"private bad message", b"{}", _reply(None)):
        with pytest.raises(DataContractError) as error:
            provider._decode(raw)
        assert "private bad message" not in str(error.value)
    with pytest.raises(ProviderRateLimitError):
        agy_cli._check_failure(b'{"result":{"error":"quota exhausted"}}')
