"""Read Moomoo private Notes from the signed-in desktop Chromium cache."""

from __future__ import annotations

import html
import json
import logging
import os
import re
import secrets
import sqlite3
import tempfile
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from itertools import batched
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx

from application.ports.clock import Clock
from application.ports.external_note_provider import (
    ExternalNoteScanResult,
    ObservationSourceCapability,
)
from application.ports.external_note_repository import NoteDiscoverySeed
from domain.common.errors import ProviderNotConfigured
from domain.external_note.attribution import (
    attributed_blocks,
    prefer_proven_complete_text,
    summary_matches_body,
)
from domain.external_note.enums import NoteCoverage
from domain.external_note.models import ExternalNoteSourceSnapshot
from infrastructure.providers.moomoo_notes_progress import (
    MoomooNotesScanProgress,
    rotate_after,
    scan_key,
    valid_cursor,
)

_NOTE_LIST_MARKER = b"/community/v2/api/note/list"
_EDITOR_MARKER = b"window.__INITIAL_STATE__ = "
_MAX_CACHE_FILE_BYTES = 5 * 1024 * 1024
_MAX_COOKIE_BYTES = 32 * 1024
_NOTE_LIST_URL = "https://www.moomoo.com/community/v2/api/note/list"
_NOTE_EDITOR_URL = "https://www.moomoo.com/hans/community/sns-editor"
_REMOTE_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0 Safari/537.36"
)
_SECURE_RANDOM = secrets.SystemRandom()
_STOCK_EXCHANGES = {
    "US": "US", "HK": "SEHK", "SH": "SSE", "SZ": "SZSE",
    "NYMEX": "NYMEX", "COMEX": "COMEX", "CME": "CME", "CBOT": "CBOT",
}
_STOCK_MARKETS = {exchange: market for market, exchange in _STOCK_EXCHANGES.items()}


@dataclass(frozen=True, slots=True)
class _CachedNote:
    external_id: str
    title: str
    summary: str
    full_body: str | None
    source_timestamp: datetime | None
    related_stock_ids: tuple[str, ...]
    visibility: str
    mtime_ns: int


class _CookieUnavailable(Exception):
    """Internal secret-safe marker; its detail must never leave this module."""


class _RemoteConnectionBlocked(Exception):
    """The local runtime denied opening a connection to the remote service or proxy."""


class OwnerOnlyMoomooNoteCredentialStore:
    source_code = "MOOMOO_NOTE"

    def __init__(self, path: Path) -> None:
        self._path = path

    def configured(self) -> bool:
        return owner_only_cookie_file_configured(self._path)

    def set_secret(self, value: str) -> None:
        write_owner_only_cookie_file(self._path, value)


