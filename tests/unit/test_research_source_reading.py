"""Explicit source reads preserve exact scope, paging, attribution and draft isolation."""

from dataclasses import asdict, replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi import FastAPI

from application.ports.research_links import ResearchSourceContent, ResearchSourceLocation
from application.services.note_desk_service import NoteDeskService
from application.services.research_links_query_service import ResearchLinksQueryService
from conftest import FixedClock
from domain.common.errors import DataContractError
from domain.external_note.enums import NoteCoverage, NoteSpeakerKind
from domain.external_note.models import (
    AttributedNoteBlock,
    ExternalNoteIdentity,
    ExternalNoteRevision,
)
from domain.research.evidence_impact import ResearchSourceRef, ResearchSourceSnapshot
from domain.research.source_locator import ResearchSourceLocator
from infrastructure.system.redactor import DefaultSecretRedactor
from interfaces.console.research_links_api import router

NOW = datetime(2026, 10, 10, tzinfo=UTC)
SUFFIX = "00000000-0000-7000-8000-000000000099"
SUBJECT = f"case_{SUFFIX}"
NOTE = f"external_note_{SUFFIX}"
REVISION = f"external_note_revision_{SUFFIX}"
EVIDENCE = ResearchSourceRef("EVIDENCE", f"evidence_{SUFFIX}")
OBSERVATION = ResearchSourceRef("OBSERVATION", REVISION)


def setup(source=EVIDENCE):
    uow = MagicMock()
    uow.__enter__.return_value = uow
    uow.research_sources.get.return_value = ResearchSourceSnapshot(
        source,
        "Synthetic source",
        NOW,
        NOW,
        "synthetic",
    )
    uow.research_sources.read_content.return_value = ResearchSourceContent(
        (("Stored source text", "a" * 6001), ("Structured facts", '{"value": "0"}')),
        None,
        "user",
        ("SOURCE_AUTHOR_UNAVAILABLE",),
    )
    notes = MagicMock()
    notes.previous_revision.return_value = None
    notes.get.return_value = ExternalNoteIdentity(
        NOTE,
        "MOOMOO_NOTE",
        "synthetic",
        "Synthetic",
        "equity:US:SYNTH",
        NOW,
        NOW,
    )
    notes.revision_by_id.return_value = ExternalNoteRevision(
        note_revision_id=REVISION,
        note_id=NOTE,
        version=1,
        content_sha256="a" * 64,
        source_revision_key="synthetic",
        title="Synthetic",
        summary="private summary",
        full_body="raw private source",
        coverage=NoteCoverage.FULL,
        source_timestamp=NOW,
        observed_at=NOW,
        visibility="PRIVATE",
        related_provider_stock_ids=(),
        related_provider_codes=(),
        blocks=(
            AttributedNoteBlock(0, NoteSpeakerKind.USER, "USER", "first block"),
            AttributedNoteBlock(
                1,
                NoteSpeakerKind.NAMED_PERSON,
                "Quoted speaker",
                "https://synthetic.test/private/path " + "b" * 6001,
            ),
        ),
    )
    redactor = DefaultSecretRedactor()
    note_desk = NoteDeskService(notes, lambda: uow, FixedClock(NOW), redactor)
    service = ResearchLinksQueryService(
        lambda: uow,
        FixedClock(NOW),
        note_desk=note_desk,
        redactor=redactor,
    )
    return service, uow, notes


def read(service, source=EVIDENCE, **kwargs):
    return service.read_source(
        SUBJECT,
        source,
        as_of=NOW,
        private_content_authorized=True,
        **kwargs,
    )


def test_evidence_pages_stored_representations_without_inferred_author_or_summary():
    service, uow, notes = setup()
    first = read(service)
    assert first["author"] is None and first["recorded_by"] == "user"
    assert first["content"]["text"] == "a" * 6000
    assert first["content"]["next_text_offset"] == 6000
    second = read(service, text_offset=6000)
    assert second["content"]["text"] == "a"
    assert second["content"]["next_block_index"] == 1
    structured = read(service, block_index=1)
    assert structured["content"]["text"] == '{"value": "0"}'
    assert structured["content"]["next_block_index"] is None
    uow.commit.assert_not_called()
    uow.candidates.add.assert_not_called()
    notes.revision_by_id.assert_not_called()
    for position in ({"block_index": 2}, {"text_offset": 6002}, {"block_index": -1}):
        with pytest.raises(DataContractError):
            read(service, **position)
    uow.research_sources.read_content.return_value = None
    with pytest.raises(DataContractError):
        read(service)


def test_observation_reads_exact_revision_attribution_and_redacts_before_paging():
    service, uow, notes = setup(OBSERVATION)
    first = read(service, OBSERVATION, block_index=1)
    content = first["content"]
    assert first["author"] == "NAMED_PERSON" and content["speaker_label"] == "Quoted speaker"
    assert content["text"].startswith("[REDACTED_URL] ")
    assert content["content_redacted"] is True
    tail = read(service, OBSERVATION, block_index=1, text_offset=content["next_text_offset"])
    assert content["text"] + tail["content"]["text"] == "[REDACTED_URL] " + "b" * 6001
    notes.revision_by_id.assert_called_with(REVISION)
    notes.interpretation_for_revision.assert_not_called()
    uow.journal.list_related.assert_not_called()
    uow.commit.assert_not_called()
    uow.research_sources.read_content.assert_not_called()
    for position in ({"block_index": 2}, {"text_offset": 99999}):
        with pytest.raises(DataContractError):
            read(service, OBSERVATION, **position)


