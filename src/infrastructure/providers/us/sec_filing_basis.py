"""Bounded extraction of issuer split statements and exact XBRL reporting precision."""

from __future__ import annotations

import re
from calendar import month_name, monthrange
from collections.abc import Callable
from datetime import date
from decimal import Decimal, InvalidOperation
from xml.etree.ElementTree import Element, ParseError

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import fromstring

from domain.valuation.filing_basis import FilingShareBasis, ReportedSplit

_XBRL = "{http://www.xbrl.org/2003/instance}"
_ARCHIVE = re.compile(
    r"https://www\.sec\.gov/Archives/edgar/data/([0-9]{1,10})/([0-9]{18})/"
    r"([A-Za-z0-9_-]+)\.(htm|html)"
)
_RATIO = r"(?:[1-9][0-9]{0,3}|one|two|three|four|five|six|seven|eight|nine|ten)"
_DISCLOSURE = re.compile(
    r"\b(?:On|In) (?P<month>[A-Z][a-z]+)(?: (?P<day>\d{1,2}),)? (?P<year>\d{4}),"
    rf" we (?:executed|completed) an? (?P<new>{_RATIO})-for-(?P<old>{_RATIO})"
    r" stock split of our common stock\. All share, equity award, and per share amounts"
    r" and related shareholders['’] equity balances presented herein have been"
    r" retro(?:active|spective)ly adjusted to reflect the stock split\.",
    re.IGNORECASE,
)
_NUMBERS = dict(zip(
    ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"],
    range(1, 11), strict=True,
))
_MONTHS = {name.lower(): index for index, name in enumerate(month_name) if name}


def archive_instance(filing_url: str, accession: str) -> tuple[str, str] | None:
    match = _ARCHIVE.fullmatch(filing_url)
    if not match or match[2] != accession.replace("-", ""):
        return None
    base, extension = filing_url.rsplit(".", 1)
    return f"{base}_{extension}.xml", match[1]


def _issuer_contexts(root: Element, cik: str) -> dict[str, Element]:
    result: dict[str, Element] = {}
    for context in root.findall(f"{_XBRL}context"):
        if (
            context.find(f".//{_XBRL}segment") is not None
            or context.find(f"{_XBRL}scenario") is not None
        ):
            continue
        issuer = context.findtext(f"{_XBRL}entity/{_XBRL}identifier")
        context_id = context.attrib.get("id")
        if issuer and context_id and issuer.lstrip("0") == cik.lstrip("0"):
            result[context_id] = context
    return result


def _period_contexts(contexts: dict[str, Element], period: tuple[date, ...]) -> set[str]:
    names = ("instant",) if len(period) == 1 else ("startDate", "endDate")
    expected = tuple(day.isoformat() for day in period)
    return {
        key for key, context in contexts.items()
        if tuple(context.findtext(f"{_XBRL}period/{_XBRL}{name}") for name in names) == expected
    }


def _precision(
    root: Element, concept: str, contexts: set[str], measure: tuple[str, ...], reported: Decimal,
) -> tuple[int | None, ...]:
    units = {
        unit.attrib.get("id")
        for unit in root.findall(f"{_XBRL}unit")
        if tuple((node.text or "").removeprefix("xbrli:")
                 for node in unit.iter(f"{_XBRL}measure")) == measure
    } - {None, ""}
    matched: set[int | None] = set()
    for item in root:
        if (
            not item.tag.startswith("{http://fasb.org/us-gaap/")
            or not item.tag.endswith(f"}}{concept}")
            or item.attrib.get("contextRef") not in contexts
            or item.attrib.get("unitRef") not in units
        ):
            continue
        try:
            if Decimal(item.text or "") != reported:
                return ()
            raw = item.attrib["decimals"]
            value = None if raw == "INF" else int(raw)
            if value is not None and not -12 <= value <= 8:
                return ()
            matched.add(value)
        except (InvalidOperation, ValueError, KeyError):
            return ()
    return tuple(matched) if len(matched) == 1 else ()


def _split_disclosure(
    root: Element, contexts: dict[str, Element], html_to_text: Callable[[bytes], str],
) -> ReportedSplit | None:
    splits = set()
    for node in root:
        if (
            not node.tag.startswith("{http://fasb.org/us-gaap/")
            or not node.tag.endswith("}SignificantAccountingPoliciesTextBlock")
            or node.attrib.get("contextRef") not in contexts
        ):
            continue
        text = " ".join(html_to_text((node.text or "").encode()).split())
        matches = list(_DISCLOSURE.finditer(text))
        if len(matches) > 1:
            return None
        if not matches:
            continue
        match = matches[0]
        try:
            year = int(match["year"])
            month = _MONTHS[match["month"].lower()]
            start = date(year, month, int(match["day"] or "1"))
            end = start if match["day"] else date(year, month, monthrange(year, month)[1])
            new, old = tuple(_NUMBERS.get(token.lower()) or int(token)
                             for token in (match["new"], match["old"]))
        except (KeyError, ValueError):
            continue
        if new != old:
            splits.add(ReportedSplit(new, old, start, end))
    return next(iter(splits)) if len(splits) == 1 else None


def parse_instance(
    body: bytes, *, url: str, cik: str, start: date, end: date,
    eps: Decimal, shares: Decimal, html_to_text: Callable[[bytes], str],
) -> FilingShareBasis | None:
    try:
        root = fromstring(body)
    except (ParseError, DefusedXmlException):
        return None
    if root.tag != f"{_XBRL}xbrl":
        return None
    contexts = _issuer_contexts(root, cik)
    eps_values = _precision(
        root, "EarningsPerShareDiluted", _period_contexts(contexts, (start, end)),
        ("iso4217:USD", "shares"), eps,
    )
    share_values = _precision(
        root, "CommonStockSharesOutstanding", _period_contexts(contexts, (end,)),
        ("shares",), shares,
    )
    if not eps_values or not share_values:
        return None
    return FilingShareBasis(
        url, eps_values[0], share_values[0], _split_disclosure(root, contexts, html_to_text),
    )
