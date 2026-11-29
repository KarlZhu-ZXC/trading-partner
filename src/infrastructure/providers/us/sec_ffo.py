"""Read the reported diluted FFO per common share from an annual reconciliation."""

import re
from calendar import month_name
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext
from html.parser import HTMLParser
from typing import Literal

_NUMBER = re.compile(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?")
_YEAR = re.compile(r"[12][0-9]{3}")
_PERCENT = re.compile(r"(?:[0-9]+(?:\.[0-9]+)?|\([0-9]+(?:\.[0-9]+)?\))")
_ACTUAL_SHARES = "(in thousands, except share data and per share data)"
_THOUSANDS = "(amounts in thousands, except per share data)"
_WELLTOWER_UNITS = "amounts are in thousands except for per share data."
_EPR_UNITS = re.compile(r"\(unaudited, in thousands, except per share information\):\s*[0-9]{0,3}$")
_SHARE_AND_UNIT_CAPTION = "(in thousands, except per share and unit data)(unaudited)"
_LTC_FFO_UNITS = "(unaudited, amounts in thousands, except per share amounts):"
_PARK_FFO_AMOUNT = "nareit ffo attributable to stockholders"
_PARK_FFO_PER_SHARE = "nareit ffo per share – diluted(4)"
_PARK_FFO_CAPTION = "nareit ffo and adjusted ffo(unaudited, in millions, except per share data)"
type FfoExhibitIssuer = Literal["ltc", "reg", "park"]
_TERACO_PUT_ADD_BACK = re.compile(
    r"When calculating diluted FFO, Teraco related minority interest is added back to the FFO "
    r"numerator as the denominator assumes all shares have been put back to the Company\. "
    r"The Teraco noncontrolling share of FFO was (\$[\d,]+, \$[\d,]+, and \$[\d,]+) "
    r"for the years ended (\w+ \d{1,2}), (\d{4}), (\d{4}) and (\d{4}), respectively\."
)


class _Tables(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.tables: list[list[list[str]]] = []
        self.captions: list[str] = []
        self._leading = ""
        self._depth = 0
        self._row: list[str] = []
        self._cell: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "table":
            self._depth += 1
            if self._depth == 1:
                self.tables.append([])
                self.captions.append(" ".join(self._leading.lower().split()))
                self._leading = ""
        if self._depth == 1:
            if tag == "tr":
                self._row = []
            elif tag in {"td", "th"}:
                self._cell = []

    def handle_data(self, data: str) -> None:
        if self._depth == 0:
            self._leading = (self._leading + data)[-512:]
        elif self._depth == 1 and self._cell is not None:
            self._cell.append(data)

    def handle_endtag(self, tag: str) -> None:
        if self._depth == 1:
            if tag in {"td", "th"} and self._cell is not None:
                value = " ".join("".join(self._cell).replace("\u200b", "").split())
                if value:
                    self._row.append(value)
                self._cell = None
            elif tag == "tr" and self._row:
                self.tables[-1].append(self._row)
                self._row = []
        if tag == "table" and self._depth:
            self._depth -= 1


def _label(row: list[str]) -> str:
    return row[0].lower().rstrip(":")


def _consistent_values(table: list[list[str]], label: str) -> list[str]:
    values = {tuple(cell for cell in row[1:] if cell != "$")
              for row in table if _label(row) == label}
    return list(values.pop()) if len(values) == 1 else []


def _values(
    table: list[list[str]],
    label: str,
    *,
    diluted: bool = False,
) -> list[str]:
    matches = [i for i, row in enumerate(table) if _label(row) == label]
    if len(matches) != 1:
        return []
    index = matches[0]
    if diluted:
        children = table[index + 1 : index + 3]
        if [child[0].lower() for child in children] != ["basic", "diluted"]:
            return []
        index += 2
    return [cell for cell in table[index][1:] if cell != "$"]


def _comparison_values(values: list[str]) -> list[str]:
    if (
        len(values) != 8
        or values[3] != "%"
        or values[7] != "%"
        or not all(_PERCENT.fullmatch(values[index]) for index in (2, 6))
    ):
        return []
    return values[:2] + values[4:6]


type Ffo = tuple[
    Decimal, Decimal, Decimal, int | None, int | None, str | None, tuple[Decimal, ...],
]


def _reported(
    table: list[list[str]],
    period_end: date,
    caption: str,
) -> Ffo | None:
    if len(table) < 3:
        return None
    end = f"{month_name[period_end.month]} {period_end.day}".lower()
    header = [value.lower().rstrip(",") for value in table[0]]
    years = table[1]
    ffo_scale = shares_scale = None
    if header == [f"years ended {end}"]:
        ffo = _values(table, "diluted ffo")
        shares = _values(
            table,
            "weighted average number of common shares used for ffo and normalized ffo",
            diluted=True,
        )
        per_share = _values(table, "ffo per common share", diluted=True)
    elif header == [f"year ended {end}"] and years[0].lower() == _ACTUAL_SHARES:
        years = years[1:]
        ffo = _values(table, "ffo attributable to common stockholders")
        shares = _values(
            table,
            "weighted average number of shares of common shares outstanding",
            diluted=True,
        )
        per_share = _values(table, "ffo per common share", diluted=True)
        ffo_scale, shares_scale = 1000, 1
    elif (
        header == [f"year ended {end}"]
        and len(table) > 3
        and [value.lower() for value in table[2]] == ["(in thousands, except per share data)"]
        and _label(table[3]) == (
            "reconciliation of net income attributable to common shareholders to nareit ffo"
        )
    ):
        label = "funds from operations available for common shareholders"
        ffo = _values(table, label)
        shares = _values(table, "weighted average number of common shares, diluted (1)(2)")
        per_share = _values(table, f"{label}, per diluted share")
        ffo_scale = shares_scale = 1000
    elif (
        header == [f"year ended {end}"]
        and "reconciliation of our ffo" in caption
        and caption.endswith("(in thousands, except per share and share data):")
    ):
        shares = _values(table, "weighted average number of common shares and units, diluted (1)")
        return _verified(
            years, _values(table, "ffo attributable to common stock and units"),
            shares, _values(table, "ffo per diluted share/unit"),
            period_end, 1000, 1, "reported_common_shares_and_operating_units",
        )
    elif (
        header == [f"for the year ended {end}"]
        and caption.endswith("(dollars in thousands, except per share amounts).")
        and "to ffo attributable to common stockholders" in caption
    ):
        common_labels = {"ffo", "ffo attributable to common stockholders"}
        common_rows = [row for row in table if _label(row) in common_labels]
        ffo = _values(common_rows, _label(common_rows[0])) if len(common_rows) == 1 else []
        shares = _values(table, "weighted average common shares outstanding - diluted")
        per_share = _values(table, "ffo per common share - diluted")
        ffo_scale, shares_scale = 1000, 1
    elif (
        header == ["(amounts in thousands, except per share amounts)", f"for the year ended {end}"]
        and _label(table[2]) == (
            "reconciliation of net income attributable to common shareholders "
            "to ffo attributable to common shareholders plus assumed conversions"
        )
    ):
        label = "ffo attributable to common shareholders plus assumed conversions"
        positions = [i for i, row in enumerate(table) if _label(row) == label]
        if len(positions) != 1:
            return None
        ffo = _values(table, label)
        per_share = _values(table[positions[0] + 1 : positions[0] + 2], "per diluted share")
        shares = _values(table, "denominator for ffo per diluted share")
        if not _bridge_matches(
            shares, _values(table, "weighted average common shares outstanding"),
            _values(table, "share-based payment awards"), _values(table, "convertible securities"),
            columns=len(years),
        ):
            return None
        ffo_scale = shares_scale = 1000
    elif (
        header == [f"year ended {end}"] * 2
        and len(years) == 6
        and years[2].lower() == years[5].lower() == "percentage change"
        and [value.lower() for value in table[2]] == [_THOUSANDS]
    ):
        years = years[:2] + years[3:5]
        ffo = _comparison_values(_values(table, "ffo allocable to common shares"))
        shares = _values(table, "diluted weighted average common shares")
        per_share = _comparison_values(_values(table, "ffo per share"))
        if years[1] != years[2] or not all(
            len(values) == 4 and values[1] == values[2] for values in (ffo, shares, per_share)
        ):
            return None
        years, ffo, shares, per_share = (
            values[:2] + values[3:] for values in (years, ffo, shares, per_share)
        )
        ffo_scale = shares_scale = 1000
    else:
        return None
    return _verified(years, ffo, shares, per_share, period_end, ffo_scale, shares_scale)


def _numbers(values: list[str], columns: int) -> bool:
    return len(values) == columns and all(
        len(value) <= 24 and _NUMBER.fullmatch(value) for value in values
    )


def _number(value: str) -> Decimal:
    return Decimal(value.replace(",", ""))


def _verified(
    years: list[str],
    ffo: list[str],
    shares: list[str],
    per_share: list[str],
    period_end: date,
    ffo_scale: int | None,
    shares_scale: int | None,
    dilution_basis: str | None = None,
    bridge: tuple[list[str], ...] = (),
) -> Ffo | None:
    if (
        years.count(str(period_end.year)) != 1
        or any(not _YEAR.fullmatch(year) for year in years)
        or len(set(years)) != len(years)
    ):
        return None
    column = years.index(str(period_end.year))
    if not all(_numbers(values, len(years)) for values in (ffo, shares, per_share, *bridge)):
        return None
    ffo_value, share_count, reported = (
        _number(values[column]) for values in (ffo, shares, per_share)
    )
    reported_exponent = reported.as_tuple().exponent
    if not isinstance(reported_exponent, int) or min(ffo_value, share_count, reported) <= 0:
        return None
    with localcontext() as ctx:
        ctx.prec = 80
        ratio = (ffo_value * (ffo_scale or 1)) / (share_count * (shares_scale or 1))
        if (
            ratio.quantize(Decimal(1).scaleb(reported_exponent), rounding=ROUND_HALF_UP)
            != reported
        ):
            return None
    inputs = tuple(_number(row[column]) for row in bridge)
    return reported, ffo_value, share_count, ffo_scale, shares_scale, dilution_basis, inputs


def _sectioned_ffo(table: list[list[str]], caption: str, period_end: date) -> Ffo | None:
    """Annual reconciliation with separate aggregate and per-share sections."""
    annual = f"year ended {month_name[period_end.month]} {period_end.day}"
    if (
        len(table) < 3
        or [value.lower().rstrip(",") for value in table[0]] != [annual.lower()]
        or _label(table[1]) != "ffo reconciliation"
        or not caption.endswith(_WELLTOWER_UNITS)
    ):
        return None
    heading = [i for i, row in enumerate(table) if _label(row) == "per diluted share data"]
    if len(heading) != 1:
        return None
    before, after = table[: heading[0]], table[heading[0] + 1 :]
    label = "funds from operations attributable to common stockholders"
    return _verified(
        table[1][1:],
        _values(before, label),
        _values(before, "average diluted shares outstanding"),
        _values(after, label),
        period_end,
        1000,
        1000,
    )


def _bridge_matches(total: list[str], *parts: list[str], columns: int) -> bool:
    if not all(_numbers(row, columns) for row in (total, *parts)):
        return False
    with localcontext() as ctx:
        ctx.prec = 80
        return all(
            _number(result) == sum(_number(part) for part in values)
            for result, *values in zip(total, *parts, strict=True)
        )


def _common_allocated_ffo(table: list[list[str]], period_end: date) -> Ffo | None:
    """Reconcile the operating partnership total and the reported common-share portion."""
    if len(table) < 3 or table[1] != ["(in thousands)"]:
        return None
    headings = [
        i for i, row in enumerate(table)
        if _label(row) == "diluted net income per share to diluted ffo per share reconciliation"
    ]
    if len(headings) != 1:
        return None
    years, aggregate, per_share = table[0], table[2:headings[0]], table[headings[0] + 1:]
    common_ffo = _values(aggregate, "dilutive ffo allocable to common stockholders")
    partnership_ffo = _consistent_values(aggregate, "ffo of the operating partnership")
    common_shares = _values(per_share, "basic and diluted weighted average shares outstanding")
    combined_shares = _values(
        per_share, "basic and diluted weighted average shares and units outstanding",
    )
    reported = _values(per_share, "diluted ffo per share")
    if not (
        _bridge_matches(
            partnership_ffo, common_ffo, _values(aggregate, "ffo allocable to limited partners"),
            columns=len(years),
        )
        and _bridge_matches(
            combined_shares, common_shares,
            _values(per_share, "weighted average limited partnership units outstanding"),
            columns=len(years),
        )
        and _verified(years, partnership_ffo, combined_shares, reported, period_end, 1000, 1000)
    ):
        return None
    return _verified(years, common_ffo, common_shares, reported, period_end, 1000, 1000)


def _if_converted_ffo(
    table: list[list[str]], continuation: list[list[str]], caption: str, period_end: date
) -> Ffo | None:
    """The FFO-specific dilution bridges must tie both adjacent annual tables."""
    annual = f"year ended {month_name[period_end.month]} {period_end.day}"
    if (
        len(table) < 3
        or len(continuation) < 3
        or table[:2] != continuation[:2]
        or [value.lower().rstrip(",") for value in table[0]] != [annual.lower()]
        or _EPR_UNITS.search(caption) is None
        or len(table[1]) != 3
    ):
        return None
    ends = [i for i, row in enumerate(table) if _label(row) == "ffoaa"]
    if len(ends) != 1 or _label(table[2]) != "ffo":
        return None
    years = table[1]
    table = table[3 : ends[0]]
    ordinary = "ffo available to common shareholders of epr properties"
    # The common subtotal repeats immediately before the preferred dividend add-backs.
    common = _consistent_values(table, ordinary)
    ffo = _values(table, f"diluted {ordinary}")
    shares = _values(
        continuation, "adjusted weighted average shares outstanding - diluted series c and series e"
    )
    eps_shares = _values(continuation, "weighted average shares outstanding-diluted eps")
    if eps_shares != _values(
        continuation, "shares used for computation (in thousands)", diluted=True
    ):
        return None
    if not (
        _bridge_matches(
            ffo,
            common,
            *(
                _values(table, f"add: preferred dividends for series {series} preferred shares")
                for series in ("c", "e")
            ),
            columns=len(years),
        )
        and _bridge_matches(
            shares,
            eps_shares,
            *(
                _values(continuation, f"effect of dilutive series {series} preferred shares")
                for series in ("c", "e")
            ),
            columns=len(years),
        )
    ):
        return None
    return _verified(
        years,
        ffo,
        shares,
        _values(continuation, "ffo per common share", diluted=True),
        period_end,
        1000,
        1000,
        "if_converted_preferred_shares",
    )


def _share_settled_put_ffo(
    table: list[list[str]], footnote: list[list[str]], excluded: list[list[str]],
    bridge: list[list[str]], caption: str, period_end: date,
) -> Ffo | None:
    annual_end = f"{month_name[period_end.month]} {period_end.day}"
    if (
        len(table) < 3 or table[:2] != bridge[:2] or len(table[1]) != 3
        or [value.lower().rstrip(",") for value in table[0]]
        != [f"year ended {annual_end.lower()}"]
        or not caption.rstrip(" \u200b").endswith(_SHARE_AND_UNIT_CAPTION)
        or len(footnote) != 1 or len(footnote[0]) != 2 or footnote[0][0] != "(2)"
        or len(excluded) != 1 or len(excluded[0]) != 2 or excluded[0][0] != "(3)"
        or "preferred stock" not in excluded[0][1] or "anti-dilutive" not in excluded[0][1]
    ):
        return None
    years = table[1]
    match = _TERACO_PUT_ADD_BACK.search(footnote[0][1])
    if match is None or match[2] != annual_end or list(match.groups()[2:]) != years:
        return None
    base = _values(table, "ffo available to common stockholders and unitholders (2)")
    add_back = re.findall(r"\$([0-9]+(?:,[0-9]{3})*)", match[1])
    basic_units = _values(table, "basic")
    dilutive_units = _values(bridge, "add: effect of dilutive securities")
    diluted_units = _values(table, "diluted (2)(3)")
    if not (
        _numbers(base, len(years))
        and _numbers(add_back, len(years))
        and basic_units == _values(bridge, "weighted average common stock and units outstanding")
        and diluted_units == _values(
            bridge, "weighted average common stock and units outstanding—diluted"
        )
        and _bridge_matches(diluted_units, basic_units, dilutive_units, columns=len(years))
    ):
        return None
    with localcontext() as ctx:
        ctx.prec = 80
        diluted = [
            str(_number(value) + _number(adjustment))
            for value, adjustment in zip(base, add_back, strict=True)
        ]
    return _verified(
        years, diluted, diluted_units, _values(table, "diluted ffo per share and unit (2)(3)"),
        period_end, 1000, 1000, "assumed_share_settled_put",
        bridge=(base, add_back, basic_units, dilutive_units),
    )


def _convertible_preferred_unit_ffo(
    table: list[list[str]], caption: str,
    following: list[tuple[list[list[str]], str]], period_end: date,
) -> Ffo | None:
    end = f"year ended {month_name[period_end.month]} {period_end.day}".lower()
    if (
        len(table) < 3 or _label(table[0]).rstrip(",") != end
        or not caption.endswith("(dollars in thousands):")
    ):
        return None
    matches = [rows for rows, heading in following
               if rows[:2] == table[:2] and heading.endswith("(shares in thousands):")]
    if len(matches) != 1:
        return None
    share_table = matches[0]
    years = table[1]
    basic_label = (
        "weighted average number of common shares and op/downreit units outstanding — basic"
    )
    diluted_label = (
        "weighted average number of common shares, op/downreit units, "
        "and common stock equivalents outstanding — diluted"
    )
    basic_shares = _values(table, basic_label)
    shares = _values(table, diluted_label)
    if (
        basic_shares != _values(share_table, basic_label)
        or shares != _values(share_table, diluted_label)
    ):
        return None
    basic = _values(table, "ffo attributable to common stockholders and unitholders, basic")
    ffo = _values(table, "ffo attributable to common stockholders and unitholders, diluted")
    distributions = _values(
        table, "distributions to preferred stockholders — series e (convertible)"
    )
    if not _bridge_matches(ffo, basic, distributions, columns=len(years)):
        return None
    units = _consistent_values(
        share_table, "weighted average number of op/downreit units outstanding"
    )
    preferred = _values(
        share_table,
        "weighted average number of series e cumulative convertible preferred shares outstanding",
    )
    if not all(value.startswith("(") and value.endswith(")") for value in units + preferred):
        return None
    units, preferred = ([value[1:-1] for value in row] for row in (units, preferred))
    gaap = (
        "weighted average number of common shares outstanding — {} "
        "per the consolidated statements of operations"
    )
    if not (
        _bridge_matches(
            basic_shares, _values(share_table, gaap.format("basic")), units, columns=len(years)
        )
        and _bridge_matches(
            shares, _values(share_table, gaap.format("diluted")), units, preferred,
            columns=len(years),
        )
    ):
        return None
    additional_shares = [str(_number(d) - _number(b))
                         for d, b in zip(shares, basic_shares, strict=True)]
    return _verified(
        years, ffo, shares,
        _values(table, "ffo per weighted average common share and unit, diluted"),
        period_end, 1000, 1000, "convertible_preferred_and_operating_units",
        bridge=(basic, distributions, basic_shares, additional_shares),
    )


def read_annual_diluted_ffo(body: bytes, period_end: date) -> dict[str, str] | None:
    parser = _Tables()
    parser.feed(body.decode("utf-8", errors="replace"))
    candidates = set()
    tables = list(zip(parser.tables, parser.captions, strict=True))
    for i, (table, caption) in enumerate(tables):
        for value in (
            _reported(table, period_end, caption),
            _sectioned_ffo(table, caption, period_end),
            _common_allocated_ffo(table, period_end),
            _convertible_preferred_unit_ffo(table, caption, tables[i + 1 : i + 3], period_end),
            _if_converted_ffo(table, parser.tables[i + 1], caption, period_end)
            if i + 1 < len(parser.tables)
            else None,
            _share_settled_put_ffo(
                table, parser.tables[i + 1], parser.tables[i + 2], parser.tables[i + 3],
                caption, period_end,
            )
            if i + 3 < len(parser.tables)
            else None,
        ):
            if value is not None:
                candidates.add(value)
    if len(candidates) != 1:
        return None
    return _ffo_fields(candidates.pop())


def _ffo_fields(value: Ffo) -> dict[str, str]:
    per_share, ffo, shares, ffo_scale, shares_scale, dilution_basis, bridge = value
    result = {
        "ffo_per_diluted_common_share": str(per_share),
        "diluted_ffo_reported": str(ffo),
        "diluted_common_shares_reported": str(shares),
    }
    if ffo_scale is not None and shares_scale is not None:
        result["ffo_reported_multiplier"] = str(ffo_scale)
        result["shares_reported_multiplier"] = str(shares_scale)
    if dilution_basis is not None:
        result["dilution_basis"] = dilution_basis
    if bridge:
        result.update({
            key: str(value) for key, value in zip(
                ("ffo_before_dilution_reported", "ffo_add_back_reported",
                 "basic_shares_and_units_reported", "dilutive_shares_and_units_reported"),
                bridge, strict=True,
            )
        })
    return result


def _park_exhibit_ffo(annual: _Tables, exhibit: _Tables, period_end: date) -> dict[str, str] | None:
    end = f"{month_name[period_end.month]} {period_end.day}".lower()
    annual_columns = [
        (table[1], _values(table, _PARK_FFO_AMOUNT), _values(table, _PARK_FFO_PER_SHARE))
        for table in annual.tables
        if len(table) >= 3
        and [cell.lower().rstrip(",") for cell in table[0]] == [f"year ended {end}"]
        and [cell.lower() for cell in table[2]] == ["(in millions, except per share amounts)"]
        and _values(table, _PARK_FFO_AMOUNT)
    ]
    if len(annual_columns) != 1:
        return None
    years, amounts, per_share = annual_columns[0]
    if (
        len(years) != 2 or years[0] != str(period_end.year) or years[1] != str(period_end.year - 1)
        or not all(_numbers(row, 2) for row in (amounts, per_share))
    ):
        return None
    denominators = []
    for table, caption in zip(exhibit.tables, exhibit.captions, strict=True):
        if (
            len(table) < 3
            or [cell.lower().rstrip(",") for cell in table[0]]
            != [f"three months ended{end}", f"year ended{end}"]
            or table[1] != years * 2
            or not caption.endswith(_PARK_FFO_CAPTION)
            or _values(table, _PARK_FFO_AMOUNT)[2:] != amounts
            or _values(table, _PARK_FFO_PER_SHARE)[2:] != per_share
        ):
            continue
        denominators.append(_values(table, "weighted average shares outstanding – diluted")[2:])
    if len(denominators) != 1 or not _numbers(denominators[0], 2):
        return None
    half_million, half_cent = Decimal("0.5"), Decimal("0.005")
    for annual_values in zip(amounts, denominators[0], per_share, strict=True):
        amount, shares, reported = map(_number, annual_values)
        if (
            min(amount, shares) < 1 or reported <= 0
            or amount != amount.to_integral_value() or shares != shares.to_integral_value()
            or reported.as_tuple().exponent != -2
            # Source inputs are rounded millions. There must be a possible ratio
            # that also rounds to the independently reported cent value.
            or (amount - half_million) >= (reported + half_cent) * (shares + half_million)
            or (amount + half_million) <= (reported - half_cent) * (shares - half_million)
        ):
            return None
    return _ffo_fields((
        _number(per_share[0]), _number(amounts[0]), _number(denominators[0][0]),
        1_000_000, 1_000_000, None, (),
    )) | {"reported_input_precision": "rounded_millions"}


def read_exhibit_diluted_ffo(
    annual_body: bytes, exhibit_body: bytes, period_end: date, issuer: FfoExhibitIssuer,
) -> dict[str, str] | None:
    """Require the exhibit's full-year numerator to tie to the selected 10-K."""
    annual, exhibit = _Tables(), _Tables()
    annual.feed(annual_body.decode("utf-8", errors="replace"))
    exhibit.feed(exhibit_body.decode("utf-8", errors="replace"))
    if issuer == "park":
        return _park_exhibit_ffo(annual, exhibit, period_end)
    end = f"{month_name[period_end.month]} {period_end.day}".lower()
    ltc = issuer == "ltc"
    amount = "diluted nareit ffo attributable to common stockholders"
    shares = (
        "weighted average shares used to calculate nareit diluted ffo "
        "attributable to common stockholders per share"
    )
    annual_label = amount if ltc else "nareit ffo attributable to common stock and unit holders"
    annual_sources = []
    for table, caption in zip(annual.tables, annual.captions, strict=True):
        if len(table) < 2:
            continue
        header = [cell.lower().rstrip(",") for cell in table[0]]
        years = table[1]
        if ltc:
            if (
                header != [f"for the year ended {end}"]
                or not caption.endswith(_LTC_FFO_UNITS)
            ):
                continue
        elif header == [f"year ended {end}"] and years[0].lower() == (
            "(in thousands, except share information)"
        ):
            years = years[1:]
        else:
            continue
        totals = _values(table, annual_label)
        proof = _values(table, "shares for diluted ffo per share" if ltc else "eop units")
        if (
            years and len(years) == len(set(years)) and all(_YEAR.fullmatch(y) for y in years)
            and all(_numbers(row, len(years)) for row in (totals, proof))
        ):
            annual_sources.append({
                year: (_number(total), _number(check))
                for year, total, check in zip(years, totals, proof, strict=True)
            })
    if len(annual_sources) != 1:
        return None
    reference = annual_sources[0]
    matches: set[Ffo] = set()
    operating_units: Decimal | None = None
    for table, caption in zip(exhibit.tables, exhibit.captions, strict=True):
        if len(table) < 3:
            continue
        if ltc:
            if (
                [cell.lower() for cell in table[0]] != ["three months ended", "twelve months ended"]
                or [cell.lower().rstrip(",") for cell in table[1]] != [end, end]
                or not caption.endswith(_LTC_FFO_UNITS)
            ):
                continue
            years = table[2]
            totals = _values(table, amount)
            denominator = _values(table, shares)
            per_share = _values(table, f"{amount} per share")
            corroboration = denominator
        else:
            header = [cell.lower() for cell in table[0]]
            years = table[1]
            if (
                len(header) != 3 or header[1:] != ["three months ended", "year ended"]
                or len(years) != 4
                or header[0] != f"for the periods ended {end}, {years[0]} and {years[1]}"
                or not caption.endswith("(in thousands, except per share amounts)")
            ):
                continue
            core_heading = "reconciliation of nareit ffo to core operating earnings"
            core = next(
                (i for i, row in enumerate(table) if _label(row) == core_heading), len(table),
            )
            block = table[:core]
            totals = _values(block, "nareit ffo")
            denominator = _values(block, "weighted average shares (diluted)")
            per_share = _values(block, "nareit ffo per share (diluted)")
            corroboration = _values(block, "exchangeable operating partnership units")
        if (
            len(years) != 4 or years[:2] != years[2:]
            or not all(len(row) == 4 and _numbers(row[2:], 2)
                       for row in (totals, denominator, per_share, corroboration))
            or any(
                reference.get(year) != (_number(total), _number(check))
                for year, total, check in zip(years[2:], totals[2:], corroboration[2:], strict=True)
            )
        ):
            continue
        value = _verified(
            years[2:], totals[2:], denominator[2:], per_share[2:], period_end, 1000, 1000,
        )
        if value is not None:
            matches.add(value)
            if not ltc:
                operating_units = reference[str(period_end.year)][1]
    if len(matches) != 1:
        return None
    result = _ffo_fields(matches.pop())
    if operating_units is not None:
        result["operating_unit_ffo_reported"] = str(operating_units)
    return result
