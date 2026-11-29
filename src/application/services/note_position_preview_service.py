"""Read-only Console adjustment context bound to one exact FULL note revision."""

import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.services.account_service import saved_accounts_at_date
from application.services.note_instrument_scope import note_instrument_id
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage
from domain.instruments.models import Instrument
from domain.portfolio.models import AccountSnapshot
from domain.portfolio.position_preview import account_projection, calculate_position_preview
from domain.portfolio.staged_position_preview import (
    PositionStage,
    calculate_staged_position_preview,
)


@dataclass(frozen=True, slots=True)
class NotePositionSource:
    snapshot_id: str
    instrument_id: str
    account_ref: str
    provider: str
    environment: str
    currency: str
    account_as_of: datetime
    fetched_at: datetime


_POSITION_REFERENCE = r"笔记版本：(?P<revision>[^；\n]+)；标的：(?P<instrument>[^\n]+)\n"
_SNAPSHOT_REFERENCE = (
    r"(?P<snapshot>[^；\n]+)；(?:账户)?截至：(?P<as_of>[^；\n]+)"
    r"；读取时间：(?P<fetched>[^；\n]+)"
)
_POSITION_SOURCES = (
    re.compile(
        r"^A1 仓位调整预览（个人可编辑记录）\n" + _POSITION_REFERENCE
        + r"账户：(?P<account>[^\n]+?) / (?P<provider>[^/\n]+) / (?P<currency>[^；\n]+)"
        + r"；环境：(?P<environment>[^\n]+)\n快照：" + _SNAPSHOT_REFERENCE + r"$",
        re.MULTILINE,
    ),
    re.compile(
        r"^A3 顺序分阶段仓位假设（个人可编辑记录，未执行）\n" + _POSITION_REFERENCE
        + r"原始账户：(?P<provider>[^/\n]+) / 环境：(?P<environment>[^/\n]+) / "
        + r"(?P<account>[^\n]+?) / (?P<currency>[^\n]+)\n原始快照："
        + _SNAPSHOT_REFERENCE + r"；持仓覆盖：[^\n]+$",
        re.MULTILINE,
    ),
)


def cited_position_sources(body: str, revision_id: str) -> tuple[NotePositionSource, ...]:
    sources: dict[str, set[NotePositionSource]] = {}
    for pattern in _POSITION_SOURCES:
        for match in pattern.finditer(body):
            if match["revision"] != revision_id:
                continue
            try:
                as_of = datetime.fromisoformat(match["as_of"])
                fetched = datetime.fromisoformat(match["fetched"])
            except ValueError:
                continue
            if as_of.tzinfo is None or fetched.tzinfo is None:
                continue
            source = NotePositionSource(
                match["snapshot"], match["instrument"], match["account"], match["provider"],
                match["environment"], match["currency"], as_of, fetched,
            )
            sources.setdefault(source.snapshot_id, set()).add(source)
    return tuple(next(iter(matches)) for matches in sources.values() if len(matches) == 1)


