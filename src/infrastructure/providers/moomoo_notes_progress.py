"""Owner-only, restartable scan positions for bounded Moomoo note reads."""

from __future__ import annotations

import hashlib
import json
import os
import stat
import tempfile
from bisect import bisect_right
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from pathlib import Path

_MAX_BYTES = 512 * 1024
_MAX_CURSOR_CHARS = 2048


def scan_key(value: str, *, priority: int = 0) -> str:
    return f"{priority}:{hashlib.sha256(value.encode()).hexdigest()}"


def rotate_after[T](values: Iterable[T], key: Callable[[T], str], after: str) -> list[T]:
    ordered = sorted(values, key=key)
    start = bisect_right(ordered, after, key=key)
    return ordered[start:] + ordered[:start]


def valid_cursor(cursor: tuple[str, str]) -> bool:
    return bool(cursor[0]) and all(len(part) <= _MAX_CURSOR_CHARS for part in cursor)


def _valid_key(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == 66
        and value[:2] in ("0:", "1:")
        and all(char in "0123456789abcdef" for char in value[2:])
    )


@dataclass(slots=True)
class MoomooNotesScanProgress:
    stock_after: str = ""
    detail_after: str = ""
    pages: dict[str, tuple[str, str]] = field(default_factory=dict)

    @classmethod
    def read(cls, path: Path) -> MoomooNotesScanProgress:
        try:
            descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except FileNotFoundError:
            return cls()
        with os.fdopen(descriptor, "rb") as handle:
            info = os.fstat(handle.fileno())
            if (
                not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_size > _MAX_BYTES
            ):
                raise ValueError("Invalid note scan progress file")
            raw = json.loads(handle.read(_MAX_BYTES + 1))
        if not isinstance(raw, dict):
            raise ValueError("Invalid note scan progress")
        stock_after = raw.get("stock_after")
        detail_after = raw.get("detail_after")
        pages = raw.get("pages")
        if (
            not isinstance(stock_after, str) or (stock_after and not _valid_key(stock_after))
            or not isinstance(detail_after, str) or (detail_after and not _valid_key(detail_after))
            or not isinstance(pages, dict)
        ):
            raise ValueError("Invalid note scan progress")
        parsed = {}
        for key, cursor in pages.items():
            if (
                not _valid_key(key) or not isinstance(cursor, list) or len(cursor) != 2
                or not all(isinstance(part, str) for part in cursor)
                or not valid_cursor((cursor[0], cursor[1]))
            ):
                raise ValueError("Invalid note scan page")
            parsed[key] = (cursor[0], cursor[1])
        return cls(stock_after, detail_after, parsed)

    def save(self, path: Path) -> None:
        content = json.dumps(asdict(self), separators=(",", ":")).encode()
        if len(content) > _MAX_BYTES:
            raise ValueError("Note scan progress exceeds its storage bound")
        descriptor, temporary = tempfile.mkstemp(prefix=".note-scan-", dir=path.parent)
        staged = Path(temporary)
        try:
            with os.fdopen(descriptor, "wb") as handle:
                handle.write(content)
                handle.flush()
                os.fsync(handle.fileno())
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)
