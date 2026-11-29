"""Assemble exact saved relationships for one note or activity; never infer a link."""

from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Literal

from application.dto.account_transactions import AccountTransactionDTO
from application.dto.decision_replay import DecisionReplayTradePlanDTO
from application.dto.investment_process import (
    DecisionLessonDTO,
    DecisionLessonScope,
    DecisionLessonsDTO,
    InvestmentProcessDTO,
    InvestmentProcessInput,
    ProcessActivityAnchor,
    ProcessActivityDTO,
    ProcessActivityPlanDTO,
    ProcessActivityPlanInput,
    ProcessAnnotationDTO,
    ProcessDecisionAnchor,
    ProcessDecisionDTO,
    ProcessDecisionLinksDTO,
    ProcessExecutionTimeDTO,
    ProcessMarketQuoteRangeDTO,
    ProcessNoteAnchor,
    ProcessNoteDTO,
    ProcessPlanHistoryDTO,
    ProcessPlanHistoryInput,
    ProcessReviewDTO,
)
from application.dto.trade_retro import RETRO_ACTION_FOLLOW_UP_TAG
from application.ports.account_transaction_repository import AccountTransactionRepository
from application.ports.activity_annotation_repository import ActivityAnnotationRepository
from application.ports.broker_order_repository import BrokerOrderRepository
from application.ports.clock import Clock
from application.ports.external_note_repository import ExternalNoteRepository
from application.ports.secret_redactor import SecretRedactor
from application.ports.trade_retro_repository import TradeRetroRepository
from application.services._research_support import UowFactory
from application.services.decision_trade_plan import historical_plan_issue
from application.services.preview_fill_quote import fill_price_difference, read_fill_order_evidence
from application.services.retro_action_records import action_deadline, action_follow_up, action_tag
from domain.common.enums import VendorId
from domain.common.errors import DataContractError, ResearchMemoryNotFound, TradingPartnerError
from domain.common.time import require_aware_datetime
from domain.common.values import parse_instrument_id
from domain.execution.models import BrokerExecutionTime, ExecutionQuoteRange
from domain.external_note.enums import NoteCoverage
from domain.portfolio.enums import (
    AccountTransactionKind,
    AccountTransactionSide,
    ActivityAnnotationStatus,
)
from domain.portfolio.models import AccountTransaction, ActivityAnnotation
from domain.research.models import DecisionRecord
from domain.retro.models import TradeRetroRunHeader

Coverage = Literal["COMPLETE", "PARTIAL", "UNAVAILABLE", "NOT_APPLICABLE"]
ActivityKey = tuple[VendorId, str, str]
MAX_DECISIONS = 20
MAX_ACTIVITIES = 100
MAX_REVIEWS = 50


