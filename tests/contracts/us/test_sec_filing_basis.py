from datetime import date
from decimal import Decimal

from domain.valuation.filing_basis import consistent_split
from infrastructure.providers.us.sec_edgar import _html_to_text
from infrastructure.providers.us.sec_ffo import read_annual_diluted_ffo, read_exhibit_diluted_ffo
from infrastructure.providers.us.sec_filing_basis import archive_instance, parse_instance

URL = "https://www.sec.gov/Archives/edgar/data/123/000000012324000010/issuer.htm"
ACCESSION = "0000000123-24-000010"
START, END = date(2023, 1, 30), date(2024, 1, 28)


def instance(eps: str, shares: str, disclosure: str = "") -> bytes:
    return f"""<xbrl xmlns="http://www.xbrl.org/2003/instance"
        xmlns:g="http://fasb.org/us-gaap/2024"
        xmlns:iso4217="http://www.xbrl.org/2003/iso4217">
      <context id="annual"><entity><identifier>0000000123</identifier></entity>
        <period><startDate>{START}</startDate><endDate>{END}</endDate></period></context>
      <context id="end"><entity><identifier>0000000123</identifier></entity>
        <period><instant>{END}</instant></period></context>
      <unit id="diluted"><divide><unitNumerator><measure>iso4217:USD</measure></unitNumerator>
        <unitDenominator><measure>shares</measure></unitDenominator></divide></unit>
      <unit id="shares"><measure>shares</measure></unit>
      <g:EarningsPerShareDiluted contextRef="annual" unitRef="diluted" decimals="2">
        {eps}</g:EarningsPerShareDiluted>
      <g:CommonStockSharesOutstanding contextRef="end" unitRef="shares" decimals="-6">
        {shares}</g:CommonStockSharesOutstanding>
      <g:SignificantAccountingPoliciesTextBlock contextRef="annual">{disclosure}
      </g:SignificantAccountingPoliciesTextBlock>
    </xbrl>""".encode()


def test_documented_split_uses_original_xbrl_precision_and_exact_scope():
    instance_url, cik = archive_instance(URL, ACCESSION)
    assert instance_url.endswith("/issuer_htm.xml")
    assert archive_instance(URL, "0000000123-24-000011") is None
    assert archive_instance(URL.replace("www.sec.gov", "other.example"), ACCESSION) is None
    opts = dict(url=instance_url, cik=cik, start=START, end=END, html_to_text=_html_to_text)
    original = (Decimal("11.93"), Decimal("2464000000"))
    restated = (Decimal("1.19"), Decimal("24643000000"))
    prior = parse_instance(
        instance(*map(str, original)),
        eps=original[0],
        shares=original[1],
        **opts,
    )
    note = (
        "In June 2024, we executed a ten-for-one stock split of our common stock. "
        "All share, equity award, and per share amounts and related shareholders' equity balances "
        "presented herein have been retroactively adjusted to reflect the Stock Split."
    )
    body = instance(*map(str, restated), note)
    later = parse_instance(body, eps=restated[0], shares=restated[1], **opts)
    assert prior is not None and later is not None and later.split is not None
    assert later.split.new_shares == 10 and later.split.last_possible_date == date(2024, 6, 30)
    assert consistent_split(original, restated, prior, later, later.split)
    assert not consistent_split(original, (Decimal("1.20"), restated[1]), prior, later, later.split)
    assert parse_instance(body, eps=original[0], shares=restated[1], **opts) is None


