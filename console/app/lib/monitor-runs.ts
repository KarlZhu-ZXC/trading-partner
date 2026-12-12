type Dict = Record<string, unknown>;

export type MonitorRunTarget = {
  instrumentIds: string[];
  monitorId: string;
  monitorName: string | null;
  version: number | null;
};

export type MonitorRunPresentation = {
  nameLabel: string;
  symbolLabel: string;
  targets: MonitorRunTarget[];
};

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function monitorVersion(value: unknown): number | null {
  const numeric = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof numeric === "number" && Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function instrumentSymbol(instrumentId: string): string {
  const parts = instrumentId.split(":");
  return parts.at(-1) ?? instrumentId;
}

function shortMonitorId(monitorId: string): string {
  return monitorId.length > 16 ? `${monitorId.slice(0, 12)}…` : monitorId;
}

export function monitorRunTargets(run: Dict, dashboardItems: Dict[]): MonitorRunTarget[] {
  const currentById = new Map<string, Dict>();
  for (const item of dashboardItems) {
    const monitor = (item.monitor ?? {}) as Dict;
    const monitorId = stringValue(monitor.monitor_id);
    if (monitorId) currentById.set(monitorId, monitor);
  }

  const targetsById = new Map<string, MonitorRunTarget>();
  const observations = Array.isArray(run.observations) ? run.observations : [];
  for (const value of observations) {
    if (!value || typeof value !== "object") continue;
    const observation = value as Dict;
    const monitorId = stringValue(observation.monitor_id);
    if (!monitorId) continue;
    const target: MonitorRunTarget = targetsById.get(monitorId) ?? {
      monitorId, instrumentIds: [], version: null, monitorName: null,
    };
    const instrumentId = stringValue(observation.instrument_id);
    if (instrumentId && !target.instrumentIds.includes(instrumentId)) target.instrumentIds.push(instrumentId);
    target.version ??= monitorVersion(observation.monitor_version);
    targetsById.set(monitorId, target);
  }

  const selectedMonitorIds = stringList(run.selected_monitor_ids);
  const requestedMonitorIds = stringList(run.requested_monitor_ids);
  // Pre-observation receipts can have an empty selection added by migration.
  // A recorded count can confirm every requested monitor ran, but not which subset ran.
  const legacySelection = !Array.isArray(run.selected_monitor_ids) || run.observation_history_complete === false;
  const allRequested = run.monitors_evaluated === undefined || run.monitors_evaluated === requestedMonitorIds.length;
  const monitorIds = !selectedMonitorIds.length && !targetsById.size && legacySelection && allRequested
    ? requestedMonitorIds
    : selectedMonitorIds;
  for (const monitorId of monitorIds) {
    if (targetsById.has(monitorId)) continue;
    targetsById.set(monitorId, { monitorId, instrumentIds: [], version: null, monitorName: null });
  }

  for (const target of targetsById.values()) {
    const current = currentById.get(target.monitorId);
    if (!current || target.version === null || target.version !== monitorVersion(current.version)) continue;
    target.monitorName = stringValue(current.name);
    const primary = stringValue(current.primary_instrument_id);
    if (!target.instrumentIds.length && primary) target.instrumentIds.push(primary);
  }
  return [...targetsById.values()];
}

export function monitorRunPresentation(run: Dict, dashboardItems: Dict[]): MonitorRunPresentation {
  const targets = monitorRunTargets(run, dashboardItems);
  const symbols = [...new Set(targets.flatMap((target) => target.instrumentIds))].map(instrumentSymbol);
  const visibleSymbols = symbols.slice(0, 3);
  const symbolLabel = visibleSymbols.length
    ? `${visibleSymbols.join(" / ")}${symbols.length > visibleSymbols.length ? ` +${symbols.length - visibleSymbols.length}` : ""}`
    : "Target not recorded";

  let nameLabel = run.monitors_evaluated === 0 ? "No monitors evaluated" : "Unresolved Monitor";
  if (targets.length === 1) {
    const target = targets[0];
    nameLabel = target.monitorName
      ?? `Monitor ${shortMonitorId(target.monitorId)}${target.version === null ? "" : ` · v${target.version}`}`;
  } else if (targets.length > 1) {
    nameLabel = `${targets.length} Monitors`;
  }

  return { nameLabel, symbolLabel, targets };
}
