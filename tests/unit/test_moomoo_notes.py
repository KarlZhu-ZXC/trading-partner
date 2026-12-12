from __future__ import annotations

import asyncio
import json
import sqlite3
from contextlib import closing
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from sqlalchemy import create_engine

from application.ports.agent_model_provider import ModelResponse, ModelToolCall
from application.ports.external_note_provider import (
    ExternalNoteScanResult,
    ObservationSourceCapability,
)
from application.services.external_note_interpretation_service import (
    ExternalNoteInterpretationService,
)
from application.services.external_note_sync_service import (
    ExternalNoteSyncService,
    ExternalObservationCaptureRequest,
)
from domain.common.errors import DataContractError
from domain.external_note.attribution import (
    attributed_blocks,
    detect_section_order,
    prefer_proven_complete_text,
)
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind, NoteSyncStatus
from domain.external_note.models import (
    AttributedNoteBlock,
    ExternalNoteInterpretation,
    ExternalNoteRevision,
)
from infrastructure.persistence.external_note_repository import (
    SqlAlchemyExternalNoteRepository,
)
from infrastructure.persistence.observation_capture_store import (
    OwnerOnlyObservationCaptureStore,
)
from infrastructure.providers.local_observations import LocalObservationInboxProvider
from infrastructure.providers.moomoo_notes import (
    MoomooNotesCacheProvider,
    MoomooNotesRemoteClient,
    owner_only_cookie_file_configured,
    write_owner_only_cookie_file,
)

NOW = datetime(2026, 8, 27, 12, tzinfo=UTC)


def _stock_database(path: Path) -> None:
    with closing(sqlite3.connect(path)) as connection:
        connection.execute(
            "CREATE TABLE t_stock(stock_id INTEGER PRIMARY KEY, code TEXT, "
            "exchange TEXT, instrument_type INTEGER)"
        )
        connection.execute("INSERT INTO t_stock VALUES(79894981859506, 'AFRM', 'US', 3)")
        connection.commit()


def _cache(
    cache: Path,
    *,
    include_editor: bool = True,
    user_text: str = "目前在70-80区间震荡",
    external_text: str = "突破82还是看100",
    include_date: bool = True,
) -> None:
    listed = {
        "code": 0,
        "message": "成功",
        "data": {
            "feed": [
                {
                    "feedId": "117156244357125",
                    "feedTitle": "AFRM",
                    "summaryDesc": f"{user_text}。宝总：{external_text}",
                    "timestamp": 1787662506,
                    "viewPermission": {"permissionType": 2, "userIds": []},
                    "allRelatedStockInfos": [{"stockId": "79894981859506"}],
                }
            ]
        },
    }
    (cache / "note-list_0").write_bytes(
        b"https://www.moomoo.com/community/v2/api/note/list?redacted=1"
        + json.dumps(listed, ensure_ascii=False).encode()
    )
    if not include_editor:
        return
    state = {
        "editor": {
            "params": {
                "fid": "117156244357125",
                "feedData": {
                    "feed_title": "AFRM",
                    "all_related_stock_infos": [{"stock_id": "79894981859506"}],
                    "module_items": [
                        {
                            "rich_text": {
                                "content": (
                                    f"<p>08/25</p><p>{user_text}</p>"
                                    if include_date
                                    else f"<p>{user_text}</p>"
                                )
                            }
                        },
                        {"rich_text": {"content": f"<p>宝总：{external_text}</p>"}},
                    ],
                },
            }
        }
    }
    (cache / "editor_0").write_text(
        "https://www.moomoo.com/hans/community/sns-editor\n"
        "window.__INITIAL_STATE__ = " + json.dumps(state, ensure_ascii=False),
        encoding="utf-8",
    )


def _remote_editor_html(
    body: str = "远程完整正文", *, feed_id: str = "117156244357125",
    timestamp: int | None = None,
) -> bytes:
    state = {
        "editor": {
            "params": {
                "fid": feed_id,
                "feedData": {
                    "feed_title": "AFRM",
                    "timestamp": timestamp,
                    "all_related_stock_infos": [{"stock_id": "79894981859506"}],
                    "module_items": [
                        {"rich_text": {"content": f"<p>{body}</p>"}},
                        {"rich_text": {"content": "<p>宝总：等待确认</p>"}},
                    ],
                },
            }
        }
    }
    return (
        "<!doctype html><script>window.__INITIAL_STATE__ = "
        + json.dumps(state, ensure_ascii=False)
        + "</script>"
    ).encode()


def _remote_list_payload(summary: str = "远程完整正文") -> dict[str, object]:
    return {
        "code": 0,
        "message": "success",
        "data": {
            "feed": [
                {
                    "feedId": "117156244357125",
                    "feedTitle": "AFRM",
                    "summaryDesc": summary,
                    "timestamp": 1787662506,
                    "viewPermission": {"permissionType": 2},
                    "allRelatedStockInfos": [{"stockId": "79894981859506"}],
                }
            ]
        },
    }


def test_moomoo_notes_cache_recovers_full_note_and_deterministic_speakers(
    tmp_path: Path, fixed_clock
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    )
    fixed_clock.set(NOW)

    result = provider.scan()

    assert result.cache_files_scanned == 2
    assert len(result.snapshots) == 1
    note = result.snapshots[0]
    assert note.coverage is NoteCoverage.FULL
    assert note.primary_instrument_id == "equity:US:AFRM"
    assert note.related_provider_codes == ("US.AFRM",)
    assert [(item.speaker_kind, item.speaker_label) for item in note.blocks] == [
        (NoteSpeakerKind.USER, "USER"),
        (NoteSpeakerKind.NAMED_PERSON, "宝总"),
    ]
    assert [item.section_date for item in note.blocks] == ["08/25", "08/25"]


def test_moomoo_notes_cache_keeps_summary_only_explicit(tmp_path: Path, fixed_clock) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    )

    note = provider.scan().snapshots[0]

    assert note.coverage is NoteCoverage.SUMMARY_ONLY
    assert note.full_body is None


def test_named_viewpoint_inherits_following_lines_until_next_date_section() -> None:
    body = """08/25
财报前走势下跌严重，等待财报后再行动。
宝总：财报看跌到190~196附近但需注意几个位置：
①190~210区间，回落区间底部插针可等信号接多
②190为流动性位置，个人认为比较容易到
③181~185为FVG+月支撑+月上涨段OTE
整体观点：目前是震荡+下跌趋势，按区间处理
08/27
财报拉涨，但没有突破区间高位。"""

    blocks = attributed_blocks(body)

    assert [(item.speaker_label, item.body) for item in blocks] == [
        ("USER", "财报前走势下跌严重，等待财报后再行动。"),
        (
            "宝总",
            "财报看跌到190~196附近但需注意几个位置：\n\n"
            "①190~210区间，回落区间底部插针可等信号接多\n\n"
            "②190为流动性位置，个人认为比较容易到\n\n"
            "③181~185为FVG+月支撑+月上涨段OTE\n\n"
            "整体观点：目前是震荡+下跌趋势，按区间处理",
        ),
        ("USER", "财报拉涨，但没有突破区间高位。"),
    ]
    assert [item.section_date for item in blocks] == ["08/25", "08/25", "08/27"]


def test_explicit_user_label_resets_named_viewpoint_inside_date_section() -> None:
    blocks = attributed_blocks("08/25\n宝总：外部观点\n后续补充\n我：这是我的更正\n继续观察")

    assert [item.speaker_label for item in blocks] == ["宝总", "USER"]
    assert [item.body for item in blocks] == [
        "外部观点\n\n后续补充",
        "这是我的更正\n\n继续观察",
    ]
    assert all(item.section_date == "08/25" for item in blocks)


