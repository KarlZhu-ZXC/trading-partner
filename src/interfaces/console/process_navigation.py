"""Short-lived Console reading positions. Business records and drafts are never stored here."""

import fcntl
import os
import re
import secrets
import stat
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import time
from typing import Annotated, Literal, Self

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    model_validator,
)

from application.dto.investment_process import ProcessActivityAnchor, ProcessNoteAnchor

MAX_ITEMS = 500
MAX_RANGES = 24
TTL_SECONDS = 4 * 60 * 60
_RANGE_ID = re.compile(r"[A-Za-z0-9_-]{32}")
Id = Annotated[str, StringConstraints(min_length=1, max_length=128)]
Ids = Annotated[tuple[Id, ...], Field(max_length=100)]


class _View(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class _Scope(_View):
    subject_id: str = Field(max_length=128)
    subjects: Ids
    instruments: Ids
    sort: Literal["newest", "oldest"]


class NotesScope(_Scope):
    mode: Literal["notes"]
    search: str = Field(max_length=512)


class ExecutionScope(_Scope):
    mode: Literal["execution"]
    accounts: Ids
    classifications: Ids
    period: Literal["ALL", "30D", "90D", "YTD", "CUSTOM"]
    start: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    end: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class ReadingRange(_View):
    scope: Annotated[NotesScope | ExecutionScope, Field(discriminator="mode")]
    anchors: tuple[ProcessActivityAnchor | ProcessNoteAnchor, ...] = Field(
        min_length=1, max_length=MAX_ITEMS
    )

    @model_validator(mode="after")
    def one_scope(self) -> Self:
        expected = ProcessNoteAnchor if self.scope.mode == "notes" else ProcessActivityAnchor
        if any(not isinstance(anchor, expected) for anchor in self.anchors):
            raise ValueError("Every item must belong to the selected list")
        if len(set(self.anchors)) != len(self.anchors):
            raise ValueError("The reading list contains duplicate identities")
        return self


class ReadingSessions:
    """Bounded private Console state, shared across API restarts."""

    def __init__(self, directory: Path, clock: Callable[[], float] = time) -> None:
        self._directory = directory
        self._clock = clock

    @contextmanager
    def _locked(self) -> Iterator[None]:
        try:
            self._directory.mkdir(parents=True, mode=0o700, exist_ok=True)
            fd = os.open(self._directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                info = os.fstat(fd)
                if info.st_uid != os.getuid() or info.st_mode & 0o077:
                    raise OSError("Reading range directory is not owner-only")
                fcntl.flock(fd, fcntl.LOCK_EX)
                yield
            finally:
                os.close(fd)
        except OSError:
            raise HTTPException(503, "Local reading range storage is unavailable") from None

    def _prune(self, now: float) -> list[tuple[float, Path]]:
        live = []
        for path in self._directory.iterdir():
            if path.name.startswith(".pending-"):
                path.unlink()
            elif _RANGE_ID.fullmatch(path.name):
                info = path.lstat()
                if (
                    not stat.S_ISREG(info.st_mode)
                    or info.st_mode & 0o077
                    or info.st_mtime + TTL_SECONDS <= now
                ):
                    path.unlink()
                else:
                    live.append((info.st_mtime, path))
        return live

    def add(self, value: ReadingRange) -> str:
        with self._locked():
            now = self._clock()
            live = self._prune(now)
            key = secrets.token_urlsafe(24)
            with NamedTemporaryFile(dir=self._directory, prefix=".pending-", delete=False) as tmp:
                pending = Path(tmp.name)
                try:
                    tmp.write(value.model_dump_json().encode())
                    tmp.flush()
                    os.utime(pending, (now, now))
                    pending.replace(self._directory / key)
                finally:
                    pending.unlink(missing_ok=True)
            for _, path in sorted(live)[: max(0, len(live) - MAX_RANGES + 1)]:
                path.unlink()
            return key

    def get(self, key: str) -> ReadingRange | None:
        if not _RANGE_ID.fullmatch(key):
            return None
        with self._locked():
            live = self._prune(self._clock())
            path = self._directory / key
            if any(saved == path for _, saved in live):
                try:
                    return ReadingRange.model_validate_json(path.read_bytes())
                except ValidationError:
                    path.unlink()
        return None

    def discard(self, key: str) -> None:
        if _RANGE_ID.fullmatch(key):
            with self._locked():
                self._prune(self._clock())
                (self._directory / key).unlink(missing_ok=True)


router = APIRouter(prefix="/api/investment-process/sessions")


def _sessions(request: Request) -> ReadingSessions:
    data: Path = request.app.state.container.settings.paths.data
    return ReadingSessions(data / "state" / "console-reading-ranges")


@router.post("")
def start_range(request: Request, body: ReadingRange) -> JSONResponse:
    key = _sessions(request).add(body)
    return JSONResponse({"session_id": key}, headers={"Cache-Control": "no-store"})


@router.post("/{session_id}/read")
def read_range(request: Request, session_id: str) -> JSONResponse:
    saved = _sessions(request).get(session_id)
    if saved is None:
        raise HTTPException(404, "This reading range expired or was closed")
    return JSONResponse(
        {"session_id": session_id, **saved.model_dump(mode="json")},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/{session_id}/close")
def close_range(request: Request, session_id: str) -> JSONResponse:
    _sessions(request).discard(session_id)
    return JSONResponse({"closed": True}, headers={"Cache-Control": "no-store"})