def test_reported_ffo_keeps_diluted_common_share_row_separate_from_normalized_ffo():
    source = b"""<table>
      <tr><th>Years ended December 31,</th></tr>
      <tr><th>2025</th><th>2024</th></tr>
      <tr><td>Diluted FFO</td><td>$</td><td>425,000</td><td>400,000</td></tr>
      <tr><td>FFO per common share:</td></tr>
      <tr><td>Basic</td><td>4.30</td><td>4.10</td></tr>
      <tr><td>Diluted</td><td>4.25</td><td>4.00</td></tr>
      <tr><td>Normalized FFO per common share:</td></tr>
      <tr><td>Basic</td><td>4.31</td><td>4.11</td></tr>
      <tr><td>Diluted</td><td>4.27</td><td>4.05</td></tr>
      <tr><td>Weighted average number of common shares used for FFO and Normalized FFO:</td></tr>
      <tr><td>Basic</td><td>99,000</td><td>99,000</td></tr>
      <tr><td>Diluted</td><td>100,000</td><td>100,000</td></tr>
    </table>"""
    result = read_annual_diluted_ffo(source, date(2025, 12, 31))
    assert result and result["ffo_per_diluted_common_share"] == "4.25"
    assert read_annual_diluted_ffo(source.replace(b"4.25", b"4.26"), date(2025, 12, 31)) is None


def test_annual_ffo_keeps_reported_units_when_amounts_and_shares_use_different_scales():
    source = b"""<table>
      <tr><th>Year Ended December 31,</th></tr>
      <tr><th>(In thousands, except share data and per share data)</th>
          <th>2025</th><th>2024</th></tr>
      <tr><td>FFO attributable to common stockholders</td><td>105,500</td><td>99,000</td></tr>
      <tr><td>FFO per common share</td></tr>
      <tr><td>Basic</td><td>2.14</td><td>2.01</td></tr>
      <tr><td>Diluted</td><td>2.11</td><td>1.98</td></tr>
      <tr><td>Weighted average number of shares of common shares outstanding</td></tr>
      <tr><td>Basic</td><td>49,250,000</td><td>49,250,000</td></tr>
      <tr><td>Diluted</td><td>50,000,000</td><td>50,000,000</td></tr>
    </table>"""
    result = read_annual_diluted_ffo(source, date(2025, 12, 31))
    assert result == {
        "ffo_per_diluted_common_share": "2.11",
        "diluted_ffo_reported": "105500",
        "diluted_common_shares_reported": "50000000",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1",
    }
    assert (
        read_annual_diluted_ffo(
            source.replace(b"except share data and ", b"except "), date(2025, 12, 31)
        )
        is None
    )


def test_annual_ffo_reads_flat_reconciliation_with_unscaled_diluted_shares():
    source = b"""<p>Reconciliation of net income to FFO attributable to common stockholders
      (dollars in thousands, except per share amounts).</p><table>
      <tr><th>For the year ended December 31,</th></tr>
      <tr><th>2025</th><th>2024</th></tr>
      <tr><td>FFO</td><td>160,000</td><td>150,000</td></tr>
      <tr><td>Core FFO</td><td>161,000</td><td>152,000</td></tr>
      <tr><td>Weighted average common shares outstanding - diluted</td>
          <td>40,000,000</td><td>37,500,000</td></tr>
      <tr><td>FFO per common share - diluted</td><td>4.00</td><td>4.00</td></tr>
      <tr><td>Core FFO per common share - diluted</td><td>4.03</td><td>4.05</td></tr>
    </table>"""
    period = date(2025, 12, 31)
    expected = {
        "ffo_per_diluted_common_share": "4.00",
        "diluted_ffo_reported": "160000",
        "diluted_common_shares_reported": "40000000",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1",
    }
    assert read_annual_diluted_ffo(source, period) == expected
    assert read_annual_diluted_ffo(source.replace(b"4.00", b"4.03"), period) is None
    wrong_units = source.replace(b"dollars in thousands", b"in dollars")
    assert read_annual_diluted_ffo(wrong_units, period) is None
    expanded_label = source.replace(
        b"<td>FFO</td>", b"<td>FFO attributable to common stockholders</td>",
    )
    assert read_annual_diluted_ffo(expanded_label, period) == expected


