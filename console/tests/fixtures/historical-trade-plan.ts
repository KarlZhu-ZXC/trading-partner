/** Entirely synthetic history for helper and browser acceptance checks. */
export function syntheticHistoricalPlan(subjectId: string, overrides: Record<string, unknown> = {}) {
  return {
    plan_id: "trade_plan_00000000-0000-7000-8000-000000000799", version: 2, subject_id: subjectId,
    thesis_id: "thesis_00000000-0000-7000-8000-000000000798", instrument_id: "equity:US:SAMPLE",
    status: "ACTIVE", valid_from: "2027-01-01T00:00:00Z", valid_until: "2027-12-31T00:00:00Z",
    currency: "USD", reference_price: "9007199254740993.000000000000000001", reference_price_at: "2026-07-01T00:00:00Z",
    target_position_percent: "1.000000000000000001", max_position_percent: "2.0000", risk_budget_percent: "0.0000", stop_price: null,
    conditions: [{ condition_code: "ENTRY_PRICE", phase: "ENTRY", mode: "MONITORABLE", description: "Original entry threshold", severity: "MEDIUM",
      fact_type: "PRICE", metric_key: "price.close", comparator: "GTE", threshold: "0.000000010000000000001", unit: "USD", instrument_id: "equity:US:SAMPLE", max_fact_age_seconds: 3600, event_after: null },
    { condition_code: "REVIEW_EVENT", phase: "REVIEW", mode: "MONITORABLE", description: "Original future event intent", severity: "INFO",
      fact_type: "COMPANY_EVENT", metric_key: "event.earnings", comparator: "OCCURRED", threshold: null, unit: null, instrument_id: "equity:US:SAMPLE", max_fact_age_seconds: 86400, event_after: "2027-06-01T00:00:00Z" },
    { condition_code: "INVALIDATION_MANUAL", phase: "INVALIDATION", mode: "MANUAL", description: "Original manual invalidation", severity: "HIGH",
      fact_type: null, metric_key: null, comparator: null, threshold: null, unit: null, instrument_id: null, max_fact_age_seconds: null, event_after: null }],
    notes: "Original Plan notes retained with this Decision.", confirmed_by: "user", created_at: "2026-07-01T00:00:00Z", schema_version: 1, execution_effect: false,
    ...overrides,
  };
}
