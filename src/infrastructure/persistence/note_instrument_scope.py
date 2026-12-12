"""Instrument scope of a stored Observation revision inside the caller's transaction."""

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from domain.common.enums import Market
from domain.external_note.instrument_scope import moomoo_code_for_instrument, resolve_moomoo_binding
from infrastructure.persistence.orm import (
    ExternalNoteIdentityRow,
    ExternalNoteRevisionRow,
    InstrumentRow,
)


def stored_note_instrument(
    session: Session, source: str, current: str | None, related_codes: tuple[str, ...],
) -> str | None:
    if source != "MOOMOO_NOTE":
        return current

    def find_ids(market: Market, symbol: str) -> tuple[str, ...]:
        return tuple(session.scalars(select(InstrumentRow.instrument_id).where(
            InstrumentRow.market == market.value, InstrumentRow.symbol == symbol,
        ).limit(2)))

    return resolve_moomoo_binding(current, related_codes, find_ids)


def note_instrument_candidates(instrument_id: str) -> ColumnElement[bool]:
    return note_scope_candidates((instrument_id,))


def note_scope_candidates(instrument_ids: tuple[str, ...]) -> ColumnElement[bool]:
    identity = ExternalNoteIdentityRow
    current = identity.primary_instrument_id.in_(instrument_ids)
    codes = {code for ref in instrument_ids if (code := moomoo_code_for_instrument(ref))}
    if not codes:
        return current
    related = ExternalNoteRevisionRow.related_codes
    return or_(current, and_(
        identity.source == "MOOMOO_NOTE",
        func.json_array_length(related) == 1,
        func.upper(func.trim(func.json_extract(related, "$[0]"))).in_(codes),
    ))