class MoomooNotesRemoteClient:
    """Read authenticated internal note pages without desktop automation."""

    def __init__(
        self,
        *,
        cookie_file: Path,
        delay_min_seconds: float,
        delay_max_seconds: float,
        timeout_seconds: float,
        max_stock_ids: int = 50,
        max_notes: int = 30,
        proxy_url: str | None = None,
        transport: httpx.BaseTransport | None = None,
        sleeper: Callable[[float], None] = time.sleep,
        random_uniform: Callable[[float, float], float] = _SECURE_RANDOM.uniform,
    ) -> None:
        if delay_min_seconds < 0 or delay_max_seconds < delay_min_seconds:
            raise ValueError("invalid Moomoo note request delay window")
        if timeout_seconds <= 0:
            raise ValueError("Moomoo note request timeout must be positive")
        self._cookie_file = cookie_file
        self._progress_file = cookie_file.with_name(f"{cookie_file.name}.progress.json")
        self._delay_min_seconds = delay_min_seconds
        self._delay_max_seconds = delay_max_seconds
        self._timeout_seconds = timeout_seconds
        self._max_stock_ids = max(1, min(max_stock_ids, 100))
        self._max_notes = max(1, min(max_notes, 100))
        self._proxy_url = proxy_url
        self._transport = transport
        self._sleeper = sleeper
        self._random_uniform = random_uniform

    def fetch(
        self,
        *,
        listed: dict[str, _CachedNote],
        full: dict[str, _CachedNote],
        candidate_stock_ids: set[str],
        saved: tuple[NoteDiscoverySeed, ...] = (),
        defer_progress: Callable[[Callable[[], str | None]], None] | None = None,
    ) -> tuple[dict[str, _CachedNote], dict[str, _CachedNote], tuple[str, ...]]:
        try:
            cookie = read_owner_only_cookie_file(self._cookie_file)
        except _CookieUnavailable:
            return listed, full, ("MOOMOO_NOTES_REMOTE_COOKIE_UNAVAILABLE",)
        warnings: list[str] = []
        try:
            progress = MoomooNotesScanProgress.read(self._progress_file)
        except (OSError, ValueError):
            progress = MoomooNotesScanProgress()
            warnings.append("MOOMOO_NOTES_REMOTE_PROGRESS_UNAVAILABLE")
        previous = replace(progress, pages=dict(progress.pages))
        remote_listed, remote_full = self._fetch(
            cookie, listed, full, candidate_stock_ids, saved, progress, warnings,
        )
        if progress != previous:
            def commit() -> str | None:
                try:
                    progress.save(self._progress_file)
                except (OSError, ValueError):
                    return "MOOMOO_NOTES_REMOTE_PROGRESS_UNAVAILABLE"
                return None

            if defer_progress is not None:
                defer_progress(commit)
            elif warning := commit():
                warnings.append(warning)
        return remote_listed, remote_full, tuple(dict.fromkeys(warnings))

    def _fetch(
        self,
        cookie: str,
        listed: dict[str, _CachedNote],
        full: dict[str, _CachedNote],
        candidate_stock_ids: set[str],
        saved: tuple[NoteDiscoverySeed, ...],
        progress: MoomooNotesScanProgress,
        warnings: list[str],
    ) -> tuple[dict[str, _CachedNote], dict[str, _CachedNote]]:
        remote_listed = dict(listed)
        remote_full = dict(full)
        client_kwargs: dict[str, Any] = {
            "headers": {
                "Cookie": cookie,
                "Referer": "https://www.moomoo.com/hans/community/note/list",
                "User-Agent": _REMOTE_USER_AGENT,
            },
            "timeout": self._timeout_seconds,
            "follow_redirects": False,
            "trust_env": False,
        }
        if self._transport is not None:
            client_kwargs["transport"] = self._transport
        elif self._proxy_url:
            client_kwargs["proxy"] = self._proxy_url
        for logger_name in ("httpx", "httpcore"):
            logging.getLogger(logger_name).disabled = True
        try:
            with httpx.Client(**client_kwargs) as client:
                # Cached notes are discovery seeds, not proof the cloud list is current.
                known_stocks = {
                    stock for note in listed.values() for stock in note.related_stock_ids
                } | {
                    stock for note in saved for stock in note.related_stock_ids
                }
                def stock_key(stock_id: str) -> str:
                    return scan_key(stock_id, priority=int(stock_id not in known_stocks))

                stock_ids = rotate_after(
                    known_stocks | candidate_stock_ids, stock_key, progress.stock_after,
                )
                stock_ids_to_refresh = stock_ids[: self._max_stock_ids]
                if len(stock_ids) > self._max_stock_ids:
                    warnings.append("MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED")
                for stock_id in stock_ids_to_refresh:
                    page_key = scan_key(stock_id)
                    cursor = progress.pages.get(page_key, ("", ""))
                    seen_cursors: set[tuple[str, str]] = set()
                    for _ in range(self._max_notes):
                        response = self._request(
                            client,
                            _NOTE_LIST_URL,
                            params={
                                "stockId": stock_id,
                                "loadListType": "2",
                                "num": "10",
                                "moreMark": cursor[0],
                                "sequence": cursor[1],
                                "lastReqFirstFeedId": "0",
                                "_": str(int(time.time() * 1000)),
                                "clientjs_reqid": str(uuid.uuid4()),
                            },
                        )
                        state = _response_state(response)
                        if state == "AUTH":
                            warnings.append("MOOMOO_NOTES_REMOTE_AUTH_REQUIRED")
                            return remote_listed, remote_full
                        if state == "RATE_LIMIT":
                            warnings.append("MOOMOO_NOTES_REMOTE_RATE_LIMITED")
                            return remote_listed, remote_full
                        parsed = (
                            _parse_note_list_payload(response.content, time.time_ns())
                            if response is not None and state == "OK"
                            else None
                        )
                        if parsed is None or response is None:
                            warnings.append("MOOMOO_NOTES_REMOTE_LIST_UNAVAILABLE")
                            if state == "OK":
                                progress.pages.pop(page_key, None)
                            break
                        for note in parsed:
                            _prefer(remote_listed, note)
                        page = response.json().get("data", {})
                        if not page.get("hasMore"):
                            progress.pages.pop(page_key, None)
                            break
                        next_cursor = (
                            str(page.get("moreMark") or ""),
                            str(page.get("sequence") or ""),
                        )
                        if (
                            not valid_cursor(next_cursor)
                            or next_cursor == cursor
                            or next_cursor in seen_cursors
                        ):
                            warnings.append("MOOMOO_NOTES_REMOTE_LIST_PARTIAL")
                            progress.pages.pop(page_key, None)
                            break
                        seen_cursors.add(cursor)
                        cursor = next_cursor
                        progress.pages[page_key] = cursor
                    else:
                        warnings.append("MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED")
                    progress.stock_after = stock_key(stock_id)

                saved_by_id = {note.external_id: note for note in saved}
                candidates = {
                    note.external_id: _CachedNote(
                        note.external_id, note.title, note.summary, None, note.source_timestamp,
                        note.related_stock_ids, note.visibility, 0,
                    )
                    for note in saved
                }
                candidates.update(remote_listed)

                def detail_key(note: _CachedNote) -> str:
                    known = saved_by_id.get(note.external_id)
                    cached = full.get(note.external_id)
                    current = (
                        known is not None and known.coverage is NoteCoverage.FULL
                        and known.title == note.title and known.summary == note.summary
                        and known.source_timestamp == note.source_timestamp
                    ) or (cached is not None and _matching_body(cached, note) is not None)
                    return scan_key(note.external_id, priority=int(current))

                ordered = rotate_after(candidates.values(), detail_key, progress.detail_after)
                if len(ordered) > self._max_notes:
                    warnings.append("MOOMOO_NOTES_REMOTE_SCAN_LIMIT_REACHED")
                detail_failures = 0
                for summary_note in ordered[:self._max_notes]:
                    if not summary_note.related_stock_ids:
                        detail_failures += 1
                        progress.detail_after = detail_key(summary_note)
                        continue
                    response = self._request(
                        client,
                        _NOTE_EDITOR_URL,
                        params={
                            "security_id": summary_note.related_stock_ids[0],
                            "feed_type": "9",
                            "feed_id": summary_note.external_id,
                            "client_hour_clock": "24",
                            "clientlang": "0",
                            "clienttype": "121",
                            "is_visitor": "0",
                            "skintype": "1",
                        },
                    )
                    state = _response_state(response)
                    if state == "AUTH":
                        warnings.append("MOOMOO_NOTES_REMOTE_AUTH_REQUIRED")
                        break
                    if state == "RATE_LIMIT":
                        warnings.append("MOOMOO_NOTES_REMOTE_RATE_LIMITED")
                        break
                    progress.detail_after = detail_key(summary_note)
                    if state != "OK" or response is None:
                        detail_failures += 1
                        continue
                    matches = tuple(
                        item
                        for item in _parse_editor_state(response.content, time.time_ns())
                        if item.external_id == summary_note.external_id
                    )
                    if not matches:
                        detail_failures += 1
                        continue
                    resolved = matches[-1]
                    body = _matching_body(resolved, summary_note)
                    if body is None:
                        detail_failures += 1
                        warnings.append("MOOMOO_NOTES_REMOTE_EDITOR_VERSION_UNVERIFIED")
                        continue
                    _prefer(remote_listed, summary_note)
                    _prefer(
                        remote_full,
                        replace(
                            resolved,
                            full_body=body,
                            source_timestamp=(
                                resolved.source_timestamp or summary_note.source_timestamp
                            ),
                            related_stock_ids=(
                                resolved.related_stock_ids or summary_note.related_stock_ids
                            ),
                            visibility=summary_note.visibility,
                        ),
                    )
                if detail_failures:
                    warnings.append("MOOMOO_NOTES_REMOTE_DETAIL_PARTIAL")
        except _RemoteConnectionBlocked:
            warnings.append("MOOMOO_NOTES_REMOTE_CONNECTION_BLOCKED")
        except (httpx.HTTPError, OSError, ImportError):
            warnings.append("MOOMOO_NOTES_REMOTE_UNAVAILABLE")
        return remote_listed, remote_full

    def _request(
        self,
        client: httpx.Client,
        url: str,
        *,
        params: dict[str, str],
    ) -> httpx.Response | None:
        accept = (
            "text/html,application/xhtml+xml"
            if url == _NOTE_EDITOR_URL
            else "application/json, text/plain, */*"
        )

        def get(target: str, query: dict[str, str] | None = None) -> httpx.Response | None:
            # Only idempotent reads retry; one failed note must not discard the batch.
            for _ in range(2):
                delay = self._random_uniform(self._delay_min_seconds, self._delay_max_seconds)
                self._sleeper(max(self._delay_min_seconds, min(delay, self._delay_max_seconds)))
                try:
                    return client.get(target, params=query, headers={"Accept": accept})
                except httpx.TransportError as error:
                    if _is_connection_permission_error(error):
                        raise _RemoteConnectionBlocked from None
            return None

        response = get(url, params)
        # Never forward the raw Cookie header to a different host or a login service.
        for _ in range(3):
            if (
                response is None
                or response.status_code not in {301, 302, 303, 307, 308}
                or _response_state(response) == "AUTH"
            ):
                break
            target = urljoin(str(response.url), response.headers.get("location", ""))
            parsed = urlparse(target)
            if parsed.scheme != "https" or parsed.netloc != urlparse(url).netloc:
                break
            response = get(target)
        return response


