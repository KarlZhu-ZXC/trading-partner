"""Strict Console message, attachment, preference and action request schemas."""

from __future__ import annotations

from typing import Literal

from pydantic import AliasChoices, Field, StrictBool, model_validator

from application.dto.agent import (
    EPHEMERAL_CONTEXT_EXCERPT_MAX_CHARS,
    EPHEMERAL_CONTEXT_MAX_BYTES,
    EPHEMERAL_CONTEXT_NAV_FIELD_MAX_CHARS,
    EPHEMERAL_CONTEXT_PATH_MAX_CHARS,
    EPHEMERAL_CONTEXT_ROUTE_HASH_MAX_CHARS,
    EPHEMERAL_CONTEXT_SELECTION_MAX_CHARS,
    EPHEMERAL_CONTEXT_SURFACE_MAX_CHARS,
    AgentImageInput,
    EphemeralContext,
)
from application.services.agent_attachment_validation import decode_image_data_url
from domain.agent.attachments import (
    AGENT_IMAGE_MAX_COUNT,
    AGENT_IMAGE_MAX_TOTAL_BYTES,
)
from domain.common.errors import TradingPartnerError
from interfaces.console._shared import ConsoleRequestModel


class CreateConversationRequest(ConsoleRequestModel):
    title: str = Field(default="新会话", min_length=1, max_length=240)


class EphemeralContextRequest(ConsoleRequestModel):
    """Strictly bounded, one-turn context from the current Console page."""

    location: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_PATH_MAX_CHARS,
    )
    selection: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_SELECTION_MAX_CHARS,
    )
    content_excerpt: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_EXCERPT_MAX_CHARS,
    )
    route_hash: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_ROUTE_HASH_MAX_CHARS,
        pattern=r"^[A-Za-z0-9._~:/?#=&%+-]+$",
    )
    surface: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_SURFACE_MAX_CHARS,
        pattern=r"^[A-Za-z][A-Za-z0-9._:-]*$",
    )
    selected_subject_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_NAV_FIELD_MAX_CHARS,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    selected_monitor_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_NAV_FIELD_MAX_CHARS,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    selected_run_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_NAV_FIELD_MAX_CHARS,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )
    active_tab: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_SURFACE_MAX_CHARS,
        pattern=r"^[A-Za-z][A-Za-z0-9._:-]*$",
    )
    workbench_subject_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=EPHEMERAL_CONTEXT_NAV_FIELD_MAX_CHARS,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
    )

    @model_validator(mode="after")
    def validate_total_size(self) -> EphemeralContextRequest:
        total_bytes = sum(
            len(value.encode("utf-8"))
            for value in (
                self.location,
                self.selection,
                self.content_excerpt,
                self.route_hash,
                self.surface,
                self.selected_subject_id,
                self.selected_monitor_id,
                self.selected_run_id,
                self.active_tab,
                self.workbench_subject_id,
            )
            if value is not None
        )
        if total_bytes > EPHEMERAL_CONTEXT_MAX_BYTES:
            raise ValueError("ephemeral_context exceeds the bounded total size")
        return self

    def to_dto(self) -> EphemeralContext:
        """Convert the HTTP payload to the transport-neutral application DTO."""

        return EphemeralContext(
            location=self.location,
            selection=self.selection,
            content_excerpt=self.content_excerpt,
            route_hash=self.route_hash,
            surface=self.surface,
            selected_subject_id=self.selected_subject_id,
            selected_monitor_id=self.selected_monitor_id,
            selected_run_id=self.selected_run_id,
            active_tab=self.active_tab,
            workbench_subject_id=self.workbench_subject_id,
        )


class ImageAttachmentRequest(ConsoleRequestModel):
    """One image encoded by the browser as a bounded data URL."""

    data_url: str = Field(min_length=32, max_length=2_800_000)
    name: str | None = Field(default=None, min_length=1, max_length=255)

    def to_dto(self) -> AgentImageInput:
        media_type, content = decode_image_data_url(self.data_url)
        return AgentImageInput(
            content=content,
            media_type=media_type,
            original_name=self.name,
        )


