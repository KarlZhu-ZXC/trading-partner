from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import Mock

import pytest
from sqlalchemy import create_engine

from application.services.today_review_service import TodayReviewService
from domain.review_item.enums import ReviewItemSourceType, ReviewItemStatus
from infrastructure.persistence.external_note_review_repository import (
    SqlAlchemyExternalNoteReviewRepository,
)
from infrastructure.persistence.orm.operations import ExternalNoteReviewRevisionRow

NOW = datetime(2026, 9, 15, tzinfo=UTC)
OLD = NOW - timedelta(days=2)


def code(value):
    return NS(value=value)


def subject(identity="s1", instrument="equity:US:SYNTHETIC"):
    return NS(subject_id=identity, primary_instrument_id=instrument, title=f"Subject {identity}")


def decision(identity="d1", scope="s1", at=OLD, due=None, supersedes=None):
    return NS(
        decision_id=identity,
        subject_id=scope,
        decided_by="user",
        recorded_at=at,
        review_due_at=due,
        supersedes_decision_id=supersedes,
        title="Synthetic reviewed view",
    )


def item(identity="n1", scope="s1", kind="OBSERVATION_REVIEW_DUE", at=OLD, **updates):
    return NS(
        **(
            dict(
                source_type=code(kind),
                source_ref=identity,
                subject_id=scope,
                title="Synthetic reminder",
                detail="Synthetic source",
                first_seen_at=at,
                last_seen_at=NOW,
                due_at=None,
                href="/reviews",
                severity=code("ATTENTION"),
                active_at_source=True,
                status=code("OPEN"),
            )
            | updates
        )
    )


def service(subjects=None, decisions=(), items=(), observations=(), events=(), agenda=()):
    uow = NS(
        subjects=NS(list=lambda **kw: (subject(),) if subjects is None else subjects),
        decisions=NS(
            list_by_subject=lambda sid, **kw: tuple(d for d in decisions if d.subject_id == sid)
        ),
    )
    reviews = NS(
        list_latest=lambda *, statuses, limit, offset=0: tuple(
            row for row in observations if row.status.value in statuses
        )[offset:offset + limit],
        latest_for_revisions=lambda ids: {
            row.note_revision_id: row for row in observations if row.note_revision_id in ids
        },
    )
    notes = NS(
        latest_processing_failures=lambda **kw: ((), False),
        revision_by_id=lambda identity: NS(
            note_id="note1", note_revision_id=identity, observed_at=OLD, title="Synthetic Note",
            related_provider_codes=(),
        ),
        get=lambda identity: NS(source="MOOMOO_NOTE", primary_instrument_id="equity:US:SYNTHETIC"),
    )
    monitors = NS(
        get_rule_states=lambda _: (),
        latest_judgment=lambda _: None,
        list_current=lambda: (
            NS(
                monitor_id="m1",
                version=1,
                name="Synthetic Monitor",
                valid_until=None,
                subject_id="s1",
                status=code("ACTIVE"),
                created_at=OLD,
            ),
        ),
        list_events_for_monitor_version=lambda *a, **kw: events,
        latest_resolution=lambda identity: None,
    )
    items_repo = NS(list=lambda **kw: items, decision_reminder_actions=lambda *args, **kw: {})
    agenda_repo = NS(list_visible=lambda **kw: agenda)
    return TodayReviewService(
        lambda: nullcontext(uow),
        items_repo,
        reviews,
        notes,
        monitors,
        agenda_repo,
        NS(now=lambda: NOW),
        "Asia/Shanghai",
    ), items_repo


def test_same_instrument_groups_subjects_without_merging_decision_verdicts():
    s, _ = service(
        subjects=(subject(), subject("s2")),
        decisions=(decision(at=NOW),),
        items=(item(), item("other", "s2")),
    )
    result = s.get()
    assert len(result.groups) == 1
    assert result.groups[0].status == "ACTIVE"
    assert {v.subject_id for v in result.groups[0].subjects} == {"s1", "s2"}
    assert {v.subject_id for v in result.groups[0].reasons} == {"s1", "s2"}
    assert all(f"subject-{v.subject_id}" in v.href for v in result.groups[0].subjects)


def test_latest_review_collapses_old_but_new_source_reopens():
    s, _ = service(decisions=(decision(at=NOW),), items=(item(),))
    assert s.get().groups[0].status == "REVIEWED"
    s, _ = service(decisions=(decision(),), items=(item(at=NOW),))
    assert s.get().groups[0].status == "ACTIVE"