def _is_connection_permission_error(error: BaseException) -> bool:
    # httpx/httpcore can wrap the OS exception as a cause, context, or argument.
    pending = [error]
    seen: set[int] = set()
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        if isinstance(current, PermissionError):
            return True
        pending.extend(
            wrapped for wrapped in (current.__cause__, current.__context__, *current.args)
            if isinstance(wrapped, BaseException)
        )
    return False


def read_owner_only_cookie_file(path: Path) -> str:
    """Read one raw Cookie header while rejecting unsafe paths and header injection."""

    try:
        if path.is_symlink():
            raise _CookieUnavailable
        stat = path.stat()
        if not path.is_file() or stat.st_uid != os.getuid() or stat.st_mode & 0o077:
            raise _CookieUnavailable
        if stat.st_size <= 0 or stat.st_size > _MAX_COOKIE_BYTES:
            raise _CookieUnavailable
        value = path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        raise _CookieUnavailable from None
    try:
        return _normalize_cookie(value)
    except ValueError:
        raise _CookieUnavailable from None


def owner_only_cookie_file_configured(path: Path) -> bool:
    try:
        read_owner_only_cookie_file(path)
    except _CookieUnavailable:
        return False
    return True


def write_owner_only_cookie_file(path: Path, value: str) -> None:
    """Atomically persist a raw Cookie header with mode 0600."""

    normalized = _normalize_cookie(value)
    encoded = normalized.encode("utf-8")
    if len(encoded) > _MAX_COOKIE_BYTES:
        raise ValueError("Moomoo note Cookie is too large")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, raw_temp_path = tempfile.mkstemp(prefix=".moomoo-note-cookie-", dir=path.parent)
    temp_path = Path(raw_temp_path)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb", closefd=True) as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        temp_path.replace(path)
        path.chmod(0o600)
    except BaseException:
        temp_path.unlink(missing_ok=True)
        raise