def test_annual_ffo_uses_exact_year_in_repeated_comparative_columns():
    source = b"""<table>
      <tr><th>Year Ended December 31,</th><th>Year Ended December 31,</th></tr>
      <tr><th>2025</th><th>2024</th><th>Percentage Change</th><th>2024</th><th>2023</th>
          <th>Percentage Change</th></tr>
      <tr><th>(Amounts in thousands, except per share data)</th></tr>
      <tr><td>FFO allocable to common shares</td><td>500</td><td>400</td><td>25.0</td>
          <td>%</td><td>400</td><td>600</td><td>(33.3)</td><td>%</td></tr>
      <tr><td>FFO per share</td><td>5.00</td><td>4.00</td><td>25.0</td>
          <td>%</td><td>4.00</td><td>6.00</td><td>(33.3)</td><td>%</td></tr>
      <tr><td>Core FFO per share</td><td>5.15</td><td>4.40</td><td>17.0</td>
          <td>%</td><td>4.40</td><td>6.10</td><td>(27.9)</td><td>%</td></tr>
      <tr><td>Diluted weighted average common shares</td><td>100</td><td>100</td>
          <td>100</td><td>100</td></tr>
    </table>"""
    result = read_annual_diluted_ffo(source, date(2024, 12, 31))
    assert result and result["ffo_per_diluted_common_share"] == "4.00"
    assert result["ffo_reported_multiplier"] == result["shares_reported_multiplier"] == "1000"
    conflicting = source.replace(b"<td>%</td><td>400</td>", b"<td>%</td><td>410</td>")
    assert read_annual_diluted_ffo(conflicting, date(2025, 12, 31)) is None


def _annual_table(*rows: tuple[str, ...]) -> str:
    return (
        "<table>"
        + "".join("<tr>" + "".join(f"<td>{value}</td>" for value in row) + "</tr>" for row in rows)
        + "</table>"
    )


def test_sectioned_annual_ffo_requires_explicit_units_and_diluted_share_rows():
    label = "Funds from operations attributable to common stockholders"
    prefix = "Amounts are in thousands except for per share data."
    table = _annual_table(
        ("Year Ended December 31,",),
        ("FFO Reconciliation:", "2025", "2024"),
        (label, "$", "250", "$", "200"),
        ("Average diluted shares outstanding:", "100", "100"),
        ("Per diluted share data:",),
        (label, "$", "2.50", "$", "2.00"),
    )
    end = date(2025, 12, 31)
    source = (prefix + table).encode()
    result = read_annual_diluted_ffo(source, end)
    assert result == {
        "ffo_per_diluted_common_share": "2.50",
        "diluted_ffo_reported": "250",
        "diluted_common_shares_reported": "100",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
    }
    assert read_annual_diluted_ffo(table.encode(), end) is None
    assert read_annual_diluted_ffo(source.replace(b"Per diluted", b"Per basic"), end) is None


def test_if_converted_ffo_joins_only_matching_annual_tables_with_reconciled_preferred_shares():
    common = "FFO available to common shareholders of EPR Properties"
    header = (("Year ended December 31,",), ("2025", "2024", "2023"))
    total = _annual_table(
        *header,
        ("FFO:",),
        (common, "440", "440", "440"),
        (common, "440", "440", "440"),
        ("Add: Preferred dividends for Series C preferred shares", "30", "30", "30"),
        ("Add: Preferred dividends for Series E preferred shares", "30", "30", "30"),
        (f"Diluted {common}", "500", "500", "500"),
        ("FFOAA:",),
        ("Add: Preferred dividends for Series C preferred shares", "30", "30", "30"),
    )

    continuation = _annual_table(
        *header,
        ("FFO per common share:",),
        ("Basic", "5.50", "5.50", "5.50"),
        ("Diluted", "5.00", "5.00", "5.00"),
        ("Shares used for computation (in thousands):",),
        ("Basic", "80", "80", "80"),
        ("Diluted", "90", "90", "90"),
        ("Weighted average shares outstanding-diluted EPS", "90", "90", "90"),
        ("Effect of dilutive Series C preferred shares", "6", "6", "6"),
        ("Effect of dilutive Series E preferred shares", "4", "4", "4"),
        (
            "Adjusted weighted average shares outstanding - diluted Series C and Series E",
            "100",
            "100",
            "100",
        ),
    )
    prefix = "The annual reconciliation (unaudited, in thousands, except per share information):"
    end = date(2025, 12, 31)
    result = read_annual_diluted_ffo((prefix + total + continuation).encode(), end)
    assert result is not None and result["ffo_per_diluted_common_share"] == "5.00"
    assert result["diluted_common_shares_reported"] == "100"
    assert result["dilution_basis"] == "if_converted_preferred_shares"
    assert (
        read_annual_diluted_ffo(
            (prefix + total + continuation.replace(">6<", ">7<", 1)).encode(), end
        )
        is None
    )
    assert (
        read_annual_diluted_ffo(
            (prefix + total + continuation.replace("2024", "2022")).encode(), end
        )
        is None
    )


