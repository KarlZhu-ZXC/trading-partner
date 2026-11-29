"""Real FastMCP stdio integration for Phase 1B research tools."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from interfaces.mcp.server import PUBLIC_TOOL_NAMES

EXPECTED_TOOLS = PUBLIC_TOOL_NAMES


def _alembic_config(project_root: Path) -> Config:
    cfg = Config(str(project_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(project_root / "migrations"))
    return cfg


def _migrate(database_url: str, project_root: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Alembic env.py loads URL via AppSettings — set DATABASE_URL."""
    for key in list(os.environ):
        if key in __import__("conftest").APP_SETTINGS_ENV_KEYS:
            monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("APP_NAME", "trading-partner-research-stdio-test")
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("LOG_LEVEL", "INFO")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("MCP_SERVER_NAME", "trading-partner-research-stdio-test")
    monkeypatch.setenv("DEFAULT_TIMEZONE", "UTC")
    monkeypatch.setenv("PROVIDER_TIMEOUT_SECONDS", "5")
    command.upgrade(_alembic_config(project_root), "head")


def _stdio_settings(database_path: Path) -> dict[str, str]:
    """Explicit disposable runtime; never load the checkout owner's .env."""
    return {
        "RUNTIME_ROOT": str(database_path.parent),
        "APP_NAME": "trading-partner-research-stdio-test",
        "APP_ENV": "test",
        "LOG_LEVEL": "INFO",
        "DATABASE_URL": f"sqlite:///{database_path}",
        "MCP_SERVER_NAME": "trading-partner-research-stdio-test",
        "DEFAULT_TIMEZONE": "UTC",
        "PROVIDER_TIMEOUT_SECONDS": "5",
        # The stdio contract is deterministic and must never depend on public
        # A-share endpoints. Provider routing behavior has fixture-backed
        # contract coverage in tests/contracts/a_share/.
        "EASTMONEY_ENABLED": "false",
        "TENCENT_ENABLED": "false",
        "CNINFO_ENABLED": "false",
        "NAHS_ENABLED": "false",
        "SINA_ENABLED": "false",
        "THS_ENABLED": "false",
        "CLS_ENABLED": "false",
        "IWENCAI_ENABLED": "false",
    }


def _parse_envelope(result: Any) -> dict[str, Any]:
    assert result.isError is False, getattr(result, "content", result)
    assert result.content, "tool result missing content"
    text = result.content[0].text
    payload = json.loads(text)
    assert isinstance(payload, dict)
    assert "ok" in payload
    assert "errors" in payload
    return payload


class _CompactSession:
    """Route lifecycle semantics through the sole compact public names."""

    _GROUPED = {
        "investment_case_create": ("investment_case_manage", "create"),
        "investment_case_update": ("investment_case_manage", "update"),
        "investment_case_query": ("research_get", "query"),
        "investment_case_archive": ("investment_case_manage", "archive"),
        "research_state_get": ("research_get", "state"),
        "research_state_update": ("research_judgment_propose", "research_state"),
        "thesis_revision_propose": ("research_judgment_propose", "thesis_revision"),
        "thesis_history_get": ("research_get", "thesis_history"),
    }
    def __init__(self, session: ClientSession) -> None:
        self._session = session

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> Any:
        if name in self._GROUPED:
            target, operation = self._GROUPED[name]
            return await self.call_tool(
                target,
                {"request": {"operation": operation, **arguments}},
            )
        if name == "thesis_revision_confirm":
            return await self._session.call_tool(
                "research_judgment_confirm",
                {"request": {"operation": "candidate", **arguments}},
            )
        if name in PUBLIC_TOOL_NAMES:
            return await self._session.call_tool(name, arguments)
        if name == "investment_case_manage":
            # The lifecycle test explicitly authorizes its Subject mutations.
            return await self._session.call_tool("capability_write", {
                "tool": name, "arguments": arguments, "confirmation": name,
            })
        return await self._session.call_tool("capability_read", {
            "tool": name, "arguments": arguments,
        })