def test_legacy_speaker_vocabulary_and_at_markers_reject_heading_false_positives() -> None:
    blocks = attributed_blocks(
        "08/28\n"
        "财报看法：利润超预期\n"
        "正常用户补充\n"
        "@宝总：等待突破\n"
        "风险：跌破支撑\n"
        "@姜汁汽水\n"
        "观察成交量\n"
        "@boss墨: 保持纪律\n"
        "句子中提到@宝总但不切换\n"
        "@USER\n"
        "我的结论"
    )

    assert [item.speaker_label for item in blocks] == [
        "USER",
        "宝总",
        "姜汁汽水",
        "boss墨",
        "USER",
    ]
    assert blocks[0].body == "财报看法：利润超预期\n\n正常用户补充"
    assert blocks[1].body == "等待突破\n\n风险：跌破支撑"
    assert blocks[2].body == "观察成交量"
    assert blocks[3].body == "保持纪律\n\n句子中提到@宝总但不切换"
    assert blocks[4].body == "我的结论"


def test_line_leading_at_marker_allows_new_speaker_but_midline_mention_does_not() -> None:
    blocks = attributed_blocks(
        "08/28\n"
        "新朋友：没有@时只是标题\n"
        "@新朋友：这是新speaker\n"
        "后续继承\n"
        "句中提到 @另一个人：但不切换\n"
        "@另一个人\n"
        "现在才切换"
    )

    assert [item.speaker_label for item in blocks] == [
        "USER",
        "新朋友",
        "另一个人",
    ]
    assert blocks[0].body == "新朋友：没有@时只是标题"
    assert blocks[1].body == ("这是新speaker\n\n后续继承\n\n句中提到 @另一个人：但不切换")
    assert blocks[2].body == "现在才切换"


@pytest.mark.parametrize("label", ["boss墨", "宝总", "姜汁汽水"])
def test_legacy_allowed_speaker_prefixes_remain_readable(label: str) -> None:
    blocks = attributed_blocks(f"08/28\n{label}：旧格式观点\n后续段落")

    assert len(blocks) == 1
    assert blocks[0].speaker_label == label
    assert blocks[0].body == "旧格式观点\n\n后续段落"


@pytest.mark.parametrize("label", ["boss墨", "宝总", "姜汁汽水"])
def test_legacy_allowed_speaker_marker_only_line_remains_readable(label: str) -> None:
    blocks = attributed_blocks(f"08/28\n用户观点\n{label}：\n财报看法：外部观点\n后续段落")

    assert [item.speaker_label for item in blocks] == ["USER", label]
    assert blocks[1].body == "财报看法：外部观点\n\n后续段落"


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ("08/31\n新观点\n08/25\n旧观点", "NEWEST_TO_OLDEST"),
        ("08/25\n旧观点\n08/31\n新观点", "OLDEST_TO_NEWEST"),
        ("08/31\n08/25\n08/27", "MIXED"),
        ("01/02\n12/31\n12/20", "NEWEST_TO_OLDEST"),
        ("12/20\n12/31\n01/02", "OLDEST_TO_NEWEST"),
        ("2025-12-31\n2026-01-02", "OLDEST_TO_NEWEST"),
        ("只有一段没有足够日期", "UNKNOWN"),
    ],
)
def test_detect_section_order_per_note(body: str, expected: str) -> None:
    assert detect_section_order(body) == expected


def test_proven_newest_first_prefix_preserves_prior_editor_boundaries() -> None:
    editor = "08/28\n旧用户观点\n宝总：旧外部观点\n后续仍属宝总"
    listed = "08/31 新增用户观点；08/28 旧用户观点；宝总：旧外部观点；后续仍属宝总"

    complete = prefer_proven_complete_text(editor, listed)
    blocks = attributed_blocks(complete)

    assert complete == f"08/31 新增用户观点\n\n{editor}"
    assert [(item.speaker_label, item.body) for item in blocks] == [
        ("USER", "新增用户观点"),
        ("USER", "旧用户观点"),
        ("宝总", "旧外部观点\n\n后续仍属宝总"),
    ]
    assert [item.section_date for item in blocks] == ["08/31", "08/28", "08/28"]


def test_unproven_middle_insertion_fails_closed_to_prior_editor_body() -> None:
    editor = "08/28\n旧观点一\n旧观点二"
    listed = "08/28 旧观点一；中间改写；旧观点二"

    assert prefer_proven_complete_text(editor, listed) == editor


def test_moomoo_notes_remote_enriches_full_body_with_randomized_bounded_delays(
    tmp_path: Path, fixed_clock
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    cookie_file = tmp_path / "cookie.txt"
    write_owner_only_cookie_file(cookie_file, "session=private-test-value")
    requests: list[httpx.Request] = []
    delays: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.headers["cookie"] == "session=private-test-value"
        if request.url.path.endswith("/note/list"):
            return httpx.Response(200, json=_remote_list_payload())
        return httpx.Response(200, content=_remote_editor_html())

    remote = MoomooNotesRemoteClient(
        cookie_file=cookie_file,
        delay_min_seconds=0.5,
        delay_max_seconds=1.5,
        timeout_seconds=3,
        max_stock_ids=1,
        max_notes=1,
        transport=httpx.MockTransport(handler),
        sleeper=delays.append,
        random_uniform=lambda minimum, maximum: (minimum + maximum) / 2,
    )
    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        remote_client=remote,
    )

    result = provider.scan()

    assert result.warning_codes == ("MOOMOO_NOTES_ACCOUNT_INVENTORY_UNVERIFIED",)
    assert len(requests) == 2
    assert requests[0].url.path.endswith("/note/list")
    assert requests[1].url.path.endswith("/community/sns-editor")
    assert requests[1].url.params["feed_id"] == "117156244357125"
    assert delays == [1.0, 1.0]
    assert result.snapshots[0].coverage is NoteCoverage.FULL
    assert result.snapshots[0].full_body == "远程完整正文\n\n宝总：等待确认"


def test_moomoo_notes_remote_recovers_list_when_only_cached_stock_key_survives(
    tmp_path: Path, fixed_clock
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "empty-list_0").write_bytes(
        b"https://www.moomoo.com/community/v2/api/note/list?stockId=79894981859506"
        b'{"code":0,"data":{"feed":[]}}'
    )
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    cookie_file = tmp_path / "cookie.txt"
    write_owner_only_cookie_file(cookie_file, "session=private-test-value")
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/note/list"):
            return httpx.Response(200, json=_remote_list_payload())
        return httpx.Response(200, content=_remote_editor_html())

    remote = MoomooNotesRemoteClient(
        cookie_file=cookie_file,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=3,
        max_stock_ids=1,
        max_notes=1,
        transport=httpx.MockTransport(handler),
        sleeper=lambda _delay: None,
    )

    result = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        remote_client=remote,
    ).scan()

    assert [request.url.path for request in requests] == [
        "/community/v2/api/note/list",
        "/hans/community/sns-editor",
    ]
    assert result.snapshots[0].coverage is NoteCoverage.FULL


