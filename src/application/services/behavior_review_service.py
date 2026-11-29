"""Application service for append-only cross-period behavior reviews."""

from __future__ import annotations

from datetime import datetime

from application.dto.behavior_review import (
    BehaviorActionObservationDTO,
    BehaviorReviewCohortDTO,
    BehaviorReviewRunDTO,
    BehaviorReviewRunInput,
    PreviousBehaviorObservationDTO,
)
from application.dto.review_item import ReviewItemDTO
from application.ports.behavior_review_repository import BehaviorReviewRepository
from application.ports.clock import Clock
from application.ports.id_generator import IdGenerator
from application.ports.review_item_repository import ReviewItemRepository
from domain.behavior_review.calculator import BehaviorReviewRunCalculator
from domain.behavior_review.enums import BehaviorActionStatus
from domain.common.errors import IdempotencyConflict
from domain.common.ids import EntityIdPrefix
from domain.review_item.enums import ReviewItemStatus


class BehaviorReviewService:
    def __init__(
        self,
        repository: BehaviorReviewRepository,
        clock: Clock,
        id_generator: IdGenerator,
        review_items: ReviewItemRepository,
    ) -> None:
        self._repository = repository
        self._clock = clock
        self._ids = id_generator
        self._review_items = review_items
        self._calculator = BehaviorReviewRunCalculator()

    def run(self, request: BehaviorReviewRunInput) -> BehaviorReviewRunDTO:
        existing = self._repository.get_run_by_idempotency_key(request.idempotency_key)
        if existing is not None:
            if not self._same_request(existing, request):
                raise IdempotencyConflict("Behavior Review idempotency key was reused")
            return BehaviorReviewRunDTO.from_domain(existing)
        raw_id = self._ids.new(EntityIdPrefix.RUN)
        token = raw_id.split("_", 1)[1] if "_" in raw_id else raw_id
        run_id = f"behavior_review_{token}"
        cohort = request.cohort()
        prior = self._repository.list_action_observations()
        value = self._calculator.calculate(
            run_id=run_id,
            cohort=cohort,
            generated_at=self._clock.now(),
            current_actions=tuple(item.to_domain() for item in request.action_items),
            prior_observations=prior,
            source_read_complete=request.source_read_complete,
            source_error_code=request.source_error_code,
            idempotency_key=request.idempotency_key,
        )
        return BehaviorReviewRunDTO.from_domain(self._repository.append_run(value))

    def get(self, run_id: str) -> BehaviorReviewRunDTO | None:
        value = self._repository.get_run(run_id)
        return BehaviorReviewRunDTO.from_domain(value) if value is not None else None

    def history(self, *, limit: int = 50) -> tuple[BehaviorReviewRunDTO, ...]:
        return tuple(
            BehaviorReviewRunDTO.from_domain(item)
            for item in self._repository.list_runs(limit=limit)
        )

    def previous_observation(self, observation_id: str) -> PreviousBehaviorObservationDTO | None:
        source = self._repository.previous_observation(observation_id)
        if source is None:
            return None
        cohort, observation = source
        return PreviousBehaviorObservationDTO(
            cohort=BehaviorReviewCohortDTO.from_domain(cohort),
            observation=BehaviorActionObservationDTO.from_domain(observation),
        )

    def review_item_source(
        self, observation_id: str, source_index: int,
    ) -> tuple[datetime, ReviewItemDTO, ReviewItemStatus | None] | None:
        observation = self._repository.get_observation(observation_id)
        if observation is None or not 0 <= source_index < len(observation.review_item_source_keys):
            return None
        source_key = observation.review_item_source_keys[source_index]
        source = self._review_items.read_source(source_key, as_of=observation.observed_at)
        if source is None:
            return None
        item, observed_status = source
        return observation.observed_at, ReviewItemDTO.from_domain(item), observed_status

    @staticmethod
    def _same_request(value: object, request: BehaviorReviewRunInput) -> bool:
        # The durable repository already compares the complete immutable row
        # on replay.  This narrow pre-check prevents generating a new run ID
        # when a caller retries the exact idempotency key.
        existing_actions = {
            item.stable_key
            for item in getattr(value, "action_observations", ())
            if item.status is not BehaviorActionStatus.RESOLVED
        }
        request_actions = {item.to_domain().stable_key for item in request.action_items}
        return bool(
            getattr(value, "idempotency_key", None) == request.idempotency_key
            and getattr(value, "cohort", None) == request.cohort()
            and getattr(value, "source_read_complete", None) == request.source_read_complete
            and getattr(value, "source_error_code", None) == request.source_error_code
            and existing_actions == request_actions
        )


__all__ = ["BehaviorReviewService"]
