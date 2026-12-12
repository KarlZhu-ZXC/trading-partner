from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace

import pytest
from test_note_desk import NOW, setup

from conftest import FixedClock, SequentialIdGenerator
from domain.common.errors import DataContractError
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.mcp.tools.view_review import build_view_review_adapters
from interfaces.shared.durable_page import durable_page, page_offset
from interfaces.shared.result_compaction import (
    compact_mcp_result,
    compact_tool_result,
    serialized_size,
)


@pytest.mark.parametrize(("tool", "operation", "field"), [
    ("portfolio_get", "transactions", "transactions"),
    ("view_get", "notes", "items"),
    ("portfolio_get", "activity_review", "actions"),
])
def test_compacted_pages_deliver_whole_rows_and_reject_changes(tool, operation, field):
    rows = [{"i": index, "label": "合成数据" * 15} for index in range(223)]
    cursor, received = None, []
    while True:
        data = durable_page({field: rows}, field, cursor, 200, scope="period")
        result = compact_mcp_result(
            {"ok": True, "data": data}, capability=tool,
            arguments={"request": {"operation": operation}}, max_bytes=2000,
        )
        page = result["data"]
        assert page["returned_count"] == len(page[field]) > 0
        received.extend(page[field])
        cursor = page["next_cursor"]
        if cursor is None:
            assert page["has_more"] is False
            break
        assert page_offset(cursor) == len(received)
        with pytest.raises(DataContractError):
            durable_page({field: rows[1:]}, field, cursor, 200, scope="period")
        with pytest.raises(DataContractError):
            durable_page({field: rows}, field, cursor, 200, scope="other")
    assert received == rows


def test_archive_continuation_is_bound_to_saved_revisions_and_filter():
    notes, _, service = setup()
    values = notes.latest_for_identities.return_value
    notes.browse_latest.return_value = (values, True, "first")
    context = SimpleNamespace(clock=FixedClock(NOW), id_generator=SequentialIdGenerator())
    container = SimpleNamespace(context=context, services=SimpleNamespace(note_desk=service))
    container.context.secret_redactor = DefaultSecretRedactor()
    inbox = build_view_review_adapters(container).notes_inbox
    first = inbox(limit=1)
    assert first["ok"]
    cursor = first["data"]["next_cursor"]
    assert cursor and "Private summary" not in str(first)
    notes.browse_latest.return_value = (values, False, "first")
    second = inbox(limit=1, cursor=cursor)
    assert second["ok"] and second["data"]["next_cursor"] is None
    assert notes.browse_latest.call_args.kwargs["offset"] == 1
    notes.browse_latest.return_value = (values, False, "changed")
    assert inbox(limit=1, cursor=cursor)["ok"] is False


def test_archive_filter_does_not_offer_a_cursor_past_the_last_matching_revision():
    notes, _, service = setup()
    (identity, latest), = notes.latest_for_identities.return_value
    older = replace(latest, observed_at=NOW - timedelta(days=2))
    notes.browse_latest.return_value = (((identity, latest), (identity, older)), True, "fixed")
    page = service.inbox(limit=1, archive_offset=0, observed_after=NOW - timedelta(days=1))
    assert page["returned_count"] == 1 and not page["has_more"]


def test_page_budget_includes_cursor_and_keeps_the_last_page_intact():
    rows = [{"ref": i} for i in range(20)]
    args = dict(capability="portfolio_get", operation="transactions")

    def page(limit):
        data = durable_page({"transactions": rows}, "transactions", None, limit, scope="test")
        return {"ok": True, "data": data}

    # A completed page has no continuation. Dropping its last row can make it bigger.
    full = page(len(rows))
    assert serialized_size(full) < serialized_size(page(len(rows) - 1))
    assert compact_tool_result(full, **args, max_bytes=serialized_size(full)) == full
    budget = serialized_size(page(10))
    assert budget < serialized_size(full)
    assert compact_tool_result(full, **args, max_bytes=budget) == page(10)
    assert compact_tool_result(full, **args, max_bytes=budget - 1) == page(9)
    tiny = compact_tool_result(full, **args, max_bytes=32)
    assert serialized_size(tiny) <= 32 and "next_cursor" not in str(tiny)
    assert full == page(len(rows))


@pytest.mark.parametrize("oversized", [{"quantity": "1" * 1100}, {"members": list(range(129))}])
def test_paging_stops_before_a_partially_projected_record(oversized):
    rows = [{"quantity": "1.00"}, oversized, {"quantity": "3.00"}]

    def fetch(cursor=None):
        data = durable_page({"transactions": rows}, "transactions", cursor, 3, scope="test")
        return compact_mcp_result(
            {"ok": True, "data": data}, capability="portfolio_get",
            arguments={"request": {"operation": "transactions"}},
        )

    first = fetch()["data"]
    assert first["transactions"] == rows[:1]
    assert page_offset(first["next_cursor"]) == 1
    blocked = fetch(first["next_cursor"])
    assert not blocked["ok"] and blocked["data"] is None
    assert blocked["errors"][0]["code"] == "PAGE_RECORD_TOO_LARGE"
