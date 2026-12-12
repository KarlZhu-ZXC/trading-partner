"""Stable, whole-record continuations for durable list reads."""

import hashlib
import json
import re
from collections.abc import Callable
from typing import Annotated, Any

from pydantic import Field

from domain.common.errors import DataContractError

_PATTERN = r"^dp1\.[a-f0-9]{64}\.[1-9][0-9]{0,9}$"
DurableCursor = Annotated[str, Field(max_length=79, pattern=_PATTERN)]


def page_offset(cursor: str | None) -> int:
    if cursor is None:
        return 0
    if not re.fullmatch(_PATTERN, cursor):
        raise DataContractError("Invalid page cursor")
    return int(cursor.split(".")[2])


def update_durable_page(data: dict[str, Any], key: str) -> None:
    data["returned_count"] = len(data[key])
    stop = data["offset"] + data["returned_count"]
    data["next_cursor"] = f"dp1.{data['page_version']}.{stop}" if data["has_more"] else None


def fit_record_page(
    envelope: dict[str, Any],
    key: str,
    update: Callable[[dict[str, Any]], None],
    fits: Callable[[dict[str, Any]], bool],
) -> bool:
    """Fit a private transport copy. Never skip a row to make the next one fit."""
    # The last page can be smaller than a shorter prefix because it has no cursor.
    if fits(envelope):
        return True
    page = envelope["data"]
    rows = page[key]
    if "has_more" in page:
        page["has_more"] = True
    # Every proper prefix has a cursor. Its encoded size grows monotonically.
    low, high = 0, len(rows)
    while low + 1 < high:
        mid = (low + high) // 2
        page[key] = rows[:mid]
        update(page)
        if fits(envelope):
            low = mid
        else:
            high = mid
    if not low:
        return False
    page[key] = rows[:low]
    update(page)
    return True


def durable_slice(
    data: dict[str, Any], key: str, version: str, offset: int, limit: int,
) -> dict[str, Any]:
    records = data[key]
    stop = offset + limit
    page = dict(data, offset=offset, page_version=version, has_more=stop < len(records))
    page[key] = records[offset:stop]
    update_durable_page(page, key)
    return page


def durable_page(
    data: dict[str, Any], key: str, cursor: str | None, limit: int, *,
    scope: object, archive_snapshot: str | None = None,
) -> dict[str, Any]:
    """For indexed archives the service already applied the offset."""
    offset = page_offset(cursor)
    records = data[key]
    digest = hashlib.sha256(json.dumps(
        [key, scope, records if archive_snapshot is None else archive_snapshot],
        default=str, sort_keys=True, separators=(",", ":"),
    ).encode()).hexdigest()
    if cursor and (digest != cursor.split(".")[1] or not records
                   or (archive_snapshot is None and offset >= len(records))):
        raise DataContractError("Saved records or scope changed. Read the first page again.")
    if archive_snapshot is None:
        return durable_slice(data, key, digest, offset, limit)
    page = dict(data, offset=offset, page_version=digest)
    update_durable_page(page, key)
    return page