def _revision_payload(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "kind": "thesis_revision",
        "title": "Primary demand thesis",
        "statement": "Demand is structural over multi-year horizon",
        "rationale": "Hyperscaler capex and CUDA ecosystem lock-in",
        "confidence_band": "high",
        "rating": "buy",
        "invalidation_check_note": "Monitor gross margin and export controls",
        "assumptions": [
            {
                "statement": "AI spend continues",
                "basis": "Hyperscaler guidance",
                "falsifiability": "Capex cuts for two quarters",
            }
        ],
        "invalidations": [
            {
                "description": "Gross margin collapse",
                "observable": "Gross margin below 50%",
                "severity": "hard",
            }
        ],
        "thesis_role": "primary",
    }
    base.update(overrides)
    return base


@pytest.mark.asyncio
async def test_research_mcp_tools_stdio_full_lifecycle(
    tmp_path: Path, project_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "research_stdio.db"
    database_url = f"sqlite:///{database_path}"
    _migrate(database_url, project_root, monkeypatch)

    settings = _stdio_settings(database_path)
    runtime_env = tmp_path / "runtime.env"
    runtime_env.write_text(
        "\n".join(f"{key}={value}" for key, value in settings.items()) + "\n",
        encoding="utf-8",
    )
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "interfaces.mcp.server", "--env-file", str(runtime_env)],
        cwd=str(project_root),
        env={**os.environ, **settings},
    )

    async with stdio_client(params) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        api = _CompactSession(session)

        # One real subprocess owns the public-surface and transport contract.
        tools = await session.list_tools()
        names = {tool.name for tool in tools.tools}
        assert names == EXPECTED_TOOLS
        assert len(names) == 9
        discovery_result = await session.call_tool(
            "capability_discover", {"tool": "portfolio_get", "operation": "positions"}
        )
        assert discovery_result.isError is False
        discovery = json.loads(discovery_result.content[0].text)
        from jsonschema import Draft202012Validator

        Draft202012Validator(discovery["inputSchema"]).validate(
            {"request": {"operation": "positions"}}
        )
        assert "behavior_summary" not in json.dumps(discovery["inputSchema"])
        assert discovery["call_tool"] == "capability_read"
        assert "portfolio_get" not in names
        rejected = await session.call_tool("portfolio_get", {"request": {"operation": "positions"}})
        assert rejected.isError
        assert {tool.name for tool in (await session.list_tools()).tools} == names
        # No old aliases or internal Evidence writes.
        assert "open_question_create" not in names
        assert "thesis_revision_reject" not in names
        assert "thesis_revision_withdraw" not in names
        assert "evidence_create" not in names
        assert "report_create" not in names

        # Phase 1A health tool remains wired.
        health = _parse_envelope(await api.call_tool("system_health", {}))
        assert health["ok"] is True

        # Local-first resolution stays covered across the real stdio transport.
        a_share = _parse_envelope(
            await api.call_tool(
                "instrument_resolve",
                {"market": "A_SHARE", "query": "600519"},
            )
        )
        assert a_share["ok"] is True
        assert a_share["data"]["instrument"]["instrument_id"] == (
            "equity:A_SHARE:600519.SH"
        )
        us_equity = _parse_envelope(
            await api.call_tool(
                "instrument_resolve",
                {"market": "US", "query": "NVDA"},
            )
        )
        assert us_equity["ok"] is True
        assert us_equity["data"]["instrument"]["instrument_id"] == "equity:US:NVDA"

        # Exercise the grouped A-share schema/serialization without a live
        # Provider. A deterministic unavailable envelope is a valid transport
        # result; fixture-backed tests own successful Provider semantics.
        snapshot = _parse_envelope(
            await api.call_tool(
                "a_share_get_facts",
                {
                    "request": {
                        "operation": "snapshot",
                        "instrument_id": "equity:A_SHARE:600519.SH",
                    }
                },
            )
        )
        assert snapshot["market"] == "A_SHARE"
        assert str(snapshot["request_id"]).startswith("req_")
        assert snapshot.get("data") is None or isinstance(snapshot["data"], dict)

        # ---- investment_case create / query ----
        created = _parse_envelope(
            await api.call_tool(
                "investment_case_create",
                {
                    "case_type": "company",
                    "title": "NVDA long-horizon",
                    "summary": "Structural GPU demand thesis for multi-year hold",
                    "primary_instrument_id": "equity:US:NVDA",
                    "topic_tags": ["ai", "semiconductors"],
                    "linked_case_ids": [],
                    "confirmed_by": "user",
                    "idempotency_key": "case-create-1",
                },
            )
        )
        assert created["ok"] is True, json.dumps(created, ensure_ascii=False)
        case_id = created["data"]["case_id"]
        assert case_id.startswith("case_")
        assert created["data"]["status"] == "draft"

        got = _parse_envelope(await api.call_tool("investment_case_query", {"case_id": case_id}))
        assert got["ok"] is True
        assert got["data"]["case_id"] == case_id
        assert got["data"]["title"] == "NVDA long-horizon"

        current = _parse_envelope(await api.call_tool(
            "view_get", {"request": {"operation": "current", "subject_id": case_id}},
        ))
        assert current["ok"] is True
        assert current["data"] == {"case_id": case_id, "status": "NO_CONFIRMED_VIEW"}

        updated = _parse_envelope(
            await api.call_tool(
                "investment_case_update",
                {
                    "case_id": case_id,
                    "summary": "Updated structural GPU demand scope",
                    "topic_tags": ["ai", "semiconductors", "long-horizon"],
                    "reviewed_by": "user",
                    "idempotency_key": "case-update-1",
                },
            )
        )
        assert updated["ok"] is True, updated
        assert updated["data"]["case_id"] == case_id
        assert updated["data"]["summary"] == "Updated structural GPU demand scope"
        assert updated["data"]["topic_tags"] == ["ai", "semiconductors", "long-horizon"]

        updated_again = _parse_envelope(
            await api.call_tool(
                "investment_case_update",
                {
                    "case_id": case_id,
                    "summary": "Updated structural GPU demand scope",
                    "topic_tags": ["ai", "semiconductors", "long-horizon"],
                    "reviewed_by": "user",
                    "idempotency_key": "case-update-1",
                },
            )
        )
        assert updated_again["ok"] is True
        assert updated_again["degraded"] is True
        assert updated_again["data"]["case_id"] == case_id

        listed = _parse_envelope(
            await api.call_tool(
                "investment_case_query",
                {"include_archived": False, "limit": 50, "offset": 0},
            )
        )
        assert listed["ok"] is True
        assert listed["data"]["total"] >= 1
        assert any(item["case_id"] == case_id for item in listed["data"]["items"])

        activate = _parse_envelope(
            await api.call_tool(
                "research_state_update",
                {
                    "case_id": case_id,
                    "payload": {
                        "kind": "case_status_change",
                        "action": "update",
                        "new_status": "active",
                    },
                    "confirmation_mode": "strict_review",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Activate the Research Subject before live judgment",
                    "idempotency_key": "case-activate-1",
                },
            )
        )
        assert activate["ok"] is True, activate
        activated = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": activate["data"]["candidate_id"],
                    "action": "confirm",
                    "reviewed_by": "user",
                },
            )
        )
        assert activated["ok"] is True, activated

        # ---- thesis_revision propose + confirm ----
        proposed = _parse_envelope(
            await api.call_tool(
                "thesis_revision_propose",
                {
                    "case_id": case_id,
                    "thesis_id": None,
                    "payload": _revision_payload(),
                    "confirmation_mode": "strict_review",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Initial primary thesis from research discussion",
                    "idempotency_key": "thesis-propose-1",
                },
            )
        )
        assert proposed["ok"] is True, proposed
        candidate_id = proposed["data"]["candidate_id"]
        assert candidate_id.startswith("run_")
        assert proposed["data"]["status"] == "proposed"
        assert proposed["data"]["kind"] == "thesis_revision"

        # Idempotent re-propose returns same candidate + DUPLICATE warning
        reprop = _parse_envelope(
            await api.call_tool(
                "thesis_revision_propose",
                {
                    "case_id": case_id,
                    "thesis_id": None,
                    "payload": _revision_payload(),
                    "confirmation_mode": "strict_review",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Initial primary thesis from research discussion",
                    "idempotency_key": "thesis-propose-1",
                },
            )
        )
        assert reprop["ok"] is True, reprop
        assert reprop["degraded"] is True
        assert reprop["data"]["candidate_id"] == candidate_id
        assert any(w["code"] == "DUPLICATE_IDEMPOTENCY_KEY" for w in reprop["warnings"])

        # Pending candidates appear in research_state_get before confirm
        pending_state = _parse_envelope(
            await api.call_tool(
                "research_state_get",
                {
                    "case_id": case_id,
                    "include_archived_theses": False,
                    "include_watchlist": True,
                },
            )
        )
        assert pending_state["ok"] is True, pending_state
        pending_ids = {c["candidate_id"] for c in pending_state["data"]["pending_candidates"]}
        assert candidate_id in pending_ids

        # codex cannot confirm (schema → JSON-RPC/tool error, not envelope)
        codex_confirm = await api.call_tool(
            "thesis_revision_confirm",
            {
                "candidate_id": candidate_id,
                "action": "confirm",
                "reviewed_by": "codex",
            },
        )
        assert codex_confirm.isError is True

        confirmed = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": candidate_id,
                    "action": "confirm",
                    "reviewed_by": "user",
                    "submitted_via": "codex_chat",
                    "authorization_note": "我确认这个候选",
                    "review_note": "User confirmed primary thesis",
                },
            )
        )
        assert confirmed["ok"] is True, confirmed
        assert confirmed["data"]["candidate"]["status"] == "confirmed"
        assert confirmed["data"]["research_state"] is not None
        # affected_entity_id is revision-oriented; thesis_id lives on the state snapshot.
        theses = confirmed["data"]["research_state"]["theses"]
        assert len(theses) >= 1
        thesis_id = theses[0]["thesis_id"]
        assert thesis_id.startswith("thesis_")

        # history after confirm
        history = _parse_envelope(
            await api.call_tool("thesis_history_get", {"thesis_id": thesis_id})
        )
        assert history["ok"] is True, history
        assert history["data"]["thesis"]["thesis_id"] == thesis_id
        assert len(history["data"]["revisions"]) >= 1

        # ---- reject path ----
        reject_prop = _parse_envelope(
            await api.call_tool(
                "thesis_revision_propose",
                {
                    "case_id": case_id,
                    "thesis_id": thesis_id,
                    "payload": _revision_payload(
                        title="Aggressive upside",
                        statement="Demand doubles again next year",
                        replaces_revision_no=1,
                    ),
                    "confirmation_mode": "normal",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Upside scenario candidate",
                    "idempotency_key": "thesis-propose-reject",
                },
            )
        )
        assert reject_prop["ok"] is True, reject_prop
        reject_cand = reject_prop["data"]["candidate_id"]

        rejected = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": reject_cand,
                    "action": "reject",
                    "reviewed_by": "user",
                    "rejection_reason": "Too aggressive without evidence",
                },
            )
        )
        assert rejected["ok"] is True, rejected
        assert rejected["data"]["status"] == "rejected"

        # ---- withdraw path ----
        withdraw_prop = _parse_envelope(
            await api.call_tool(
                "thesis_revision_propose",
                {
                    "case_id": case_id,
                    "thesis_id": thesis_id,
                    "payload": _revision_payload(
                        title="Withdraw me",
                        statement="Temporary draft thesis",
                        replaces_revision_no=1,
                    ),
                    "confirmation_mode": "normal",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Will withdraw after rethink",
                    "idempotency_key": "thesis-propose-withdraw",
                },
            )
        )
        assert withdraw_prop["ok"] is True, withdraw_prop
        withdraw_cand = withdraw_prop["data"]["candidate_id"]

        withdrawn = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": withdraw_cand,
                    "action": "withdraw",
                    "reviewed_by": "codex",
                    "review_note": "Withdrawing own NORMAL candidate",
                },
            )
        )
        assert withdrawn["ok"] is True, withdrawn
        assert withdrawn["data"]["status"] == "withdrawn"

        # research_state_update must not create cases (envelope business error)
        blocked_create = _parse_envelope(
            await api.call_tool(
                "research_state_update",
                {
                    "case_id": case_id,
                    "payload": {
                        "kind": "case_status_change",
                        "action": "create",
                        "case_type": "theme",
                        "title": "Should fail",
                        "summary": "Must use investment_case_create",
                    },
                    "confirmation_mode": "normal",
                    "proposed_by": "user",
                    "proposed_by_rationale": "attempt bypass",
                    "idempotency_key": "bad-case-create",
                },
            )
        )
        assert blocked_create["ok"] is False
        assert blocked_create["errors"]
        assert "research_subject_create" in blocked_create["errors"][0]["message"]

        # ---- research_state_update: open_question + watchlist ----
        oq = _parse_envelope(
            await api.call_tool(
                "research_state_update",
                {
                    "case_id": case_id,
                    "payload": {
                        "kind": "open_question",
                        "action": "create",
                        "text": "What is the next-gen GPU launch timing?",
                    },
                    "confirmation_mode": "normal",
                    "proposed_by": "codex",
                    "proposed_by_rationale": "Track launch cadence uncertainty",
                    "idempotency_key": "oq-create-1",
                },
            )
        )
        assert oq["ok"] is True, oq
        assert oq["data"]["kind"] == "open_question"
        assert oq["data"]["status"] == "proposed"

        oq_confirm = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": oq["data"]["candidate_id"],
                    "action": "confirm",
                    "reviewed_by": "user",
                },
            )
        )
        assert oq_confirm["ok"] is True, oq_confirm

        wl = _parse_envelope(
            await api.call_tool(
                "research_state_update",
                {
                    "case_id": case_id,
                    "payload": {
                        "kind": "watchlist_item",
                        "action": "create",
                        "market": "US",
                        "symbol": "AVGO",
                        "display_name": "Broadcom",
                        "thesis_hint": "Custom ASIC peer for comparison",
                        "triggers": ["earnings miss", "export control"],
                        "case_id": case_id,
                    },
                    "confirmation_mode": "normal",
                    "proposed_by": "user",
                    "proposed_by_rationale": "Peer watchlist entry",
                    "idempotency_key": "wl-create-1",
                },
            )
        )
        assert wl["ok"] is True, wl
        assert wl["data"]["kind"] == "watchlist_item"

        wl_confirm = _parse_envelope(
            await api.call_tool(
                "thesis_revision_confirm",
                {
                    "candidate_id": wl["data"]["candidate_id"],
                    "action": "confirm",
                    "reviewed_by": "user",
                },
            )
        )
        assert wl_confirm["ok"] is True, wl_confirm

        # ---- research_state_get snapshot ----
        state = _parse_envelope(
            await api.call_tool(
                "research_state_get",
                {
                    "case_id": case_id,
                    "include_archived_theses": False,
                    "include_watchlist": True,
                },
            )
        )
        assert state["ok"] is True, state
        data = state["data"]
        assert data["subject"]["case_id"] == case_id
        assert len(data["theses"]) >= 1
        assert len(data["latest_revisions"]) >= 1
        assert len(data["open_questions"]) >= 1
        assert len(data["watchlist_items"]) >= 1

        # ---- archive is blocked while a live Thesis remains ----
        archived = _parse_envelope(
            await api.call_tool(
                "investment_case_archive",
                {
                    "case_id": case_id,
                    "archived_reason": "Thesis invalidated by policy shift",
                    "reviewed_by": "user",
                    "idempotency_key": "case-archive-1",
                },
            )
        )
        assert archived["ok"] is False, archived
        assert archived["errors"][0]["code"] == "RESEARCH_STATE_CONFLICT"

        # business error still ToolEnvelope (not JSON-RPC)
        missing_case_id = "case_00000000-0000-7000-8000-000000000099"
        missing = _parse_envelope(
            await api.call_tool(
                "investment_case_query",
                {"case_id": missing_case_id},
            )
        )
        assert missing["ok"] is False
        assert missing["errors"]
        assert missing["errors"][0]["code"]

        missing_view = _parse_envelope(await api.call_tool(
            "view_get", {"request": {"operation": "current", "subject_id": missing_case_id}},
        ))
        assert missing_view["ok"] is False
        assert missing_view["errors"][0]["code"] == missing["errors"][0]["code"]

        # schema validation failure is MCP tool error (not ToolEnvelope ok=false)
        bad_id = await api.call_tool(
            "investment_case_query",
            {"case_id": "case_not-a-uuid"},
        )
        assert bad_id.isError is True

        # create-case idempotency warning path
        create_again = _parse_envelope(
            await api.call_tool(
                "investment_case_create",
                {
                    "case_type": "company",
                    "title": "NVDA long-horizon",
                    "summary": "Structural GPU demand thesis for multi-year hold",
                    "primary_instrument_id": "equity:US:NVDA",
                    "topic_tags": ["ai", "semiconductors"],
                    "linked_case_ids": [],
                    "confirmed_by": "user",
                    "idempotency_key": "case-create-1",
                },
            )
        )
        assert create_again["ok"] is True
        assert create_again["degraded"] is True
        assert any(w["code"] == "DUPLICATE_IDEMPOTENCY_KEY" for w in create_again["warnings"])
        assert create_again["data"]["case_id"] == case_id
