"""Explicit chart capture plus append-only user drawing versions in Journal.

The bounded preparation cache holds trusted provider output, never client snapshots.
Durable versions remain self-contained across process restarts. Replays resolve the
Journal receipt before consulting this deliberately ephemeral cache.
"""

from __future__ import annotations

import hashlib
import json
import secrets
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timedelta
from threading import RLock

from application.dto.chart_drawings import (
    ChartLiquiditySessionInput,
    ChartPrepareInput,
    ChartSaveInput,
    ChartScope,
    ChartSnapshotDTO,
    ChartVersionBody,
    DecisionChartQuery,
)
from application.dto.technical import TechnicalAnalysisInput
from application.ports.clock import Clock
from application.ports.secret_redactor import SecretRedactor
from application.services._research_support import UowFactory
from application.services.chart_adjusted_daily import OPEND_FORWARD_ADJUSTED
from application.services.chart_liquidity_session import (
    AdjustedLiquidityBoundary,
    ReadLiquiditySession,
)
from application.services.decision_trade_plan import resolve_decision_trade_plan
from application.services.journal_service import JournalService
from application.services.technical_tool_coordinator import (
    LoadTechnicalDailyBars,
    TechnicalToolCoordinator,
)
from domain.common.enums import JournalEntryType, VendorId
from domain.common.errors import DuplicateIdempotencyKey, InputValidationError, TradingPartnerError
from domain.market.models import MarketBar
from domain.research.models import JournalEntry
from domain.technical.chart_drawings import validate_drawing_canvas

TAG = "chart_drawings_v1"
MAX_BODY = 200_000


@dataclass(frozen=True)
class _Prepared:
    scope: ChartScope
    snapshot: ChartSnapshotDTO
    expires_at: datetime


