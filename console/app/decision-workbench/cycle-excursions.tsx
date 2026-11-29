"use client";

import { useEffect, useRef, useState } from "react";
import { scaleDecimals } from "../lib/decimal-sums";
import { historicalTime } from "../lib/historical-trade-plan";
import { activityCoverageLabelsEn, coverageReasonLabels, readCoverageDiagnosis, readCoverageGap, readUnresolvedSecurityActivity } from "../lib/fill-cycle-review";
import { postApi } from "../lib/api";
import { Button, DescriptionList, Disclosure, ErrorNote, formatDate } from "../components/ui";

type Row = Record<string, unknown>;
type Range = { observed: string; upper_bound: string; exact: boolean };
type VerifiedDividend = {
  ex_date: string; payment_date: string; paid_at: string; cash_amount: string;
  per_share: string; eligible_shares: string; provider_transaction_id: string;
  coverage_receipt_ids: string[]; declaration_source: string; declaration_report: string; declaration_fetched_at: string;
  ex_date_fill_count?: number;
};
type Result = {
  adverse: Range; favorable: Range; currency: string; source: string; net_realized: string | null;
  fee_basis?: "EXCLUDES_FEES";
  gross_realized?: string;
  gross_including_verified_dividend?: string;
  start: string; end: string; read_at: string; fetched_at: string;
  coverage_receipt_id?: string; coverage_receipt_ids?: string[];
  session_count: number; full_holding_sessions: number; sessions_with_fills: number;
  algorithm_version?: string;
  source_reports?: string[];
  minute_sessions?: string[];
  minute_fallbacks?: { date: string; reason: string }[];
  net_including_verified_dividend?: string;
  verified_cash_dividend?: VerifiedDividend;
  verified_cash_dividends?: VerifiedDividend[];
};
type GapEvidence = {
  first_unresolved_security_activity?: unknown;
  coverage_gap?: unknown;
  coverage_diagnosis?: unknown;
  corporate_action_dates?: string[];
  source?: string;
  source_reports?: string[];
  fetched_at?: string;
  reported_splits?: { effective_date: string; shares_before: number; shares_after: number }[];
  reported_cash_dividends?: { ex_date: string; per_share: string }[];
  ledger_warning_codes?: string[];
  ledger_activity?: {
    provider_transaction_id: string; occurred_at: string; kind: string; source_type: string;
  };
};
const priceSources: Readonly<Record<string, string>> = {
  alpha_vantage: "Alpha Vantage",
  moomoo: "Moomoo OpenD",
};
const minuteReasons: Readonly<Record<string, string>> = {
  MINUTES_UNAVAILABLE: "Requested minute bars were unavailable",
  MINUTES_NOT_REQUESTED: "Minute bars were outside this read’s request scope",
  INCOMPLETE_MINUTE_GRID: "Minute bars did not cover the full regular session",
  MINUTE_DAILY_OHLC_MISMATCH: "Minute prices disagreed with the daily open, high, low or close",
  FILL_OUTSIDE_MATCHING_MINUTE: "A fill price fell outside its matching minute range",
};
const decimal = (value: unknown): value is string => typeof value === "string" && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value);
const hasText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const exchangeDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/New_York", dateStyle: "short" });

function sessionDate(value: unknown) {
  const at = historicalTime(value);
  return at === null ? null : dateAt(at);
}

const dateAt = (at: bigint) => exchangeDate.format(Number(at / BigInt(1_000_000)));

function dividendsFor(result: Result) {
  return result.verified_cash_dividends ?? (result.verified_cash_dividend ? [result.verified_cash_dividend] : []);
}