def test_share_settled_put_reconciles_footnote_and_operating_units():
    header = (("Year Ended December 31,",), ("2025", "2024", "2023"))
    total = _annual_table(
        *header,
        ("FFO available to common stockholders and unitholders (2)", "440", "440", "440"),
        ("Diluted FFO per share and unit (2)(3)", "5.00", "5.00", "5.00"),
        ("Weighted average common stock and units outstanding",),
        ("Basic", "90", "90", "90"),
        ("Diluted (2)(3)", "100", "100", "100"),
    )
    footnote = _annual_table((
        "(2)", "When calculating diluted FFO, Teraco related minority interest is added back to "
        "the FFO numerator as the denominator assumes all shares have been put back "
        "to the Company. "
        "The Teraco noncontrolling share of FFO was $60, $60, and $60 "
        "for the years ended December 31, 2025, 2024 and 2023, respectively.",
    ))
    exclusion = _annual_table(("(3)", "Series J preferred stock would be anti-dilutive."))
    shares = _annual_table(
        *header,
        ("Weighted average common stock and units outstanding", "90", "90", "90"),
        ("Add: Effect of dilutive securities", "10", "10", "10"),
        ("Weighted average common stock and units outstanding—diluted", "100", "100", "100"),
    )
    source = "(in thousands, except per share and unit data)(unaudited)" + total + footnote
    end = date(2025, 12, 31)
    result = read_annual_diluted_ffo((source + exclusion + shares).encode(), end)
    assert result == {
        "ffo_per_diluted_common_share": "5.00",
        "diluted_ffo_reported": "500",
        "diluted_common_shares_reported": "100",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
        "dilution_basis": "assumed_share_settled_put",
        "ffo_before_dilution_reported": "440",
        "ffo_add_back_reported": "60",
        "basic_shares_and_units_reported": "90",
        "dilutive_shares_and_units_reported": "10",
    }
    assert read_annual_diluted_ffo(
        (source + exclusion + shares.replace(">10<", ">11<", 1)).encode(), end,
    ) is None


def test_annual_ffo_joins_convertible_preferred_and_operating_unit_reconciliations():
    def row(*cells: str) -> str:
        return "<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>"

    header = row("Year Ended December 31,") + row("2025")
    basic = "Weighted average number of common shares and OP/DownREIT Units outstanding — basic"
    diluted = (
        "Weighted average number of common shares, OP/DownREIT Units, "
        "and common stock equivalents outstanding — diluted"
    )
    units = "Weighted average number of OP/DownREIT Units outstanding"
    preferred = (
        "Weighted average number of Series E Cumulative Convertible Preferred shares outstanding"
    )
    gaap = (
        "Weighted average number of common shares outstanding — {} "
        "per the Consolidated Statements of Operations"
    )
    source = (
        "(dollars in thousands):<table>" + header
        + row("FFO attributable to common stockholders and unitholders, basic", "460")
        + row("Distributions to preferred stockholders — Series E (Convertible)", "40")
        + row("FFO attributable to common stockholders and unitholders, diluted", "500")
        + row("FFO per weighted average common share and unit, diluted", "5.00")
        + row(basic, "90") + row(diluted, "100")
        + "</table>(shares in thousands):<table>" + header
        + row(basic, "90") + row(units, "(10)") + row(gaap.format("basic"), "80")
        + row(diluted, "100") + row(units, "(10)")
        + row(preferred, "(5)")
        + row(gaap.format("diluted"), "85") + "</table>"
    )
    period = date(2025, 12, 31)
    assert read_annual_diluted_ffo(source.encode(), period) == {
        "ffo_per_diluted_common_share": "5.00",
        "diluted_ffo_reported": "500",
        "diluted_common_shares_reported": "100",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
        "dilution_basis": "convertible_preferred_and_operating_units",
        "ffo_before_dilution_reported": "460",
        "ffo_add_back_reported": "40",
        "basic_shares_and_units_reported": "90",
        "dilutive_shares_and_units_reported": "10",
    }
    for wrong_value, original in (("(6)", "(5)"), ("41", "40"), ("5.01", "5.00")):
        invalid = source.replace(original, wrong_value).encode()
        assert read_annual_diluted_ffo(invalid, period) is None


