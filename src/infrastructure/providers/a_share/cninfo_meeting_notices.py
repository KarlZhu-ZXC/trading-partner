"""Review exact-issuer CNINFO meeting PDFs inside an explicit notice window."""

import re
from collections.abc import Awaitable, Callable
from datetime import date
from typing import Literal
from unicodedata import normalize

from application.dto.catalyst_agenda_sync import (
    MeetingNoticeDTO,
    MeetingRevisionDTO,
    MeetingRevisionReviewDTO,
)
from domain.common.errors import DataContractError, TradingPartnerError

_EDITION = re.compile(r"[0-9]{4}年(?:第[一二三四五六七八九十百0-9]+次临时|年度|度)股东(?:大)?会")
_NUMBER = re.compile(r"公告编号[:：]([0-9]{4}-[0-9]{2,5})(?![0-9])")
_SECURITY_CODE = re.compile(r"证券代码:([0-9]{6})(?![0-9])")
_DAY = r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日"
_ORIGINAL_DATE = re.compile(
    r"(?:股东(?:大)?会召开日期|现场会议(?:召开)?时间|召开的日期时间):?" + _DAY
)
_PRIOR_DATE = re.compile(
    r"(?:原股东(?:大)?会召开日期|取消的股东(?:大)?会的召开日期|原定于|原定的):?" + _DAY
)
_MOVED_DATE = re.compile(r"(?:延期后的召开时间|延期至):?" + _DAY)
_MAX_REVISION_PDFS = 12

type ReadNotice = Callable[[str], Awaitable[str]]


def _compact(text: str) -> str:
    return re.sub(r"\s+", "", normalize("NFKC", text))


def _edition(title: str) -> str | None:
    values = {value.replace("股东大会", "股东会") for value in _EDITION.findall(_compact(title))}
    return next(iter(values)) if len(values) == 1 else None


def _original(title: str, edition: str) -> bool:
    title = _compact(title).replace("股东大会", "股东会")
    return f"关于召开{edition}的通知" in title and not any(
        word in title for word in ("补充", "取消", "延期", "更正", "修订", "提示")
    )


def _change(title: str, edition: str) -> Literal["postponed", "cancelled"] | None:
    title = _compact(title).replace("股东大会", "股东会")
    if any(f"关于{prefix}{edition}的{suffix}" in title
           for prefix in ("取消", "取消召开") for suffix in ("公告", "通知")):
        return "cancelled"
    if any(value in title for value in (
        f"关于{edition}的延期公告", f"关于延期召开{edition}的通知",
    )):
        return "postponed"
    return None


def _day(text: str, pattern: re.Pattern[str]) -> date | None:
    try:
        values = {date(int(y), int(m), int(d)) for y, m, d in pattern.findall(text)}
    except ValueError:
        return None
    return next(iter(values)) if len(values) == 1 else None


async def _read(
    notice: MeetingNoticeDTO, read: ReadNotice, code: str, edition: str,
) -> tuple[str, str]:
    text = _compact(await read(notice.source_url))
    header = text[:180]
    numbers = _NUMBER.search(header)
    security = _SECURITY_CODE.search(header)
    if (
        security is None or security[1] != code or numbers is None
        or _edition(text[:350]) != edition
    ):
        raise DataContractError("CNINFO PDF does not establish the meeting and issuer identity")
    return numbers[1], text


def _precedes(left: MeetingNoticeDTO, right: MeetingNoticeDTO) -> bool:
    if left.disclosure_date != right.disclosure_date:
        return left.disclosure_date < right.disclosure_date
    return bool(left.published_at and right.published_at and left.published_at < right.published_at)


async def review_meeting_revisions(
    notices: tuple[MeetingNoticeDTO, ...],
    *,
    original_id: str,
    code: str,
    truncated: bool,
    read: ReadNotice,
) -> MeetingRevisionReviewDTO:
    original = next((row for row in notices if row.announcement_id == original_id), None)
    edition = _edition(original.title) if original else None
    if original is None or edition is None or not _original(original.title, edition):
        raise DataContractError("Select an original CNINFO meeting notice inside this window")
    original_number, text = await _read(original, read, code, edition)
    initial = _day(text, _ORIGINAL_DATE)
    if initial is None:
        raise DataContractError("The original PDF has no unique meeting date")
    edition_rows = tuple(row for row in notices if _edition(row.title) == edition)
    candidates = [
        (row, change) for row in edition_rows
        if row.disclosure_date >= original.disclosure_date
        and (change := _change(row.title, edition)) is not None
    ]
    previous, active = original, initial
    revisions: list[MeetingRevisionDTO] = []
    unverified: list[str] = []
    for index, (row, change) in enumerate(candidates):
        if index >= _MAX_REVISION_PDFS or not _precedes(previous, row):
            unverified.append(row.announcement_id)
            continue
        try:
            number, text = await _read(row, read, code, edition)
        except TradingPartnerError:
            unverified.append(row.announcement_id)
            continue
        prior = _day(text, _PRIOR_DATE)
        moved = _day(text, _MOVED_DATE) if change == "postponed" else None
        if (
            _change(text[:350], edition) != change or prior != active
            or number in {original_number, *(item.notice_number for item in revisions)}
            or (change == "postponed" and (moved is None or moved <= active))
        ):
            unverified.append(row.announcement_id)
            continue
        references = set(_NUMBER.findall(text)) - {number}
        explicit = original_number in references or any(
            item.notice_number in references for item in revisions
        )
        if not explicit and (
            truncated or unverified or any(
                other.announcement_id != original_id and _original(other.title, edition)
                and other.disclosure_date <= row.disclosure_date
                for other in edition_rows
            )
        ):
            unverified.append(row.announcement_id)
            continue
        revisions.append(MeetingRevisionDTO(
            announcement_id=row.announcement_id,
            predecessor_id=previous.announcement_id,
            notice_number=number,
            change=change,
            previous_meeting_date=active,
            meeting_date=moved,
            matched_by="issuer_notice_number" if explicit else "prior_schedule",
        ))
        if moved is None:
            break
        previous, active = row, moved
    return MeetingRevisionReviewDTO(
        original_id=original_id,
        original_notice_number=original_number,
        original_meeting_date=initial,
        revisions=tuple(revisions),
        unverified_ids=tuple(unverified),
    )
