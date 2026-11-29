"""Resolve a note revision's immutable provider code against local instruments."""

from collections.abc import Callable
from dataclasses import replace

from application.ports.instrument_unit_of_work import InstrumentUnitOfWork
from domain.common.enums import Market
from domain.external_note.instrument_scope import resolve_moomoo_binding
from domain.external_note.models import ExternalNoteIdentity, ExternalNoteRevision


def note_instrument_id(
    current_instrument_id: str | None,
    codes: tuple[str, ...],
    instruments: Callable[[], InstrumentUnitOfWork] | None,
) -> str | None:
    if instruments is None:
        return resolve_moomoo_binding(current_instrument_id, codes, None)

    def find_ids(market: Market, symbol: str) -> tuple[str, ...]:
        with instruments() as uow:
            matches = uow.instruments.find_by_symbol(market, symbol)
            return tuple(item.instrument_id for item in matches)

    return resolve_moomoo_binding(current_instrument_id, codes, find_ids)


def revision_matches_instrument(
    identity: ExternalNoteIdentity,
    revision: ExternalNoteRevision,
    instrument_id: str,
    instruments: Callable[[], InstrumentUnitOfWork] | None,
) -> bool:
    return revision_instrument_id(identity, revision, instruments) == instrument_id


def revision_instrument_id(
    identity: ExternalNoteIdentity,
    revision: ExternalNoteRevision,
    instruments: Callable[[], InstrumentUnitOfWork] | None,
) -> str | None:
    bound = identity.primary_instrument_id
    if identity.source == "MOOMOO_NOTE":
        bound = note_instrument_id(bound, revision.related_provider_codes, instruments)
    return bound


def revision_note_identity(
    identity: ExternalNoteIdentity,
    revision: ExternalNoteRevision,
    instruments: Callable[[], InstrumentUnitOfWork] | None,
) -> ExternalNoteIdentity:
    return replace(
        identity, title=revision.title,
        primary_instrument_id=revision_instrument_id(identity, revision, instruments),
    )