def test_common_ffo_excludes_limited_partners_and_cross_checks_the_partnership():
    source = _annual_table(
        ("2025", "2024"), ("(in thousands)",),
        ("FFO of the Operating Partnership", "1000", "880"),
        ("FFO allocable to limited partners", "250", "220"),
        ("Dilutive FFO allocable to common stockholders", "750", "660"),
        ("FFO of the Operating Partnership", "1000", "880"),
        ("Real Estate FFO", "1200", "960"),
        ("Diluted net income per share to diluted FFO per share reconciliation:",),
        ("Diluted FFO per share", "10.00", "11.00"),
        ("Real Estate FFO per share", "12.00", "12.00"),
        ("Basic and Diluted weighted average shares outstanding", "75", "60"),
        ("Weighted average limited partnership units outstanding", "25", "20"),
        ("Basic and Diluted weighted average shares and units outstanding", "100", "80"),
    )
    end = date(2025, 12, 31)
    assert read_annual_diluted_ffo(source.encode(), end) == {
        "ffo_per_diluted_common_share": "10.00",
        "diluted_ffo_reported": "750",
        "diluted_common_shares_reported": "75",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
    }
    inconsistent = source.replace(">1000<", ">1001<", 1)
    assert read_annual_diluted_ffo(inconsistent.encode(), end) is None


def test_annual_ffo_preserves_thousands_of_dollars_and_actual_shares_and_units():
    source = "Reconciliation of our FFO (in thousands, except per share and share data):"
    source += _annual_table(
        ("Year Ended December 31,",), ("2025", "2024"),
        ("Funds from operations, as defined by NAREIT", "156", "198"),
        ("FFO attributable to common stock and units", "150", "195"),
        ("FFO per diluted share/unit", "2.00", "2.60"),
        ("Weighted average number of common shares and units, diluted (1)", "75000", "75000"),
    )
    end = date(2025, 12, 31)
    assert read_annual_diluted_ffo(source.encode(), end) == {
        "ffo_per_diluted_common_share": "2.00",
        "diluted_ffo_reported": "150",
        "diluted_common_shares_reported": "75000",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1",
        "dilution_basis": "reported_common_shares_and_operating_units",
    }
    assert read_annual_diluted_ffo(source.replace("2.00", "2.08").encode(), end) is None


def test_annual_ffo_uses_nareit_common_share_reconciliation_instead_of_core_ffo():
    label = "Funds from operations available for common shareholders"
    source = _annual_table(
        ("Year Ended December 31,",), ("2025", "2024"),
        ("(In thousands, except per share data)",),
        ("Reconciliation of net income attributable to common shareholders to Nareit FFO",),
        (label, "225", "170"),
        ("Weighted average number of common shares, diluted (1)(2)", "75", "68"),
        (f"{label}, per diluted share", "3.00", "2.50"),
        ("Reconciliation of Nareit FFO to Core FFO",),
        ("Core FFO", "240", "187"),
        ("Core FFO per diluted share (2)", "3.20", "2.75"),
    )
    end = date(2025, 12, 31)
    assert read_annual_diluted_ffo(source.encode(), end) == {
        "ffo_per_diluted_common_share": "3.00",
        "diluted_ffo_reported": "225",
        "diluted_common_shares_reported": "75",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
    }
    assert read_annual_diluted_ffo(source.replace(">3.00<", ">3.20<").encode(), end) is None