def _normalize_cookie(value: str) -> str:
    normalized = value.strip()
    if normalized.lower().startswith("cookie:"):
        normalized = normalized.partition(":")[2].strip()
    if (
        not normalized
        or "=" not in normalized
        or "\r" in normalized
        or "\n" in normalized
        or len(normalized.encode("utf-8")) > _MAX_COOKIE_BYTES
    ):
        raise ValueError("Moomoo note Cookie must be one bounded header line")
    return normalized


def _response_state(response: httpx.Response | None) -> str:
    if response is None:
        return "ERROR"
    if response.status_code in {401, 403}:
        return "AUTH"
    if response.status_code in {301, 302, 303, 307, 308}:
        target = urlparse(response.headers.get("location", ""))
        if "passport" in (target.hostname or "") or any(
            marker in target.path.lower() for marker in ("login", "signin")
        ):
            return "AUTH"
        return "ERROR"
    if response.status_code == 429:
        return "RATE_LIMIT"
    if response.status_code != 200 or len(response.content) > _MAX_CACHE_FILE_BYTES:
        return "ERROR"
    return "OK"


class MoomooNotesCacheProvider:
    source = "MOOMOO_NOTE"
    capability = ObservationSourceCapability(
        source_code=source,
        display_name="Moomoo Private Notes",
        supports_full_text=True,
        supports_incremental_sync=True,
        requires_interactive_session=True,
        content_modes=(
            "AUTHENTICATED_EDITOR_HTML",
            "EDITOR_FULL_TEXT",
            "LIST_SUMMARY",
        ),
    )

    def __init__(
        self,
        *,
        cache_data_dir: Path,
        stock_database_path: Path,
        clock: Clock,
        remote_client: MoomooNotesRemoteClient | None = None,
        discovery_seeds: Callable[[], tuple[NoteDiscoverySeed, ...]] | None = None,
        watchlist_codes: Callable[[], tuple[str, ...]] | None = None,
        user_data_dir: Path | None = None,
    ) -> None:
        self._cache_data_dir = cache_data_dir
        self._stock_database_path = stock_database_path
        self._clock = clock
        self._remote_client = remote_client
        self._discovery_seeds = discovery_seeds
        self._watchlist_codes = watchlist_codes
        self._user_data_dir = user_data_dir

    @classmethod
    def default(
        cls,
        clock: Clock,
        *,
        remote_client: MoomooNotesRemoteClient | None = None,
        discovery_seeds: Callable[[], tuple[NoteDiscoverySeed, ...]] | None = None,
        watchlist_codes: Callable[[], tuple[str, ...]] | None = None,
    ) -> MoomooNotesCacheProvider:
        support = (
            Path.home() / "Library/Containers/com.moomoo.mm-mac/Data/Library/Application Support"
        )
        return cls(
            cache_data_dir=support / "Common/cef_cache/Cache/Cache_Data",
            stock_database_path=support / "Common/stock_v18.db",
            clock=clock,
            remote_client=remote_client,
            discovery_seeds=discovery_seeds,
            watchlist_codes=watchlist_codes,
            user_data_dir=support / "Users",
        )

    def scan(self) -> ExternalNoteScanResult:
        cache_available = self._cache_data_dir.is_dir()
        if not cache_available and self._remote_client is None:
            raise ProviderNotConfigured("Moomoo desktop Notes cache is unavailable")
        listed: dict[str, _CachedNote] = {}
        full: dict[str, _CachedNote] = {}
        candidate_stock_ids: set[str] = set()
        candidates: list[tuple[Path, int]] = []
        if cache_available:
            with os.scandir(self._cache_data_dir) as entries:
                for entry in entries:
                    if not entry.is_file(follow_symlinks=False) or not entry.name.endswith("_0"):
                        continue
                    stat = entry.stat(follow_symlinks=False)
                    if 0 < stat.st_size <= _MAX_CACHE_FILE_BYTES:
                        candidates.append((Path(entry.path), stat.st_mtime_ns))
        with ThreadPoolExecutor(max_workers=8, thread_name_prefix="moomoo-notes") as executor:
            cache_values = executor.map(_read_note_cache_file, candidates, chunksize=128)
            for raw, mtime_ns in cache_values:
                if raw is None:
                    continue
                if _NOTE_LIST_MARKER in raw:
                    candidate_stock_ids.update(_stock_ids_from_cache_key(raw))
                    for note in _parse_note_list(raw, mtime_ns):
                        _prefer(listed, note)
                if _EDITOR_MARKER in raw:
                    for note in _parse_editor_state(raw, mtime_ns):
                        _prefer(full, note)
        warnings = ["MOOMOO_NOTES_ACCOUNT_INVENTORY_UNVERIFIED"]
        checkpoints: list[Callable[[], str | None]] = []
        remote_warnings: tuple[str, ...] = ()
        saved: tuple[NoteDiscoverySeed, ...] = ()
        if self._remote_client is not None:
            candidate_stock_ids.update(self._watchlist_stock_ids(warnings))
            if self._discovery_seeds is not None:
                try:
                    saved = self._discovery_seeds()
                except Exception:  # noqa: BLE001 - still retain cached and remote source text
                    warnings.append("MOOMOO_NOTES_SAVED_DISCOVERY_UNAVAILABLE")
            listed, full, remote_warnings = self._remote_client.fetch(
                listed=listed,
                full=full,
                candidate_stock_ids=candidate_stock_ids
                | {
                    stock_id
                    for value in (*listed.values(), *full.values())
                    for stock_id in value.related_stock_ids
                },
                saved=saved,
                defer_progress=checkpoints.append,
            )
        stock_ids_seen = {
            stock_id
            for value in (*listed.values(), *full.values())
            for stock_id in value.related_stock_ids
        }
        stock_metadata = (
            _stock_metadata(self._stock_database_path, stock_ids_seen)
            if self._stock_database_path.is_file() else {}
        )
        saved_by_id = {note.external_id: note for note in saved}
        stale_editor = False
        snapshots: list[ExternalNoteSourceSnapshot] = []
        for external_id in sorted(set(listed) | set(full)):
            summary_note = listed.get(external_id)
            full_note = full.get(external_id)
            body = _matching_body(full_note, summary_note) if full_note is not None else None
            stale_editor |= full_note is not None and body is None
            chosen = full_note if body is not None else summary_note
            assert chosen is not None
            summary = (
                summary_note.summary
                if summary_note is not None and summary_note.summary
                else chosen.summary
            )
            source_timestamp = chosen.source_timestamp
            if body is not None and source_timestamp is None:
                source_timestamp = datetime.fromtimestamp(chosen.mtime_ns / 1_000_000_000, UTC)
            stock_ids = tuple(
                dict.fromkeys(
                    item
                    for source in (full_note, summary_note)
                    if source is not None
                    for item in source.related_stock_ids
                )
            )
            codes = tuple(stock_metadata[item][0] for item in stock_ids if item in stock_metadata)
            instrument_id = next(
                (
                    stock_metadata[item][1]
                    for item in stock_ids
                    if item in stock_metadata and stock_metadata[item][1] is not None
                ),
                None,
            )
            known = saved_by_id.get(external_id)
            if (
                not codes and known is not None and stock_ids
                and known.related_stock_ids == stock_ids
            ):
                codes = known.related_codes
                instrument_id = known.primary_instrument_id
            blocks = attributed_blocks(body or summary)
            snapshots.append(
                ExternalNoteSourceSnapshot(
                    source=self.source,
                    external_id=external_id,
                    title=chosen.title,
                    summary=summary,
                    full_body=body,
                    coverage=(NoteCoverage.FULL if body is not None else NoteCoverage.SUMMARY_ONLY),
                    source_timestamp=source_timestamp,
                    observed_at=self._clock.now(),
                    primary_instrument_id=instrument_id,
                    related_provider_stock_ids=stock_ids,
                    related_provider_codes=codes,
                    visibility=chosen.visibility,
                    blocks=blocks,
                )
            )
        warnings.extend(remote_warnings)
        if not snapshots:
            warnings.append("MOOMOO_NOTES_CACHE_EMPTY")
        if stale_editor:
            warnings.append("MOOMOO_NOTES_EDITOR_BEHIND_LIST")
        return ExternalNoteScanResult(
            snapshots=tuple(snapshots),
            cache_files_scanned=len(candidates),
            warning_codes=tuple(warnings),
            commit_progress=checkpoints[0] if checkpoints else None,
        )

    def _watchlist_stock_ids(self, warnings: list[str]) -> set[str]:
        result: set[str] = set()
        if self._user_data_dir is not None:
            try:
                local = _local_watchlist_stock_ids(self._user_data_dir)
            except (OSError, sqlite3.Error):
                local = None
            if local is None:
                warnings.append("MOOMOO_NOTES_LOCAL_WATCHLIST_UNAVAILABLE")
            else:
                result.update(local)
        if self._watchlist_codes is not None:
            try:
                codes = self._watchlist_codes()
                mapped = _watchlist_codes_to_stock_ids(self._stock_database_path, codes)
                result.update(mapped.values())
                if len(mapped) < len(codes):
                    warnings.append("MOOMOO_NOTES_WATCHLIST_CODES_UNMAPPED")
            except Exception:  # noqa: BLE001 - durable lookup failure must not mask other sources
                warnings.append("MOOMOO_NOTES_SAVED_WATCHLIST_UNAVAILABLE")
        return result


