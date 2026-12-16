"""Eastmoney sentiment endpoint implementation."""

# Mixin attributes are supplied by EastmoneyAShareAdapter.
# mypy: disable-error-code="attr-defined"

from __future__ import annotations

from infrastructure.providers.a_share.eastmoney.common import (
    _STOCKRANK_ALL_CURRENT_URL,
    _STOCKRANK_CONCEPT_HEAT_URL,
    SHANGHAI,
    AssetType,
    DataCategory,
    DataContractError,
    Decimal,
    HttpRequest,
    Instrument,
    Market,
    ProviderSuccess,
    ProviderUnavailableError,
    ReliabilityLevel,
    SentimentSignal,
    SentimentSourceType,
    VendorId,
    date,
    datetime,
    infer_session_basic,
    instrument_id_from_code,
    loads_json_decimal,
    require_a_share_instrument,
    require_aware_datetime,
    require_exact_date,
    require_int,
)


class EastmoneySentimentMixin:

    async def get_sentiment_signals(
        self,
        instrument: Instrument | None,
        *,
        trade_date: date,
        sources: tuple[SentimentSourceType, ...],
        as_of: datetime,
    ) -> ProviderSuccess[tuple[SentimentSignal, ...]]:
        """Eastmoney current stockrank facts.

        Live-verified 2026-07-17: POST emappdata.../stockrank/getAllCurrentList.
        Current-only: ranks are a live cross-section and must not be labeled as
        an arbitrary historical trade_date. ``concept_heat`` is separately
        fetched for one required instrument from getHotStockRankList and returns
        concept hit counts, not a global concept ranking.
        """
        self._require_configured()
        trade_date = require_exact_date(trade_date, field="trade_date")
        # Sample adapter clock once; reject stale/historical before network.
        now = self._require_current_only_as_of_and_trade_date(
            as_of, trade_date, operation="sentiment"
        )
        ordered = self._require_sentiment_sources(sources)
        if instrument is not None:
            require_a_share_instrument(instrument)

        signals: list[SentimentSignal] = []
        for source in ordered:
            if source is SentimentSourceType.EASTMONEY_HOT:
                signals.extend(
                    await self._fetch_eastmoney_hot(instrument=instrument, trade_date=trade_date)
                )
            elif source is SentimentSourceType.CONCEPT_HEAT:
                if instrument is None or instrument.asset_type is AssetType.OPTION:
                    raise DataContractError(
                        "concept heat requires non-option instrument",
                        details={"field": "instrument", "rule": "asset_support"},
                    )
                signals.extend(
                    await self._fetch_concept_heat(
                        instrument=instrument, trade_date=trade_date, sampled_now=now, as_of=as_of
                    )
                )
            else:
                # ths_hot / interactive_qa / news are other vendors/categories.
                raise DataContractError(
                    "Eastmoney does not implement this sentiment source",
                    details={
                        "vendor": self.vendor_id.value,
                        "operation": "sentiment",
                        "source": source.value,
                        "rule": "unsupported",
                    },
                )

        # Deterministic order: rank asc then instrument_id.
        signals.sort(
            key=lambda s: (
                s.rank if s.rank is not None else 10**9,
                s.instrument_id or "",
            )
        )
        fetched_at = now
        require_aware_datetime(fetched_at, field_name="fetched_at")
        session = infer_session_basic(Market.A_SHARE, as_of, timezone="Asia/Shanghai")
        return ProviderSuccess(
            value=tuple(signals),
            meta=self._meta(
                category=DataCategory.SENTIMENT,
                as_of=as_of,
                fetched_at=fetched_at,
                session=session,
                current_cross_section=True,
                warnings=("LOW_RELIABILITY_MARKET_SIGNAL",),
            ),
        )

    async def _fetch_concept_heat(
        self, *, instrument: Instrument, trade_date: date, sampled_now: datetime, as_of: datetime
    ) -> list[SentimentSignal]:
        code6, suffix = require_a_share_instrument(instrument)
        source_code = f"{suffix}{code6}"
        body = ('{"srcSecurityCode":"' + source_code + '"}').encode("utf-8")
        response = await self._gated_send(
            HttpRequest(
                method="POST",
                url=_STOCKRANK_CONCEPT_HEAT_URL,
                params={},
                headers={**self._headers(), "Content-Type": "application/json"},
                body=body,
                timeout_seconds=self._timeout_seconds,
            )
        )
        self._raise_for_http_status(response.status_code, operation="sentiment")
        self._require_json_content_type(response.headers, operation="sentiment")
        payload = loads_json_decimal(response.body)
        if (
            not isinstance(payload, dict)
            or set(payload)
            != {"globalId", "message", "status", "code", "data", "stack"}
            or payload.get("globalId") is not None
            or type(payload.get("status")) is not int
            or type(payload.get("code")) is not int
            or payload.get("stack") is not None
        ):
            raise DataContractError("concept heat envelope mismatch", details={"rule": "envelope"})
        if payload["status"] != 0 or payload["code"] != 0:
            raise ProviderUnavailableError(
                "Eastmoney concept heat business status failure",
                details={
                    "vendor": self.vendor_id.value,
                    "operation": "sentiment",
                    "error_type": "business_status",
                },
            )
        if payload.get("message") != "OK":
            raise DataContractError("concept heat envelope mismatch", details={"rule": "envelope"})
        rows = payload.get("data")
        if not isinstance(rows, list):
            raise DataContractError(
                "concept heat data must be list", details={"field": "data", "rule": "type"}
            )
        parsed: list[tuple[str, str, int, datetime]] = []
        names: set[str] = set()
        ids: set[str] = set()
        previous: int | None = None
        calc_time: datetime | None = None
        import re

        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                raise DataContractError(
                    "concept heat row must object", details={"index": index, "rule": "type"}
                )
            name, cid, security, time_raw, hit, flag = (
                row.get("conceptName"),
                row.get("conceptId"),
                row.get("srcSecurityCode"),
                row.get("calcTime"),
                row.get("hitCount"),
                row.get("flag"),
            )
            if (
                not isinstance(name, str)
                or not name.strip()
                or not isinstance(cid, str)
                or re.fullmatch(r"BK[0-9]+", cid) is None
                or security != source_code
                or type(hit) is not int
                or hit < 0
                or type(flag) is not int
                or flag != 0
                or not isinstance(time_raw, str)
            ):
                raise DataContractError(
                    "concept heat row mismatch", details={"index": index, "rule": "row"}
                )
            try:
                observed = datetime.strptime(time_raw, "%Y-%m-%d %H:%M:%S").replace(tzinfo=SHANGHAI)
            except ValueError as exc:
                raise DataContractError(
                    "concept heat calcTime invalid", details={"index": index, "rule": "calc_time"}
                ) from exc
            if (
                observed.date() != trade_date
                or observed > as_of
                or observed > sampled_now
                or (sampled_now - observed).total_seconds() > self._max_delayed_seconds
                or (cid in ids)
                or (name in names)
                or (previous is not None and hit > previous)
            ):
                raise DataContractError(
                    "concept heat row invariant mismatch",
                    details={"index": index, "rule": "freshness_identity_order"},
                )
            if calc_time is not None and observed != calc_time:
                raise DataContractError(
                    "concept heat calcTime must be shared",
                    details={"index": index, "rule": "shared_time"},
                )
            calc_time = observed
            previous = hit
            ids.add(cid)
            names.add(name)
            parsed.append((cid, name, hit, observed))
        parsed.sort(key=lambda row: (-row[2], row[0]))
        return [
            SentimentSignal(
                source_type=SentimentSourceType.CONCEPT_HEAT,
                trade_date=trade_date,
                instrument_id=None,
                rank=index + 1,
                rank_change=None,
                heat_value=Decimal(hit),
                concept_tags=(name,),
                label=name,
                source_vendor=VendorId.EASTMONEY,
                reliability=ReliabilityLevel.LOW,
                is_authoritative=False,
                source_item_id=cid,
                observed_at=observed,
            )
            for index, (cid, name, hit, observed) in enumerate(parsed)
        ]

    def _require_sentiment_sources(
        self, sources: tuple[SentimentSourceType, ...]
    ) -> tuple[SentimentSourceType, ...]:
        if not isinstance(sources, tuple):
            raise DataContractError(
                "sources must be a tuple of SentimentSourceType",
                details={"field": "sources", "rule": "type"},
            )
        if not sources:
            raise DataContractError(
                "sources must not be empty at the adapter boundary",
                details={"field": "sources", "rule": "non_empty"},
            )
        seen: set[SentimentSourceType] = set()
        out: list[SentimentSourceType] = []
        for source in sources:
            if not isinstance(source, SentimentSourceType):
                raise DataContractError(
                    "sources elements must be SentimentSourceType",
                    details={"field": "sources", "rule": "type"},
                )
            if source in seen:
                raise DataContractError(
                    "sources must not contain duplicates",
                    details={"field": "sources", "rule": "unique"},
                )
            seen.add(source)
            out.append(source)
        return tuple(out)

    async def _fetch_eastmoney_hot(
        self,
        *,
        instrument: Instrument | None,
        trade_date: date,
    ) -> list[SentimentSignal]:
        # Empty JSON object is live-verified success body (2026-07-17).
        response = await self._gated_send(
            HttpRequest(
                method="POST",
                url=_STOCKRANK_ALL_CURRENT_URL,
                params={},
                headers={
                    **self._headers(),
                    "Content-Type": "application/json",
                },
                body=b"{}",
                timeout_seconds=self._timeout_seconds,
            )
        )
        self._raise_for_http_status(response.status_code, operation="sentiment")
        self._require_json_content_type(response.headers, operation="sentiment")
        payload = loads_json_decimal(response.body)
        if not isinstance(payload, dict):
            raise DataContractError(
                "Eastmoney stockrank payload failed contract validation",
                details={
                    "vendor": self.vendor_id.value,
                    "operation": "sentiment",
                    "rule": "contract_drift",
                },
            )
        # Live envelope: status/code 0 + data list of {sc, rk, rc, hisRc}.
        status = payload.get("status")
        code = payload.get("code")
        if status not in (0, "0", Decimal(0)) or code not in (0, "0", Decimal(0)):
            raise ProviderUnavailableError(
                "Eastmoney stockrank business status failure",
                details={
                    "vendor": self.vendor_id.value,
                    "operation": "sentiment",
                    "error_type": "business_status",
                    "status_class": "none",
                },
            )
        data = payload.get("data")
        if data is None:
            return []
        if not isinstance(data, list):
            raise DataContractError(
                "Eastmoney stockrank data failed contract validation",
                details={
                    "vendor": self.vendor_id.value,
                    "operation": "sentiment",
                    "rule": "contract_drift",
                },
            )
        wanted: str | None = None
        if instrument is not None:
            wanted = instrument.instrument_id
        signals: list[SentimentSignal] = []
        seen_ids: set[str] = set()
        for idx, row in enumerate(data):
            if not isinstance(row, dict):
                raise DataContractError(
                    "Eastmoney stockrank row failed contract validation",
                    details={
                        "vendor": self.vendor_id.value,
                        "operation": "sentiment",
                        "rule": "contract_drift",
                        "index": idx,
                    },
                )
            sc = row.get("sc")
            if not isinstance(sc, str) or len(sc) < 8:
                raise DataContractError(
                    "Eastmoney stockrank row missing sc",
                    details={
                        "vendor": self.vendor_id.value,
                        "operation": "sentiment",
                        "rule": "contract_drift",
                        "index": idx,
                    },
                )
            sc_u = sc.strip().upper()
            # Live shape: SH600664 / SZ002185
            if sc_u.startswith("SH") and sc_u[2:].isdigit():
                instrument_id = instrument_id_from_code(
                    sc_u[2:].zfill(6), "SH", asset=AssetType.EQUITY
                )
            elif sc_u.startswith("SZ") and sc_u[2:].isdigit():
                instrument_id = instrument_id_from_code(
                    sc_u[2:].zfill(6), "SZ", asset=AssetType.EQUITY
                )
            elif sc_u.startswith("BJ") and sc_u[2:].isdigit():
                instrument_id = instrument_id_from_code(
                    sc_u[2:].zfill(6), "BJ", asset=AssetType.EQUITY
                )
            else:
                raise DataContractError(
                    "Eastmoney stockrank sc failed contract validation",
                    details={
                        "vendor": self.vendor_id.value,
                        "operation": "sentiment",
                        "rule": "contract_drift",
                        "index": idx,
                    },
                )
            if instrument_id in seen_ids:
                raise DataContractError(
                    "Eastmoney stockrank returned duplicate instrument",
                    details={
                        "vendor": self.vendor_id.value,
                        "operation": "sentiment",
                        "rule": "unique",
                        "index": idx,
                    },
                )
            seen_ids.add(instrument_id)
            if wanted is not None and instrument_id != wanted:
                continue
            rank = require_int(row.get("rk"), field=f"stockrank[{idx}].rk")
            if rank < 0:
                raise DataContractError(
                    "rank must be nonnegative",
                    details={"field": "rk", "rule": "nonnegative", "index": idx},
                )
            rank_change = None
            if "rc" in row and row.get("rc") is not None:
                rank_change = require_int(row.get("rc"), field=f"stockrank[{idx}].rc")
            signals.append(
                SentimentSignal(
                    source_type=SentimentSourceType.EASTMONEY_HOT,
                    trade_date=trade_date,
                    instrument_id=instrument_id,
                    rank=rank,
                    rank_change=rank_change,
                    heat_value=None,
                    concept_tags=(),
                    label=None,
                    source_vendor=VendorId.EASTMONEY,
                    reliability=ReliabilityLevel.LOW,
                    is_authoritative=False,
                )
            )
        return signals