@pytest.mark.parametrize("multiple_profiles", [False, True])
def test_moomoo_notes_scan_watchlists_and_note_cache_together(
    tmp_path: Path, fixed_clock, multiple_profiles: bool,
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "browse_0").write_bytes(
        b"/community/v2/api/note/list?stockId=101"
        b'{"code":0,"data":{"feed":[]}}'
    )
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    with closing(sqlite3.connect(stock_db)) as db:
        db.executemany(
            "INSERT INTO t_stock VALUES (?, ?, ?, ?)",
            ((103, "SAME", "US", 3), (104, "SAME", "SEHK", 3), (105, "SAME", "SEHK", 3)),
        )
        db.commit()
    users = tmp_path / "Users"
    profiles = [(0, 106), (10, 102)]
    if multiple_profiles:
        profiles.append((20, 107))
    for profile, stock_id in profiles:
        directory = users / str(profile)
        directory.mkdir(parents=True)
        with closing(sqlite3.connect(directory / "WatchlistGroup.db")) as db:
            db.execute("CREATE TABLE t_watchlist_group (stock_id INTEGER)")
            db.execute("INSERT INTO t_watchlist_group VALUES (?)", (stock_id,))
            db.commit()
    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    requests: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/note/list"):
            stock_id = request.url.params["stockId"]
            requests.append(stock_id)
            payload = (
                _remote_list_payload() if stock_id == "79894981859506"
                else {"code": 0, "data": {"feed": []}}
            )
            return httpx.Response(200, json=payload)
        return httpx.Response(200, content=_remote_editor_html())

    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        user_data_dir=users,
        watchlist_codes=lambda: ("US.AFRM", "US.SAME", "HK.SAME"),
        remote_client=MoomooNotesRemoteClient(
            cookie_file=cookie,
            delay_min_seconds=0,
            delay_max_seconds=0,
            timeout_seconds=1,
            transport=httpx.MockTransport(handler),
        ),
    )

    result = provider.scan()

    expected = {"101", "103", "79894981859506"}
    if not multiple_profiles:
        expected.add("102")
    assert len(requests) == len(expected) and set(requests) == expected
    assert len(result.snapshots) == 1 and result.snapshots[0].coverage is NoteCoverage.FULL
    assert "MOOMOO_NOTES_WATCHLIST_CODES_UNMAPPED" in result.warning_codes
    assert ("MOOMOO_NOTES_LOCAL_WATCHLIST_UNAVAILABLE" in result.warning_codes) == multiple_profiles


def test_moomoo_notes_remote_missing_cookie_falls_back_without_a_request(
    tmp_path: Path, fixed_clock
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    called = False

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(500)

    remote = MoomooNotesRemoteClient(
        cookie_file=tmp_path / "missing-cookie.txt",
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=3,
        transport=httpx.MockTransport(handler),
    )
    result = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        remote_client=remote,
    ).scan()

    assert called is False
    assert result.snapshots[0].coverage is NoteCoverage.SUMMARY_ONLY
    assert "MOOMOO_NOTES_REMOTE_COOKIE_UNAVAILABLE" in result.warning_codes


def test_moomoo_notes_remote_auth_failure_keeps_cached_summary(tmp_path: Path, fixed_clock) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    cookie_file = tmp_path / "cookie.txt"
    write_owner_only_cookie_file(cookie_file, "session=expired")
    remote = MoomooNotesRemoteClient(
        cookie_file=cookie_file,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=3,
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(302, headers={"location": "/login"})
        ),
    )

    result = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        remote_client=remote,
    ).scan()

    assert result.snapshots[0].coverage is NoteCoverage.SUMMARY_ONLY
    assert "MOOMOO_NOTES_REMOTE_AUTH_REQUIRED" in result.warning_codes


def test_moomoo_note_cookie_file_requires_owner_only_mode(tmp_path: Path) -> None:
    cookie_file = tmp_path / "cookie.txt"
    write_owner_only_cookie_file(cookie_file, "session=valid")
    assert cookie_file.stat().st_mode & 0o777 == 0o600
    assert owner_only_cookie_file_configured(cookie_file) is True

    cookie_file.chmod(0o644)

    assert owner_only_cookie_file_configured(cookie_file) is False


