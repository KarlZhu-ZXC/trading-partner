"""Public, paged read of an exact recorded fill, shared with Console."""

from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from jsonschema import Draft202012Validator
from pydantic_core import to_json
from test_fill_cycle_review import ADD, BUY, ENTRY, NOW, SELL, anchor, receipt, setup

from domain.portfolio.enums import AccountTransactionKind
from infrastructure.persistence.account_transaction_repository import (
    SqlAlchemyAccountTransactionRepository,
)
from infrastructure.system.id_generator import Uuid7IdGenerator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.agent.capability_gateway import create_agent_capability_gateway
from interfaces.mcp.server import create_capability_registry, create_mcp_server
from interfaces.shared.result_compaction import (
    CANONICAL_RESULT_MAX_BYTES,
    MCP_TEXT_CONTENT_MAX_BYTES,
    compact_tool_result,
    serialized_size,
)


def conversation(service, clock):
    container = MagicMock()
    container.settings = SimpleNamespace(mcp_server_name="Synthetic Fill Review")
    container.services.account_transactions = service
    container.context.clock = clock
    container.context.id_generator = Uuid7IdGenerator()
    container.context.secret_redactor = DefaultSecretRedactor()
    return create_mcp_server(container)._tool_manager, container


def arguments(fill=BUY, **extra):
    return {
        "tool": "portfolio_get",
        "arguments": {
            "request": {
                "operation": "fill_cycle_review",
                "provider": fill.provider.value,
                "account_ref": fill.account_ref,
                "provider_transaction_id": fill.provider_transaction_id,
                **extra,
            }
        },
    }