class InvestmentProcessService:
    def __init__(
        self,
        *,
        uow_factory: UowFactory,
        notes: ExternalNoteRepository,
        transactions: AccountTransactionRepository,
        annotations: ActivityAnnotationRepository,
        retro: TradeRetroRepository,
        clock: Clock,
        redactor: SecretRedactor,
        broker_orders: BrokerOrderRepository | None = None,
        schwab_execution_time: Callable[[AccountTransaction], Awaitable[BrokerExecutionTime]]
        | None = None,
        market_quote_read: Callable[
            [str, BrokerExecutionTime, AccountTransactionSide], Awaitable[ExecutionQuoteRange]
        ] | None = None,
    ) -> None:
        self._uow, self._notes = uow_factory, notes
        self._transactions, self._annotations = transactions, annotations
        self._retro, self._clock, self._redactor = retro, clock, redactor
        self._broker_orders = broker_orders
        self._schwab_execution_time = schwab_execution_time
        self._market_quote_read = market_quote_read

    def execution_fill(self, anchor: ProcessActivityAnchor) -> AccountTransaction:
        key = (anchor.provider, anchor.account_ref, anchor.provider_transaction_id)
        rows = self._transactions.get_many((key,))
        if len(rows) != 1:
            raise DataContractError("The exact saved fill is unavailable")
        fill = rows[0]
        if (
            fill.transaction_key != key or fill.provider is not VendorId.SCHWAB
            or fill.kind is not AccountTransactionKind.TRADE or fill.provider_order_id is None
            or fill.occurred_at > self._clock.now()
        ):
            raise DataContractError("The saved Schwab fill and source order could not be verified")
        return fill

    async def broker_execution_time(
        self, fill: AccountTransaction, *, include_market: bool = False,
    ) -> ProcessExecutionTimeDTO:
        if self._schwab_execution_time is None:
            raise DataContractError("The Schwab execution read is unavailable")
        if include_market and self._market_quote_read is None:
            raise DataContractError("The Alpaca SIP quote source is not configured")
        evidence = await self._schwab_execution_time(fill)
        now = self._clock.now()
        exact = evidence.executed_at == fill.occurred_at
        if evidence.executed_at > now or (
            not exact and (fill.occurred_at.microsecond != 0
                           or evidence.executed_at.replace(microsecond=0) != fill.occurred_at)
        ):
            raise DataContractError("The reported Schwab execution time does not match this fill")
        market_range = None
        if (
            include_market and self._market_quote_read and fill.instrument_id and fill.side
            and fill.price is not None and fill.price.is_finite() and fill.price > 0
        ):
            _, _, symbol = parse_instrument_id(fill.instrument_id)
            try:
                quote = await self._market_quote_read(symbol, evidence, fill.side)
            except TradingPartnerError:
                pass  # A failed market read keeps the independently verified broker time.
            else:
                low_quote, high_quote = (
                    (quote.high, quote.low) if fill.side is AccountTransactionSide.BUY
                    else (quote.low, quote.high)
                )
                low_difference, low_bps = fill_price_difference(fill.price, low_quote, fill.side)
                high_difference, high_bps = fill_price_difference(fill.price, high_quote, fill.side)
                market_range = ProcessMarketQuoteRangeDTO(
                    side="ask" if fill.side is AccountTransactionSide.BUY else "bid",
                    window_start=quote.window_start, window_end=quote.window_end,
                    opening_quote_at=quote.opening_quote_at, updates=quote.updates,
                    low=quote.low, high=quote.high,
                    adverse_price_difference_low=low_difference,
                    adverse_price_difference_high=high_difference,
                    adverse_basis_points_low=low_bps, adverse_basis_points_high=high_bps,
                )
        return ProcessExecutionTimeDTO(
            anchor=ProcessActivityAnchor(
                kind="activity", provider=fill.provider, account_ref=fill.account_ref,
                provider_transaction_id=fill.provider_transaction_id,
            ),
            executed_at=evidence.executed_at, observed_at=now,
            fractional_digits=evidence.fractional_digits,
            matched_by="EXACT_TIMESTAMP" if exact else "SAME_SECOND",
            market_quote_range=market_range,
            market_quote_unavailable=include_market and market_range is None,
        )

    def _text(self, value: str) -> str:
        return self._redactor.redact_text(value)

    def activity_plan(self, scope: ProcessActivityPlanInput) -> ProcessActivityPlanDTO:
        anchor = scope.anchor
        key = (anchor.provider, anchor.account_ref, anchor.provider_transaction_id)
        annotation = self._annotations.get_version(key, scope.annotation_version)
        now = self._clock.now()
        if (
            annotation is None or annotation.transaction_key != key
            or annotation.status is not ActivityAnnotationStatus.LINKED_DECISION_PLAN
            or annotation.version != scope.annotation_version
            or annotation.created_at != scope.recorded_at or annotation.created_at > now
            or annotation.subject_id != scope.subject_id
            or annotation.trade_plan_id != scope.plan_id
            or annotation.trade_plan_version != scope.plan_version
        ):
            raise DataContractError("Exact activity Plan link is unavailable")
        rows = self._transactions.get_many((key,))
        if (len(rows) != 1 or rows[0].transaction_key != key
                or rows[0].occurred_at > annotation.created_at):
            raise DataContractError("Exact linked activity is unavailable")
        with self._uow() as uow:
            plan = uow.trade_plans.get_version(scope.plan_id, scope.plan_version)
        issue = historical_plan_issue(
            plan, plan_id=scope.plan_id, version=scope.plan_version,
            subject_id=scope.subject_id, cutoff=annotation.created_at,
        )
        if plan is None or issue is not None or plan.instrument_id != rows[0].instrument_id:
            raise DataContractError("Exact linked Plan version is unavailable")
        return ProcessActivityPlanDTO(
            scope=scope, plan=DecisionReplayTradePlanDTO.model_validate(plan, from_attributes=True)
        )

    def _note(self, revision_id: str, now: datetime) -> ProcessNoteDTO | None:
        try:
            revision = self._notes.revision_metadata(revision_id)
            if (
                revision is None
                or revision.note_revision_id != revision_id
                or revision.observed_at > now
            ):
                return None
            return ProcessNoteDTO(
                note_revision_id=revision_id,
                title=self._text(revision.title),
                version=revision.version,
                coverage=revision.coverage.value,
                observed_at=revision.observed_at,
                source_timestamp=revision.source_timestamp,
            )
        except Exception:  # noqa: BLE001 - one missing source cannot hide saved Decisions
            return None

    @staticmethod
    def _visible(decision: DecisionRecord, now: datetime) -> bool:
        return decision.decided_at <= decision.recorded_at <= now

    def _decision(self, item: DecisionRecord) -> ProcessDecisionDTO:
        return ProcessDecisionDTO.model_validate(item).model_copy(
            update={"title": self._text(item.title)}
        )

    def decision_links(
        self, anchor: ProcessDecisionAnchor, *, offset: int = 0, as_of: datetime | None = None,
    ) -> ProcessDecisionLinksDTO:
        """Read only explicitly linked Decisions, separate from decision-time replay."""
        now = require_aware_datetime(self._clock.now(), field_name="now")
        cutoff = now if as_of is None else require_aware_datetime(as_of, field_name="as_of")
        if cutoff > now or offset < 0 or (offset and as_of is None):
            raise DataContractError("Decision links page is unavailable")
        predecessor = None
        with self._uow() as uow:
            decision = uow.decisions.get(anchor.decision_id)
            if (
                decision.decision_id != anchor.decision_id
                or decision.subject_id != anchor.subject_id
                or not self._visible(decision, cutoff)
            ):
                raise DataContractError("Decision scope is unavailable")
            if prior_id := decision.supersedes_decision_id:
                try:
                    prior = uow.decisions.get(prior_id)
                except ResearchMemoryNotFound:
                    pass
                else:
                    if (
                        prior.decision_id == prior_id != anchor.decision_id
                        and prior.subject_id == anchor.subject_id
                        and self._visible(prior, decision.recorded_at)
                    ):
                        predecessor = self._decision(prior)
            rows = uow.decisions.list_follow_ups(
                anchor.subject_id, anchor.decision_id, as_of=cutoff, limit=MAX_DECISIONS + 1,
                offset=offset, recorded_from=decision.recorded_at,
            )
        follow_ups = tuple(
            self._decision(row)
            for row in rows[:MAX_DECISIONS]
            if row.subject_id == anchor.subject_id
            and row.supersedes_decision_id == anchor.decision_id != row.decision_id
            and decision.recorded_at <= row.recorded_at
            and self._visible(row, cutoff)
        )
        partial = len(follow_ups) != len(rows[:MAX_DECISIONS]) or bool(
            decision.supersedes_decision_id and not predecessor
        )
        return ProcessDecisionLinksDTO(
            anchor=anchor,
            as_of=cutoff,
            offset=offset,
            has_more=len(rows) > MAX_DECISIONS,
            predecessor=predecessor,
            follow_ups=follow_ups,
            coverage="PARTIAL" if partial else "COMPLETE",
        )

    def lessons(self, scope: DecisionLessonScope) -> DecisionLessonsDTO:
        """Offer recent owner-reviewed period actions through exact historical Decisions."""
        now = require_aware_datetime(self._clock.now(), field_name="now")
        with self._uow() as uow:
            rows = uow.decisions.list_for_instrument(
                scope.subject_id, scope.instrument_id, as_of=now, limit=MAX_DECISIONS + 1,
            )
        matched = {
            row.decision_id: row
            for row in rows[:MAX_DECISIONS]
            if row.subject_id == scope.subject_id
            and row.primary_instrument_id == scope.instrument_id
            and self._visible(row, now)
        }
        reviews, coverage = self._reviews(matched, now)
        incomplete = len(rows) != len(matched) or coverage == "PARTIAL"
        selected: list[DecisionLessonDTO] = []
        for review in sorted(
            (r for r in reviews if r.reviewed_at is not None),
            key=lambda row: (row.reviewed_at or now, row.run_id),
            reverse=True,
        ):
            if (
                review.review_status != "ACCEPTED"
                or review.reviewed_by != "user"
                or not review.review_id
                or not review.review_version
                or not review.reviewed_at
            ):
                continue
            for index, action in enumerate(review.action_items):
                selected.append(
                    DecisionLessonDTO(
                        run_id=review.run_id,
                        review_id=review.review_id,
                        review_version=review.review_version,
                        reviewed_at=review.reviewed_at,
                        review_note=review.review_note,
                        period_start=review.period_start,
                        period_end=review.period_end,
                        source_decisions=tuple(
                            self._decision(matched[key]) for key in review.decision_ids
                        ),
                        action_index=index,
                        action=action,
                    )
                )
                if len(selected) == 3:
                    break
            if len(selected) == 3:
                break
        if selected:
            scopes = tuple(action_tag(row.review_id, row.action_index + 1) for row in selected)
            try:
                with self._uow() as uow:
                    records = uow.journal.latest_tagged_notes_by_scope(
                        RETRO_ACTION_FOLLOW_UP_TAG,
                        (*scopes, *(f"{tag}:due" for tag in scopes)), recorded_by=now,
                    )
                enriched = []
                for row, tag in zip(selected, scopes, strict=True):
                    follow_up = action_follow_up(records.get(tag), tag)
                    deadline = action_deadline(records.get(f"{tag}:due"), f"{tag}:due")
                    if follow_up and not row.reviewed_at <= follow_up.created_at <= now:
                        follow_up = None
                    if deadline and not row.reviewed_at <= deadline.created_at <= now:
                        deadline = None
                    incomplete |= (
                        (tag in records and follow_up is None)
                        or (f"{tag}:due" in records and deadline is None)
                    )
                    enriched.append(row.model_copy(update={
                        "latest_follow_up": follow_up.model_copy(update={
                            "note": self._text(follow_up.note),
                        }) if follow_up else None,
                        "latest_deadline": deadline,
                    }))
                selected = enriched
            except TradingPartnerError:
                incomplete = True
        return DecisionLessonsDTO(
            scope=scope,
            as_of=now,
            lessons=tuple(selected),
            coverage="UNAVAILABLE"
            if coverage == "UNAVAILABLE"
            else "PARTIAL"
            if incomplete
            else "COMPLETE",
        )

    def plan_history(self, request: ProcessPlanHistoryInput) -> ProcessPlanHistoryDTO:
        """Later versions are explicitly requested and never enter the historical replay."""
        now = require_aware_datetime(self._clock.now(), field_name="now")
        as_of = request.as_of if request.as_of is not None else now
        if as_of > now:
            raise DataContractError("Plan history read time is unavailable")
        anchor = request.anchor
        with self._uow() as uow:
            decision = uow.decisions.get(anchor.decision_id)
            if (
                decision.decision_id != anchor.decision_id
                or decision.subject_id != anchor.subject_id
                or not self._visible(decision, as_of)
                or decision.trade_plan_id != request.plan_id
                or decision.trade_plan_version != request.bound_version
                or request.after_version < request.bound_version
            ):
                raise DataContractError("Decision Plan reference is unavailable")
            original = uow.trade_plans.get_version(request.plan_id, request.bound_version)
            issue = historical_plan_issue(
                original, plan_id=request.plan_id, version=request.bound_version,
                subject_id=anchor.subject_id, cutoff=decision.decided_at,
            )
            if original is None or issue is not None:
                raise DataContractError("Original Plan is unavailable at the Decision cutoff")
            versions = uow.trade_plans.version_notes(
                anchor.subject_id, request.plan_id, after_version=request.after_version,
                limit=11, as_of=as_of,
            )
        for expected_version, row in enumerate(versions, start=request.after_version + 1):
            if (
                row.subject_id != anchor.subject_id
                or row.plan_id != request.plan_id
                or row.version != expected_version
                or row.created_at < original.created_at
                or row.created_at > as_of
            ):
                raise DataContractError("Plan history is incomplete for this scope")
        return ProcessPlanHistoryDTO(
            scope=request,
            cutoff=decision.decided_at,
            as_of=as_of,
            has_more=len(versions) > 10,
            versions=tuple(
                row.model_copy(
                    update={
                        "notes": self._text(row.notes),
                        "proposal_reason": self._text(row.proposal_reason)
                        if row.proposal_reason
                        else None,
                    }
                )
                for row in versions[:10]
            ),
        )

    def read(self, request: InvestmentProcessInput) -> InvestmentProcessDTO:
        now = require_aware_datetime(self._clock.now(), field_name="now")
        anchor = request.anchor
        coverage: dict[str, Coverage] = {
            "note": "NOT_APPLICABLE",
            "decisions": "COMPLETE",
            "annotations": "COMPLETE",
            "activities": "COMPLETE",
            "reviews": "NOT_APPLICABLE",
        }
        warnings: list[str] = []
        decisions: tuple[DecisionRecord, ...] = ()
        selected_annotation: ActivityAnnotation | None = None
        anchor_key: ActivityKey | None = None
        note_id = anchor.note_revision_id if isinstance(anchor, ProcessNoteAnchor) else None

        if isinstance(anchor, ProcessActivityAnchor):
            anchor_key = (anchor.provider, anchor.account_ref, anchor.provider_transaction_id)
            try:
                candidate = self._annotations.get_latest(
                    provider=anchor.provider,
                    account_ref=anchor.account_ref,
                    provider_transaction_id=anchor.provider_transaction_id,
                    as_of=now,
                )
                if candidate is not None:
                    if candidate.transaction_key != anchor_key or candidate.created_at > now:
                        raise ValueError("Annotation identity or time is unavailable")
                    selected_annotation = candidate
            except Exception:  # noqa: BLE001
                coverage["annotations"] = "UNAVAILABLE"
                warnings.append("ANCHOR_ANNOTATION_UNAVAILABLE")

        try:
            with self._uow() as uow:
                if isinstance(anchor, ProcessNoteAnchor):
                    decision_candidates = uow.decisions.list_for_note(
                        anchor.note_revision_id,
                        as_of=now,
                        limit=MAX_DECISIONS + 1,
                    )
                    if len(decision_candidates) > MAX_DECISIONS:
                        coverage["decisions"] = "PARTIAL"
                    decisions = tuple(
                        item
                        for item in decision_candidates[:MAX_DECISIONS]
                        if item.external_note_revision_id == note_id and self._visible(item, now)
                    )
                    if len(decisions) != len(decision_candidates[:MAX_DECISIONS]):
                        coverage["decisions"] = "PARTIAL"
                elif isinstance(anchor, ProcessDecisionAnchor):
                    decision = uow.decisions.get(anchor.decision_id)
                    if (
                        decision.decision_id != anchor.decision_id
                        or decision.subject_id != anchor.subject_id
                        or not self._visible(decision, now)
                    ):
                        raise ValueError("Decision scope is unavailable")
                    decisions = (decision,)
                    note_id = decision.external_note_revision_id
                elif selected_annotation and selected_annotation.decision_id:
                    decision = uow.decisions.get(selected_annotation.decision_id)
                    if (
                        decision.decision_id != selected_annotation.decision_id
                        or decision.subject_id != selected_annotation.subject_id
                        or selected_annotation.status
                        is not ActivityAnnotationStatus.LINKED_DECISION_PLAN
                        or not self._visible(decision, now)
                    ):
                        raise ValueError("Decision association is unavailable")
                    if self._visible(decision, selected_annotation.created_at):
                        decisions = (decision,)
                        note_id = decision.external_note_revision_id
                    else:
                        selected_annotation = None
                        coverage["annotations"] = coverage["decisions"] = "UNAVAILABLE"
                        warnings.append("DECISION_NOT_VISIBLE_WHEN_LINKED")
                else:
                    coverage["decisions"] = (
                        "UNAVAILABLE"
                        if coverage["annotations"] == "UNAVAILABLE"
                        else "NOT_APPLICABLE"
                    )
        except Exception:  # noqa: BLE001
            coverage["decisions"] = "UNAVAILABLE"
            warnings.append("DECISION_RELATIONSHIPS_UNAVAILABLE")

        decision_by_id = {item.decision_id: item for item in decisions}
        annotations: dict[ActivityKey, ActivityAnnotation | None] = {}
        if anchor_key:
            annotations[anchor_key] = selected_annotation
        if decisions:
            try:
                related = self._annotations.list_for_decisions(
                    tuple(decision_by_id),
                    as_of=now,
                    limit=MAX_ACTIVITIES + 1,
                )
                for item in related:
                    related_decision = decision_by_id.get(item.decision_id or "")
                    if (
                        related_decision is None
                        or item.subject_id != related_decision.subject_id
                        or item.status is not ActivityAnnotationStatus.LINKED_DECISION_PLAN
                        or item.created_at > now
                    ):
                        coverage["annotations"] = "PARTIAL"
                        continue
                    if not self._visible(related_decision, item.created_at):
                        coverage["annotations"] = "PARTIAL"
                        warnings.append("DECISION_NOT_VISIBLE_WHEN_LINKED")
                        continue
                    if item.transaction_key == anchor_key and item != selected_annotation:
                        # Separate reads can race a correction. Never join two revisions.
                        coverage["annotations"] = "PARTIAL"
                        warnings.append("ANNOTATION_CHANGED_DURING_READ")
                        continue
                    annotations[item.transaction_key] = item
                if len(related) > MAX_ACTIVITIES or len(annotations) > MAX_ACTIVITIES:
                    coverage["annotations"] = "PARTIAL"
                annotations = dict(list(annotations.items())[:MAX_ACTIVITIES])
            except Exception:  # noqa: BLE001
                coverage["annotations"] = "UNAVAILABLE"
                warnings.append("RELATED_ANNOTATIONS_UNAVAILABLE")

        if isinstance(anchor, ProcessActivityAnchor) and anchor_key and decisions:
            # A correction to another Decision or to UNPLANNED disappears from
            # the related-Decision query. Verify the selected fill independently.
            try:
                current = self._annotations.get_latest(
                    provider=anchor.provider,
                    account_ref=anchor.account_ref,
                    provider_transaction_id=anchor.provider_transaction_id,
                    as_of=now,
                )
                unchanged = current == selected_annotation
            except Exception:  # noqa: BLE001
                unchanged = False
            if not unchanged or "ANNOTATION_CHANGED_DURING_READ" in warnings:
                warnings.append("ANCHOR_RELATIONSHIP_NEEDS_RELOAD")
                annotations = {anchor_key: None}
                decisions, decision_by_id, note_id = (), {}, None
                for family in ("annotations", "decisions", "note"):
                    coverage[family] = "UNAVAILABLE"

        activities: list[ProcessActivityDTO] = []
        keys = tuple(annotations)
        try:
            rows = self._transactions.get_many(keys) if keys else ()
        except (DataContractError, ValueError, TypeError, ArithmeticError):
            recovered = []
            for key in keys if len(keys) > 1 else ():
                try:
                    exact = self._transactions.get_many((key,))
                except Exception:  # noqa: BLE001 - keep independent exact fills readable
                    continue
                if (
                    len(exact) == 1 and exact[0].transaction_key == key
                    and exact[0].occurred_at <= now
                ):
                    recovered.append(exact[0])
            rows = tuple(recovered)
            coverage["activities"] = "PARTIAL" if rows else "UNAVAILABLE"
        except Exception:  # noqa: BLE001
            rows = ()
            coverage["activities"] = "UNAVAILABLE"
        transactions = {
            item.transaction_key: item
            for item in rows
            if item.transaction_key in annotations and item.occurred_at <= now
        }
        if coverage["activities"] == "COMPLETE" and len(transactions) != len(keys):
            coverage["activities"] = "PARTIAL"
        invalid_links = set()
        for key, saved in annotations.items():
            linked = decision_by_id.get(saved.decision_id or "") if saved else None
            fill = transactions.get(key)
            if (saved and saved.status is ActivityAnnotationStatus.LINKED_DECISION_PLAN
                    and fill and fill.occurred_at > saved.created_at):
                invalid_links.add(key)
                warnings.append("ACTIVITY_NOT_VISIBLE_WHEN_LINKED")
            if (
                linked
                and fill
                and (not fill.instrument_id or fill.instrument_id != linked.primary_instrument_id)
            ):
                invalid_links.add(key)
                warnings.append("ACTIVITY_INSTRUMENT_MISMATCH")
        if invalid_links:
            coverage["annotations"] = "PARTIAL"
            if anchor_key and anchor_key in invalid_links:
                annotations = {anchor_key: None}
                decisions, decision_by_id, note_id = (), {}, None
                coverage["decisions"] = coverage["note"] = "UNAVAILABLE"
            else:
                annotations = {
                    key: value for key, value in annotations.items() if key not in invalid_links
                }
        if coverage["activities"] == "COMPLETE" and (
            coverage["annotations"] != "COMPLETE"
            or coverage["decisions"] in {"PARTIAL", "UNAVAILABLE"}
        ):
            coverage["activities"] = "PARTIAL" if transactions else "UNAVAILABLE"
        order_evidence = read_fill_order_evidence(
            self._broker_orders,
            (fill for key, fill in transactions.items() if key in annotations),
            visible_at=now,
        )
        for key, annotation in annotations.items():
            transaction = transactions.get(key)
            evidence = order_evidence.get(key)
            annotation_dto = ProcessAnnotationDTO.model_validate(annotation) if annotation else None
            if annotation_dto and annotation_dto.note:
                annotation_dto = annotation_dto.model_copy(
                    update={"note": self._text(annotation_dto.note)},
                )
            activities.append(
                ProcessActivityDTO(
                    identity=ProcessActivityAnchor(
                        kind="activity",
                        provider=key[0],
                        account_ref=key[1],
                        provider_transaction_id=key[2],
                    ),
                    transaction=AccountTransactionDTO.from_domain(transaction)
                    if transaction
                    else None,
                    annotation=annotation_dto,
                    provider_order_id=transaction.provider_order_id if transaction else None,
                    market_quote_configured=self._market_quote_read is not None,
                    order_receipt=evidence.receipt if evidence else None,
                    execution_quote=evidence.quote if evidence else None,
                    execution_quote_gap=evidence.gap if evidence else None,
                )
            )
        activities.sort(
            key=lambda row: (
                row.identity != anchor,
                row.transaction is None,
                row.transaction.occurred_at if row.transaction else now,
                row.identity.provider,
                row.identity.account_ref,
                row.identity.provider_transaction_id,
            )
        )
        note = self._note(note_id, now) if note_id else None
        if note:
            coverage["note"] = "COMPLETE" if note.coverage == NoteCoverage.FULL else "PARTIAL"
        elif note_id or coverage["decisions"] == "UNAVAILABLE":
            coverage["note"] = "UNAVAILABLE"
        reviews, coverage["reviews"] = self._reviews(decision_by_id, now)
        if coverage["decisions"] == "UNAVAILABLE":
            coverage["reviews"] = "UNAVAILABLE"
        elif coverage["decisions"] == "PARTIAL" and coverage["reviews"] == "COMPLETE":
            coverage["reviews"] = "PARTIAL"
        return InvestmentProcessDTO(
            anchor=anchor,
            generated_at=now,
            note=note,
            decisions=tuple(self._decision(item) for item in decisions),
            activities=tuple(activities),
            reviews=reviews,
            coverage=coverage,
            warnings=tuple(dict.fromkeys(warnings)),
        )

    def _reviews(
        self,
        decisions: dict[str, DecisionRecord],
        now: datetime,
    ) -> tuple[tuple[ProcessReviewDTO, ...], Coverage]:
        if not decisions:
            return (), "NOT_APPLICABLE"
        try:
            runs = self._retro.list_run_headers(
                MAX_REVIEWS + 1,
                decisions=tuple((item.subject_id, item.decision_id) for item in decisions.values()),
                as_of=now,
            )
        except Exception:  # noqa: BLE001
            return (), "UNAVAILABLE"
        status: Coverage = "PARTIAL" if len(runs) > MAX_REVIEWS else "COMPLETE"
        snapshot_ids = tuple(dict.fromkeys(
            run.plan_snapshot_id for run in runs[:MAX_REVIEWS] if run.plan_snapshot_id
        ))
        try:
            snapshots = self._retro.get_plan_snapshots(snapshot_ids)
        except Exception:  # noqa: BLE001 - isolate a damaged snapshot from its siblings
            status = "PARTIAL"
            snapshots = {}
            for snapshot_id in snapshot_ids:
                try:
                    snapshot = self._retro.get_plan_snapshot(snapshot_id)
                    if snapshot is not None:
                        snapshots[snapshot_id] = snapshot
                except Exception:  # noqa: BLE001
                    continue
        matched_runs: list[tuple[TradeRetroRunHeader, tuple[str, ...]]] = []
        for run in runs[:MAX_REVIEWS]:
            snapshot = snapshots.get(run.plan_snapshot_id) if run.plan_snapshot_id else None
            if not run.period_start <= run.generated_at <= now:
                status = "PARTIAL"
                continue
            if snapshot is None:
                if run.plan_snapshot_id:
                    status = "PARTIAL"
                continue
            if (
                snapshot.snapshot_id != run.plan_snapshot_id
                or snapshot.captured_at > run.period_start
                or snapshot.period_start > run.period_start
                or snapshot.period_end < run.period_end
            ):
                status = "PARTIAL"
                continue
            matched = tuple(
                sorted(
                    {
                        decision_id
                        for entry in snapshot.entries
                        for decision_id, _, _, _ in entry.decision_records
                        if decision_id in decisions
                        and entry.subject_id == decisions[decision_id].subject_id
                        and decisions[decision_id].recorded_at <= snapshot.captured_at
                    }
                )
            )
            if matched:
                matched_runs.append((run, matched))
        if not matched_runs:
            return (), status
        try:
            histories = self._retro.list_reviews_for_runs(
                tuple(run.run_id for run, _ in matched_runs), limit_per_run=1, as_of=now,
            )
        except Exception:  # noqa: BLE001 - a damaged review must not hide independent periods
            histories = None

        result: list[ProcessReviewDTO] = []
        for run, matched in matched_runs:
            try:
                if histories is None:
                    versions = self._retro.list_reviews_for_runs(
                        (run.run_id,), limit_per_run=1, as_of=now,
                    ).get(run.run_id, ())
                else:
                    versions = histories.get(run.run_id, ())
                if len(versions) > 1:
                    raise ValueError("Latest review version is ambiguous")
                review = versions[0] if versions else None
                if review and (
                    review.run_id != run.run_id or not run.generated_at <= review.created_at <= now
                ):
                    raise ValueError("Review identity or time is unavailable")
            except Exception:  # noqa: BLE001
                review = None
                status = "PARTIAL"
            result.append(
                ProcessReviewDTO(
                    run_id=run.run_id,
                    period_start=run.period_start,
                    period_end=run.period_end,
                    generated_at=run.generated_at,
                    status=run.status.value,
                    decision_ids=matched,
                    review_status=review.status.value if review else None,
                    review_id=review.review_id if review else None,
                    review_version=review.version if review else None,
                    reviewed_by=review.reviewed_by if review else None,
                    reviewed_at=review.created_at if review else None,
                    review_note=self._text(review.note_markdown) if review else None,
                    action_items=(
                        tuple(self._text(item) for item in review.action_items) if review else ()
                    ),
                )
            )
        return tuple(result), status