def _matching_body(editor: _CachedNote, listed: _CachedNote | None) -> str | None:
    body = editor.full_body
    if not body or listed is None:
        return body
    if (
        editor.title != listed.title
        or (
            editor.source_timestamp is not None and listed.source_timestamp is not None
            and editor.source_timestamp < listed.source_timestamp
        )
    ):
        return None
    complete = prefer_proven_complete_text(body, listed.summary)
    return complete if summary_matches_body(complete, listed.summary) else None


def _parse_note_list(raw: bytes, mtime_ns: int) -> tuple[_CachedNote, ...]:
    text = raw.decode("utf-8", "ignore")
    start = text.find('{"code":')
    if start < 0:
        return ()
    return _parse_note_list_payload(text[start:].encode(), mtime_ns) or ()


def _parse_note_list_payload(raw: bytes, mtime_ns: int) -> tuple[_CachedNote, ...] | None:
    try:
        payload, _ = json.JSONDecoder().raw_decode(raw.decode("utf-8", "ignore"))
    except (TypeError, ValueError):
        return None
    if not isinstance(payload, dict) or payload.get("code") != 0:
        return None
    data = payload.get("data") if isinstance(payload, dict) else None
    feeds = data.get("feed") if isinstance(data, dict) else None
    if not isinstance(feeds, list):
        return None
    result: list[_CachedNote] = []
    for value in feeds:
        if not isinstance(value, dict):
            continue
        external_id = _string(value.get("feedId") or value.get("feed_id"))
        title = _string(value.get("feedTitle") or value.get("feed_title"))
        if external_id is None or title is None:
            continue
        summary = _string(value.get("summaryDesc") or value.get("summary_desc")) or ""
        related = value.get("allRelatedStockInfos") or value.get("all_related_stock_infos")
        stock_ids = _related_stock_ids(related)
        permission = value.get("viewPermission") or value.get("view_permission")
        permission_type = (
            permission.get("permissionType")
            if isinstance(permission, dict)
            else value.get("permissionType")
        )
        result.append(
            _CachedNote(
                external_id=external_id,
                title=title,
                summary=summary,
                full_body=None,
                source_timestamp=_timestamp(value.get("timestamp")),
                related_stock_ids=stock_ids,
                visibility="SELF" if permission_type == 2 else "UNKNOWN",
                mtime_ns=mtime_ns,
            )
        )
    return tuple(result)


