import json
from dataclasses import replace
from datetime import UTC, date, datetime
from decimal import Decimal
from io import BytesIO
from types import SimpleNamespace
from zipfile import ZIP_DEFLATED, ZipFile

import pytest

from application.ports.http_transport import HttpResponse
from domain.common.errors import DataContractError
from domain.portfolio.published_fx import publication_day
from infrastructure.providers.cross_asset.journal_fx import (
    JournalFxReader,
    Notice,
    parse_catalog,
    parse_notice,
)

NOW = datetime(2026, 11, 1, tzinfo=UTC)
CAP = "https://publications.europa.eu/resource/cellar/"
ONE = Notice(
    CAP + "00000000-1111-1111-1111-111111111111.0006.02/DOC_1", date(2026, 10, 1), date(2026, 9, 30)
)
TWO = Notice(
    CAP + "00000000-2222-2222-2222-222222222222.0006.02/DOC_1", date(2026, 10, 5), date(2026, 10, 2)
)


def package(n, *, dollar="2,00", unit="1 euro =", link=None):
    stem = "C_202690001EN"
    main = f"{stem}.000101.fmx.xml"
    issue = f"{stem}.doc.fmx.xml"
    pub = n.published_on.strftime("%Y%m%d")
    fixing = n.rate_date.strftime("%Y%m%d")
    doc = f"""<DOC><PUBLICATION.REF><COLL>C</COLL><NO.DOC>
        <YEAR>2026</YEAR><NO.CURRENT>90001</NO.CURRENT></NO.DOC>
        <DATE ISO="{pub}"/><LG.OJ>EN</LG.OJ></PUBLICATION.REF><FMX><DOC.MAIN.PUB>
        <LEGAL.VALUE>EXCH_RATE</LEGAL.VALUE><REF.PHYS FILE="{link or main}"/>
        </DOC.MAIN.PUB></FMX></DOC>"""
    rows = "".join(
        f'<ROW><CELL COL="1">{c}</CELL><CELL COL="2">test</CELL>'
        f'<CELL COL="3"><FT TYPE="DECIMAL">{v}</FT></CELL></ROW>'
        for c, v in (("USD", dollar), ("HKD", "12,00"), ("CNY", "8,000"))
    )
    text = f"""<GENERAL><BIB.INSTANCE><DOCUMENT.REF FILE="{issue}"/>
        <LG.DOC>EN</LG.DOC><DATE ISO="{fixing}"/></BIB.INSTANCE><TITLE><TI>
        <P>Euro exchange rates<NOTE><P>Source: reference exchange rate published by the ECB.
        </P></NOTE></P><P><DATE ISO="{fixing}"/></P><NO.DOC.C>C/2026/90001</NO.DOC.C>
        </TI></TITLE><CONTENTS><TBL COLS="3"><GR.SEQ><P>{unit}</P></GR.SEQ>
        <CORPUS>{rows}</CORPUS></TBL></CONTENTS></GENERAL>"""
    result = BytesIO()
    with ZipFile(result, "w", ZIP_DEFLATED) as archive:
        archive.writestr(main, text)
        archive.writestr(issue, doc)
    return result.getvalue()


def catalog(*items):
    rows = []
    for n in items:
        url = n.item_url.replace("https:", "http:", 1)
        row = {
            "work": {"type": "uri", "value": url.split(".0006.")[0]},
            "item": {"type": "uri", "value": url},
            "day": {"type": "literal", "value": n.published_on.isoformat()},
            "title": {
                "type": "literal",
                "value": f"Euro exchange rates – {n.rate_date.day} {n.rate_date.strftime('%B %Y')}",
            },
        }
        if n.corrected:
            row["correction"] = {
                "type": "uri",
                "value": "http://publications.europa.eu/resource/cellar/example",
            }
        rows.append(row)
    return json.dumps(
        {
            "head": {"vars": ["work", "day", "title", "item", "correction"]},
            "results": {"bindings": rows},
        }
    ).encode()


def test_public_issue_binds_currency_series_date_and_publication_to_source_files():
    n = parse_notice(package(ONE), ONE, NOW)
    assert (n.document, n.rate_date, n.published_on, n.observed_at) == (
        "C/2026/90001",
        ONE.rate_date,
        ONE.published_on,
        NOW,
    )
    assert n.convert(Decimal("0.0000001"), "USD", "CNY") == Decimal("0.0000004")
    assert n.convert(Decimal("-6"), "HKD", "EUR") == Decimal("-0.5")
    assert n.convert(Decimal(1), "CNH", "CNY") is None
    for body in (
        b"not an archive",
        package(ONE, dollar="0"),
        package(ONE, unit="1 dollar ="),
        package(ONE, link="different.xml"),
        package(TWO),
    ):
        with pytest.raises(DataContractError):
            parse_notice(body, ONE, NOW)
    foreign = replace(ONE, item_url="https://example.org/file.zip")
    with pytest.raises(DataContractError):
        parse_catalog(catalog(foreign), date(2026, 9, 1), date(2026, 10, 31))


@pytest.mark.asyncio
async def test_prior_published_day_weekends_conflicts_staleness_and_bounded_public_requests():
    notices = [ONE, TWO]
    requests = []

    class Transport:
        async def send(self, r):
            requests.append(r)
            if r.params:
                return HttpResponse(200, {}, catalog(*notices))
            return HttpResponse(200, {}, package(ONE if r.url == ONE.item_url else TWO))

    reader = JournalFxReader(Transport(), SimpleNamespace(now=lambda: NOW), 3)
    monday = date(2026, 10, 5)
    days = (ONE.published_on, date(2026, 10, 3), monday, date(2026, 10, 6), date(2026, 10, 20))
    coverage = await reader.read(days)
    assert coverage.gaps == {days[0]: "NO_RECENT_PRIOR_ISSUE", days[-1]: "NO_RECENT_PRIOR_ISSUE"}
    values = coverage.rates
    assert values.keys() == set(days[1:4])
    assert values[monday].source_url == ONE.item_url and values[days[3]].source_url == TWO.item_url
    assert len(requests) == 3 and all(r.method == "GET" and r.body is None for r in requests)
    assert any(
        '"2026-09-01"' in r.params.get("query", "") and '"2026-10-31"' in r.params["query"]
        for r in requests
    )
    await reader.read(days)
    assert len(requests) == 4
    notices[1] = replace(TWO, corrected=True)
    assert (await reader.read(days)).gaps[days[3]] == "CORRECTION_UNVERIFIED"
    notices[1] = replace(TWO, item_url=ONE.item_url.replace("1111-1111", "2222-1111"))
    notices.append(TWO)
    assert (await reader.read(days)).gaps[days[3]] == "AMBIGUOUS_ISSUE"
    assert publication_day(datetime(2026, 10, 5, 22, tzinfo=UTC)) == days[3]
