"""Read dated English FORMEX notices from the EU Publications Office's CELLAR."""

from __future__ import annotations

import asyncio
import calendar
import hashlib
import json
import re
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from io import BytesIO
from xml.etree.ElementTree import Element, ParseError
from zipfile import BadZipFile, ZipFile
from zlib import error as ZlibError

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring

from application.ports.clock import Clock
from application.ports.http_transport import HttpRequest, HttpTransport
from domain.common.errors import (
    DataContractError,
    ProviderTimeoutError,
    ProviderUnavailableError,
    TradingPartnerError,
)
from domain.portfolio.published_fx import (
    MAX_FIX_AGE_DAYS,
    REFERENCE_CURRENCIES,
    PublishedFx,
    PublishedFxCoverage,
    publication_day,
)

_CATALOG = "https://publications.europa.eu/webapi/rdf/sparql"
_RESOURCE = "http://publications.europa.eu/resource/cellar/"
_UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_MONTHS = {
    name: i
    for i, name in enumerate(
        (
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ),
        1,
    )
}
_LIMIT = 1500


@dataclass(frozen=True, slots=True)
class Notice:
    item_url: str
    published_on: date
    rate_date: date
    corrected: bool = False


def _catalog_query(start: date, end: date) -> str:
    return f"""PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT DISTINCT ?work ?day ?title ?item ?correction WHERE {{
  ?work cdm:work_has_resource-type
          <http://publications.europa.eu/resource/authority/resource-type/EXCH_RATE> ;
        cdm:work_date_document ?day .
  FILTER (?day >= "{start.isoformat()}"^^xsd:date && ?day <= "{end.isoformat()}"^^xsd:date)
  ?exp cdm:expression_belongs_to_work ?work ;
       cdm:expression_uses_language
          <http://publications.europa.eu/resource/authority/language/ENG> ;
       cdm:expression_title ?title .
  ?man cdm:manifestation_manifests_expression ?exp ; cdm:manifestation_type ?format .
  FILTER (STR(?format) = "fmx4")
  ?item cdm:item_belongs_to_manifestation ?man .
  OPTIONAL {{ {{ ?correction cdm:resource_legal_corrects_resource_legal ?work }}
             UNION {{ ?work cdm:resource_legal_corrected_by_resource_legal ?correction }}
             UNION {{ ?exp cdm:expression_corrected_by_expression ?correction }} }}
}} ORDER BY ?day ?item LIMIT {_LIMIT + 1}"""


def parse_catalog(body: bytes, start: date, end: date) -> tuple[Notice, ...]:
    try:
        if len(body) > 2_000_000:
            raise ValueError
        data = json.loads(body)
        rows = data["results"]["bindings"]
        if (
            set(data["head"]["vars"]) != {"work", "day", "title", "item", "correction"}
            or not isinstance(rows, list)
            or len(rows) > _LIMIT
        ):
            raise ValueError
        notices: set[Notice] = set()
        for row in rows:
            work, item = row["work"]["value"], row["item"]["value"]
            if (
                row["work"]["type"] != "uri"
                or row["item"]["type"] != "uri"
                or not re.fullmatch(re.escape(_RESOURCE) + _UUID, work)
                or not re.fullmatch(re.escape(work) + r"\.\d{4}\.\d{2}/DOC_1", item)
            ):
                raise ValueError
            day = date.fromisoformat(row["day"]["value"])
            title = " ".join(row["title"]["value"].split())
            match = re.fullmatch(
                r"Euro exchange rates\s*[–—-]\s*(\d{1,2}) ([A-Za-z]+) (\d{4})", title
            )
            if not match:
                raise ValueError
            fixing = date(int(match[3]), _MONTHS[match[2]], int(match[1]))
            if not start <= day <= end or fixing > day:
                raise ValueError
            notices.add(
                Notice(item.replace("http:", "https:", 1), day, fixing, "correction" in row)
            )
        return tuple(sorted(notices, key=lambda n: (n.rate_date, n.published_on, n.item_url)))
    except (ValueError, TypeError, AttributeError, KeyError, UnicodeError):
        raise DataContractError("Official Journal exchange-rate catalogue is incomplete") from None