def test_due_decision_without_review_item_and_future_followup():
    s, _ = service(decisions=(decision(due=OLD),))
    group = s.get().groups[0]
    assert group.status == "ACTIVE" and group.priority == "DUE"
    assert group.reasons[0].source_type == "DECISION_REVIEW_DUE"
    s, _ = service(decisions=(decision(due=NOW + timedelta(days=1)),))
    assert s.get().groups[0].status == "DEFERRED"


def test_manually_resolved_decision_does_not_reappear_after_review_item_page_limit():
    due = decision("resolved", due=OLD)
    other = decision("open", due=OLD)
    s, repo = service(decisions=(due, other), items=tuple(item(f"noise-{i}") for i in range(1000)))

    def resolved(ids, *, as_of):
        assert set(ids) == {"resolved", "open"} and as_of == NOW
        return {("s1", "resolved"): (ReviewItemStatus.RESOLVED, None),
                ("s2", "open"): (ReviewItemStatus.RESOLVED, None)}

    repo.decision_reminder_actions = resolved
    result = s.get()
    assert result.coverage["REVIEW_ITEMS"] == "PARTIAL"
    assert [reason.source_id for group in result.groups for reason in group.reasons
            if reason.source_type == "DECISION_REVIEW_DUE"] == ["open"]
    repo.decision_reminder_actions = Mock(side_effect=RuntimeError)
    degraded = s.get()
    assert "DECISION_REMINDER_ACTIONS_UNAVAILABLE" in degraded.warnings
    assert {reason.source_id for group in degraded.groups for reason in group.reasons
            if reason.source_type == "DECISION_REVIEW_DUE"} == {"resolved", "open"}


def test_manually_rescheduled_decision_uses_new_deadline_and_original_link():
    s, repo = service(decisions=(decision(due=OLD),))
    due = NOW + timedelta(days=2)
    repo.decision_reminder_actions = lambda *_args, **_kwargs: {
        ("s1", "d1"): (ReviewItemStatus.ACKNOWLEDGED, due),
    }
    group, = s.get().groups
    assert group.status == "DEFERRED" and group.review_due_at == due
    assert "supersedes_decision_id=d1" in group.reasons[0].href


def test_unrelated_decision_keeps_prior_reminders_and_exact_followup_links():
    due = decision("due", due=OLD)
    future = decision("future", due=NOW + timedelta(days=1))
    latest = decision("latest", at=NOW)
    svc, _ = service(decisions=(due, future, latest))
    group = svc.get().groups[0]
    assert group.status == "ACTIVE" and group.priority == "DUE"
    assert group.review_due_at == OLD
    assert {reason.source_id for reason in group.reasons} == {"due", "future"}
    assert all(
        f"supersedes_decision_id={reason.source_id}" in reason.href
        and "subject_id=s1" in reason.href
        and "reminder_observed_at=" in reason.href
        for reason in group.reasons
    )

    from urllib.parse import parse_qs, urlsplit

    from domain.review_item.enums import ReviewItemSourceType

    stored = item("due", at=NOW - timedelta(hours=1),
                  kind=ReviewItemSourceType.DECISION_REVIEW_DUE)
    stored.source_type = ReviewItemSourceType.DECISION_REVIEW_DUE
    svc, _ = service(decisions=(due, future, latest), items=(stored,))
    reasons = {reason.source_id: reason for reason in svc.get().groups[0].reasons}
    for reason_id, expected in (("due", stored.first_seen_at), ("future", NOW)):
        fields = parse_qs(urlsplit(reasons[reason_id].href).query)
        assert fields["reminder_observed_at"] == [expected.isoformat()]

    successor = decision("successor", at=NOW, supersedes="due")
    svc, _ = service(decisions=(due, future, latest, successor))
    group = svc.get().groups[0]
    assert group.status == "DEFERRED"
    assert [reason.source_id for reason in group.reasons] == ["future"]
    assert group.review_due_at == future.review_due_at


def test_broker_agent_and_errors_never_collapse_under_research_decision():
    rows = (
        item("broker", kind="BROKER_ORDER_INTENT"),
        item("agent", kind="AGENT_PENDING_ACTION"),
        item("error", kind="SCORECARD_GAP", severity=code("ERROR")),
    )
    s, _ = service(decisions=(decision(at=NOW),), items=rows)
    result = s.get()
    assert len(result.unscoped) == 2
    assert result.groups[0].status == "ACTIVE"
    assert result.groups[0].priority == "ERROR"


def observation(status="PENDING", due=None):
    return NS(
        review_id="review1",
        note_id="note1",
        note_revision_id="n1",
        subject_id="s1",
        created_at=NOW,
        status=code(status),
        due_at=due,
    )