def test_source_scope_authorization_cutoff_and_missing_bodies_fail_closed():
    service, uow, notes = setup(OBSERVATION)
    for as_of, authorized in (
        (NOW, False),
        (NOW + timedelta(seconds=1), True),
        (NOW.replace(tzinfo=None), True),
    ):
        with pytest.raises(DataContractError):
            service.read_source(
                SUBJECT, OBSERVATION, as_of=as_of, private_content_authorized=authorized
            )
    notes.revision_by_id.assert_not_called()
    metadata = uow.research_sources.get.return_value
    for invalid in (
        replace(metadata, recorded_at=NOW + timedelta(seconds=1)),
        replace(metadata, fact_at=NOW + timedelta(seconds=1)),
        replace(metadata, source=EVIDENCE),
    ):
        uow.research_sources.get.return_value = invalid
        with pytest.raises(DataContractError):
            read(service, OBSERVATION)
    notes.revision_by_id.assert_not_called()
    uow.research_sources.get.return_value = None
    with pytest.raises(DataContractError):
        read(service, OBSERVATION)
    notes.revision_by_id.assert_not_called()
    service, uow, notes = setup(OBSERVATION)
    revision = notes.revision_by_id.return_value
    notes.revision_by_id.return_value = replace(
        revision, coverage=NoteCoverage.SUMMARY_ONLY, full_body=None, blocks=(),
    )
    cached = read(service, OBSERVATION)
    assert cached["content"]["text"] == revision.summary
    assert "OBSERVATION_CACHED_TEXT_UNVERIFIED" in cached["warning_codes"]
    for field in ("observed_at", "source_timestamp"):
        notes.revision_by_id.return_value = replace(
            revision, **{field: NOW + timedelta(microseconds=1)},
        )
        with pytest.raises(DataContractError):
            read(service, OBSERVATION)


@pytest.mark.asyncio
async def test_source_route_is_explicit_no_store_and_rejects_bad_exact_refs():
    service, uow, _ = setup()
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(research_links=service))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        path = f"/api/research/{SUBJECT}/evidence-source"
        params = {
            "kind": "EVIDENCE",
            "source_id": EVIDENCE.source_id,
            "as_of": NOW.isoformat(),
            "include_content": "true",
        }
        result = await client.get(path, params=params)
        assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
        assert result.json()["data"]["content"]["text"] == "a" * 6000
        for invalid in (
            {"kind": "UNKNOWN"},
            {"monitor_id": f"monitor_{SUFFIX}"},
            {"kind": "MONITOR"},
            {"text_offset": "-1"},
        ):
            assert (await client.get(path, params={**params, **invalid})).status_code == 422
        implicit = await client.get(path, params={**params, "include_content": "false"})
        assert implicit.status_code == 409
        assert implicit.headers["cache-control"] == "no-store"
        uow.research_sources.get.side_effect = DataContractError("private source failure")
        failure = await client.get(path, params=params)
        assert failure.status_code == 409 and "private source failure" not in failure.text
        assert failure.headers["cache-control"] == "no-store"


def location(kind="EVIDENCE_TEXT", *, path=(), text="Synthetic field"):
    return ResearchSourceLocation(
        ResearchSourceLocator(kind, "a" * 64, path=path),
        "Stored field",
        text,
        None,
        "user",
        ("SOURCE_LOCATION_CATALOG_BOUNDED",),
    )


@pytest.mark.parametrize("path", [("access_token",), ("credentials", 0, "value")])
def test_source_field_redacts_sensitive_leaf_and_ancestor_keys_before_preview_and_paging(path):
    service, uow, _ = setup()
    item = location("EVIDENCE_FIELD", path=path, text='"SYNTHETIC_CREDENTIAL_VALUE"')
    uow.research_sources.list_locations.return_value = (item,)
    uow.research_sources.read_location.return_value = item
    result = service.list_source_locations(
        SUBJECT, EVIDENCE, as_of=NOW, private_content_authorized=True
    )
    assert result["items"][0]["preview"] == "***REDACTED***"
    assert result["items"][0]["locator"] == asdict(item.locator)
    page = service.read_source_location(
        SUBJECT, EVIDENCE, item.locator, as_of=NOW, private_content_authorized=True
    )
    assert page["content"]["text"] == "***REDACTED***"
    assert page["content"]["content_redacted"] is True
    assert "SYNTHETIC_CREDENTIAL_VALUE" not in str(result) + str(page)
    with pytest.raises(DataContractError, match="outside this field"):
        service.read_source_location(
            SUBJECT,
            EVIDENCE,
            item.locator,
            as_of=NOW,
            private_content_authorized=True,
            text_offset=len("***REDACTED***") + 1,
        )
    uow.commit.assert_not_called()
    uow.candidates.add.assert_not_called()


