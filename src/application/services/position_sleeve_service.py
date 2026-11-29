"""Reviewed sleeve ownership over durable account facts and append-only Journal versions."""

import hashlib
import json
import secrets
from collections.abc import Callable
from dataclasses import asdict
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from threading import RLock
from typing import Any

from pydantic import ValidationError

from application.dto.account_transactions import AccountTransactionDTO
from application.dto.position_sleeves import (
    SleeveDocument,
    SleevePreviewInput,
    SleeveSaveInput,
    SleeveSourceInput,
    SleeveSourceItemInput,
)
from application.ports.account_snapshot_repository import AccountSnapshotRepository
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.clock import Clock
from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from application.ports.secret_redactor import SecretRedactor
from application.services._research_support import UowFactory
from application.services.account_cash_flow_coverage import (
    coverage_by_account,
    coverage_spans,
    first_coverage_gap,
)
from application.services.account_service import saved_accounts_at_date
from application.services.journal_service import JournalService
from domain.attribution.models import PositionBasisCheckpoint
from domain.common.enums import AssetType, Market
from domain.common.errors import DataContractError, IdempotencyConflict
from domain.portfolio.enums import (
    AccountEnvironment,
    AccountPositionSide,
)
from domain.portfolio.enums import (
    AccountTransactionKind as Kind,
)
from domain.portfolio.models import AccountSnapshot, AccountTransaction
from domain.portfolio.sleeves import project_sleeves
from domain.research.models import JournalEntry
from domain.research.validation import JOURNAL_BODY_MAX

_TAG = "sleeve_ledger_v1"
_HEADER = "# Position sleeve ledger\n\n```json\n"
_UNRESOLVED_ACTIVITY_KINDS = (Kind.CORPORATE_ACTION, Kind.TRANSFER, Kind.OTHER)
type _Preview = tuple[
    datetime, SleevePreviewInput, dict[str, Any], dict[str, Any], str,
]


def _digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def _decode(entry: JournalEntry, now: datetime) -> dict[str, Any]:
    if (
        entry.created_at > now or entry.subject_id is not None
        or entry.authored_by != "user" or entry.confirmed_by != "user"
        or _TAG not in entry.topic_tags or not entry.body_markdown.startswith(_HEADER)
        or not entry.body_markdown.endswith("\n```")
    ):
        raise DataContractError("The saved sleeve version is unavailable")
    try:
        document = SleeveDocument.model_validate_json(entry.body_markdown[len(_HEADER):-4])
    except ValidationError:
        raise DataContractError("The saved sleeve version could not be decoded") from None
    if document.expected_version_id != entry.supersedes_journal_id:
        raise DataContractError("Sleeve predecessor identity differs from its stored version")
    return {"version_id": entry.journal_id, "created_at": entry.created_at.isoformat(),
            "document": document.model_dump(mode="json")}


