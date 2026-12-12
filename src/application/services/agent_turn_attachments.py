"""Temporary ownership of image attachments during a turn."""

from __future__ import annotations

import contextlib

from application.dto.agent import (
    AgentImageInput,
)
from application.ports.agent_attachment_store import AgentAttachmentStore
from application.ports.id_generator import IdGenerator
from domain.agent.attachments import AgentImageAttachment
from domain.common.errors import (
    DataContractError,
)
from domain.common.ids import EntityIdPrefix


class TurnAttachments:
    """Private attachment staging and rollback before the user message owns them."""

    def __init__(self, store: AgentAttachmentStore | None, ids: IdGenerator) -> None:
        self._attachment_store = store
        self._id_generator = ids

    def store(
        self,
        inputs: tuple[AgentImageInput, ...],
    ) -> tuple[AgentImageAttachment, ...]:
        if not inputs:
            return ()
        if self._attachment_store is None:
            raise DataContractError("Agent image attachments are not configured")
        stored: list[AgentImageAttachment] = []
        try:
            for item in inputs:
                stored.append(
                    self._attachment_store.save(
                        attachment_id=self._id_generator.new(EntityIdPrefix.AGENT_ATTACHMENT),
                        content=item.content,
                        media_type=item.media_type,
                        original_name=item.original_name,
                    )
                )
        except Exception:
            self.discard(tuple(stored))
            raise
        return tuple(stored)

    def discard(self, attachments: tuple[AgentImageAttachment, ...]) -> None:
        if self._attachment_store is None:
            return
        for attachment in attachments:
            with contextlib.suppress(Exception):
                self._attachment_store.delete(attachment)