def test_observation_duplicate_dedup_and_source_resolution_tombstone():
    s, _ = service(items=(item(),), observations=(observation(),))
    assert len(s.get().groups[0].reasons) == 1
    s, _ = service(items=(item(),), observations=(observation("ADOPTED"),))
    assert s.get().groups == ()
    s, _ = service(
        items=(item(),), observations=(observation("DEFERRED", NOW + timedelta(days=1)),)
    )
    assert s.get().groups[0].status == "DEFERRED"


@pytest.mark.parametrize("open_count", [1, 501, 1000, 1001])
def test_today_observations_page_open_reviews_and_reconcile_closed_reminder(open_count):
    engine = create_engine("sqlite://")
    table = ExternalNoteReviewRevisionRow.__table__
    try:
        table.create(engine)

        def pending(key):
            return dict(
                review_id=f"external_note_review_{key}", note_revision_id=key,
                note_id="note1", version=1,
                status="PENDING", subject_id="s1", decision_id=None, actor="system",
                authorization_note="Synthetic observation", idempotency_key=key,
                created_at=NOW.isoformat(),
            )

        with engine.begin() as conn:
            conn.execute(table.insert(), [pending(f"rev-{i:04d}") for i in range(open_count)])
            conn.execute(table.insert(), pending("closed"))
            conn.execute(table.insert(), pending("closed") | dict(
                version=2, status="ADOPTED", decision_id="decision", actor="user",
                idempotency_key="adopt",
            ))
        svc, _ = service(items=(item("closed"),))
        svc._reviews = SqlAlchemyExternalNoteReviewRepository(engine)
        digest = svc.get()
        group, = digest.groups
        assert {r.source_id for r in group.reasons} == {
            f"rev-{i:04d}" for i in range(max(0, open_count - 1000), open_count)
        }
        assert digest.coverage["OBSERVATIONS"] == ("PARTIAL" if open_count > 1000 else "COMPLETE")
    finally:
        engine.dispose()


def event(identity, at, kind="TRIGGERED"):
    return NS(
        event_id=identity,
        created_at=at,
        monitor_version=1,
        rule_code="RULE",
        event_type=code(kind),
        message="Synthetic transition",
    )


def test_repeated_monitor_polling_does_not_reopen_review_but_new_transition_does():
    # Use shared value enum stand-ins whose equality behaves like StrEnum.
    events = (event("old", OLD), event("poll", NOW))
    s, _ = service(decisions=(decision(at=OLD + timedelta(days=1)),), events=events)
    group = s.get().groups[0]
    assert group.status == "REVIEWED"
    assert group.reasons[0].source_id == "old"
    s, _ = service(
        decisions=(decision(at=OLD + timedelta(days=1)),),
        events=(
            event("old", OLD),
            event("recovered", OLD + timedelta(hours=1), "RECOVERED"),
            event("again", NOW),
        ),
    )
    assert s.get().groups[0].status == "ACTIVE"
    s, _ = service(events=(event("old", OLD), event("recovered", NOW, "RECOVERED")))
    assert s.get().groups == ()


def test_ambiguous_unscoped_is_not_linked_by_title_and_null_instruments_stay_separate():
    s, _ = service(
        subjects=(subject(instrument=None), subject("s2", None)),
        items=(item(), item("second", "s2"), item("unscoped", None)),
    )
    result = s.get()
    assert len(result.groups) == 2
    assert result.unscoped[0].subject_id is None


def test_resolved_inactive_reminders_excluded_and_source_failure_exposed():
    s, repo = service(
        items=(item(status=code("RESOLVED")), item("inactive", active_at_source=False))
    )
    assert s.get().groups == ()

    def fail(**kwargs):
        raise RuntimeError("Private source must never appear in diagnostic")

    repo.list = fail
    result = s.get()
    assert result.coverage["REVIEW_ITEMS"] == "UNAVAILABLE"
    assert result.coverage["OBSERVATIONS"] == "COMPLETE"
    assert "Private source" not in result.model_dump_json()


def test_history_limit_disclosed():
    s, _ = service(items=tuple(item(f"r{i}") for i in range(1000)))
    result = s.get()
    assert result.coverage["REVIEW_ITEMS"] == "PARTIAL"
    assert "REVIEW_ITEMS_HISTORY_BOUNDED" in result.warnings


def test_canceled_agenda_removes_materialized_duplicate():
    agenda = NS(
        status=code("CANCELLED"),
        recorded_at=OLD,
        agenda_item_id="a1",
        subject_id="s1",
        title="Cancelled fixture",
    )
    s, _ = service(items=(item("a1", kind="CATALYST_AGENDA"),), agenda=(agenda,))
    assert s.get().groups == ()