def test_annual_ffo_reads_the_per_share_row_paired_with_assumed_conversions():
    source = _annual_table(
        ("(Amounts in thousands, except per share amounts)", "For the Year Ended December 31,"),
        ("2025", "2024"),
        ("Reconciliation of net income attributable to common shareholders "
         "to FFO attributable to common shareholders plus assumed conversions:",),
        ("Net income attributable to common shareholders", "160", "130"),
        ("Per diluted share", "2.00", "2.00"),
        ("FFO attributable to common shareholders plus assumed conversions", "225", "170"),
        ("Per diluted share", "3.00", "2.50"),
        ("Weighted average common shares outstanding", "60", "60"),
        ("Share-based payment awards", "10", "3"),
        ("Convertible securities", "5", "5"),
        ("Denominator for FFO per diluted share", "75", "68"),
    )
    end = date(2025, 12, 31)
    assert read_annual_diluted_ffo(source.encode(), end) == {
        "ffo_per_diluted_common_share": "3.00",
        "diluted_ffo_reported": "225",
        "diluted_common_shares_reported": "75",
        "ffo_reported_multiplier": "1000",
        "shares_reported_multiplier": "1000",
    }
    broken_bridge = source.replace("<td>10</td>", "<td>11</td>")
    assert broken_bridge != source
    assert read_annual_diluted_ffo(broken_bridge.encode(), end) is None


def test_reit_earnings_exhibit_uses_annual_columns_matching_the_10k():
    units = "(unaudited, amounts in thousands, except per share amounts):"
    amount = "Diluted Nareit FFO attributable to common stockholders"
    annual = units + _annual_table(
        ("For the Year Ended December 31,",), ("2025", "2024", "2023"),
        (amount, "550", "500", "400"),
        ("Shares for diluted FFO per share", "100", "100", "100"),
    )
    exhibit = units + _annual_table(
        ("Three Months Ended", "Twelve Months Ended"), ("December 31,", "December 31,"),
        ("2025", "2024", "2025", "2024"),
        (amount, "140", "120", "550", "500"),
        (f"{amount} per share", "1.40", "1.20", "5.50", "5.00"),
        (
            "Weighted average shares used to calculate Nareit diluted FFO "
            "attributable to common stockholders per share",
            "100", "100", "100", "100",
        ),
    )
    end = date(2025, 12, 31)
    evidence = read_exhibit_diluted_ffo(annual.encode(), exhibit.encode(), end, "ltc")
    assert evidence and evidence["ffo_per_diluted_common_share"] == "5.50"
    assert read_exhibit_diluted_ffo(
        annual.replace(">550<", ">551<").encode(), exhibit.encode(), end, "ltc",
    ) is None


def test_reit_rounded_millions_require_a_compatible_reported_per_share():
    amount = "Nareit FFO attributable to stockholders"
    per_share = "Nareit FFO per share – Diluted(4)"
    annual = _annual_table(
        ("Year Ended December 31,",), ("2025", "2024"),
        ("(in millions, except per share amounts)",),
        (amount, "295", "399"), (per_share, "1.47", "1.91"),
    )
    caption = "Nareit FFO and Adjusted FFO(Unaudited, in millions, except per share data)"
    exhibit = caption + _annual_table(
        ("Three Months EndedDecember 31,", "Year EndedDecember 31,"),
        ("2025", "2024", "2025", "2024"),
        (amount, "83", "111", "295", "399"), (per_share, "0.42", "0.54", "1.47", "1.91"),
        ("Weighted average shares outstanding – Diluted", "200", "206", "200", "209"),
    )
    end = date(2025, 12, 31)
    result = read_exhibit_diluted_ffo(annual.encode(), exhibit.encode(), end, "park")
    assert result == {
        "ffo_per_diluted_common_share": "1.47",
        "diluted_ffo_reported": "295",
        "diluted_common_shares_reported": "200",
        "ffo_reported_multiplier": "1000000",
        "shares_reported_multiplier": "1000000",
        "reported_input_precision": "rounded_millions",
    }
    assert read_exhibit_diluted_ffo(
        annual.encode(), exhibit.replace(">200<", ">220<").encode(), end, "park",
    ) is None