def _one(element: Element, path: str) -> Element:
    found = element.findall(path)
    if len(found) != 1:
        raise ValueError
    return found[0]


def _xml_date(element: Element, path: str) -> date:
    value = _one(element, path).attrib["ISO"]
    if not re.fullmatch(r"\d{8}", value):
        raise ValueError
    return date.fromisoformat(value)


def parse_notice(body: bytes, notice: Notice, observed_at: datetime) -> PublishedFx:
    try:
        if len(body) > 256_000:
            raise ValueError
        with ZipFile(BytesIO(body)) as archive:
            entries = archive.infolist()
            names = {e.filename for e in entries}
            if (
                len(entries) != len(names)
                or len(entries) > 8
                or sum(e.file_size for e in entries) > 500_000
                or any(e.flag_bits & 1 or "/" in e.filename or "\\" in e.filename for e in entries)
            ):
                raise ValueError
            (main,) = (n for n in names if re.fullmatch(r"C_\d{9}EN\.000101\.fmx\.xml", n))
            stem = main.split(".")[0]
            issue_file = stem + ".doc.fmx.xml"
            issue = fromstring(archive.read(issue_file), forbid_dtd=True)
            page = fromstring(archive.read(main), forbid_dtd=True)
        pub = _one(issue, "./PUBLICATION.REF")
        number = _one(pub, "NO.DOC/NO.CURRENT").text
        year = _one(pub, "NO.DOC/YEAR").text
        if not number or not year or not number.isdecimal() or not year.isdecimal():
            raise ValueError
        document = f"C/{year}/{int(number)}"
        if (
            issue.tag != "DOC"
            or page.tag != "GENERAL"
            or stem != f"C_{year}{int(number):05d}EN"
            or _one(pub, "COLL").text != "C"
            or _one(pub, "LG.OJ").text != "EN"
            or _one(issue, ".//DOC.MAIN.PUB/LEGAL.VALUE").text != "EXCH_RATE"
            or _one(issue, ".//DOC.MAIN.PUB/REF.PHYS").get("FILE") != main
            or _one(page, "./BIB.INSTANCE/DOCUMENT.REF").get("FILE") != issue_file
            or _one(page, "./BIB.INSTANCE/LG.DOC").text != "EN"
            or _one(page, "./TITLE/TI/NO.DOC.C").text != document
            or "reference exchange rate published by the ECB"
            not in "".join(_one(page, "./TITLE/TI/P/NOTE").itertext())
            or _xml_date(pub, "DATE") != notice.published_on
            or _xml_date(page, "./TITLE/TI/P/DATE") != notice.rate_date
            or _xml_date(page, "./BIB.INSTANCE/DATE") != notice.rate_date
            or notice.published_on > publication_day(observed_at)
        ):
            raise ValueError
        tables = page.findall("./CONTENTS/TBL")
        if (
            len(tables) != 1
            or " ".join(_one(tables[0], "./GR.SEQ/P").itertext()).strip() != "1 euro ="
        ):
            raise ValueError
        rates: dict[str, Decimal] = {}
        for table in tables:
            if table.get("COLS") != "3":
                raise ValueError
            for row in table.findall("./CORPUS/ROW"):
                cells = {c.get("COL"): c for c in row.findall("CELL")}
                if set(cells) != {"1", "2", "3"} or len(row.findall("CELL")) != 3:
                    raise ValueError
                code = (cells["1"].text or "").strip()
                if code not in REFERENCE_CURRENCIES or code == "EUR":
                    continue
                raw = _one(cells["3"], "FT[@TYPE='DECIMAL']").text or ""
                if code in rates or not re.fullmatch(r"[0-9]{1,6}(?:,[0-9]{1,8})?", raw):
                    raise ValueError
                rates[code] = Decimal(raw.replace(",", "."))
                if rates[code] <= 0:
                    raise ValueError
        if not rates:
            raise ValueError
        return PublishedFx(
            document,
            notice.item_url,
            hashlib.sha256(body).hexdigest(),
            notice.rate_date,
            notice.published_on,
            observed_at,
            tuple(sorted(rates.items())),
        )
    except (
        KeyError,
        AttributeError,
        ValueError,
        TypeError,
        BadZipFile,
        ZlibError,
        ParseError,
        DefusedXmlException,
        OSError,
        RuntimeError,
    ):
        raise DataContractError(
            "Official Journal exchange-rate issue could not be verified"
        ) from None