def _stock_ids_from_cache_key(raw: bytes) -> tuple[str, ...]:
    prefix = raw[: min(len(raw), 4096)].decode("utf-8", "ignore")
    return tuple(dict.fromkeys(re.findall(r"[?&]stockId=([0-9]+)", prefix)))


def _read_note_cache_file(value: tuple[Path, int]) -> tuple[bytes | None, int]:
    path, mtime_ns = value
    try:
        raw = path.read_bytes()
    except OSError:
        return None, mtime_ns
    if _NOTE_LIST_MARKER not in raw and _EDITOR_MARKER not in raw:
        return None, mtime_ns
    return raw, mtime_ns


def _parse_editor_state(raw: bytes, mtime_ns: int) -> tuple[_CachedNote, ...]:
    text = raw.decode("utf-8", "ignore")
    prefix = "window.__INITIAL_STATE__ = "
    start = text.find(prefix)
    if start < 0:
        return ()
    try:
        state, _ = json.JSONDecoder().raw_decode(text[start + len(prefix) :])
    except (TypeError, ValueError):
        return ()
    found: list[tuple[dict[str, Any], dict[str, Any]]] = []

    def walk(value: object) -> None:
        if isinstance(value, dict):
            feed = value.get("feedData")
            if isinstance(feed, dict) and _string(value.get("fid")) is not None:
                found.append((value, feed))
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(state)
    result: list[_CachedNote] = []
    for parent, feed in found:
        external_id = _string(parent.get("fid"))
        title = _string(feed.get("feed_title") or feed.get("title"))
        if external_id is None or title is None:
            continue
        body = _full_body(feed.get("module_items"))
        if not body:
            continue
        stocks = feed.get("all_related_stock_infos") or feed.get("allRelatedStockInfos")
        result.append(
            _CachedNote(
                external_id=external_id,
                title=title,
                summary=body,
                full_body=body,
                source_timestamp=_timestamp(feed.get("timestamp")),
                related_stock_ids=_related_stock_ids(stocks),
                visibility="SELF",
                mtime_ns=mtime_ns,
            )
        )
    return tuple(result)


