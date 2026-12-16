export const AGENT_PROVIDER_STORAGE_KEY = "trading-partner-agent-provider-id";
export const LEGACY_AGENT_PROVIDER_STORAGE_KEY = "trading-partner-agent-model-id";
export const AGENT_MODEL_STORAGE_KEY = "trading-partner-agent-model-name";
export const AGENT_REASONING_STORAGE_KEY = "trading-partner-agent-reasoning-effort";
export const AGENT_RAIL_WIDTH_STORAGE_KEY = "trading-partner-agent-rail-width";
export const AGENT_DISMISSED_FAILURES_STORAGE_KEY = "trading-partner-agent-dismissed-failures";
export function scopedAgentStorageKey(
  base: string,
  providerId: string,
  modelName?: string,
): string {
  return [base, providerId, modelName].filter(Boolean).join(":");
}

export function readAgentStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeAgentStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The current-session selection remains usable without persistent storage.
  }
}

export function readDismissedFailureKeys(): Set<string> {
  try {
    const value = JSON.parse(window.localStorage.getItem(AGENT_DISMISSED_FAILURES_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((item): item is string =>
      typeof item === "string" && /^[A-Za-z0-9_.:-]{1,320}$/.test(item)).slice(-50));
  } catch {
    return new Set();
  }
}