class JournalFxReader:
    def __init__(self, transport: HttpTransport, clock: Clock, timeout: float) -> None:
        self._transport = transport
        self._clock = clock
        self._timeout = timeout
        self._cache: OrderedDict[Notice, PublishedFx] = OrderedDict()
        self._gate = asyncio.Semaphore(3)

    async def _read(self, url: str, params: dict[str, str], accept: str) -> bytes:
        request = HttpRequest("GET", url, params, {"Accept": accept}, None, self._timeout)
        for attempt in range(2):
            try:
                async with self._gate:
                    response = await self._transport.send(request)
                if response.status_code == 200:
                    return response.body
                if response.status_code not in {502, 503, 504}:
                    break
            except (ProviderTimeoutError, ProviderUnavailableError):
                if attempt:
                    raise
            if not attempt:
                await asyncio.sleep(0.25)
        raise DataContractError("Public exchange-rate source unavailable")

    async def _issue(self, notice: Notice) -> PublishedFx | None:
        if notice in self._cache:
            self._cache.move_to_end(notice)
            return self._cache[notice]
        try:
            body = await self._read(notice.item_url, {}, "application/zip")
            value = parse_notice(body, notice, self._clock.now())
        except TradingPartnerError:
            return None
        self._cache[notice] = value
        if len(self._cache) > 512:
            self._cache.popitem(last=False)
        return value

    async def read(self, days: tuple[date, ...]) -> PublishedFxCoverage:
        if not days:
            return PublishedFxCoverage({}, {})
        start = (min(days) - timedelta(days=MAX_FIX_AGE_DAYS)).replace(day=1)
        upper = max(days)
        end = upper.replace(day=calendar.monthrange(upper.year, upper.month)[1])
        try:
            raw = await self._read(
                _CATALOG,
                {"query": _catalog_query(start, end), "format": "application/sparql-results+json"},
                "application/sparql-results+json",
            )
            catalog = parse_catalog(raw, start, end)
        except TradingPartnerError:
            return PublishedFxCoverage({}, dict.fromkeys(days, "CATALOG_UNAVAILABLE"))
        chosen: dict[date, Notice] = {}
        gaps: dict[date, str] = {}
        for day in dict.fromkeys(days):
            visible = [
                n
                for n in catalog
                if n.published_on < day and 0 <= (day - n.rate_date).days <= MAX_FIX_AGE_DAYS
            ]
            if not visible:
                gaps[day] = "NO_RECENT_PRIOR_ISSUE"
                continue
            latest = visible[-1]
            matching = [
                n
                for n in visible
                if (n.rate_date, n.published_on) == (latest.rate_date, latest.published_on)
            ]
            if any(n.corrected for n in matching):
                gaps[day] = "CORRECTION_UNVERIFIED"
            elif len(matching) != 1:
                gaps[day] = "AMBIGUOUS_ISSUE"
            else:
                chosen[day] = latest
        notices = tuple(dict.fromkeys(chosen.values()))
        tasks = {n: asyncio.create_task(self._issue(n)) for n in notices}
        if not tasks:
            return PublishedFxCoverage({}, gaps)
        try:
            done, _ = await asyncio.wait(
                tasks.values(), timeout=min(60, max(20, self._timeout * 5))
            )
            rates: dict[date, PublishedFx] = {}
            for day, n in chosen.items():
                task = tasks[n]
                if task not in done:
                    gaps[day] = "ISSUE_READ_TIMEOUT"
                elif (value := task.result()) is None:
                    gaps[day] = "ISSUE_UNVERIFIED"
                else:
                    rates[day] = value
            return PublishedFxCoverage(rates, gaps)
        finally:
            for task in tasks.values():
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks.values(), return_exceptions=True)