def test_rescheduled_agenda_replaces_old_due_reminder_until_the_new_window():
    new_start = NOW + timedelta(days=2)
    original = dict(
        agenda_item_id="a1", subject_id="s1", status=code("UPCOMING"), version=1,
        title="Original appointment", recorded_at=OLD, window_start=OLD,
        expected_question=None, outcome_note=None,
    )
    revised = original | dict(
        version=2, title="Revised appointment", recorded_at=NOW, window_start=new_start,
    )
    s, _ = service(
        items=(item("a1", kind="CATALYST_AGENDA", due_at=OLD),),
        agenda=(NS(**original), NS(**revised)),
    )

    assert s.get().groups == ()
    s._clock.now = lambda: new_start
    group, = s.get().groups
    reminder, = group.reasons
    assert group.priority == "DUE"
    assert (reminder.title, reminder.due_at) == ("Revised appointment", new_start)


def test_research_failure_preserves_materialized_due_decision():
    s, _ = service(items=(item("d1", kind="DECISION_REVIEW_DUE", due_at=OLD),))

    def failed_uow():
        raise RuntimeError("Synthetic research unavailable")

    s._uow = failed_uow
    result = s.get()
    assert result.coverage["DECISIONS"] == "UNAVAILABLE"
    assert result.unscoped[0].source_id == "d1"


def test_today_saved_question_reminder_opens_exact_question():
    s, _ = service(
        decisions=(decision(at=NOW),),
        items=(item(
            identity="rev_2", source_type=ReviewItemSourceType.OPEN_QUESTION_DUE,
            href="/research?subject_id=s1&section=thesis#research-section-questions",
            due_at=OLD,
        ),),
    )
    group = s.get().groups[0]
    assert group.status == "ACTIVE"
    reminder = group.reasons[0]
    assert reminder.href == "/research?subject_id=s1&section=thesis&question_id=rev_2"


def test_untrusted_persisted_href_uses_safe_local_fallback():
    for href in ["javascript:alert(1)", "//external.invalid", "/\\external.invalid", "/\n/evil"]:
        s, _ = service(items=(item(href=href),))
        assert s.get().groups[0].reasons[0].href == "/decision-workbench#reviews"
    s, _ = service(items=(item(href="/research?section=quick-review#subject-s1"),))
    assert s.get().groups[0].reasons[0].href == "/research?section=quick-review#subject-s1"


def test_unscoped_observation_maps_only_one_exact_instrument_subject():
    obs = observation()
    obs.subject_id = None
    s, _ = service(observations=(obs,))
    assert s.get().groups[0].reasons[0].subject_id == "s1"
    s, _ = service(subjects=(subject(), subject("s2")), observations=(obs,))
    assert s.get().groups == ()
    assert s.get().unscoped[0].subject_id is None
    s, _ = service(subjects=(subject(instrument="equity:US:DIFFERENT"),), observations=(obs,))
    assert s.get().unscoped[0].subject_id is None


def test_rebound_revision_does_not_send_a_reminder_to_the_current_instrument():
    svc, _ = service(observations=(observation(),))
    svc._notes.revision_by_id = lambda key: NS(
        note_id="note1", note_revision_id=key, observed_at=OLD, title="Synthetic",
        related_provider_codes=("US.OLD",),
    )
    digest = svc.get()
    assert digest.groups == () and digest.unscoped[0].subject_id is None


def test_failed_note_processing_remains_visible_even_after_general_review():
    svc, *_ = service(decisions=(decision(),))
    svc._notes.latest_processing_failures = lambda **kw: ((
        NS(instrument_id="equity:US:SYNTHETIC", note_revision_id="revision_failed", failed_at=OLD),
    ), False)
    svc._reviews.latest_for_revisions = lambda ids: {
        key: NS(subject_id="s1", created_at=OLD) for key in ids
    }
    digest = svc.get()
    group = next(
        g for g in digest.groups if any(r.source_type == "NOTE_PROCESSING" for r in g.reasons)
    )
    assert group.status == "ACTIVE" and group.priority == "ERROR"
    assert digest.coverage["NOTE_PROCESSING"] == "COMPLETE"


def test_recovered_current_rule_does_not_retain_stale_unavailable_event():
    svc, _ = service(events=(event("failed", OLD, "NOT_EVALUATED"),))
    svc._monitors.get_rule_states = lambda _: (
        NS(rule_code="RULE", monitor_version=1, updated_at=NOW, state=code("QUIET")),
    )
    assert svc.get().groups == ()


def test_successful_current_judgment_clears_legacy_unavailable_reminder():
    svc, _ = service(events=(event("failed", OLD, "JUDGMENT_UNAVAILABLE"),))
    svc._monitors.latest_judgment = lambda _: NS(
        monitor_version=1, status="SUCCEEDED", created_at=NOW
    )
    assert svc.get().groups == ()