def _full_body(raw: object) -> str:
    if not isinstance(raw, list):
        return ""
    parts: list[str] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        rich = item.get("rich_text")
        if not isinstance(rich, dict) or not isinstance(rich.get("content"), str):
            continue
        value = html.unescape(rich["content"])
        value = re.sub(r"<br\s*/?>", "\n", value, flags=re.I)
        value = re.sub(r"</p\s*>", "\n", value, flags=re.I)
        value = re.sub(r"<[^>]+>", "", value)
        value = "\n".join(line.strip() for line in value.splitlines() if line.strip())
        if value:
            parts.append(value)
    return "\n\n".join(parts)


def _local_watchlist_stock_ids(users_dir: Path) -> set[str] | None:
    if users_dir.is_symlink() or not users_dir.is_dir():
        return set()
    profiles = [
        entry for entry in users_dir.iterdir()
        if entry.name != "0" and entry.name.isascii() and entry.name.isdecimal()
        and not entry.is_symlink() and entry.is_dir()
    ]
    if len(profiles) > 1:
        return None
    if not profiles:
        return set()
    watchlist = profiles[0] / "WatchlistGroup.db"
    if watchlist.is_symlink() or not watchlist.is_file():
        return set()
    with closing(sqlite3.connect(watchlist.as_uri() + "?mode=ro", uri=True)) as connection:
        return {
            str(stock_id)
            for (stock_id,) in connection.execute(
                "SELECT DISTINCT stock_id FROM t_watchlist_group WHERE stock_id > 0"
            )
            if isinstance(stock_id, int)
        }


