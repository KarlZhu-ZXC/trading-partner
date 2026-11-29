type Dict = Record<string, unknown>;

export type MonitorPlanBinding = {
  monitorId: string;
  monitorVersion: number;
  instrumentId: string | null;
  subjectId: string;
  planId: string;
  planVersion: number;
};

function record(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
}

function identity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function version(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function monitorPlanBinding(monitor: Dict): MonitorPlanBinding | null {
  if (!identity(monitor.monitor_id) || !version(monitor.version)
    || !identity(monitor.subject_id) || !identity(monitor.trade_plan_id)
    || !version(monitor.trade_plan_version)
    || (monitor.primary_instrument_id !== null && !identity(monitor.primary_instrument_id))) return null;
  return {
    monitorId: monitor.monitor_id, monitorVersion: monitor.version,
    instrumentId: monitor.primary_instrument_id as string | null,
    subjectId: monitor.subject_id, planId: monitor.trade_plan_id, planVersion: monitor.trade_plan_version,
  };
}

export function boundPlanReviewPath(binding: MonitorPlanBinding): string {
  const query = new URLSearchParams({
    version: String(binding.planVersion), monitor_id: binding.monitorId,
    monitor_version: String(binding.monitorVersion),
  });
  return `/api/research/${encodeURIComponent(binding.subjectId)}/plans/${encodeURIComponent(binding.planId)}/review?${query}`;
}

export function matchesBoundPlanReview(value: unknown, binding: MonitorPlanBinding): boolean {
  const data = record(value), plan = record(data.plan), monitor = record(data.monitor);
  return data.subject_id === binding.subjectId && data.plan_id === binding.planId
    && data.plan_version === binding.planVersion && plan.subject_id === binding.subjectId
    && plan.plan_id === binding.planId && plan.version === binding.planVersion
    && monitor.monitor_id === binding.monitorId && monitor.version === binding.monitorVersion
    && monitor.primary_instrument_id === binding.instrumentId && data.execution_effect === false;
}