def _canonical(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


class ChartDrawingService:
    def __init__(
        self,
        *,
        technical: TechnicalToolCoordinator,
        journal: JournalService,
        uow_factory: UowFactory,
        clock: Clock,
        secret_redactor: SecretRedactor,
        liquidity_session: ReadLiquiditySession | None = None,
        load_adjusted_daily: LoadTechnicalDailyBars | None = None,
    ) -> None:
        self._technical = technical
        self._journal = journal
        self._uow_factory = uow_factory
        self._clock = clock
        self._redactor = secret_redactor
        self._liquidity_session = liquidity_session
        self._load_adjusted_daily = load_adjusted_daily
        self._prepared: OrderedDict[str, _Prepared] = OrderedDict()
        self._lock = RLock()

    def _check_scope(self, scope: ChartScope) -> None:
        if scope.subject_id is not None:
            with self._uow_factory() as uow:
                subject = uow.subjects.get(scope.subject_id)
                if subject.primary_instrument_id != scope.instrument_id:
                    raise InputValidationError(
                        "The Research Subject does not match this Instrument."
                    )

    def _stage(self, scope: ChartScope, snapshot: ChartSnapshotDTO) -> dict[str, object]:
        now = self._clock.now()
        prepared = _Prepared(scope, snapshot, now + timedelta(hours=2))
        token = secrets.token_urlsafe(32)
        with self._lock:
            for key in tuple(self._prepared):
                if self._prepared[key].expires_at <= now:
                    del self._prepared[key]
            while len(self._prepared) >= 24:
                self._prepared.popitem(last=False)
            self._prepared[token] = prepared
        return {
            "preparation_id": token,
            "expires_at": prepared.expires_at.isoformat(),
            "snapshot": snapshot.model_dump(mode="json"),
        }

    def _get_prepared(self, preparation_id: str, scope: ChartScope) -> _Prepared:
        with self._lock:
            prepared = self._prepared.get(preparation_id)
        if prepared is None or prepared.expires_at <= self._clock.now():
            raise InputValidationError(
                "The prepared snapshot expired. Reopen a saved version or retrieve a new chart; "
                "your draft is unchanged."
            )
        if prepared.scope != scope:
            raise InputValidationError("The prepared snapshot belongs to another chart scope.")
        self._check_scope(scope)
        return prepared

    async def liquidity_session(self, request: ChartLiquiditySessionInput) -> dict[str, object]:
        scope = ChartScope(instrument_id=request.instrument_id, subject_id=request.subject_id)
        snapshot = self._get_prepared(request.preparation_id, scope).snapshot
        if self._liquidity_session is None:
            raise InputValidationError("OpenD regular-session detail is unavailable.")
        daily = next((frame for frame in snapshot.timeframes if frame.interval == "1d"), None)
        levels = daily.smart_money.liquidity_levels if daily and daily.smart_money else ()
        if snapshot.bars_interval != "1d" or request.level_index >= len(levels):
            raise InputValidationError("Select a retained daily liquidity event.")
        level = levels[request.level_index]
        events = level.events or ()
        if request.event_index >= len(events):
            raise InputValidationError("Select a retained daily liquidity event.")
        event = events[request.event_index]
        cutoff = min(snapshot.as_of, self._clock.now(), request.cutoff or snapshot.as_of)
        bar = next((bar for bar in snapshot.bars if bar.timestamp == event.bar_at), None)
        if bar is None or not (level.confirmed_at <= event.bar_at <= cutoff):
            raise InputValidationError("Select a retained daily liquidity event.")
        high_side = level.kind == "equal_high"
        reverse = event.kind in {"break_retest", "break_failed"}
        if reverse:
            high_side = not high_side
        boundary = None
        if snapshot.price_basis == OPEND_FORWARD_ADJUSTED and any(
            source.name == VendorId.MOOMOO.value for source in snapshot.sources
        ):
            price = level.price if reverse else (
                level.price + level.tolerance if high_side else level.price - level.tolerance
            )
            boundary = AdjustedLiquidityBoundary(
                MarketBar(bar.timestamp, bar.open, bar.high, bar.low, bar.close, bar.volume),
                price, event.kind == "break_failed",
            )
        return await self._liquidity_session(
            scope.instrument_id, event.bar_at, high_side, cutoff, boundary,
        )

    async def prepare(self, request: ChartPrepareInput) -> dict[str, object]:
        self._check_scope(request)
        query = TechnicalAnalysisInput(
            instrument_id=request.instrument_id,
            intervals=(request.interval,),
            lookback_sessions=1000 if request.interval == "1w" else 500,
            include_bars=True,
        )
        if request.daily_source == "opend_forward_adjusted":
            if request.interval != "1d" or self._load_adjusted_daily is None:
                raise InputValidationError("OpenD forward-adjusted daily history is unavailable.")
            result = await self._technical.get_snapshot(query, load_daily=self._load_adjusted_daily)
            if result.data is None or result.data.price_basis != OPEND_FORWARD_ADJUSTED:
                raise InputValidationError("OpenD forward-adjusted daily history is unavailable.")
        else:
            result = await self._technical.get_snapshot(query)
        data = result.data
        if (
            not result.ok
            or data is None
            or not data.bars
            or data.instrument_id != request.instrument_id
            or data.bars_interval != request.interval
        ):
            raise InputValidationError("No matching chart snapshot is available. Retry Open Chart.")
        snapshot = ChartSnapshotDTO(
            instrument_id=data.instrument_id,
            bars_interval=request.interval,
            bars=data.bars,
            timeframes=data.timeframes,
            price_basis=data.price_basis,
            as_of=data.as_of,
            algorithm_version=data.algorithm_version,
            fetched_at=result.fetched_at,
            freshness=str(result.freshness),
            sources=result.sources,
            warnings=result.warnings,
            degraded=result.degraded,
        )
        if len(_canonical(snapshot.model_dump(mode="json"))) > MAX_BODY - 3000:
            raise InputValidationError(
                "This source snapshot exceeds the version size limit; it was not truncated."
            )
        return self._stage(
            ChartScope(instrument_id=request.instrument_id, subject_id=request.subject_id), snapshot
        )

    def _read_body(self, entry: JournalEntry, scope: ChartScope) -> ChartVersionBody:
        if (
            entry.entry_type != JournalEntryType.NOTE
            or TAG not in entry.topic_tags
            or entry.subject_id != scope.subject_id
            or entry.instrument_ids != (scope.instrument_id,)
        ):
            raise InputValidationError(
                "This drawing version does not belong to the exact chart scope."
            )
        try:
            body = ChartVersionBody.model_validate_json(entry.body_markdown)
        except ValueError:
            raise InputValidationError(
                "This drawing version has an unsupported or invalid record."
            ) from None
        if (
            body.instrument_id != scope.instrument_id
            or body.subject_id != scope.subject_id
            or body.snapshot.instrument_id != scope.instrument_id
            or body.parent_journal_id != entry.supersedes_journal_id
        ):
            raise InputValidationError("Stored drawing scope or parent is inconsistent.")
        self._validate_canvas(body.snapshot, body.drawings, body.cutoff)
        return body

    @staticmethod
    def _validate_canvas(snapshot, drawings, cutoff) -> None:  # type: ignore[no-untyped-def]
        limitations = {
            code
            for frame in snapshot.timeframes
            if frame.smart_money
            for code in frame.smart_money.limitations
        }
        validate_drawing_canvas(
            tuple(item.to_domain() for item in drawings),
            timestamps=frozenset(bar.timestamp for bar in snapshot.bars),
            cutoff=cutoff,
            cutoff_allowed="SMC_FUTURES_DATE_LABEL_CONFIRMATION_TIME_UNKNOWN" not in limitations,
        )

    def save(self, request: ChartSaveInput) -> dict[str, object]:
        # Validate explicit review again at the application boundary, even for direct callers.
        if request.confirmed is not True or not request.authorization_note.strip():
            raise InputValidationError(
                "Explicit confirmation and an authorization note are required."
            )
        scope = ChartScope(instrument_id=request.instrument_id, subject_id=request.subject_id)
        key = request.idempotency_key.strip()
        request_json = self._redactor.redact_text(_canonical(request.model_dump(mode="json")))
        fingerprint = hashlib.sha256(request_json.encode()).hexdigest()
        with self._uow_factory() as uow:
            existing = uow.journal.get_by_idempotency_key(key)
            if existing is not None:
                body = self._read_body(existing, scope)
                if body.request_sha256 != fingerprint:
                    raise DuplicateIdempotencyKey(
                        "The save key already belongs to a different drawing payload."
                    )
                return self._receipt(existing, body)
        prepared = self._get_prepared(request.preparation_id, scope)
        if request.parent_journal_id is not None:
            with self._uow_factory() as uow:
                self._read_body(uow.journal.get(request.parent_journal_id), scope)
        self._validate_canvas(prepared.snapshot, request.drawings, request.cutoff)
        body = ChartVersionBody(
            instrument_id=scope.instrument_id,
            subject_id=scope.subject_id,
            request_sha256=fingerprint,
            authorization_note=self._redactor.redact_text(request.authorization_note),
            snapshot=prepared.snapshot,
            drawings=request.drawings,
            cutoff=request.cutoff,
            parent_journal_id=request.parent_journal_id,
        )
        encoded = self._redactor.redact_text(_canonical(body.model_dump(mode="json")))
        if len(encoded) > MAX_BODY:
            raise InputValidationError(
                "This version exceeds 200,000 characters. Reduce drawings or annotation text; "
                "nothing was saved."
            )
        # Ensure redaction cannot silently corrupt the self-contained structured record.
        ChartVersionBody.model_validate_json(encoded)
        result = self._journal.append_chart_version(
            subject_id=scope.subject_id,
            title=f"Chart drawings · {scope.instrument_id} · {prepared.snapshot.bars_interval}",
            body_markdown=encoded,
            instrument_id=scope.instrument_id,
            parent_journal_id=request.parent_journal_id,
            idempotency_key=key,
        )
        if not result.ok or result.data is None:
            code = result.errors[0].code if result.errors else "SAVE_FAILED"
            raise InputValidationError(
                f"Drawing version was not confirmed ({code}). "
                "Retry the same save to check its receipt."
            )
        with self._uow_factory() as uow:
            saved = uow.journal.get(result.data.journal_id)
            return self._receipt(saved, self._read_body(saved, scope))

    @staticmethod
    def _receipt(entry: JournalEntry, body: ChartVersionBody) -> dict[str, object]:
        return {
            "journal_id": entry.journal_id,
            "created_at": entry.created_at.isoformat(),
            "parent_journal_id": entry.supersedes_journal_id,
            "drawing_count": len(body.drawings),
            "interval": body.snapshot.bars_interval,
            "snapshot_as_of": body.snapshot.as_of.isoformat(),
            "price_basis": body.snapshot.price_basis,
            "cutoff": body.cutoff.isoformat() if body.cutoff else None,
        }

    def list_versions(
        self, scope: ChartScope, *, limit: int = 20, offset: int = 0
    ) -> dict[str, object]:
        if not 1 <= limit <= 50 or not 0 <= offset <= 10000:
            raise InputValidationError("Invalid chart history page.")
        with self._uow_factory() as uow:
            entries = uow.journal.list_chart_versions(
                instrument_id=scope.instrument_id,
                subject_id=scope.subject_id,
                limit=limit + 1,
                offset=offset,
            )
            items = [
                self._receipt(entry, self._read_body(entry, scope)) for entry in entries[:limit]
            ]
        return {"items": items, "has_more": len(entries) > limit, "offset": offset, "limit": limit}

    def get_version(self, journal_id: str, scope: ChartScope) -> dict[str, object]:
        with self._uow_factory() as uow:
            entry = uow.journal.get(journal_id)
            body = self._read_body(entry, scope)
        return {
            **self._receipt(entry, body),
            **self._stage(scope, body.snapshot),
            "drawings": [item.model_dump(mode="json") for item in body.drawings],
        }

    def decision_archive(self, request: DecisionChartQuery) -> dict[str, object]:
        """Read an owner's saved chart for comparison without staging an editable chart."""
        now = self._clock.now()
        scope = ChartScope(
            instrument_id=request.instrument_id,
            subject_id=request.subject_id if request.library == "subject" else None,
        )
        with self._uow_factory() as uow:
            decision = uow.decisions.get(request.decision_id)
            if (
                decision.decision_id != request.decision_id
                or decision.subject_id != request.subject_id
                or not decision.decided_at <= decision.recorded_at <= now
            ):
                raise InputValidationError("Decision and chart scope do not match.")
            if decision.primary_instrument_id != request.instrument_id:
                plan, _ = resolve_decision_trade_plan(uow, decision)
                if request.library != "instrument" or plan is None or not any(
                    condition.instrument_id == request.instrument_id
                    for condition in plan.conditions
                ):
                    raise InputValidationError("Decision and chart scope do not match.")
            as_of = request.through or now
            if not decision.recorded_at <= as_of <= now:
                raise InputValidationError("The chart read time is outside the available period.")
            bound = decision.decided_at if request.window == "cutoff" else as_of
            context = {
                "scope": request.model_dump(mode="json"),
                "cutoff": decision.decided_at.isoformat(),
                "as_of": as_of.isoformat(),
            }
            if request.journal_id:
                entry = uow.journal.get(request.journal_id)
                if entry.journal_id != request.journal_id or entry.created_at > bound:
                    raise InputValidationError(
                        "This archive is unavailable in the selected period."
                    )
                body = self._read_body(entry, scope)
                if not self._archived_by(body, entry.created_at):
                    raise InputValidationError("The stored snapshot time cannot be verified.")
                return {
                    **context,
                    "version": {
                        **self._receipt(entry, body),
                        "snapshot": body.snapshot.model_dump(mode="json"),
                        "drawings": [drawing.model_dump(mode="json") for drawing in body.drawings],
                    },
                }
            entries = uow.journal.list_chart_versions(
                instrument_id=scope.instrument_id,
                subject_id=scope.subject_id,
                limit=11,
                offset=request.offset,
                recorded_by=bound,
            )
            items = []
            partial = False
            for entry in entries[:10]:
                try:
                    body = self._read_body(entry, scope)
                    if entry.created_at <= bound and self._archived_by(body, entry.created_at):
                        items.append(self._receipt(entry, body))
                    else:
                        partial = True
                except TradingPartnerError:
                    partial = True
            return {**context, "items": items, "partial": partial, "has_more": len(entries) > 10}

    @staticmethod
    def _archived_by(body: ChartVersionBody, saved: datetime) -> bool:
        snapshot = body.snapshot
        times = [
            snapshot.as_of,
            snapshot.fetched_at,
            *(source.retrieved_at for source in snapshot.sources if source.retrieved_at),
        ]
        data_times = [
            *(bar.timestamp for bar in snapshot.bars),
            *(frame.bar_as_of for frame in snapshot.timeframes),
        ]
        if body.cutoff:
            data_times.append(body.cutoff)
        return all(
            at.tzinfo is not None and at.utcoffset() is not None and at <= saved for at in times
        ) and all(
            at.tzinfo is not None and at.utcoffset() is not None and at <= snapshot.as_of
            for at in data_times
        )