@pytest.mark.asyncio
async def test_discover_then_read_matches_console_and_stale_continuations_fail_closed():
    clock = SimpleNamespace(now=lambda: NOW)
    other = replace(BUY, account_ref="second-synthetic")
    service, engine = setup(
        (BUY, ADD, SELL, other),
        (
            receipt("first", ENTRY, ADD.occurred_at),
            receipt("last", ADD.occurred_at, SELL.occurred_at),
        ),
        clock=clock,
    )
    manager, container = conversation(service, clock)
    exact = await manager.call_tool(
        "capability_discover", {"tool": "portfolio_get", "operation": "fill_cycle_review"}
    )
    assert exact["call_tool"] == "capability_read" and exact["effect"] == "READ_DURABLE"
    validator = Draft202012Validator(exact["inputSchema"])
    args = arguments()["arguments"]
    assert not list(validator.iter_errors(args))
    for invalid in (
        {"fees": "0"},
        {"include_content": True},
        {"provider": "unrelated"},
        {"page_size": 0},
        {"page_size": 21},
        {"cursor": "wrong"},
    ):
        assert list(validator.iter_errors({"request": {**args["request"], **invalid}}))
    assert list(
        validator.iter_errors(
            {"request": {"operation": "fill_cycle_review", "account_ref": BUY.account_ref}}
        )
    )
    assert (
        create_capability_registry(container)
        .find_operation("portfolio_get", "fill_cycle_review")
        .auto_allowed
    )

    result = await manager.call_tool("capability_read", arguments(page_size=2))
    data = result["data"]
    reference = service.review_fill_cycle(anchor())
    assert result["ok"] and result["sources"] and data["execution_effect"] is False
    assert Decimal(data["net_realized_pnl"]) == reference.net_realized_pnl == 47
    assert Decimal(data["cycle_return"]) == reference.cycle_return
    assert [r["provider_transaction_id"] for r in data["evidence"]] == list(
        reference.activity_ids[:2]
    )
    assert data["member_count"] == 3 and data["receipt_count"] == 2
    gateway = create_agent_capability_gateway(create_capability_registry(container))
    assert any(d.operation == "fill_cycle_review" for d in gateway.search("成交复盘", limit=3))
    agent_read = await gateway.read(
        "portfolio_get", "fill_cycle_review", arguments(page_size=2)["arguments"]["request"]
    )
    assert agent_read.result["data"] == data
    cursor = data["next_cursor"]
    assert cursor and BUY.account_ref not in cursor
    clock.now = lambda: NOW + timedelta(seconds=1)
    next_page = (
        await manager.call_tool("capability_read", arguments(cursor=cursor, page_size=20))
    )["data"]
    assert (
        next_page["offset"] == 2 and next_page["next_cursor"] is None and not next_page["has_more"]
    )
    assert (
        next_page["evidence"][0]["fill"]["provider_transaction_id"] == SELL.provider_transaction_id
    )
    assert [r["receipt"]["receipt_id"] for r in next_page["evidence"][1:]] == ["first", "last"]
    assert next_page["evidence_version"] == data["evidence_version"]

    wrong = await manager.call_tool("capability_read", arguments(other, cursor=cursor))
    assert not wrong["ok"] and wrong["data"] is None
    repo = SqlAlchemyAccountTransactionRepository(engine)
    repo.append_many(
        (
            replace(
                ADD,
                provider_transaction_id="unallocated-fee",
                kind=AccountTransactionKind.FEE,
                side=None,
                quantity=None,
                price=None,
                cash_amount=Decimal(-1),
            ),
        )
    )
    stale = await manager.call_tool("capability_read", arguments(cursor=cursor))
    assert not stale["ok"] and stale["errors"][0]["details"]["code"] == "FILL_CYCLE_CURSOR_STALE"
    fresh = (await manager.call_tool("capability_read", arguments()))["data"]
    assert (
        fresh["cycle_return"] is None and "CYCLE_SEPARATE_FEE_UNALLOCATED" in fresh["warning_codes"]
    )
    assert fresh["net_realized_pnl"] is None
    assert Decimal(fresh["gross_realized_pnl"]) == reference.gross_realized_pnl
    assert Decimal(fresh["maximum_deployed_capital"]) == reference.maximum_deployed_capital
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("identifier_tail", ("测" * 253, "a" * 124))
async def test_transport_resizes_whole_records_before_advancing_and_withholds_an_indivisible_page(
    identifier_tail,
):
    # A real projected cycle with long provider identifiers exceeds a normal transport page.
    clock = SimpleNamespace(now=lambda: NOW)
    buys = tuple(
        replace(
            BUY,
            provider_transaction_id=f"{i:02d}-" + identifier_tail,
            occurred_at=ENTRY + timedelta(minutes=i),
            quantity=Decimal(1),
        )
        for i in range(34)
    )
    sale = replace(SELL, quantity=Decimal(len(buys)))
    service, engine = setup(
        (*buys, sale), (receipt("coverage", ENTRY, SELL.occurred_at),), clock=clock
    )
    manager, container = conversation(service, clock)
    expected = [f.provider_transaction_id for f in (*buys, sale)]
    seen = []
    reported = []
    cursor = None
    while True:
        query = arguments(buys[0], page_size=20, **({"cursor": cursor} if cursor else {}))
        result = await manager.call_tool("capability_read", query)
        assert result["ok"] and serialized_size(result) <= CANONICAL_RESULT_MAX_BYTES
        assert len(to_json(result, indent=2)) <= MCP_TEXT_CONTENT_MAX_BYTES
        page = result["data"]
        assert page["offset"] == len(seen) + len(reported)
        for row in page["evidence"]:
            if row["kind"] == "MEMBER_FILL":
                assert row["fill"]["provider_transaction_id"] == row["provider_transaction_id"]
                seen.append(row["provider_transaction_id"])
            else:
                reported.append(row["receipt"]["receipt_id"])
        if cursor is None:
            assert len(page["evidence"]) < 20
        cursor = page["next_cursor"]
        if not cursor:
            break
        assert page["has_more"] and len(seen) + len(reported) < page["evidence_count"]
    assert expected == seen and reported == ["coverage"]
    raw = await create_capability_registry(container).invoke_uncompacted(
        "portfolio_get", arguments(buys[0], page_size=1)["arguments"]
    )
    failed = compact_tool_result(
        raw, max_bytes=512, capability="portfolio_get", operation="fill_cycle_review"
    )
    assert failed["ok"] is False and failed["data"] is None and "next_cursor" not in str(failed)
    assert failed["errors"][0]["code"] == "FILL_CYCLE_EVIDENCE_UNAVAILABLE"
    engine.dispose()