function verifyDividends(result: Result, provider: unknown, readAt: bigint, beforeFees: boolean) {
  const dividends = dividendsFor(result);
  const total = beforeFees ? result.gross_including_verified_dividend : result.net_including_verified_dividend;
  const otherTotal = beforeFees ? result.net_including_verified_dividend : result.gross_including_verified_dividend;
  const exit = beforeFees ? result.gross_realized : result.net_realized;
  const requiresDividend = ["cycle_excursions_v4", "cycle_excursions_v5", "cycle_excursions_v6"]
    .includes(result.algorithm_version ?? "");
  if (otherTotal !== undefined || !Array.isArray(dividends)
    || (result.verified_cash_dividend !== undefined && result.verified_cash_dividends !== undefined)) return false;
  if (!dividends.length) return !requiresDividend && total === undefined;
  if (provider !== "schwab" || result.source !== "moomoo" || !decimal(total) || !decimal(exit)
    || (result.algorithm_version === "cycle_excursions_v5" && dividends.length < 2)) return false;

  const readDate = dateAt(readAt);
  const zero = BigInt(0);
  for (const dividend of dividends) {
    if (!dividend || !hasText(dividend.ex_date)
      || historicalTime(`${dividend.ex_date}T00:00:00Z`) === null
      || dividend.ex_date <= result.start || dividend.ex_date > result.end
      || !hasText(dividend.payment_date)
      || sessionDate(dividend.paid_at) !== dividend.payment_date
      || dividend.payment_date <= dividend.ex_date || dividend.payment_date >= readDate
      || !hasText(dividend.provider_transaction_id) || !Array.isArray(dividend.coverage_receipt_ids)
      || !dividend.coverage_receipt_ids.length || !dividend.coverage_receipt_ids.every(hasText)
      || dividend.declaration_source !== "alpha_vantage" || dividend.declaration_report !== "DIVIDENDS") return false;
    const declaredAt = historicalTime(dividend.declaration_fetched_at);
    const values = [dividend.cash_amount, dividend.per_share, dividend.eligible_shares];
    if (declaredAt === null || declaredAt < readAt || !values.every(decimal)) return false;
    const { units: [cash, rate, shares], scale } = scaleDecimals(values);
    if (cash <= zero || rate <= zero || shares <= zero
      || cash * BigInt(10) ** BigInt(scale) !== rate * shares) return false;
  }
  const uniqueKeys = ["ex_date", "payment_date", "provider_transaction_id"] as const;
  if (uniqueKeys.some(key => new Set(dividends.map(dividend => dividend[key])).size !== dividends.length)) return false;
  const { units: [inclusive, realized, ...credits] } = scaleDecimals([total, exit, ...dividends.map(row => row.cash_amount)]);
  return inclusive === credits.reduce((sum, credit) => sum + credit, realized);
}

function rangeText(range: Range, currency: string) {
  return range.exact ? `${range.observed} ${currency}`
    : `${range.observed} to ${range.upper_bound} ${currency}`;
}

function ExcursionGap({ message, evidence, scope }: { message: string; evidence?: GapEvidence; scope: Row }) {
  const dates = evidence?.corporate_action_dates;
  const dividends = evidence?.reported_cash_dividends;
  const activity = evidence?.ledger_activity;
  const codes = evidence?.ledger_warning_codes;
  const security = codes?.includes("CYCLE_UNRESOLVED_SECURITY_ACTIVITY")
    ? readUnresolvedSecurityActivity(evidence?.first_unresolved_security_activity, scope) : undefined;
  const reports = evidence?.source_reports;
  const coverageGap = readCoverageGap(evidence?.coverage_gap);
  const diagnosis = coverageGap ? readCoverageDiagnosis(evidence?.coverage_diagnosis) : undefined;
  const source = evidence?.source && Object.hasOwn(priceSources, evidence.source) ? priceSources[evidence.source] : null;
  return <>
    <ErrorNote>{message}</ErrorNote>
    {coverageGap && <DescriptionList items={[
      { label: "First Uncovered Activity Interval", value: `${coverageGap.start} → ${coverageGap.end}` },
    ]} />}
    {diagnosis && <p>{coverageReasonLabels[diagnosis.reason]}</p>}
    {!!diagnosis?.activity_kinds_without_continuous_coverage?.length && <DescriptionList items={[{
      label: "Activity Types Without Continuous Coverage",
      value: diagnosis.activity_kinds_without_continuous_coverage.map(kind => activityCoverageLabelsEn[kind]).join(", "),
    }]} />}
    {Array.isArray(diagnosis?.receipt_warning_codes) && diagnosis.receipt_warning_codes.length > 0 && <Disclosure title="Saved Receipt Warnings" variant="compact">
      <ul>{diagnosis.receipt_warning_codes.map(code => <li key={code}>{code}</li>)}</ul>
    </Disclosure>}
    {Array.isArray(dates) && dates.length > 0 && <DescriptionList items={[
      { label: "Corporate Action Dates", value: dates.join(", ") },
      { label: "Price Evidence", value: [source, ...(Array.isArray(reports) ? reports : []), evidence?.fetched_at ? formatDate(evidence.fetched_at) : null].filter(Boolean).join(" · ") },
      ...(Array.isArray(evidence?.reported_splits) && evidence.reported_splits.length ? [{
        label: "Reported Share Split", value: evidence.reported_splits.map(split =>
          `${split.effective_date} · ${split.shares_before} → ${split.shares_after} shares`
        ).join(", "),
      }] : []),
      ...(Array.isArray(dividends) && dividends.length ? [{
        label: "Reported Cash Dividend",
        value: dividends.map(row => `${row.ex_date} · ${row.per_share} per share`).join(", "),
      }] : []),
    ]} />}
    {Array.isArray(codes) && codes.length > 0 && <p>Ledger checks · {codes.join(" · ")}</p>}
    {activity?.provider_transaction_id && <DescriptionList items={[
      { label: "Saved Income Activity", value: activity.provider_transaction_id },
      { label: "Recorded Activity", value: `${activity.kind} · ${activity.source_type} · ${formatDate(activity.occurred_at)}` },
    ]} />}
    {security && <DescriptionList items={[
      { label: "First Unresolved Security Activity", value: security.provider_transaction_id },
      { label: "Broker Recorded Time and Type", value: `${security.occurred_at} · ${security.source_type}` },
      { label: "Recorded Instrument and Quantity", value: `${security.instrument_id ?? "Unavailable"} · ${security.quantity ?? "Unavailable"}` },
      { label: "Recorded Cash Amount", value: security.cash_amount === null ? "Unavailable" : `${security.cash_amount} ${security.currency}` },
    ]} />}
  </>;
}