def _watchlist_codes_to_stock_ids(path: Path, codes: tuple[str, ...]) -> dict[str, str]:
    wanted: dict[tuple[str, str], str] = {}
    for code in codes:
        market, separator, symbol = code.partition(".")
        if separator and symbol and market in _STOCK_EXCHANGES:
            wanted[_STOCK_EXCHANGES[market], symbol] = code
    if not wanted or not path.is_file():
        return {}
    resolved: dict[str, str] = {}
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
        for symbols in batched(sorted({symbol for _, symbol in wanted}), 400, strict=False):
            placeholders = ",".join("?" for _ in symbols)
            rows = connection.execute(
                f"SELECT UPPER(exchange), code, MIN(stock_id) FROM t_stock "
                f"WHERE code IN ({placeholders}) GROUP BY UPPER(exchange), code "
                "HAVING COUNT(DISTINCT stock_id) = 1",
                symbols,
            )
            for exchange, symbol, stock_id in rows:
                provider_code = wanted.get((exchange, symbol))
                if provider_code is not None and isinstance(stock_id, int) and stock_id > 0:
                    resolved[provider_code] = str(stock_id)
    return resolved


def _stock_metadata(path: Path, stock_ids: set[str]) -> dict[str, tuple[str, str | None]]:
    if not stock_ids:
        return {}
    result: dict[str, tuple[str, str | None]] = {}
    with closing(sqlite3.connect(f"file:{path}?mode=ro", uri=True)) as connection:
        for stock_id in stock_ids:
            row = connection.execute(
                "SELECT code, exchange, instrument_type FROM t_stock WHERE stock_id=?",
                (stock_id,),
            ).fetchone()
            if row is None:
                continue
            code, exchange, instrument_type = str(row[0]), str(row[1]).upper(), int(row[2])
            prefix = _STOCK_MARKETS.get(exchange)
            if prefix is not None:
                provider_code = f"{prefix}.{code}"
                asset = {3: "equity", 4: "etf", 6: "index", 10: "future"}.get(instrument_type)
                market = {"US": "US", "HK": "HK", "SH": "A_SHARE", "SZ": "A_SHARE"}.get(prefix)
                symbol = f"{code}.{prefix}" if prefix in {"SH", "SZ"} else code
                instrument_id = (
                    f"{asset}:{market}:{symbol}"
                    if asset is not None and market is not None
                    else None
                )
                result[stock_id] = (provider_code, instrument_id)
    return result


def _related_stock_ids(raw: object) -> tuple[str, ...]:
    if not isinstance(raw, list):
        return ()
    return tuple(
        dict.fromkeys(
            value
            for item in raw
            if isinstance(item, dict)
            if (value := _string(item.get("stockId") or item.get("stock_id"))) is not None
        )
    )


def _timestamp(value: object) -> datetime | None:
    if isinstance(value, bool) or not isinstance(value, int | float) or value <= 0:
        return None
    try:
        return datetime.fromtimestamp(value, UTC)
    except (OSError, OverflowError, ValueError):
        return None


def _string(value: object) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def _prefer(target: dict[str, _CachedNote], value: _CachedNote) -> None:
    current = target.get(value.external_id)
    if current is None or (
        value.source_timestamp or datetime.min.replace(tzinfo=UTC),
        value.mtime_ns,
    ) > (current.source_timestamp or datetime.min.replace(tzinfo=UTC), current.mtime_ns):
        target[value.external_id] = value


__all__ = [
    "MoomooNotesCacheProvider",
    "MoomooNotesRemoteClient",
    "OwnerOnlyMoomooNoteCredentialStore",
    "owner_only_cookie_file_configured",
    "read_owner_only_cookie_file",
    "write_owner_only_cookie_file",
]
