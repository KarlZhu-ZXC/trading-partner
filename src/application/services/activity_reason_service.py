"""Optional owner feedback. No transaction annotation, judgment or order mutation."""

import hashlib
import json
from collections import defaultdict
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from application.dto.activity_reason import ActivityReasonInput
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.clock import Clock
from application.ports.journal_repository import TaggedNoteMetadata
from application.services._research_support import UowFactory
from application.services.journal_service import JournalService
from domain.common.errors import DataContractError
from domain.portfolio.activity_review import Operation, OperationKey
from domain.portfolio.enums import AccountTransactionKind
from domain.portfolio.models import AccountTransaction
from domain.research.models import JournalEntry

type ReasonHistory = dict[str, list[dict[str, Any]]]

_TAG = "activity_reason_v1"
_PURPOSES = {
    "NEW_SIGNAL": ("新信号", "这次出现的证据与上次有什么不同？"),
    "RETRY": ("原判断重试", "上次的退出条件是否仍然成立？"),
    "HEDGE": ("对冲", "核对要保护的持仓和对冲期限。"),
    "TACTICAL": ("战术调整", "区分短期调整和长期持仓依据。"),
    "LONG_TERM": ("长期配置", "复查长期假设及其失效条件。"),
    "CHANGED_VIEW": ("判断变化", "回看改变原判断的证据是否仍有效。"),
    "RISK_REDUCTION": ("降低风险", "核对调整后剩余的风险敞口。"),
    "WITHDRAWN": ("已撤回原因", ""),
}


def _digest(*parts: object) -> str:
    return hashlib.sha256(
        json.dumps(parts, default=str, separators=(",", ":")).encode()
    ).hexdigest()


def fill_scope(fill: AccountTransaction) -> str:
    return "fill:" + _digest(*fill.transaction_key)


def _similar(fill: AccountTransaction) -> str:
    return "similar:" + _digest(
        fill.provider,
        fill.account_ref,
        fill.instrument_id,
        fill.currency,
        fill.side,
    )


def fill_fingerprint(fill: AccountTransaction) -> str:
    return _digest(fill_scope(fill), _similar(fill), fill.occurred_at, fill.quantity, fill.price)


def _reason(entry: JournalEntry | TaggedNoteMetadata) -> dict[str, Any]:
    codes = [code for code in _PURPOSES if "purpose:" + code.lower() in entry.topic_tags]
    if (
        _TAG not in entry.topic_tags
        or len(codes) != 1
        or entry.authored_by != "user"
        or entry.confirmed_by != "user"
        or entry.subject_id is not None
    ):
        raise DataContractError("Invalid activity reason receipt")
    purpose = codes[0]
    label, reminder = _PURPOSES[purpose]
    dimensions = {
        tag.split(":")[1]: tag.split(":")[2].upper()
        for tag in entry.topic_tags
        if tag.startswith("feedback:") and tag.count(":") == 2
    }
    return {
        **dimensions,
        "has_sentence": "with_sentence" in entry.topic_tags,
        "version_id": entry.journal_id,
        "purpose": purpose,
        "label": label,
        "recorded_at": entry.created_at.isoformat(),
        "reminder": reminder,
    }


