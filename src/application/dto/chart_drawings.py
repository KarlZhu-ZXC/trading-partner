"""Closed, exact chart-version contracts for the local Console."""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from application.dto.market import MarketBarDTO
from application.dto.technical import TechnicalTimeframeDTO
from application.dto.tool_envelope import SourceReference, WarningInfo
from domain.common.errors import TradingPartnerError
from domain.common.time import require_aware_datetime
from domain.technical.chart_drawings import DrawingPoint, UserDrawing


class ClosedModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ChartScope(ClosedModel):
    instrument_id: str = Field(min_length=1, max_length=160)
    subject_id: str | None = Field(default=None, min_length=1, max_length=128)


class ChartPrepareInput(ChartScope):
    interval: Literal["1d", "1w"] = "1d"
    daily_source: Literal["configured", "opend_forward_adjusted"] = "configured"


class ChartLiquiditySessionInput(ChartScope):
    preparation_id: str = Field(min_length=1, max_length=128)
    level_index: int = Field(ge=0, strict=True)
    event_index: int = Field(ge=0, strict=True)
    cutoff: AwareDatetime | None = None


class DecisionChartQuery(ClosedModel):
    subject_id: str = Field(min_length=1, max_length=128)
    decision_id: str = Field(min_length=1, max_length=128)
    instrument_id: str = Field(min_length=1, max_length=160)
    library: Literal["subject", "instrument"] = "subject"
    window: Literal["cutoff", "followup"]
    offset: int = Field(default=0, ge=0, le=10000)
    journal_id: str | None = Field(default=None, min_length=1, max_length=128)
    through: AwareDatetime | None = None


class ChartPointDTO(ClosedModel):
    timestamp: datetime
    value: str = Field(min_length=1, max_length=48)

    @model_validator(mode="after")
    def check(self) -> Self:
        try:
            DrawingPoint(self.timestamp, self.value)
        except TradingPartnerError as exc:
            raise ValueError(str(exc)) from exc
        return self


class ChartDrawingDTO(ClosedModel):
    tool: Literal[
        "segment",
        "horizontalStraightLine",
        "priceChannelLine",
        "parallelStraightLine",
        "fibonacciLine",
        "brush",
        "simpleAnnotation",
    ]
    points: tuple[ChartPointDTO, ...] = Field(min_length=1, max_length=500)
    annotation: str = Field(default="", max_length=500)

    def to_domain(self) -> UserDrawing:
        return UserDrawing(
            self.tool,
            tuple(DrawingPoint(p.timestamp, p.value) for p in self.points),
            self.annotation,
        )

    @model_validator(mode="after")
    def check(self) -> Self:
        try:
            self.to_domain()
        except TradingPartnerError as exc:
            raise ValueError(str(exc)) from exc
        return self


class ChartSaveInput(ChartScope):
    preparation_id: str = Field(min_length=1, max_length=128)
    drawings: tuple[ChartDrawingDTO, ...] = Field(max_length=100)
    cutoff: datetime | None = None
    parent_journal_id: str | None = Field(default=None, min_length=1, max_length=128)
    confirmed: Literal[True]
    authorization_note: str = Field(min_length=1, max_length=500)
    idempotency_key: str = Field(min_length=1, max_length=128)

    @field_validator("confirmed", mode="before")
    @classmethod
    def explicit_confirmation(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit true confirmation is required")
        return value

    @field_validator("cutoff")
    @classmethod
    def aware(cls, value: datetime | None) -> datetime | None:
        if value is not None:
            require_aware_datetime(value, field_name="cutoff")
        return value

    @field_validator("authorization_note", "idempotency_key")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A nonblank value is required")
        return value


class ChartSnapshotDTO(ClosedModel):
    instrument_id: str
    bars_interval: Literal["1d", "1w"]
    bars: tuple[MarketBarDTO, ...] = Field(min_length=1, max_length=1000)
    timeframes: tuple[TechnicalTimeframeDTO, ...]
    price_basis: str
    as_of: datetime
    algorithm_version: str
    fetched_at: datetime
    freshness: str
    sources: tuple[SourceReference, ...]
    warnings: tuple[WarningInfo, ...]
    degraded: bool
    historically_validated: Literal[False] = False


class ChartVersionBody(ChartScope):
    format_version: Literal["chart_drawings_v1"] = "chart_drawings_v1"
    request_sha256: str
    authorization_note: str
    snapshot: ChartSnapshotDTO
    drawings: tuple[ChartDrawingDTO, ...]
    cutoff: datetime | None
    parent_journal_id: str | None
