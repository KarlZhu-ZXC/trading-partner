export function syntheticPriorAction(subject: string, instrument: string) {
  return { scope: { subject_id: subject, instrument_id: instrument }, as_of: "2026-10-10T12:00:00Z", coverage: "COMPLETE",
    lessons: [{ run_id: "retro_synthetic_period", review_id: "retro_review_synthetic_period", review_version: 2, action_index: 0,
      action: "Check the filing before another addition.", review_note: "The last period identified a missing filing.",
      reviewed_at: "2026-10-08T03:00:00Z", period_start: "2026-10-01T00:00:00Z", period_end: "2026-10-07T23:00:00Z",
      latest_follow_up: { journal_id: "journal_synthetic_action", created_at: "2026-10-09T00:00:00Z", status: "RESOLVED", note: "The filing was checked." },
      latest_deadline: { journal_id: "journal_synthetic_due", created_at: "2026-10-09T00:00:00Z", due_on: null },
      source_decisions: [{ subject_id: subject, primary_instrument_id: instrument, decision_id: "decision_synthetic_prior", title: "Earlier filing review",
        recorded_at: "2026-09-30T00:00:00Z", trade_plan_id: "trade_plan_synthetic_prior", trade_plan_version: 1 }] }] };
}