def test_location_reader_binds_cutoff_identity_and_redacted_display_pagination():
    service, uow, _ = setup()
    item = location(text="https://synthetic.test/private/path " + "x" * 6001)
    uow.research_sources.list_locations.return_value = (item,) * 21
    uow.research_sources.read_location.return_value = item
    listing = service.list_source_locations(
        SUBJECT, EVIDENCE, as_of=NOW, private_content_authorized=True
    )
    assert listing["has_more"] is True and len(listing["items"]) == 20
    assert all(len(row["preview"]) == 500 for row in listing["items"])
    assert listing["source"] == asdict(EVIDENCE) and listing["as_of"] == NOW
    first = service.read_source_location(
        SUBJECT, EVIDENCE, item.locator, as_of=NOW, private_content_authorized=True
    )
    assert first["block_count"] == 1 and first["content"]["block_index"] == 0
    assert first["author"] is None and first["recorded_by"] == "user"
    assert first["source_locator"] == asdict(item.locator)
    assert first["content"]["next_text_offset"] == 6000
    tail = service.read_source_location(
        SUBJECT,
        EVIDENCE,
        item.locator,
        as_of=NOW,
        private_content_authorized=True,
        text_offset=6000,
    )
    assert first["content"]["text"] + tail["content"]["text"] == "[REDACTED_URL] " + "x" * 6001
    assert tail["content"]["next_text_offset"] is None
    uow.research_sources.read_location.assert_called_with(
        SUBJECT, EVIDENCE, item.locator, as_of=NOW
    )
    for cutoff, authorized in (
        (NOW, False),
        (NOW + timedelta(seconds=1), True),
        (NOW.replace(tzinfo=None), True),
    ):
        with pytest.raises(DataContractError):
            service.read_source_location(
                SUBJECT, EVIDENCE, item.locator, as_of=cutoff, private_content_authorized=authorized
            )
    uow.research_sources.read_location.return_value = replace(
        item, locator=replace(item.locator, fingerprint="b" * 64)
    )
    with pytest.raises(DataContractError, match="fingerprint"):
        service.read_source_location(
            SUBJECT, EVIDENCE, item.locator, as_of=NOW, private_content_authorized=True
        )


@pytest.mark.parametrize("key", ["https://synthetic.test/private/key", "password=SYNTHETIC_VALUE"])
def test_location_service_never_serializes_unsafe_raw_path_keys(key):
    service, uow, _ = setup()
    item = location("EVIDENCE_FIELD", path=(key,))
    uow.research_sources.list_locations.return_value = (item,)
    uow.research_sources.read_location.return_value = item
    with pytest.raises(DataContractError, match="identity is unavailable"):
        service.list_source_locations(SUBJECT, EVIDENCE, as_of=NOW, private_content_authorized=True)
    with pytest.raises(DataContractError, match="identity is unavailable"):
        service.read_source_location(
            SUBJECT, EVIDENCE, item.locator, as_of=NOW, private_content_authorized=True
        )


@pytest.mark.asyncio
async def test_location_post_routes_require_closed_explicit_body_and_preserve_binding():
    service, uow, _ = setup()
    item = location("EVIDENCE_FIELD", path=("facts", 0, "value"), text="null")
    uow.research_sources.list_locations.return_value = (item,)
    uow.research_sources.read_location.return_value = item
    app = FastAPI()
    app.include_router(router)
    app.state.container = SimpleNamespace(services=SimpleNamespace(research_links=service))
    body = {"source": asdict(EVIDENCE), "as_of": NOW.isoformat(), "include_content": True}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        listing_path = f"/api/research/{SUBJECT}/evidence-locations"
        read_path = f"/api/research/{SUBJECT}/evidence-location"
        listing = await client.post(listing_path, json=body)
        assert listing.status_code == 200 and listing.headers["cache-control"] == "no-store"
        row = listing.json()["data"]["items"][0]
        assert row["locator"]["path"] == ["facts", 0, "value"] and row["preview"] == "null"
        read_body = {**body, "source_locator": row["locator"]}
        read_result = await client.post(read_path, json=read_body)
        assert read_result.status_code == 200 and read_result.headers["cache-control"] == "no-store"
        assert read_result.json()["data"]["content"]["text"] == "null"
        for override in (
            {"include_content": False},
            {"include_content": "true"},
            {"include_content": 1},
            {"extra": True},
            {"limit": 21},
            {"offset": True},
            {"offset": -1},
        ):
            assert (await client.post(listing_path, json={**body, **override})).status_code == 422
        assert (
            await client.post(listing_path, json={"source": body["source"], "as_of": body["as_of"]})
        ).status_code == 422
        assert (
            await client.post(
                read_path,
                json={
                    **read_body,
                    "source_locator": {**row["locator"], "extra_private_key": "value"},
                },
            )
        ).status_code == 422
        uow.research_sources.read_location.side_effect = DataContractError("private field/key")
        failure = await client.post(read_path, json=read_body)
        assert failure.status_code == 409 and "private field/key" not in failure.text
        assert failure.headers["cache-control"] == "no-store"