class NotePositionPreviewService:
    def __init__(
        self,
        notes: ExternalNoteRepository,
        snapshots: AccountSnapshotRepository,
        instruments: Callable[[], InstrumentUnitOfWork],
        clock: Clock,
    ) -> None:
        self._notes = notes
        self._snapshots = snapshots
        self._instruments = instruments
        self._clock = clock

    def _instrument(self, revision_id: str) -> Instrument:
        revision = self._notes.revision_by_id(revision_id)
        if (
            revision is None
            or revision.observed_at > self._clock.now()
            or revision.coverage is not NoteCoverage.FULL
        ):
            raise DataContractError("An available exact FULL note revision is required")
        identity = self._notes.get(revision.note_id)
        if identity is None or identity.source != "MOOMOO_NOTE":
            raise DataContractError("An exact note instrument mapping is required")
        instrument_id = note_instrument_id(
            identity.primary_instrument_id, revision.related_provider_codes, self._instruments,
        )
        if instrument_id is None:
            raise DataContractError("An exact note instrument mapping is required")
        with self._instruments() as uow:
            instrument = uow.instruments.get_by_id(instrument_id)
        if (
            instrument is None
            or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF}
            or instrument.market not in {Market.US, Market.A_SHARE}
        ):
            raise DataContractError("Note instrument is outside the stock/ETF preview scope")
        return instrument

    def context(self, revision_id: str, through: date | None = None) -> dict[str, Any]:
        instrument = self._instrument(revision_id)
        now = self._clock.now()
        snapshots = saved_accounts_at_date(self._snapshots, through, now)
        return {
            "note_revision_id": revision_id,
            "instrument_id": instrument.instrument_id,
            "currency": instrument.currency,
            "accounts": [account_projection(snapshot, instrument) for snapshot in snapshots],
            "as_of": now,
            "execution_effect": False,
            "basis": (
                "SAVED_ACCOUNT_SNAPSHOTS_VISIBLE_THROUGH_UTC_DATE"
                if through is not None else "LATEST_DURABLE_ACCOUNT_SNAPSHOTS_NO_REFRESH"
            ),
            **({"through": through} if through is not None else {}),
        }

    def _other_account_holds(self, snapshot: AccountSnapshot, instrument_id: str) -> bool:
        return any(
            (other.provider, other.environment, other.account_ref)
            != (snapshot.provider, snapshot.environment, snapshot.account_ref)
            and any(p.instrument_id == instrument_id for p in other.positions)
            for other in self._snapshots.latest_accounts(visible_through=snapshot.fetched_at)
        )

    def saved_source(
        self, revision_id: str, reference: NotePositionSource, *, saved_at: datetime,
    ) -> dict[str, Any]:
        instrument = self._instrument(revision_id)
        snapshot = self._snapshots.get_account(reference.snapshot_id)
        if (
            instrument.instrument_id != reference.instrument_id or snapshot is None
            or max(snapshot.account_as_of, snapshot.fetched_at) > saved_at
            or NotePositionSource(
                snapshot.snapshot_id, instrument.instrument_id, snapshot.account_ref,
                snapshot.provider.value, snapshot.environment.value, snapshot.base_currency,
                snapshot.account_as_of, snapshot.fetched_at,
            ) != reference
        ):
            raise DataContractError("The cited saved account source is unavailable")
        return account_projection(snapshot, instrument)

    def preview(
        self,
        revision_id: str,
        *,
        snapshot_id: str,
        instrument_id: str,
        price: Decimal,
        target_percent: Decimal,
        stress_price: Decimal | None,
    ) -> dict[str, Any]:
        instrument = self._instrument(revision_id)
        if instrument.instrument_id != instrument_id:
            raise DataContractError("Note instrument mapping changed; reload its context")
        snapshot = self._snapshots.get_account(snapshot_id)
        if snapshot is None:
            raise DataContractError("The selected exact account snapshot is unavailable")
        result = calculate_position_preview(
            snapshot,
            instrument,
            price=price,
            target_percent=target_percent,
            stress_price=stress_price,
            now=self._clock.now(),
        )
        result["note_revision_id"] = revision_id
        # Other accounts are scope context only; never aggregate values or quantities.
        if self._other_account_holds(snapshot, instrument_id):
            result["warning_codes"].append("OTHER_ACCOUNT_POSITIONS_EXCLUDED")
        return result

    def staged_preview(
        self,
        revision_id: str,
        *,
        snapshot_id: str,
        instrument_id: str,
        stages: tuple[PositionStage, ...],
    ) -> dict[str, Any]:
        instrument = self._instrument(revision_id)
        if instrument.instrument_id != instrument_id:
            raise DataContractError("Note instrument mapping changed; reload its context")
        snapshot = self._snapshots.get_account(snapshot_id)
        if snapshot is None:
            raise DataContractError("The selected exact account snapshot is unavailable")
        result = calculate_staged_position_preview(
            snapshot, instrument, stages=stages, now=self._clock.now()
        )
        result["note_revision_id"] = revision_id
        if self._other_account_holds(snapshot, instrument_id):
            result["warning_codes"].append("OTHER_ACCOUNT_POSITIONS_EXCLUDED")
        return result