class SendMessageRequest(ConsoleRequestModel):
    content: str = Field(default="", max_length=64_000)
    attachments: tuple[ImageAttachmentRequest, ...] = Field(default_factory=tuple)
    model_id: str | None = Field(
        default=None,
        min_length=1,
        max_length=64,
        pattern=r"^[a-z0-9][a-z0-9._:-]*$",
    )
    model: str | None = Field(
        default=None,
        min_length=1,
        max_length=256,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]*$",
    )
    reasoning_effort: Literal["low", "medium", "high", "max"] | None = None
    question_context_token: str | None = Field(default=None, min_length=1, max_length=128)
    association_context_token: str | None = Field(default=None, min_length=1, max_length=128)
    private_content_authorized: StrictBool = False
    contributor_training_opt_in: StrictBool = False
    research_mode: Literal["standard", "research", "challenge"] = "standard"
    research_max_seconds: int = Field(default=180, ge=30, le=600)
    research_max_model_calls: int = Field(default=8, ge=1, le=16)
    research_max_tool_calls: int = Field(default=24, ge=1, le=48)
    external_message_ref: str | None = Field(default=None, min_length=1, max_length=512)
    ephemeral_context: EphemeralContextRequest | None = None

    @model_validator(mode="after")
    def validate_content_or_attachments(self) -> SendMessageRequest:
        if self.external_message_ref and self.external_message_ref.startswith("association:"):
            raise ValueError("Reserved Agent message reference")
        if self.association_context_token is not None and (
            self.research_mode != "research"
            or self.question_context_token is not None
            or self.external_message_ref is not None
            or self.attachments
            or self.ephemeral_context is not None
            or not self.model_id
            or self.model_id == "auto"
            or not self.model
            or not self.private_content_authorized
            or ("-contributor" in self.model.lower() and not self.contributor_training_opt_in)
        ):
            raise ValueError("Association suggestions require explicit scoped private consent")
        if self.question_context_token and self.research_mode == "standard":
            raise ValueError("Question Research requires Research or Counter-review mode")
        if len(self.attachments) > AGENT_IMAGE_MAX_COUNT:
            raise ValueError("Too many image attachments")
        total_bytes = 0
        for item in self.attachments:
            try:
                _, content = decode_image_data_url(item.data_url)
            except TradingPartnerError as error:
                raise ValueError(error.code) from error
            total_bytes += len(content)
        if total_bytes > AGENT_IMAGE_MAX_TOTAL_BYTES:
            raise ValueError("Image attachments exceed the total size limit")
        if not self.content.strip() and not self.attachments:
            raise ValueError("Message must contain text or an image")
        return self

    def image_inputs(self) -> tuple[AgentImageInput, ...]:
        return tuple(item.to_dto() for item in self.attachments)


class ArchiveConversationRequest(ConsoleRequestModel):
    expected_version: int = Field(ge=1)


class PendingActionDecisionRequest(ConsoleRequestModel):
    confirmation_token: str = Field(
        min_length=1,
        max_length=512,
        validation_alias=AliasChoices("confirmation_token", "token"),
    )
    expected_version: int = Field(ge=1)


class PendingActionReissueRequest(ConsoleRequestModel):
    expected_version: int = Field(ge=1)


class UpdateAgentPreferencesRequest(ConsoleRequestModel):
    expected_version: int = Field(ge=0)
    idempotency_key: str = Field(min_length=1, max_length=128)
    authorization_note: str = Field(min_length=1, max_length=2_000)
    language: Literal["zh-CN", "en"] | None = None
    response_density: Literal["compact", "standard", "detailed"] | None = None
    preferred_source_codes: list[str] | None = Field(default=None, max_length=32)
    risk_style: Literal["balanced", "cautious", "direct"] | None = None
    default_chart: bool | None = None

    @model_validator(mode="after")
    def require_patch(self) -> UpdateAgentPreferencesRequest:
        if not any(
            getattr(self, name) is not None
            for name in (
                "language",
                "response_density",
                "preferred_source_codes",
                "risk_style",
                "default_chart",
            )
        ):
            raise ValueError("At least one presentation preference is required")
        return self


class ResetAgentPreferencesRequest(ConsoleRequestModel):
    expected_version: int = Field(ge=0)
    idempotency_key: str = Field(min_length=1, max_length=128)
    authorization_note: str = Field(min_length=1, max_length=2_000)
