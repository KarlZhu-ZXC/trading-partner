import { historicalTime } from "./historical-trade-plan.ts";
import { normalizedDecimal } from "./note-position-preview.ts";
import { sha256 } from "./sha256.ts";

export const SLEEVE_LABELS = { LONG_TERM: "Long Term", TACTICAL: "Tactical", UNASSIGNED: "Unassigned" } as const;
export type Sleeve = keyof typeof SLEEVE_LABELS;
type SleeveRealized = { sleeve: Sleeve; realized_pnl_before_fees: string | null; realized_pnl_after_fees: string | null };
export type SleeveTransfer = { from_sleeve: Sleeve; to_sleeve: Sleeve; quantity: string; effective_at: string };
export type SleeveScope = { provider: string; environment: string; account_ref: string; instrument_id: string; currency: string };
export type SleeveChoice = { snapshot_id: string; scope_hash: string; scope: SleeveScope; as_of: string; quantity: string };
export type SleeveSource = SleeveChoice & {
  fetched_at: string; source_start: string; activity_count: number; receipt_ids: string[];
  coverage_complete: boolean; checkpoint_id: string | null; snapshot_warnings: string[]; fingerprint: string;
};
export type SleeveProjection = {
  policy: "recorded_lifo_sleeves_v1"; start: string; end: string; quantity: string | null; expected_quantity: string;
  reconciled: boolean; basis_verified: boolean; warning_codes: string[];
  fill_order_gap?: { at: string; purchase_at?: string; reason: string };
  first_unsupported_event?: {
    activity_id: string; kind: string; occurred_at: string; instrument_id: string | null; quantity: string | null;
  };
  sleeves: Array<SleeveRealized & { quantity: string | null; purchase_cost: string | null; cost_basis: string | null }>;
  open_lots: Array<{ lot_source_id: string; sleeve: Sleeve; quantity: string; cost_basis: string | null }>;
  transfers: Array<SleeveTransfer & { pieces: Array<{ lot_source_id: string; quantity: string; cost_basis: string | null }> }>;
  sale_batches?: Array<{ occurred_at: string; sale_source_ids: string[];
    pieces: Array<{ lot_source_id: string; sleeve: Sleeve; quantity: string; cost_basis?: string | null }>;
    realized_by_sleeve?: SleeveRealized[] }>;
};
export type SleeveVersion = { version_id: string; created_at: string; document: {
  format: "sleeve_ledger_v1"; policy: "recorded_lifo_sleeves_v1"; scope_hash: string; source: SleeveSource;
  transfers: SleeveTransfer[]; opening_position_zero: boolean; projection: SleeveProjection;
  expected_version_id: string | null; request_id: string; authorization_note: string;
} };
export type SleeveRead = { source: SleeveSource; latest_version: SleeveVersion | null; source_projection: SleeveProjection;
  first_coverage_gap?: { start: string; end: string } | null;
};
export type SleevePreview = { preview_token: string; slot_key: string; source: SleeveSource; projection: SleeveProjection; expires_at: string };
export type SleeveSave = { preview_token: string; slot_key: string; request_id: string; confirmed: true; authorization_note: string };
export type SleeveReceipt = { status: "RECORDED" | "NOT_FOUND" | "CONFLICT"; version: SleeveVersion | null };
export type SleeveRecovery = Pick<SleeveSave, "slot_key" | "request_id"> & {
  source_fingerprint?: string;
  allocation_digest?: string;
};
export const SLEEVE_RECOVERY_KEY = "trading-partner-sleeve-recovery";
export function parseSleeveRecovery(raw: string | null): SleeveRecovery | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as SleeveRecovery;
    const digest = /^[a-f0-9]{64}$/;
    if (!/^sleeve:[a-f0-9]{64}$/.test(value.slot_key)
      || !/^console-sleeve-[a-f0-9-]{36}$/.test(value.request_id)
      || (value.source_fingerprint !== undefined && !digest.test(value.source_fingerprint))
      || (value.allocation_digest !== undefined && !digest.test(value.allocation_digest))) return null;
    const marker: SleeveRecovery = { slot_key: value.slot_key, request_id: value.request_id };
    if (value.source_fingerprint !== undefined) marker.source_fingerprint = value.source_fingerprint;
    if (value.allocation_digest !== undefined) marker.allocation_digest = value.allocation_digest;
    return marker;
  } catch { return null; }
}

function transferInputs(transfers: SleeveTransfer[]) {
  return transfers.map(transfer => {
    const quantity = normalizedDecimal(transfer.quantity);
    const time = historicalTime(transfer.effective_at);
    if (quantity === null || time === null) throw new Error("invalid sleeve transfer");
    return { time, fields: [transfer.from_sleeve, transfer.to_sleeve, quantity, time.toString()] };
  });
}

export function matchesProjectedTransfers(projection: SleeveProjection, transfers: SleeveTransfer[]) {
  // The ledger applies transfers chronologically, retaining draft order for equal times.
  const expected = transferInputs(transfers).sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  return JSON.stringify(expected.map(row => row.fields))
    === JSON.stringify(transferInputs(projection.transfers).map(row => row.fields));
}

export function sleeveAllocationDigest(source: SleeveSource, predecessor: string | null, opening: boolean, transfers: SleeveTransfer[]) {
  const { provider, environment, account_ref, instrument_id, currency } = source.scope;
  return sha256(JSON.stringify([source.scope_hash, source.snapshot_id, source.fingerprint,
    provider, environment, account_ref, instrument_id, currency, predecessor, opening,
    transferInputs(transfers).map(row => row.fields)]));
}

export async function matchesSleeveVersion(version: SleeveVersion | null, marker: SleeveRecovery): Promise<boolean> {
  const document = version?.document;
  if (document?.request_id !== marker.request_id
    || (marker.source_fingerprint && document.source?.fingerprint !== marker.source_fingerprint)) return false;
  if (!marker.allocation_digest) return true;
  return document.scope_hash === document.source.scope_hash && document.projection.reconciled === true
    && matchesProjectedTransfers(document.projection, document.transfers)
    && await sleeveAllocationDigest(document.source, document.expected_version_id,
      document.opening_position_zero, document.transfers) === marker.allocation_digest;
}
export function sleeveDraftIdentity(transfers: SleeveTransfer[], opening: boolean) {
  return JSON.stringify([transfers, opening]);
}
