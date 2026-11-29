"""Explicit public reference-rate read. The request carries no account or Instrument data."""

import re
from datetime import date, datetime
from decimal import Decimal
from xml.etree.ElementTree import ParseError
from zoneinfo import ZoneInfo

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring

from application.ports.clock import Clock
from application.ports.http_transport import HttpRequest, HttpTransport
from domain.common.errors import DataContractError, ProviderUnavailableError
from domain.portfolio.reference_fx import ReferenceFx

SOURCE = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml"
_CUBE = "{http://www.ecb.int/vocabulary/2002-08-01/eurofxref}Cube"


def parse_ecb_rates(body: bytes, observed_at: datetime) -> ReferenceFx:
    try:
        if len(body) > 512_000:
            raise ValueError
        root = fromstring(body, forbid_dtd=True)
        if root.tag != "{http://www.gesmes.org/xml/2002-08-01}Envelope":
            raise ValueError
        days = root.findall(f"{_CUBE}/{_CUBE}")
        dated = {date.fromisoformat(row.attrib["time"]): row for row in days}
        latest = max(dated)
        age = (observed_at.astimezone(ZoneInfo("Europe/Berlin")).date() - latest).days
        if len(dated) != len(days) or not 0 <= age <= 7:
            raise ValueError
        rates = {}
        for row in dated[latest].findall(_CUBE):
            currency = row.attrib["currency"]
            if currency in {"USD", "CNY", "HKD"}:
                value = row.attrib["rate"]
                if currency in rates or not re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,8})?", value):
                    raise ValueError
                rates[currency] = Decimal(value)
                if rates[currency] <= 0:
                    raise ValueError
        return ReferenceFx(latest, observed_at, rates["USD"], rates["CNY"], rates.get("HKD"))
    except (ValueError, KeyError, ParseError, DefusedXmlException):
        raise DataContractError("ECB reference rates are unavailable or stale") from None


class EcbReferenceReader:
    def __init__(self, transport: HttpTransport, clock: Clock, timeout: float) -> None:
        self._transport = transport
        self._clock = clock
        self._timeout = timeout

    async def read(self) -> ReferenceFx:
        response = await self._transport.send(
            HttpRequest("GET", SOURCE, {}, {}, None, self._timeout)
        )
        if response.status_code != 200:
            raise ProviderUnavailableError("ECB reference rates unavailable")
        return parse_ecb_rates(response.body, self._clock.now())