function ReadExcursions({ scope, openedAt }: { scope: Row; openedAt: unknown }) {
  const [result, setResult] = useState<Result | null>(null);
  const [gap, setGap] = useState<{ message: string; evidence?: GapEvidence } | null>(null);
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function read() {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setLoading(true); setGap(null);
    try {
      const reply = await postApi<{ scope: Row; status: string; gap?: string; evidence?: GapEvidence; data?: Result }>(
        "/api/journal/cycles/excursions/read", scope, { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      if (!reply.scope || !Object.entries(scope).every(([key, value]) =>
        key === "closed_at" ? historicalTime(value) !== null && historicalTime(reply.scope[key]) === historicalTime(value)
          : JSON.stringify(reply.scope[key]) === JSON.stringify(value))) throw new Error();
      if (reply.status === "UNAVAILABLE" && reply.gap) {
        setResult(null);
        setGap({ message: reply.gap, evidence: reply.evidence });
        return;
      }
      const data = reply.data;
      const closed = historicalTime(scope.closed_at);
      const readAt = historicalTime(data?.read_at), fetched = historicalTime(data?.fetched_at);
      if (reply.status !== "AVAILABLE" || data?.currency !== "USD" || !Object.hasOwn(priceSources, data.source) ||
        data.start !== sessionDate(openedAt) || data.end !== sessionDate(scope.closed_at) ||
        closed === null || readAt === null || fetched === null || closed > readAt || readAt > fetched ||
        ![data.adverse, data.favorable].every(range => decimal(range?.observed) && decimal(range.upper_bound) && typeof range.exact === "boolean")) throw new Error();
      const beforeFees = data.fee_basis === "EXCLUDES_FEES";
      if (beforeFees ? data.net_realized !== null || !decimal(data.gross_realized)
        : data.fee_basis !== undefined || !decimal(data.net_realized)) throw new Error();
      if (!verifyDividends(data, scope.provider, readAt, beforeFees)) throw new Error();
      setResult(data);
    } catch {
      if (!controller.signal.aborted) setGap({ message: "The selected Cycle and price path could not be verified." });
    }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  const dividends = result ? dividendsFor(result) : [];
  const beforeFees = result?.fee_basis === "EXCLUDES_FEES";
  return <Disclosure title="Adverse and Favorable Excursions" variant="compact">
    <p>Read as-traded regular-session prices and corporate actions. Account details and fills stay local.</p>
    <Button disabled={loading} onClick={() => { void read(); }}>{loading ? "Reading Price Path…" : "Read Price Path"}</Button>
    {gap && <ExcursionGap {...gap} scope={{ ...scope, opened_at: openedAt }} />}
    {result && (loading || gap) && <p role="status">Showing the last verified price path.</p>}
    {result && <>
      {beforeFees && <p>Fee evidence is incomplete. The ranges and exit result exclude all fees. Net results are unavailable.</p>}
      <DescriptionList items={[
        { label: "Maximum Adverse Excursion (Loss)", value: rangeText(result.adverse, result.currency) },
        { label: "Maximum Favorable Excursion (Gain)", value: rangeText(result.favorable, result.currency) },
        { label: beforeFees ? "Trading Result Before Fees at Exit" : dividends.length ? "Trading Result at Exit" : "Net Result at Exit",
          value: `${beforeFees ? result.gross_realized : result.net_realized} ${result.currency}` },
        ...(dividends.length ? [{
          label: `Result Including Verified Dividend${dividends.length === 1 ? "" : "s"}${beforeFees ? " Before Fees" : ""}`,
          value: `${beforeFees ? result.gross_including_verified_dividend : result.net_including_verified_dividend} ${result.currency}`,
        }] : []),
      ]} />
      {dividends.map(dividend => <DescriptionList key={dividend.ex_date} items={[
          { label: "Dividend Accrued on Ex-Date", value: `${dividend.ex_date} · ${dividend.cash_amount} ${result.currency} (${dividend.eligible_shares} shares × ${dividend.per_share})` },
          ...(dividend.ex_date_fill_count ? [{
            label: "Regular-Session Fills on Ex-Date",
            value: `${dividend.ex_date_fill_count} · Entitlement uses shares held before the ex-date`,
          }] : []),
          { label: "Broker Dividend Credit", value: `${dividend.payment_date} · ${formatDate(dividend.paid_at)} · ${dividend.provider_transaction_id}` },
          { label: "Dividend Evidence", value: `Alpha Vantage ${dividend.declaration_report} · ${formatDate(dividend.declaration_fetched_at)} · ${dividend.coverage_receipt_ids.join(", ")}` },
      ]} />)}
      {dividends.length > 0 && <p>Excursions include each verified dividend from its ex-date. Credits may post after the trade closes.</p>}
      <p>The lower bound holds across every possible position at each bar’s high or low. Outside regular hours, the calculation uses recorded fills{beforeFees ? "." : " and their fees."}</p>
      <p>{result.start} – {result.end} · {result.session_count} sessions · {result.full_holding_sessions} held throughout without fills · {result.sessions_with_fills} with fills. {priceSources[result.source]} as-traded OHLC · read {formatDate(result.fetched_at)} · ledger coverage {result.coverage_receipt_ids?.join(", ") ?? result.coverage_receipt_id}{result.algorithm_version && ` · ${result.algorithm_version}`}</p>
      {result.minute_sessions?.length ? <p>Verified minute sessions · {result.minute_sessions.join(", ")}. Other sessions use daily bars.</p> : <p>Daily bars used for all sessions.</p>}
      {!!result.minute_fallbacks?.length && <Disclosure title="Daily Fallback on Fill Dates" variant="compact">
        <ul>{result.minute_fallbacks.map(row =>
          <li key={row.date}>{row.date} · {minuteReasons[row.reason] ?? row.reason}</li>
        )}</ul>
      </Disclosure>}
      {Array.isArray(result.source_reports) && <p>Source reports · {result.source_reports.join(" · ")}</p>}
    </>}
  </Disclosure>;
}

export function CycleExcursions({ cycle }: { cycle: Row }) {
  if (cycle.status !== "CLOSED" || cycle.currency !== "USD" || !/^(?:equity|etf):US:/.test(String(cycle.instrument_id))) return null;
  const scope = Object.fromEntries(["cycle_id", "account_ref", "provider", "instrument_id", "closed_at", "activity_ids"].map(key => [key, cycle[key]]));
  if (typeof scope.provider !== "string" || typeof scope.account_ref !== "string" || !scope.account_ref || historicalTime(scope.closed_at) === null)
    return <p>Excursions require an exact account, broker and closing time.</p>;
  if (!Array.isArray(scope.activity_ids) || scope.activity_ids.length < 2 || scope.activity_ids.length > 5000)
    return <p>Excursions require a closed Cycle with 2–5,000 identified fills.</p>;
  return <ReadExcursions key={JSON.stringify(scope)} scope={{ ...scope, allow_pre_fee: true }} openedAt={cycle.opened_at} />;
}