class PositionSleeveService:
    def __init__(
        self, snapshots: AccountSnapshotRepository, transactions: AccountTransactionRepository,
        instruments: Callable[[], InstrumentUnitOfWork], uow: UowFactory,
        journal: JournalService, clock: Clock, redactor: SecretRedactor,
        checkpoints: tuple[PositionBasisCheckpoint, ...] = (),
    ) -> None:
        self._snapshots, self._transactions = snapshots, transactions
        self._instruments = instruments
        self._uow, self._journal, self._clock, self._checkpoints = uow, journal, clock, checkpoints
        self._redactor = redactor
        self._previews: dict[str, _Preview] = {}
        self._lock = RLock()

    @staticmethod
    def _account(snapshot: AccountSnapshot) -> dict[str, str]:
        return {"provider": snapshot.provider.value, "environment": snapshot.environment.value,
                "account_ref": snapshot.account_ref}

    def _head(self, scope_hash: str) -> dict[str, Any] | None:
        with self._uow() as uow:
            rows = uow.journal.list_tagged_notes(
                _TAG, scope_tag="sleeve-scope:" + scope_hash, heads_only=True, limit=2,
            )
        if len(rows) > 1:
            raise DataContractError("The sleeve ledger has conflicting heads")
        return _decode(rows[0], self._clock.now()) if rows else None

    def context(self, through: date | None = None) -> dict[str, Any]:
        now = self._clock.now()
        cutoff = min(now, datetime.combine(through, time.max, UTC)) if through else now
        choices = []
        unavailable = 0
        for snapshot in saved_accounts_at_date(self._snapshots, through, now):
            if (
                snapshot.environment is not AccountEnvironment.REAL
                or snapshot.account_as_of > now
                or snapshot.fetched_at > now
            ):
                continue
            identifiers = {p.instrument_id for p in snapshot.positions
                           if p.side is AccountPositionSide.LONG}
            saved_currencies: dict[str, str] = {}
            with self._uow() as uow:
                offset = 0
                while True:
                    rows = uow.journal.list_tagged_notes(
                        _TAG, scope_tag="sleeve-account:" + _digest(self._account(snapshot)),
                        heads_only=through is None, limit=100, offset=offset,
                        recorded_by=cutoff if through is not None else None,
                    )
                    for row in rows:
                        try:
                            scope = _decode(row, cutoff)["document"]["source"]["scope"]
                            identifiers.add(scope["instrument_id"])
                            saved_currencies.setdefault(scope["instrument_id"], scope["currency"])
                        except DataContractError:
                            unavailable += 1
                    if len(rows) < 100:
                        break
                    offset += 100
            for instrument_id in sorted(identifiers):
                if not instrument_id.startswith((
                    "equity:US:", "equity:A_SHARE:", "etf:US:", "etf:A_SHARE:",
                )):
                    continue
                positions = [p for p in snapshot.positions if p.instrument_id == instrument_id]
                if (
                    len(positions) > 1
                    or any(p.side is not AccountPositionSide.LONG for p in positions)
                    or not positions and snapshot.degraded
                ):
                    unavailable += 1
                    continue
                scope = self._account(snapshot) | {
                    "instrument_id": instrument_id,
                    "currency": (
                        positions[0].currency if positions else saved_currencies[instrument_id]
                    ),
                }
                choices.append({
                    "scope": scope, "scope_hash": _digest(scope),
                    "snapshot_id": snapshot.snapshot_id,
                    "as_of": snapshot.account_as_of.isoformat(),
                    "quantity": positions[0].quantity if positions else Decimal(0),
                })
        return {"items": choices, "unavailable_count": unavailable,
                "observed_at": now, "execution_effect": False,
                **({"through": through} if through is not None else {})}

    def _source(self, body: SleeveSourceInput) -> tuple[
        dict[str, Any], tuple[AccountTransaction, ...], PositionBasisCheckpoint | None,
        dict[str, datetime] | None,
    ]:
        snapshot = self._snapshots.get_account(body.snapshot_id)
        now = self._clock.now()
        if (
            snapshot is None or snapshot.environment is not AccountEnvironment.REAL
            or snapshot.account_as_of > now or snapshot.fetched_at > now
        ):
            raise DataContractError("An exact visible real-account snapshot is required")
        with self._instruments() as uow:
            instrument = uow.instruments.get_by_id(body.instrument_id)
        if instrument is None or instrument.asset_type not in {AssetType.EQUITY, AssetType.ETF} or (
            instrument.market not in {Market.US, Market.A_SHARE}
        ):
            raise DataContractError("Choose a saved US or A-share stock or ETF")
        positions = [p for p in snapshot.positions if p.instrument_id == body.instrument_id]
        if len(positions) > 1 or any(p.side is not AccountPositionSide.LONG for p in positions):
            raise DataContractError("An unambiguous long position is required")
        if not positions and snapshot.degraded:
            raise DataContractError("This snapshot cannot establish a zero position")
        position = positions[0] if positions else None
        currency = position.currency if position else instrument.currency
        scope = self._account(snapshot) | {"instrument_id": body.instrument_id,
                                           "currency": currency}
        checkpoints = [c for c in self._checkpoints if (
            c.provider is snapshot.provider and c.account_ref == snapshot.account_ref
            and c.instrument_id == body.instrument_id and c.currency == currency
            and c.effective_at <= snapshot.account_as_of
        )]
        checkpoint = max(checkpoints, key=lambda c: c.effective_at, default=None)
        rows = self._transactions.list(
            providers=(snapshot.provider,), account_refs=(snapshot.account_ref,),
            instrument_ids=(body.instrument_id,),
            start=checkpoint.effective_at if checkpoint else None, end=snapshot.account_as_of,
            limit=2001,
        )
        unscoped = self._transactions.list(
            providers=(snapshot.provider,), account_refs=(snapshot.account_ref,),
            kinds=_UNRESOLVED_ACTIVITY_KINDS,
            start=checkpoint.effective_at if checkpoint else None,
            end=snapshot.account_as_of, limit=2001,
        )
        if len(rows) > 2000 or len(unscoped) > 2000:
            raise DataContractError("The saved activity window exceeds this ledger's source bound")
        if any(r.currency != currency for r in rows):
            raise DataContractError("Saved activities have an incompatible currency")
        unidentified = (
            r for r in unscoped if r.instrument_id is None
            and (r.kind is Kind.CORPORATE_ACTION or r.is_unresolved_security_movement)
        )
        rows = tuple(sorted((*rows, *unidentified),
                            key=lambda r: (r.occurred_at, r.provider_transaction_id)))
        if len(rows) > 2000:
            raise DataContractError("The saved activity window exceeds this ledger's source bound")
        start = checkpoint.effective_at if checkpoint else min(
            (r.occurred_at for r in rows), default=snapshot.account_as_of,
        )
        receipts = self._transactions.list_coverage(
            providers=(snapshot.provider,), account_refs=(snapshot.account_ref,),
            start=start, end=snapshot.account_as_of, limit=None,
        )
        eligible = coverage_by_account(receipts, now).get(
            (snapshot.provider, snapshot.account_ref), [],
        )
        spans = coverage_spans(eligible, {Kind.TRADE, *_UNRESOLVED_ACTIVITY_KINDS})
        gap = first_coverage_gap(spans, start, snapshot.account_as_of)
        source = {
            "scope": scope, "scope_hash": _digest(scope), "snapshot_id": snapshot.snapshot_id,
            "as_of": snapshot.account_as_of.isoformat(), "fetched_at": snapshot.fetched_at,
            "quantity": position.quantity if position else Decimal(0),
            "source_start": start.isoformat(), "activity_count": len(rows),
            "receipt_ids": [r.receipt_id for r in eligible], "coverage_complete": gap is None,
            "checkpoint_id": checkpoint.checkpoint_id if checkpoint else None,
            "snapshot_warnings": snapshot.warning_codes,
        }
        source["fingerprint"] = _digest({
            "source": source, "activities": [asdict(r) for r in rows],
            "checkpoint": asdict(checkpoint) if checkpoint else None,
        })
        return source, rows, checkpoint, gap

    def read(self, body: SleeveSourceInput) -> dict[str, Any]:
        source, rows, checkpoint, gap = self._source(body)
        return {"source": source, "latest_version": self._head(source["scope_hash"]),
                "first_coverage_gap": gap,
                "source_projection": project_sleeves(
                    rows, (), end=datetime.fromisoformat(source["as_of"]),
                    expected_quantity=source["quantity"], checkpoint=checkpoint,
                    basis_verified=gap is None and checkpoint is not None,
                )}

    def source_item(self, body: SleeveSourceItemInput) -> dict[str, Any]:
        source, rows, checkpoint, _ = self._source(body)
        if (source["scope_hash"], source["fingerprint"]) != (body.scope_hash, body.fingerprint):
            raise DataContractError("The saved sleeve source has changed")
        if body.role == "checkpoint":
            if checkpoint is None or checkpoint.checkpoint_id != body.source_id:
                raise DataContractError("The exact opening checkpoint is unavailable")
            facts = asdict(checkpoint)
        else:
            item = next((
                row for row in rows if row.kind is Kind.TRADE
                and row.provider_transaction_id == body.source_id
                and row.side == body.role
            ), None)
            if item is None:
                raise DataContractError("The exact sleeve fill is unavailable")
            facts = AccountTransactionDTO.from_domain(item).model_dump(mode="json")
        return {**body.model_dump(), "facts": facts, "execution_effect": False}

    def preview(self, body: SleevePreviewInput) -> dict[str, Any]:
        source, rows, checkpoint, gap = self._source(body)
        needs_source = body.source_fingerprint is not None or (
            body.opening_position_zero and checkpoint is None
        )
        if needs_source and body.source_fingerprint != source["fingerprint"]:
            raise DataContractError("Read the current sleeve source before previewing")
        head = self._head(source["scope_hash"])
        if (head["version_id"] if head else None) != body.expected_version_id:
            raise DataContractError("The current sleeve version changed. Read its source again")
        if head and datetime.fromisoformat(head["document"]["source"]["as_of"]) > (
            datetime.fromisoformat(source["as_of"])
        ):
            raise DataContractError("A current sleeve revision requires a current source window")
        projection = project_sleeves(
            rows, tuple(t.to_domain() for t in body.transfers),
            end=datetime.fromisoformat(source["as_of"]), expected_quantity=source["quantity"],
            checkpoint=checkpoint,
            basis_verified=gap is None and (checkpoint is not None or body.opening_position_zero),
        )
        now = self._clock.now()
        token = secrets.token_urlsafe(24)
        slot = "sleeve:" + _digest([source["scope_hash"], body.expected_version_id])
        with self._lock:
            self._previews = {k: v for k, v in self._previews.items() if v[0] > now}
            if len(self._previews) >= 24:
                self._previews.pop(next(iter(self._previews)))
            self._previews[token] = (now + timedelta(minutes=30), body, source, projection, slot)
        return {"preview_token": token, "slot_key": slot, "source": source,
                "projection": projection, "expires_at": now + timedelta(minutes=30)}

    def receipt(self, slot_key: str, request_id: str) -> dict[str, Any]:
        with self._uow() as uow:
            entry = uow.journal.get_by_idempotency_key(slot_key)
        if entry is None:
            return {"status": "NOT_FOUND", "version": None}
        version = _decode(entry, self._clock.now())
        matched = version["document"]["request_id"] == request_id
        return {"status": "RECORDED" if matched else "CONFLICT",
                "version": version if matched else None}

    def save(self, body: SleeveSaveInput) -> dict[str, Any]:
        digest = _digest(body.model_dump(mode="json"))
        receipt = self.receipt(body.slot_key, body.request_id)
        if receipt["status"] == "CONFLICT":
            raise DataContractError("Another sleeve request already owns this predecessor")
        if receipt["version"]:
            saved_version: dict[str, Any] = receipt["version"]
            if saved_version["document"]["save_digest"] != digest:
                raise IdempotencyConflict("The sleeve request was retried with different inputs")
            return saved_version
        with self._lock:
            prepared = self._previews.get(body.preview_token)
        if prepared is None or prepared[0] <= self._clock.now():
            raise DataContractError("Sleeve preview expired. Review a fresh projection")
        _, inputs, source, projection, slot = prepared
        if slot != body.slot_key or not projection["reconciled"]:
            raise DataContractError("The preview does not reconcile to this exact position")
        fresh, _, _, _ = self._source(inputs)
        if fresh["fingerprint"] != source["fingerprint"]:
            raise DataContractError("Saved account facts changed after preview")
        head = self._head(source["scope_hash"])
        if (head["version_id"] if head else None) != inputs.expected_version_id:
            raise DataContractError("The current sleeve version changed after preview")
        document = SleeveDocument(
            scope_hash=source["scope_hash"], source=source, transfers=inputs.transfers,
            opening_position_zero=inputs.opening_position_zero, projection=projection,
            expected_version_id=inputs.expected_version_id, request_id=body.request_id,
            save_digest=digest,
            authorization_note=self._redactor.redact_text(body.authorization_note),
        )
        body_markdown = _HEADER + document.model_dump_json() + "\n```"
        if len(body_markdown) > JOURNAL_BODY_MAX:
            # Keep the lot breakdown when the monetary detail exceeds Journal capacity.
            compact_projection = {**projection, "sale_batches": [
                {**{key: value for key, value in batch.items() if key != "realized_by_sleeve"},
                 "pieces": [{key: value for key, value in piece.items() if key != "cost_basis"}
                            for piece in batch["pieces"]]}
                for batch in projection["sale_batches"]
            ]}
            document = document.model_copy(update={"projection": compact_projection})
            body_markdown = _HEADER + document.model_dump_json() + "\n```"
            if len(body_markdown) > JOURNAL_BODY_MAX:
                document = document.model_copy(update={"projection": {
                    key: value for key, value in projection.items() if key != "sale_batches"
                }})
                body_markdown = _HEADER + document.model_dump_json() + "\n```"
        result = self._journal.append_sleeve_ledger(
            body_markdown=body_markdown,
            instrument_id=source["scope"]["instrument_id"],
            scope_tag="sleeve-scope:" + source["scope_hash"],
            account_tag="sleeve-account:" + _digest({
                k: source["scope"][k] for k in ("provider", "environment", "account_ref")
            }), parent_id=inputs.expected_version_id, slot_key=slot,
        )
        if not result.ok or result.data is None:
            raise DataContractError("The exact sleeve request could not be saved")
        with self._uow() as uow:
            return _decode(uow.journal.get(result.data.journal_id), self._clock.now())

    def history(
        self, scope_hash: str, offset: int = 0, as_of: datetime | None = None,
    ) -> dict[str, Any]:
        now = self._clock.now()
        cutoff = min(as_of, now) if as_of is not None else now
        with self._uow() as uow:
            entries = uow.journal.list_tagged_notes(
                _TAG, scope_tag="sleeve-scope:" + scope_hash, offset=offset, limit=100,
                recorded_by=cutoff,
            )
        return {"scope_hash": scope_hash, "offset": offset, "as_of": cutoff,
                "has_more": len(entries) == 100,
                "items": [_decode(entry, cutoff) for entry in entries]}