class ActivityReasonService:
    def __init__(
        self,
        ledger: AccountTransactionRepository,
        uow: UowFactory,
        journal: JournalService,
        clock: Clock,
    ):
        self._ledger, self._uow, self._journal, self._clock = ledger, uow, journal, clock

    def enrich(
        self,
        operations: list[Operation],
        actions: list[dict[str, Any]],
        now: datetime,
        links: dict[OperationKey, tuple[Operation, ...]] | None = None,
    ) -> ReasonHistory:
        with self._uow() as uow:
            history = uow.journal.tagged_note_metadata(_TAG, recorded_by=now)
        versions: ReasonHistory = defaultdict(list)
        events = []
        for entry in sorted(history, key=lambda e: (e.created_at, e.journal_id)):
            (scope,) = (tag for tag in entry.topic_tags if tag.startswith("fill:"))
            (similar,) = (tag for tag in entry.topic_tags if tag.startswith("similar:"))
            saved = _reason(entry)
            versions[scope].append(saved)
            events.append((entry.created_at, scope, similar, saved))

        # Freeze the visible version at the fill. Revision flags belong to the
        # historical link, never to the saved version or the current feedback.
        today = now.astimezone(ZoneInfo("America/New_York")).date().isoformat()

        def inactive(reason: dict[str, Any]) -> bool:
            return reason.get("lesson") == "RETIRED" or reason.get("valid_through", today) < today

        active: dict[str, dict[str, None]] = defaultdict(dict)
        at_fill: dict[str, dict[str, Any]] = {}
        index = 0
        for op, row in sorted(
            zip(operations, actions, strict=True), key=lambda pair: pair[0].fills[0].occurred_at
        ):
            fill = op.fills[0]
            if op.cash_management or not fill.instrument_id:
                continue
            while index < len(events) and events[index][0] < fill.occurred_at:
                _, ref, group, saved = events[index]
                index += 1
                active[group].pop(ref, None)
                if saved["purpose"] == "WITHDRAWN":
                    at_fill.pop(ref, None)
                    continue
                head = versions[ref][-1]
                visible = saved.copy()
                if saved["version_id"] != head["version_id"]:
                    visible.update(revised=True, reminder="")
                if inactive(saved):
                    visible.update(inactive=True, reminder="")
                at_fill[ref] = visible
                if head["purpose"] != "WITHDRAWN" and not inactive(head):
                    active[group][ref] = None

            scope = fill_scope(fill)
            row["fingerprint"] = row["review_key"]
            row["reason"] = versions[scope][-1] if scope in versions else None
            prior = next(reversed(active[_similar(fill)]), None)
            if prior and prior != scope:
                row["previous_reason"] = at_fill[prior]
            for previous, link in zip(
                (links or {}).get(op.key, ()), row.get("prior_actions", ()), strict=True
            ):
                ref = fill_scope(previous.fills[0])
                if ref in at_fill:
                    link["reason_at_fill"] = at_fill[ref]
                if ref in versions:
                    head = versions[ref][-1]
                    link.update(
                        latest_purpose=head["purpose"], latest_label=head["label"],
                        latest_recorded_at=head["recorded_at"],
                    )
        return versions

    def receipt(self, digest: str) -> dict[str, Any]:
        """Look up the original request tag, including after a later correction."""
        tag = "request:" + digest
        with self._uow() as uow:
            records = uow.journal.tagged_note_metadata(tag, recorded_by=self._clock.now())
        matches = [
            entry for entry in records if _TAG in entry.topic_tags and tag in entry.topic_tags
        ]
        if len(matches) != 1:
            raise DataContractError("Unverified reason receipt")
        reason = _reason(matches[0])
        return {
            "digest": digest, "version_id": reason["version_id"],
            "recorded_at": reason["recorded_at"], "has_sentence": reason["has_sentence"],
        }

    def detail(self, version_id: str) -> dict[str, Any]:
        with self._uow() as uow:
            entry = uow.journal.get(version_id)
        if entry.created_at > self._clock.now():
            raise DataContractError("Reason is unavailable")
        info = _reason(entry)
        if info["has_sentence"]:
            info["sentence"] = entry.body_markdown.partition("\n")[2]
        return info

    def save(self, body: ActivityReasonInput) -> dict[str, Any]:
        anchor = body.anchor
        key = (anchor.provider, anchor.account_ref, anchor.provider_transaction_id)
        rows = self._ledger.get_many((key,))
        if len(rows) != 1 or rows[0].transaction_key != key:
            raise DataContractError("Saved fill unavailable")
        fill = rows[0]
        now = self._clock.now()
        if (
            fill.kind is not AccountTransactionKind.TRADE
            or fill.occurred_at > now
            or not fill.instrument_id
            or fill.instrument_id == "etf:US:SGOV"
            or body.fingerprint != fill_fingerprint(fill)
        ):
            raise DataContractError("Saved fill changed or not eligible")
        scope = fill_scope(fill)
        parent = body.expected_version_id
        slot = "activity:" + _digest(scope, parent)
        details = body.details()
        request_tag = "request:" + _digest(
            body.request_id, body.fingerprint, body.purpose, parent, *([details] if details else [])
        )
        dimensions = tuple(
            "feedback:" + key + ":" + value.lower()
            for key, value in details.items()
            if key != "sentence"
        )
        if body.sentence:
            dimensions += ("with_sentence",)
        with self._uow() as uow:
            existing = uow.journal.get_by_idempotency_key(slot)
            if existing:
                if request_tag not in existing.topic_tags or scope not in existing.topic_tags:
                    raise DataContractError("Another review has already filled this version")
                return {
                    **_reason(existing),
                    "request_id": body.request_id,
                    "scope": body.fingerprint,
                }
            current = uow.journal.latest_tagged_notes_by_scope(
                _TAG,
                (scope,),
                recorded_by=now,
            ).get(scope)
            if (current.journal_id if current else None) != parent or (
                not current and body.purpose == "WITHDRAWN"
            ):
                raise DataContractError("Activity reason version changed")
        result = self._journal.append_activity_reason(
            title=f"{fill.instrument_id} · {_PURPOSES[body.purpose][0]}",
            body=f"{fill.occurred_at.isoformat()} · {_PURPOSES[body.purpose][0]}"
            + ("\n" + body.sentence.strip() if body.sentence else ""),
            tags=(
                _TAG,
                scope,
                _similar(fill),
                "purpose:" + body.purpose.lower(),
                request_tag,
                *dimensions,
            ),
            parent=parent,
            slot=slot,
        )
        if not result.ok or result.data is None:
            raise DataContractError("Unable to verify the saved activity reason")
        with self._uow() as uow:
            receipt = uow.journal.get_by_idempotency_key(slot)
        if not receipt or request_tag not in receipt.topic_tags or scope not in receipt.topic_tags:
            raise DataContractError("Activity reason could not be verified")
        return {**_reason(receipt), "request_id": body.request_id, "scope": body.fingerprint}