def test_local_observation_bridge_accepts_full_text_from_a_future_adapter(
    tmp_path: Path, fixed_clock
) -> None:
    inbox = tmp_path / "observations"
    inbox.mkdir()
    (inbox / "tradingview-afrm.json").write_text(
        json.dumps(
            {
                "source_code": "TRADINGVIEW_NOTE",
                "external_id": "layout-afrm",
                "title": "AFRM Layout Note",
                "full_body": "区间内继续观察\nBoss墨：突破后再确认",
                "observed_at": NOW.isoformat(),
                "primary_instrument_id": "equity:US:AFRM",
                "related_provider_codes": ["NASDAQ:AFRM"],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (inbox / "invalid.json").write_text("not-json", encoding="utf-8")
    provider = LocalObservationInboxProvider(inbox, fixed_clock)

    result = provider.scan()

    assert len(result.snapshots) == 1
    assert result.cache_files_scanned == 2
    assert result.warning_codes == ("LOCAL_OBSERVATION_FILE_INVALID",)
    note = result.snapshots[0]
    assert note.source == "TRADINGVIEW_NOTE"
    assert note.coverage is NoteCoverage.FULL
    assert [(item.speaker_kind, item.speaker_label) for item in note.blocks] == [
        (NoteSpeakerKind.USER, "USER"),
        (NoteSpeakerKind.NAMED_PERSON, "boss墨"),
    ]


@pytest.mark.asyncio
async def test_capture_api_spool_enters_the_same_provider_neutral_revision_chain(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    inbox = tmp_path / "observations"
    service = ExternalNoteSyncService(
        LocalObservationInboxProvider(inbox, fixed_clock),
        repository,
        fixed_clock,
        id_generator,
        capture_store=OwnerOnlyObservationCaptureStore(inbox),
    )
    fixed_clock.set(NOW)

    request = ExternalObservationCaptureRequest(
        source_code="TRADINGVIEW_NOTE",
        external_id="layout-afrm",
        title="AFRM Layout Note",
        full_body="区间内观察",
        observed_at=NOW,
        primary_instrument_id="equity:US:AFRM",
        related_provider_codes=("NASDAQ:AFRM",),
    )
    receipt = await service.capture(request)
    repeated = await service.capture(request)
    correction = replace(
        request,
        title="Corrected layout",
        primary_instrument_id="equity:US:GOOGL",
        related_provider_codes=("NASDAQ:GOOGL",),
        full_body="更正：跌破69后原判断失效\nBoss墨：等待重新站稳",
        observed_at=NOW.replace(minute=1),
    )
    corrected = await service.capture(correction)
    item = service.inbox()[0]
    assert item.identity.primary_instrument_id == correction.primary_instrument_id
    # The bridge sees old files on every pass. In particular, re-reading the old
    # revision alone must never reset the current title or instrument.
    local = LocalObservationInboxProvider(inbox, fixed_clock)
    old_only = local.scan().snapshots
    old_snapshot = next(row for row in old_only if row.title == request.title)
    assert old_snapshot.primary_instrument_id == request.primary_instrument_id

    class OldSource:
        snapshot = old_snapshot
        capability = local.capability

        def scan(self) -> ExternalNoteScanResult:
            return ExternalNoteScanResult(snapshots=(self.snapshot,), cache_files_scanned=1)

    old_source = OldSource()
    isolated_replay = ExternalNoteSyncService(old_source, repository, fixed_clock, id_generator)
    assert (await isolated_replay.sync(analyze=False)).revisions_created == 0
    assert service.inbox()[0].identity == item.identity
    old_source.snapshot = replace(old_snapshot, title="Late cache entry")
    ignored = await isolated_replay.sync(analyze=False)
    assert ignored.revisions_created == 0
    assert "OBSERVATION_OUT_OF_ORDER_IGNORED" in ignored.warning_codes
    assert service.inbox()[0].identity == item.identity
    reverted = await service.capture(replace(request, observed_at=NOW.replace(minute=2)))
    replayed = await service.sync(source_code="LOCAL_OBSERVATION_BRIDGE")
    stale = await service.capture(
        replace(
            request,
            title="Stale layout",
            primary_instrument_id="equity:US:NVDA",
            full_body="过时观察",
            observed_at=NOW.replace(minute=0, second=0, microsecond=0),
            source_timestamp=NOW.replace(minute=0, second=0, microsecond=0),
        )
    )

    assert receipt.revisions_created == 1
    assert repeated.revisions_created == 0
    assert corrected.revisions_created == 1
    assert reverted.revisions_created == 1
    assert replayed.revisions_created == 0
    assert stale.revisions_created == 0
    assert "OBSERVATION_OUT_OF_ORDER_IGNORED" in stale.warning_codes
    assert len(tuple(inbox.glob("*.json"))) == 4
    captured = next(inbox.glob("*.json"))
    assert captured.stat().st_mode & 0o777 == 0o600
    item = service.inbox()[0]
    history = service.history(item.identity.note_id)
    assert item.identity.source == "TRADINGVIEW_NOTE"
    assert item.identity.title == request.title
    assert item.identity.primary_instrument_id == request.primary_instrument_id
    assert item.revision.coverage is NoteCoverage.FULL
    assert item.revision.version == 3
    assert item.revision.full_body == request.full_body
    assert [entry.revision.version for entry in history] == [3, 2, 1]
    corrected_revision = repository.previous_revision(item.identity.note_id, 3)
    assert corrected_revision is not None
    assert [(block.speaker_kind, block.speaker_label) for block in corrected_revision.blocks] == [
        (NoteSpeakerKind.USER, "USER"),
        (NoteSpeakerKind.NAMED_PERSON, "boss墨"),
    ]
    engine.dispose()


@pytest.mark.asyncio
async def test_concurrent_capture_of_one_source_revision_is_idempotent(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    inbox = tmp_path / "observations"
    service = ExternalNoteSyncService(
        LocalObservationInboxProvider(inbox, fixed_clock),
        repository,
        fixed_clock,
        id_generator,
        capture_store=OwnerOnlyObservationCaptureStore(inbox),
    )
    request = ExternalObservationCaptureRequest(
        source_code="TRADINGVIEW_NOTE",
        external_id="layout-afrm-concurrent",
        title="AFRM Concurrent Note",
        full_body="Observe the range.",
        observed_at=NOW,
        primary_instrument_id="equity:US:AFRM",
    )

    receipts = await asyncio.gather(*(service.capture(request) for _ in range(8)))

    assert sum(item.revisions_created for item in receipts) == 1
    assert len(tuple(inbox.glob("*.json"))) == 1
    assert len(service.inbox()) == 1
    engine.dispose()


@pytest.mark.asyncio
async def test_cross_process_sync_contention_fails_with_typed_retryable_error(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    inbox = tmp_path / "observations"

    class BusyLock:
        def acquire(self) -> bool:
            return False

        def release(self) -> None:
            raise AssertionError("unacquired lock must not be released")

    service = ExternalNoteSyncService(
        LocalObservationInboxProvider(inbox, fixed_clock),
        repository,
        fixed_clock,
        id_generator,
        process_lock=BusyLock(),
        process_lock_wait_seconds=0,
    )

    with pytest.raises(DataContractError) as captured:
        await service.sync()

    assert captured.value.code == "OBSERVATION_SYNC_BUSY"
    assert captured.value.retryable is True
    engine.dispose()


@pytest.mark.parametrize("effort", [None, "max", "high", "medium"])
@pytest.mark.parametrize("wrong_author", [False, True])
@pytest.mark.asyncio
async def test_note_interpretation_preserves_effort_and_attribution(
    fixed_clock, id_generator, effort, wrong_author
) -> None:
    captured = None
    calls = 0

    class Provider:
        model = "deepseek-v4-flash-vision-exp"

        async def complete(self, request):  # type: ignore[no-untyped-def]
            nonlocal captured, calls
            calls += 1
            captured = request
            scenarios = [
                {
                    "scenario": scenario,
                    "action": "REVIEW" if scenario != "SIDEWAYS" else "NO_ACTION",
                    "condition": "等待条件",
                    "confirmation": "需要结构确认",
                    "loss_boundary": "缺少损失边界",
                }
                for scenario in ("UPSIDE", "SIDEWAYS", "PULLBACK", "INVALIDATION")
            ]
            value = {
                "change_relation": "NEW_THREAD",
                "material_change_summary": "首次解析。",
                "viewpoints": [
                    {
                        "speaker_kind": "USER",
                        "speaker_label": "USER",
                        "source_block_ordinals": [0],
                        "summary": "用户观察横盘。",
                        "holding_horizon": "UNKNOWN",
                        "direction": "SIDEWAYS",
                        "structure": "70至80区间。",
                    },
                    {
                        "speaker_kind": "NAMED_PERSON",
                        "speaker_label": "WRONG" if wrong_author else "宝总",
                        "source_block_ordinals": [1],
                        "summary": "宝总观察突破。",
                        "holding_horizon": "UNKNOWN",
                        "direction": "UP",
                        "structure": "突破82后观察100。",
                    },
                ],
                "user_scenarios": scenarios,
                "catalysts": [],
                "key_levels": ["70", "80", "82", "100"],
                "missing_evidence": ["holding_horizon", "loss_boundary"],
                "contradictions": [],
                "suggested_next_step": "REVIEW",
            }
            return ModelResponse(
                tool_calls=(
                    ModelToolCall(
                        id="call_note",
                        name="submit_note_interpretation",
                        arguments=json.dumps(value, ensure_ascii=False),
                    ),
                )
            )

        async def aclose(self) -> None:
            return None

    revision = ExternalNoteRevision(
        note_revision_id="external_note_revision_test",
        note_id="external_note_test",
        version=1,
        content_sha256="a" * 64,
        source_revision_key="source:test-a",
        title="AFRM",
        summary="用户和宝总观点",
        full_body="用户观察\n宝总：外部观点",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="SELF",
        related_provider_stock_ids=("79894981859506",),
        related_provider_codes=("US.AFRM",),
        blocks=(
            AttributedNoteBlock(
                ordinal=0,
                speaker_kind=NoteSpeakerKind.USER,
                speaker_label="USER",
                body="用户观察",
            ),
            AttributedNoteBlock(
                ordinal=1,
                speaker_kind=NoteSpeakerKind.NAMED_PERSON,
                speaker_label="宝总",
                body="外部观点",
            ),
        ),
    )
    service = ExternalNoteInterpretationService(
        Provider(),  # type: ignore[arg-type]
        provider_name="opencode_go",
        **({"reasoning_effort": effort} if effort is not None else {}),
        model="deepseek-v4-flash-vision-exp",
        clock=fixed_clock,
        id_generator=id_generator,
    )
    fixed_clock.set(NOW)

    context = {
        "owner_clarifications": ["该笔止盈已成交"],
        "saved_portfolio_context": {"transactions": [{"side": "sell", "quantity": "12"}]},
    }
    result = await service.analyze(revision, None, interpretation_context=context)

    assert result.status == ("FAILED" if wrong_author else "SUCCEEDED")
    if wrong_author:
        assert result.error_code == "NOTE_INTERPRETATION_ATTRIBUTION_LABEL_CHANGED"
        assert result.payload_json == "{}"
        assert calls == 2
        assert "段内引用" in captured.messages[-1]["content"]
        assert "NOTE_INTERPRETATION_ATTRIBUTION_LABEL_CHANGED" in captured.messages[-1]["content"]
        feedback = json.loads(captured.messages[-2].content)
        assert feedback["validation"][0]["type"] == result.error_code
    assert result.reasoning_effort == (effort or "max")
    assert captured is not None
    assert captured.reasoning_effort == (effort or "max")
    assert captured.native_web_search is False
    input_payload = json.loads(captured.messages[1]["content"])
    assert input_payload["interpretation_context"] == context
    assert input_payload["blocks"][0]["body"] == "用户观察"


@pytest.mark.asyncio
async def test_note_interpretation_accepts_the_models_closed_interpretation_wrapper(
    fixed_clock, id_generator
) -> None:
    requests = []

    class Provider:
        async def complete(self, request):  # type: ignore[no-untyped-def]
            requests.append(request)
            if len(requests) == 1:
                return ModelResponse(
                    tool_calls=(
                        ModelToolCall(
                            id="call_invalid",
                            name="submit_note_interpretation",
                            arguments=json.dumps({"interpretation": {}}),
                        ),
                    )
                )
            scenarios = [
                {
                    "scenario": scenario,
                    "action": "NO_ACTION",
                    "condition": "等待",
                    "confirmation": "等待确认",
                    "loss_boundary": "尚未定义",
                }
                for scenario in ("UPSIDE", "SIDEWAYS", "PULLBACK", "INVALIDATION")
            ]
            payload = {
                "change_relation": "NEW_THREAD",
                "material_change_summary": "首次解析。",
                "viewpoints": [
                    {
                        "speaker_kind": "USER",
                        "speaker_label": "USER",
                        "source_block_ordinals": [0],
                        "summary": "用户观察横盘。",
                        "holding_horizon": "UNKNOWN",
                        "direction": "SIDEWAYS",
                        "structure": "区间。",
                    }
                ],
                "user_scenarios": scenarios,
                "catalysts": [],
                "key_levels": [],
                "missing_evidence": [],
                "contradictions": [],
                "suggested_next_step": "NO_ACTION",
            }
            return ModelResponse(
                tool_calls=(
                    ModelToolCall(
                        id="call_wrapped",
                        name="submit_note_interpretation",
                        arguments=json.dumps({"interpretation": payload}, ensure_ascii=False),
                    ),
                )
            )

    revision = ExternalNoteRevision(
        note_revision_id="external_note_revision_wrapped",
        note_id="external_note_wrapped",
        version=1,
        content_sha256="b" * 64,
        source_revision_key="source:test-b",
        title="AFRM",
        summary="横盘",
        full_body="横盘",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=("US.AFRM",),
        blocks=(
            AttributedNoteBlock(
                ordinal=0,
                speaker_kind=NoteSpeakerKind.USER,
                speaker_label="USER",
                body="横盘",
            ),
        ),
    )
    service = ExternalNoteInterpretationService(
        Provider(),  # type: ignore[arg-type]
        provider_name="opencode_go",
        model="deepseek-v4-flash-vision-exp",
        clock=fixed_clock,
        id_generator=id_generator,
    )

    result = await service.analyze(revision, None)

    assert result.status == "SUCCEEDED"
    assert len(requests) == 2
    assert [message.role for message in requests[1].messages if hasattr(message, "role")][-2:] == [
        "assistant",
        "tool",
    ]
    assert "字段路径/类型" in requests[1].messages[-1]["content"]
    assert "不是完整有效 JSON" not in requests[1].messages[-1]["content"]


@pytest.mark.parametrize("invalid_json", [False, True])
@pytest.mark.asyncio
async def test_note_interpretation_reports_missing_tool_call_without_raw_output(
    fixed_clock, id_generator, invalid_json
) -> None:
    calls = 0
    requests = []

    class Provider:
        async def complete(self, _request):  # type: ignore[no-untyped-def]
            nonlocal calls
            calls += 1
            requests.append(_request)
            if invalid_json:
                return ModelResponse(
                    tool_calls=(
                        ModelToolCall(
                            id="invalid_json",
                            name="submit_note_interpretation",
                            arguments="not json; private response must not be persisted",
                        ),
                    )
                )
            return ModelResponse(text="ordinary text must not be persisted")

    revision = ExternalNoteRevision(
        note_revision_id="external_note_revision_missing_tool",
        note_id="external_note_missing_tool",
        version=1,
        content_sha256="e" * 64,
        source_revision_key="source:missing-tool",
        title="NVDA",
        summary="观察",
        full_body="观察",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=("US.NVDA",),
        blocks=(
            AttributedNoteBlock(
                ordinal=0,
                speaker_kind=NoteSpeakerKind.USER,
                speaker_label="USER",
                body="观察",
            ),
        ),
    )
    service = ExternalNoteInterpretationService(
        Provider(),  # type: ignore[arg-type]
        provider_name="opencode_go",
        model="deepseek-v4-flash-vision-exp",
        clock=fixed_clock,
        id_generator=id_generator,
    )

    result = await service.analyze(revision, None)

    assert calls == 2
    assert result.status == "FAILED"
    assert result.error_code == (
        "NOTE_INTERPRETATION_JSON_INVALID"
        if invalid_json
        else "NOTE_INTERPRETATION_TOOL_CALL_MISSING"
    )
    repair = requests[1].messages[-1]["content"]
    assert ("无法解析为 JSON" if invalid_json else "不要在正文打印 JSON") in repair
    assert result.error_code in repair
    assert "private response" not in repair
    assert result.payload_json == "{}"


@pytest.mark.asyncio
async def test_note_interpretation_schema_error_names_only_closed_field_path(
    fixed_clock, id_generator
) -> None:
    class Provider:
        async def complete(self, _request):  # type: ignore[no-untyped-def]
            return ModelResponse(
                tool_calls=(
                    ModelToolCall(
                        id="call_invalid_schema",
                        name="submit_note_interpretation",
                        arguments="{}",
                    ),
                )
            )

    revision = ExternalNoteRevision(
        note_revision_id="external_note_revision_schema_invalid",
        note_id="external_note_schema_invalid",
        version=1,
        content_sha256="f" * 64,
        source_revision_key="source:schema-invalid",
        title="WTIOIL",
        summary="观察",
        full_body="观察",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="SELF",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=(
            AttributedNoteBlock(
                ordinal=0,
                speaker_kind=NoteSpeakerKind.USER,
                speaker_label="USER",
                body="观察",
            ),
        ),
    )
    service = ExternalNoteInterpretationService(
        Provider(),  # type: ignore[arg-type]
        provider_name="opencode_go",
        model="deepseek-v4-flash-vision-exp",
        clock=fixed_clock,
        id_generator=id_generator,
    )

    result = await service.analyze(revision, None)

    assert result.status == "FAILED"
    assert result.error_code == "NOTE_INTERPRETATION_SCHEMA_MISSING_CHANGE_RELATION"


@pytest.mark.asyncio
async def test_note_sync_is_idempotent(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    )
    service = ExternalNoteSyncService(provider, repository, fixed_clock, id_generator)
    fixed_clock.set(NOW)

    first = await service.sync(analyze=False)
    second = await service.sync(analyze=False)

    assert first.identities_created == 1
    assert first.revisions_created == 1
    assert second.identities_created == 0
    assert second.revisions_created == 0
    assert second.unchanged_count == 1
    inbox = service.inbox()
    assert len(inbox) == 1
    assert inbox[0].identity.primary_instrument_id == "equity:US:AFRM"
    engine.dispose()


@pytest.mark.asyncio
async def test_successful_analysis_enqueues_only_deterministic_user_text_changes(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    materialized: list[str] = []
    escalated: list[str] = []

    class Interpretation:
        async def analyze(
            self, revision: ExternalNoteRevision, _previous: str | None
        ) -> ExternalNoteInterpretation:
            return ExternalNoteInterpretation(
                interpretation_id=f"interpretation-{revision.version}",
                note_revision_id=revision.note_revision_id,
                status="SUCCEEDED",
                provider="test",
                model="replaceable-test-model",
                reasoning_effort="max",
                schema_version="test-v1",
                payload_json="{}",
                error_code=None,
                created_at=NOW,
            )

    class Reviews:
        def ensure_pending(self, *, note_revision_id: str, subject_id: str | None = None) -> object:
            assert subject_id is None
            materialized.append(note_revision_id)
            return object()

    class DeepReviewer:
        async def review(
            self,
            note_revision_id: str,
            *,
            explicit_review: bool = False,
            force: bool = False,
        ) -> object:
            assert explicit_review is False
            assert force is False
            escalated.append(note_revision_id)
            return object()

    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    )
    service = ExternalNoteSyncService(
        provider,
        repository,
        fixed_clock,
        id_generator,
        Interpretation(),  # type: ignore[arg-type]
        review_materializer=Reviews(),  # type: ignore[arg-type]
        deep_reviewer=DeepReviewer(),  # type: ignore[arg-type]
    )
    fixed_clock.set(NOW)
    _cache(cache, user_text="继续观察", external_text="突破后看多")
    await service.sync(analyze=True)
    _cache(cache, user_text="继续观察", external_text="改为等待确认")
    await service.sync(analyze=True)
    _cache(cache, user_text="跌破69则退出", external_text="改为等待确认")
    await service.sync(analyze=True)

    assert len(materialized) == 2
    revisions = repository.list_revisions(repository.list_latest()[0][0].note_id)
    assert materialized == [revisions[2].note_revision_id, revisions[0].note_revision_id]
    assert escalated == materialized
    engine.dispose()


@pytest.mark.asyncio
async def test_observation_sync_aggregates_provider_neutral_sources(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    moomoo = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    )

    class TradingViewFixture:
        capability = ObservationSourceCapability(
            source_code="TRADINGVIEW_NOTE",
            display_name="TradingView Notes",
            supports_full_text=True,
            supports_incremental_sync=True,
            requires_interactive_session=False,
            content_modes=("ADAPTER_FULL_TEXT",),
        )

        def scan(self) -> ExternalNoteScanResult:
            value = moomoo.scan()
            snapshot = replace(
                value.snapshots[0],
                source="TRADINGVIEW_NOTE",
                external_id="tradingview-layout-afrm",
                title="AFRM TradingView Layout Note",
            )
            return ExternalNoteScanResult(
                snapshots=(snapshot,),
                cache_files_scanned=1,
            )

    class BrokenFixture:
        capability = ObservationSourceCapability(
            source_code="BROKEN_NOTE_SOURCE",
            display_name="Broken Notes",
            supports_full_text=True,
            supports_incremental_sync=True,
            requires_interactive_session=False,
            content_modes=("TEST",),
        )

        def scan(self) -> ExternalNoteScanResult:
            raise OSError("fixture unavailable")

    service = ExternalNoteSyncService(
        (moomoo, TradingViewFixture(), BrokenFixture()),  # type: ignore[arg-type]
        repository,
        fixed_clock,
        id_generator,
    )
    fixed_clock.set(NOW)

    receipt = await service.sync(analyze=False)

    assert receipt.identities_created == 2
    assert receipt.status is NoteSyncStatus.PARTIAL
    assert receipt.error_codes == ("OBSERVATION_SOURCE_UNAVAILABLE_BROKEN_NOTE_SOURCE",)
    assert {item.source_code for item in service.source_capabilities()} == {
        "MOOMOO_NOTE",
        "TRADINGVIEW_NOTE",
        "BROKEN_NOTE_SOURCE",
    }
    assert {item.identity.source for item in service.inbox()} == {
        "MOOMOO_NOTE",
        "TRADINGVIEW_NOTE",
    }
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("newer_source", [False, True])
async def test_note_sync_does_not_create_a_revision_when_full_cache_is_evicted(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path, newer_source: bool,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
    )
    fixed_clock.set(NOW)
    first = await service.sync(analyze=False)
    saved = service.inbox()[0].revision
    (cache / "editor_0").unlink()
    if newer_source:
        assert saved.source_timestamp is not None
        latest_timestamp = int(saved.source_timestamp.timestamp()) + 1
        list_file = cache / "note-list_0"
        list_file.write_text(list_file.read_text().replace("1787662506", str(latest_timestamp)))

    second = await service.sync(analyze=False)

    assert first.revisions_created == 1
    assert second.revisions_created == int(newer_source)
    assert second.unchanged_count == int(not newer_source)
    assert service.inbox()[0].revision.coverage is (
        NoteCoverage.SUMMARY_ONLY if newer_source else NoteCoverage.FULL
    )
    original = service.read_revision(saved.note_revision_id)
    assert original is not None and original.revision.coverage is NoteCoverage.FULL
    engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize("newer_source", [False, True])
async def test_inbox_recovers_prior_full_revision_from_a_legacy_false_downgrade(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path, newer_source: bool,
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
    )
    fixed_clock.set(NOW)
    await service.sync(analyze=False)
    full = service.inbox()[0].revision
    assert full.source_timestamp is not None
    legacy_id = "external_note_revision_legacy_downgrade"
    repository.append_revision(
        replace(
            full,
            note_revision_id=legacy_id,
            version=2,
            content_sha256="c" * 64,
            source_revision_key="source:legacy-downgrade",
            full_body=None,
            coverage=NoteCoverage.SUMMARY_ONLY,
            source_timestamp=full.source_timestamp + timedelta(seconds=int(newer_source)),
        )
    )

    effective = service.inbox()[0].revision

    assert effective.note_revision_id == (legacy_id if newer_source else full.note_revision_id)
    assert effective.coverage is (NoteCoverage.SUMMARY_ONLY if newer_source else NoteCoverage.FULL)
    engine.dispose()


@pytest.mark.asyncio
async def test_inbox_promotes_list_text_only_when_prior_editor_proves_it_is_a_superset(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_date=False)
    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
    )
    fixed_clock.set(NOW)
    await service.sync(analyze=False)
    full = service.inbox()[0].revision
    legacy_editor_body = "目前在70-80区间震荡\n宝总：突破82还是看100"
    proven_summary = full.summary + "；08/27 补充观点"
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "UPDATE external_note_revisions SET full_body=?, summary=?, blocks_json=? "
            "WHERE note_revision_id=?",
            (
                legacy_editor_body,
                proven_summary,
                json.dumps(
                    [
                        {
                            "ordinal": 0,
                            "speaker_kind": "USER",
                            "speaker_label": "USER",
                            "body": "目前在70-80区间震荡",
                        },
                        {
                            "ordinal": 1,
                            "speaker_kind": "NAMED_PERSON",
                            "speaker_label": "宝总",
                            "body": "突破82还是看100",
                        },
                    ],
                    ensure_ascii=False,
                ),
                full.note_revision_id,
            ),
        )
    repository.append_revision(
        replace(
            full,
            note_revision_id="external_note_revision_proven_superset",
            version=2,
            content_sha256="d" * 64,
            source_revision_key="source:proven-superset",
            summary=proven_summary,
            full_body=None,
            coverage=NoteCoverage.SUMMARY_ONLY,
        )
    )

    effective = service.inbox()[0].revision

    assert effective.note_revision_id == "external_note_revision_proven_superset"
    assert effective.coverage is NoteCoverage.FULL
    assert effective.full_body == f"{legacy_editor_body}\n\n08/27 补充观点"
    assert [(item.speaker_label, item.body) for item in effective.blocks] == [
        ("USER", "目前在70-80区间震荡"),
        ("宝总", "突破82还是看100"),
        ("USER", "补充观点"),
    ]
    assert effective.blocks[-1].section_date == "08/27"
    engine.dispose()


@pytest.mark.asyncio
async def test_summary_analysis_requires_explicit_excerpt_scope(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    calls = 0

    class Interpretation:
        async def analyze(self, *_args, **_kwargs):  # type: ignore[no-untyped-def]
            nonlocal calls
            calls += 1
            assert _kwargs["interpretation_context"]["source_scope"] == "CURRENT_LIST_EXCERPT"
            return ExternalNoteInterpretation(
                interpretation_id="external_note_interpretation_excerpt",
                note_revision_id=_args[0].note_revision_id,
                status="SUCCEEDED",
                provider="test",
                model="test",
                reasoning_effort="max",
                schema_version="test",
                payload_json='{"missing_evidence": []}',
                error_code=None,
                created_at=NOW,
            )

    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
        Interpretation(),  # type: ignore[arg-type]
    )

    receipt = await service.sync(analyze=True)
    pending = await service.analyze_pending(retry_failed=True)
    summary_revision = service.inbox()[0].revision
    repository.append_interpretation(
        ExternalNoteInterpretation(
            interpretation_id="external_note_interpretation_legacy_summary",
            note_revision_id=summary_revision.note_revision_id,
            status="SUCCEEDED",
            provider="legacy",
            model="legacy",
            reasoning_effort="max",
            schema_version="legacy",
            payload_json="{}",
            error_code=None,
            created_at=NOW,
        )
    )

    assert calls == 0
    assert pending == ()
    assert "MOOMOO_NOTES_FULL_TEXT_UNAVAILABLE" in receipt.warning_codes
    assert service.inbox()[0].interpretation is None
    results = await service.analyze_pending(include_excerpts=True, reanalyze_succeeded=True)
    assert calls == 1 and len(results) == 1
    assert results[0].schema_version == "note_excerpt_v1"
    assert json.loads(results[0].payload_json)["missing_evidence"]
    assert service.inbox()[0].interpretation.schema_version == "note_excerpt_v1"
    assert service.inbox()[0].interpretation.payload_json == results[0].payload_json
    assert service.inbox()[0].revision.coverage is NoteCoverage.SUMMARY_ONLY
    engine.dispose()


@pytest.mark.asyncio
async def test_background_interpretation_compares_latest_revision_to_prior_success(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    captured: list[str | None] = []
    review_revision_ids: list[str] = []
    deep_review_attempts: list[str] = []

    class ReviewMaterializer:
        def ensure_pending(self, *, note_revision_id: str, subject_id: str | None = None) -> None:
            assert subject_id is None
            review_revision_ids.append(note_revision_id)

    class FailingDeepReviewer:
        async def review(
            self,
            note_revision_id: str,
            *,
            explicit_review: bool = False,
            force: bool = False,
        ) -> None:
            assert explicit_review is False
            assert force is False
            deep_review_attempts.append(note_revision_id)
            raise RuntimeError("deep review must not fail first-pass analysis")

    class Interpretation:
        async def analyze(
            self, revision: ExternalNoteRevision, previous_payload_json: str | None
        ) -> ExternalNoteInterpretation:
            captured.append(previous_payload_json)
            return ExternalNoteInterpretation(
                interpretation_id=f"interpretation-{revision.version}",
                note_revision_id=revision.note_revision_id,
                status="SUCCEEDED",
                provider="test",
                model="test",
                reasoning_effort="max",
                schema_version="test-v1",
                payload_json=json.dumps(
                    {"revision": revision.version, "change_relation": "REVISION"}
                ),
                error_code=None,
                created_at=NOW,
            )

    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
        Interpretation(),  # type: ignore[arg-type]
        review_materializer=ReviewMaterializer(),  # type: ignore[arg-type]
        deep_reviewer=FailingDeepReviewer(),  # type: ignore[arg-type]
    )
    fixed_clock.set(NOW)
    await service.sync(analyze=False)
    await service.analyze_pending()
    _cache(cache, user_text="跌破69时原有上涨逻辑失效")
    await service.sync(analyze=False)

    await service.analyze_pending()

    assert captured == [None, '{"revision": 1, "change_relation": "REVISION"}']
    assert len(review_revision_ids) == 2
    assert review_revision_ids[0] != review_revision_ids[1]
    assert deep_review_attempts == review_revision_ids
    revisions = repository.list_latest()
    assert revisions[0][1].version == 2
    engine.dispose()


@pytest.mark.asyncio
async def test_explicit_reanalysis_replaces_latest_successful_interpretation(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    calls = 0

    class Interpretation:
        async def analyze(
            self, revision: ExternalNoteRevision, _previous: str | None
        ) -> ExternalNoteInterpretation:
            nonlocal calls
            calls += 1
            return ExternalNoteInterpretation(
                interpretation_id=f"interpretation-{calls}",
                note_revision_id=revision.note_revision_id,
                status="SUCCEEDED",
                provider="test",
                model="test",
                reasoning_effort="max",
                schema_version="test-v1",
                payload_json=json.dumps({"attempt": calls}),
                error_code=None,
                created_at=NOW.replace(second=calls),
            )

    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
        Interpretation(),  # type: ignore[arg-type]
    )
    await service.sync(analyze=False)
    first = await service.analyze_pending()
    skipped = await service.analyze_pending()
    repeated = await service.analyze_pending(
        retry_failed=True,
        reanalyze_succeeded=True,
    )

    assert len(first) == 1
    assert skipped == ()
    assert len(repeated) == 1
    assert calls == 2
    latest = service.inbox()[0].interpretation
    assert latest is not None
    assert json.loads(latest.payload_json) == {"attempt": 2}
    engine.dispose()


@pytest.mark.asyncio
async def test_failed_reanalysis_preserves_prior_successful_interpretation(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path
) -> None:
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    cache = tmp_path / "note-cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    calls = 0

    class Interpretation:
        async def analyze(
            self, revision: ExternalNoteRevision, _previous: str | None
        ) -> ExternalNoteInterpretation:
            nonlocal calls
            calls += 1
            succeeded = calls == 1
            return ExternalNoteInterpretation(
                interpretation_id=f"interpretation-{calls}",
                note_revision_id=revision.note_revision_id,
                status="SUCCEEDED" if succeeded else "FAILED",
                provider="test",
                model="test",
                reasoning_effort="max",
                schema_version="test-v1",
                payload_json=json.dumps({"attempt": calls}) if succeeded else "{}",
                error_code=None if succeeded else "NOTE_INTERPRETATION_SCHEMA_INVALID",
                created_at=NOW.replace(second=calls),
            )

    service = ExternalNoteSyncService(
        MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
        ),
        repository,
        fixed_clock,
        id_generator,
        Interpretation(),  # type: ignore[arg-type]
    )
    await service.sync(analyze=False)
    await service.analyze_pending()
    repeated = await service.analyze_pending(reanalyze_succeeded=True)

    assert repeated[0].status == "FAILED"
    latest = service.inbox()[0].interpretation
    assert latest is not None
    assert latest.status == "SUCCEEDED"
    assert json.loads(latest.payload_json) == {"attempt": 1}
    engine.dispose()


def test_new_cached_prefix_with_truncation_never_reuses_stale_full_body(tmp_path, fixed_clock):
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache)
    path = cache / "note-list_0"
    raw = path.read_text()
    path.write_text(raw.replace("目前在70-80区间震荡", "11/09 最新计划。08/25 旧计划..."))
    result = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
    ).scan()
    assert result.snapshots[0].full_body is None
    assert result.snapshots[0].blocks[0].section_date == "11/09"
    assert "MOOMOO_NOTES_EDITOR_BEHIND_LIST" in result.warning_codes


def test_remote_refresh_pages_existing_cache_and_retains_success_before_auth_failure(tmp_path):
    from infrastructure.providers.moomoo_notes import _CachedNote

    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    seed = _CachedNote(
        "117156244357125", "Synthetic", "Older text", None, None, ("79894981859506",), "SELF", 1
    )
    calls = []
    details = []

    def handler(request):
        calls.append(request)
        if request.url.path.endswith("/note/list"):
            payload = _remote_list_payload()
            if not request.url.params["moreMark"]:
                payload["data"].update(hasMore=True, moreMark="next", sequence="2")
            else:
                payload["data"]["feed"][0]["feedId"] = "second"
                payload["data"]["hasMore"] = False
            return httpx.Response(200, json=payload)
        feed_id = request.url.params["feed_id"]
        details.append(feed_id)
        if len(details) == 2:
            return httpx.Response(302, headers={"location": "https://passport.moomoo.com/"})
        return httpx.Response(200, content=_remote_editor_html(feed_id=feed_id))

    remote = MoomooNotesRemoteClient(
        cookie_file=cookie,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=1,
        transport=httpx.MockTransport(handler),
    )
    listed, full, warnings = remote.fetch(
        listed={seed.external_id: seed}, full={}, candidate_stock_ids=set(seed.related_stock_ids)
    )
    assert listed[seed.external_id].summary == "远程完整正文"
    assert "second" in listed
    assert full[details[0]].full_body == "远程完整正文\n\n宝总：等待确认"
    assert "MOOMOO_NOTES_REMOTE_AUTH_REQUIRED" in warnings
    assert [r.url.params.get("moreMark") for r in calls[:2]] == ["", "next"]
    assert all(r.url.host == "www.moomoo.com" for r in calls)


def test_remote_follows_only_same_origin_non_auth_redirects(tmp_path):
    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(
            302, headers={"location": "/canonical" if len(calls) == 1 else "https://other.invalid/"}
        )

    remote = MoomooNotesRemoteClient(
        cookie_file=cookie,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=1,
        transport=httpx.MockTransport(handler),
    )
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        remote._request(client, "https://www.moomoo.com/start", params={})
    assert [r.url.path for r in calls] == ["/start", "/canonical"]


def test_remote_connection_permission_error_stops_scan_and_preserves_cache(tmp_path):
    from infrastructure.providers.moomoo_notes import _CachedNote

    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    saved = _CachedNote("existing", "Synthetic", "Saved", "Saved", None, ("1",), "SELF", 1)
    attempts: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(request)
        raise httpx.ConnectError("synthetic blocked request") from PermissionError("synthetic")

    client = MoomooNotesRemoteClient(
        cookie_file=cookie,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=1,
        transport=httpx.MockTransport(handler),
    )
    listed, full, warnings = client.fetch(
        listed={}, full={saved.external_id: saved}, candidate_stock_ids={"1", "2", "3"},
    )

    assert len(attempts) == 1
    assert listed == {} and full == {saved.external_id: saved}
    assert warnings == ("MOOMOO_NOTES_REMOTE_CONNECTION_BLOCKED",)
    assert not cookie.with_name("cookie.progress.json").exists()


def test_remote_connection_failure_retries_and_does_not_skip_cached_note_details(tmp_path):
    from infrastructure.providers.moomoo_notes import _CachedNote

    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    seed = _CachedNote(
        "117156244357125",
        "AFRM",
        "远程完整正文",
        None,
        None,
        ("79894981859506",),
        "SELF",
        1,
    )
    list_attempts = 0

    def handler(request):
        nonlocal list_attempts
        if request.url.path.endswith("/note/list"):
            list_attempts += 1
            raise httpx.ConnectError("Synthetic temporary failure", request=request)
        return httpx.Response(200, content=_remote_editor_html())

    client = MoomooNotesRemoteClient(
        cookie_file=cookie,
        delay_min_seconds=0,
        delay_max_seconds=0,
        timeout_seconds=1,
        transport=httpx.MockTransport(handler),
    )
    _, full, warnings = client.fetch(
        listed={seed.external_id: seed}, full={}, candidate_stock_ids=set(seed.related_stock_ids)
    )
    assert list_attempts == 2
    assert full[seed.external_id].full_body == "远程完整正文\n\n宝总：等待确认"
    assert warnings == ("MOOMOO_NOTES_REMOTE_LIST_UNAVAILABLE",)


@pytest.mark.parametrize(
    ("body", "timestamp"),
    [("Older unrelated text", None), ("远程完整正文", 1787662505)],
)
def test_remote_editor_cannot_promote_a_mismatched_list_version(
    tmp_path: Path, fixed_clock, body: str, timestamp: int | None,
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/note/list"):
            return httpx.Response(200, json=_remote_list_payload())
        return httpx.Response(200, content=_remote_editor_html(body, timestamp=timestamp))

    provider = MoomooNotesCacheProvider(
        cache_data_dir=cache,
        stock_database_path=stock_db,
        clock=fixed_clock,
        remote_client=MoomooNotesRemoteClient(
            cookie_file=cookie,
            delay_min_seconds=0,
            delay_max_seconds=0,
            timeout_seconds=1,
            transport=httpx.MockTransport(handler),
        ),
    )

    result = provider.scan()

    assert result.snapshots[0].coverage is NoteCoverage.SUMMARY_ONLY
    assert result.snapshots[0].full_body is None
    assert "MOOMOO_NOTES_REMOTE_EDITOR_VERSION_UNVERIFIED" in result.warning_codes


@pytest.mark.asyncio
async def test_sync_resumes_remote_pages_and_saved_gaps_after_restart(
    migrated_sqlite_url, fixed_clock, id_generator, tmp_path: Path,
) -> None:
    cache = tmp_path / "cache"
    cache.mkdir()
    stock_db = tmp_path / "stock.db"
    _stock_database(stock_db)
    _cache(cache, include_editor=False)
    cookie = tmp_path / "cookie"
    write_owner_only_cookie_file(cookie, "session=synthetic")
    engine = create_engine(migrated_sqlite_url)
    repository = SqlAlchemyExternalNoteRepository(engine)
    list_cursors = []
    details = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/note/list"):
            cursor = request.url.params["moreMark"]
            list_cursors.append(cursor)
            payload = _remote_list_payload()
            if cursor:
                payload["data"]["feed"][0]["feedId"] = "second"
            else:
                payload["data"].update(hasMore=True, moreMark="second-page", sequence="2")
            return httpx.Response(200, json=payload)
        feed_id = request.url.params["feed_id"]
        details.append(feed_id)
        if len(details) == 1:
            return httpx.Response(503)
        return httpx.Response(200, content=_remote_editor_html(feed_id=feed_id))

    async def sync():
        provider = MoomooNotesCacheProvider(
            cache_data_dir=cache,
            stock_database_path=stock_db,
            clock=fixed_clock,
            discovery_seeds=lambda: repository.discovery_seeds("MOOMOO_NOTE"),
            remote_client=MoomooNotesRemoteClient(
                cookie_file=cookie,
                delay_min_seconds=0,
                delay_max_seconds=0,
                timeout_seconds=1,
                max_notes=1,
                transport=httpx.MockTransport(handler),
            ),
        )
        return await ExternalNoteSyncService(
            provider, repository, fixed_clock, id_generator,
        ).sync()

    fixed_clock.set(NOW)
    first = await sync()
    (cache / "note-list_0").unlink()
    cache.rmdir()
    stock_db.unlink()
    await sync()
    last = await sync()

    assert list_cursors[:2] == ["", "second-page"]
    assert details[:2] == ["117156244357125", "second"]
    assert set(details) == {"117156244357125", "second"}
    assert "MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED" in first.warning_codes
    assert "MOOMOO_NOTES_ACCOUNT_INVENTORY_UNVERIFIED" in last.warning_codes
    saved = {seed.external_id: seed for seed in repository.discovery_seeds("MOOMOO_NOTE")}
    assert len(saved) == 2 and all(seed.coverage is NoteCoverage.FULL for seed in saved.values())
    assert saved["117156244357125"].related_codes == ("US.AFRM",)
    engine.dispose()
