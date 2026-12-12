"use client";

import { useState } from "react";
import { useAccountLabel } from "../components/account-aliases";
import {
  Button, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Input, Paginator, Select, Table, TextLink,
  formatDate, formatDecimal,
} from "../components/ui";
import { postApi, useApi } from "../lib/api";
import { activityCoverageLabelsEn, coverageReasonLabels, readCoverageDiagnosis, readCoverageGap } from "../lib/fill-cycle-review";
import { sumDecimals } from "../lib/decimal-sums";
import { historicalTime } from "../lib/historical-trade-plan";
import { sameBudgetAccount, type BudgetAccount } from "../lib/portfolio-budget";
import { useCashEvidencePages } from "../lib/use-cash-evidence-pages";
import {
  isReferenceRate, referenceCurrencies, referenceGapLabels, referenceRateVisible, type ReferenceRate,
} from "../lib/reference-returns";
import styles from "../styles/portfolio-budget.module.css";
import { accountIdentity, SavedSnapshotsSelect, useScopedRead, type SavedAccountIdentity } from "./saved-account-scenarios";

type Account = BudgetAccount;
type Scope = { accounts: SavedAccountIdentity[]; reference_currency?: string };
type Valuation = { at: string; equity: string | null; rate_version: string | null; gaps: string[];
  accounts?: { source_id: string; source_currency: string; source_amount: string;
    reference_amount: string | null; rate_version: string | null; status: string;
    valuation_uses_fetch_time?: boolean }[] };
type BlockingCash = { account_snapshot_id: string; provider_transaction_id: string; occurred_at: string;
  kind: "transfer" | "other" | "corporate_action"; cash_amount: string | null; currency: string;
  source_type: string | null; mapping_version: string | null;
  counterpart_search?: { candidate_count: number; candidates: { account_snapshot_id: string; provider_transaction_id: string; cash_amount: string; currency: string; occurred_at: string }[] };
  unresolved_security?: true; instrument_id?: string; quantity?: string;
  interrupted_intervals?: { start: string; end: string }[] };
type Result = Scope & {
  currency: string; common_valuation_count: number; execution_effect: false;
  start: string; end: string; gaps: Record<string, number>;
  reporting_currency_boundaries?: Record<string, {
    snapshot_id: string; at: string; previous_currency: string; selected_currency: string;
  }>;
  first_activity_coverage_gaps?: Record<string, unknown>;
  requested_activity_coverage_gaps?: Record<string, unknown>;
  first_common_valuation_gaps?: Record<string, {
    at: string; candidate_count: number; candidate_snapshot_id: string | null; reason?: string;
  }>;
  blocking_cash_total?: number; blocking_cash?: BlockingCash[]; blocking_cash_id?: string;
  internal_cash_total?: number; internal_cash?: BlockingCash[];
  window: { period_start: string; period_end: string; valuation_count: number; twr: string | null;
    opening_equity: string | null; closing_equity: string | null; sources: {
      account_snapshot_id: string; opening_snapshot_id: string; closing_snapshot_id: string;
      coverage_receipt_ids: string[];
    }[]; rates?: ReferenceRate[];
    valuations?: Valuation[]; fx_valuations?: Valuation[];
  } | null;
};
const cashLabels = { transfer: "Transfer", other: "Unresolved cash activity", corporate_action: "Cash-affecting corporate action" };
const internalCashMappings = new Set(["schwab_bank_sweep_v1", "schwab_subaccount_transfer_v1"]);
const cashKey = (row: BlockingCash) => JSON.stringify([row.account_snapshot_id, row.provider_transaction_id]);

function ActivityCoverageGaps({ title, accounts, gaps }: {
  title: string; accounts: SavedAccountIdentity[]; gaps: Record<string, unknown>;
}) {
  const accountLabel = useAccountLabel();
  return <Disclosure title={title} variant="compact">
    <ul>{accounts.map(account => {
      const evidence = gaps[account.snapshot_id];
      const gap = readCoverageGap(evidence);
      const diagnosis = readCoverageDiagnosis(evidence);
      return gap && <li key={account.snapshot_id}>
        <strong>{accountLabel(account)}</strong> · {gap.start} → {gap.end}
        {diagnosis && <div>{coverageReasonLabels[diagnosis.reason]}</div>}
        {!!diagnosis?.activity_kinds_without_continuous_coverage?.length && <DescriptionList items={[{
          label: "Activity Types Without Continuous Coverage",
          value: diagnosis.activity_kinds_without_continuous_coverage.map(kind => activityCoverageLabelsEn[kind]).join(", "),
        }]} />}
        {!!diagnosis?.receipt_warning_codes.length && <Disclosure title="Saved Receipt Warnings" variant="compact">
          <ul>{diagnosis.receipt_warning_codes.map(code => <li key={code}>{code}</li>)}</ul>
        </Disclosure>}
      </li>;
    })}</ul>
  </Disclosure>;
}

function validCash(result: Result, rows: BlockingCash[] | undefined, total: number | undefined, internal: boolean, offset = 0) {
  if (rows === undefined) return total === undefined;
  const start = historicalTime(result.start), end = historicalTime(result.end);
  const accounts = new Map(result.accounts.map(account => [account.snapshot_id, account]));
  const seen = new Set<string>();
  return total !== undefined && Number.isSafeInteger(total) && Array.isArray(rows)
    && rows.length === Math.min(total - offset, 20)
    && rows.every(row => {
      if (!row || typeof row.provider_transaction_id !== "string" || !row.provider_transaction_id.trim()) return false;
      const key = cashKey(row);
      if (seen.has(key)) return false;
      seen.add(key);
      const at = historicalTime(row.occurred_at);
      const account = accounts.get(row.account_snapshot_id);
      const internalMapping = internalCashMappings.has(row.mapping_version ?? "");
      return account && Object.hasOwn(cashLabels, row.kind)
        && start !== null && end !== null && at !== null && start <= at && at <= end
        && (internal ? internalMapping && account.provider === "schwab" && row.kind === "other"
          && row.source_type === "JOURNAL" && row.currency === "USD" && row.interrupted_intervals === undefined
          : !internalMapping && Array.isArray(row.interrupted_intervals) && row.interrupted_intervals.every(interval => {
            const from = historicalTime(interval?.start), to = historicalTime(interval?.end);
            return from !== null && to !== null && start <= from && from < to
              && from <= at && at <= to && to <= end;
          }));
    });
}

function comparableEntries(row: BlockingCash, accounts: SavedAccountIdentity[]): boolean {
  const search = row.counterpart_search;
  const at = historicalTime(row.occurred_at);
  if (!search || row.kind !== "transfer" || row.unresolved_security || at === null
      || !Number.isSafeInteger(search.candidate_count) || search.candidate_count < 0
      || !Array.isArray(search.candidates) || search.candidates.length !== Math.min(search.candidate_count, 3)
      || !row.cash_amount || !/^-?\d+(?:\.\d+)?$/.test(row.cash_amount)) return false;
  const ids = new Set<string>();
  return search.candidates.every(entry => {
    const time = historicalTime(entry?.occurred_at);
    if (!entry || entry.currency !== row.currency || typeof entry.cash_amount !== "string"
        || !/^-?\d+(?:\.\d+)?$/.test(entry.cash_amount)
        || entry.cash_amount.startsWith("-") === row.cash_amount!.startsWith("-")
        || !/^0(?:\.0+)?$/.test(sumDecimals([entry.cash_amount, row.cash_amount!]) ?? "")
        || typeof entry.provider_transaction_id !== "string" || !entry.provider_transaction_id
        || entry.account_snapshot_id === row.account_snapshot_id
        || !accounts.some(account => account.snapshot_id === entry.account_snapshot_id)
        || time === null || (time > at ? time - at : at - time) > BigInt(604800) * BigInt(1_000_000_000)) return false;
    const key = JSON.stringify([entry.account_snapshot_id, entry.provider_transaction_id]);
    if (ids.has(key)) return false;
    ids.add(key); return true;
  });
}

function CashHistory({ result, internal = false }: { result: Result; internal?: boolean }) {
  const accountLabel = useAccountLabel();
  const total = (internal ? result.internal_cash_total : result.blocking_cash_total) ?? 0;
  const initial = { offset: 0, rows: (internal ? result.internal_cash : result.blocking_cash) ?? [], total };
  const { page, loading: busy, failedOffset, read: readPage } = useCashEvidencePages(
    initial, cashKey, async (offset, signal) => {
      const { data } = await postApi<{ data: { accounts: SavedAccountIdentity[]; evidence_id: string;
        offset: number; total: number; items: BlockingCash[] } }>("/api/portfolio/performance/combined-cash-evidence", {
        accounts: result.accounts, reference_currency: result.reference_currency,
        evidence_id: result.blocking_cash_id, offset,
        ...(internal ? { internal_movements: true } : {}),
      }, { signal });
      if (data?.evidence_id !== result.blocking_cash_id || data.offset !== offset || data.total !== total
        || !Array.isArray(data.items) || !Array.isArray(data.accounts) || data.accounts.length !== result.accounts.length
        || !result.accounts.every((account, index) => Object.entries(account).every(
          ([key, value]) => data.accounts[index]?.[key as keyof SavedAccountIdentity] === value,
        )) || !validCash(result, data.items, total, internal, offset)) throw new Error();
      return { offset, total, rows: data.items };
    },
  );
  const current = page ?? initial;
  return <Disclosure title={internal ? "Verified Movements Within Accounts" : "Activity That Can Interrupt Returns"} variant="compact">
    <p>Showing {current.offset + 1}–{current.offset + current.rows.length} of {total} saved events. Amounts are in the recorded currencies.</p>
    {busy && <p role="status">Reading saved cash activities…</p>}
    {failedOffset !== null && <>
      <ErrorNote>The cash page could not be verified. Recheck the combined return if the evidence changed.</ErrorNote>
      <Button onClick={() => { void readPage(failedOffset); }}>Retry Cash Page</Button>
    </>}
    <ul>{current.rows.map(row => <li key={cashKey(row)}>
      <strong>{internal ? "Account cash movement" : row.unresolved_security || row.quantity ? "Unresolved security activity" : cashLabels[row.kind]}</strong> · {row.occurred_at} · {row.cash_amount ?? "Amount unavailable"} {row.currency}
      {row.instrument_id && <> · {row.instrument_id}</>}
      {row.quantity && <> · Quantity {row.quantity}</>}
      <br />{accountLabel(result.accounts.find(account => account.snapshot_id === row.account_snapshot_id)!)}
      <br /><small>{[row.provider_transaction_id, row.source_type, row.mapping_version].filter(Boolean).join(" · ")}</small>
      {row.counterpart_search && !comparableEntries(row, result.accounts) && <p>Counterpart evidence could not be verified.</p>}
      {row.counterpart_search && comparableEntries(row, result.accounts) && <Disclosure title="Compare Other Account Entries" variant="compact">
        <p>{row.counterpart_search.candidate_count} opposite entries with the same native amount and currency within seven days. Fees can change the amount. Each transfer remains in the ledger pending evidence of both postings.</p>
        {row.counterpart_search.candidates.map(candidate => {
          const account = result.accounts.find(a => a.snapshot_id === candidate.account_snapshot_id);
          return account && <p key={JSON.stringify([account.snapshot_id, candidate.provider_transaction_id])}>
            {accountLabel(account)} · {candidate.occurred_at} · {candidate.cash_amount} {candidate.currency} · {candidate.provider_transaction_id}
          </p>;
        })}
        {row.counterpart_search.candidate_count > 3 && <p>Showing three candidates.</p>}
      </Disclosure>}
      {row.interrupted_intervals?.map(interval => <div key={interval.start}>
        Interrupted interval · {interval.start} → {interval.end}
      </div>)}
      {row.interrupted_intervals?.length === 0 && <div>No verified valuation interval spans this activity.</div>}
    </li>)}</ul>
    {total > 20 && result.blocking_cash_id && <Paginator step={20} offset={current.offset}
      hasMore={!busy && current.offset + 20 < total} onOffsetChange={offset => { void readPage(offset); }} />}
  </Disclosure>;
}
const gapLabels: Record<string, string> = {
  UNVERIFIED_COMMON_VALUATION: "Unverified common valuations",
  NONPOSITIVE_COMBINED_EQUITY: "Nonpositive combined valuations",
  ACTIVITY_COVERAGE_GAP: "Intervals with incomplete activity coverage",
  TRANSFER_OR_UNVERIFIED_ACTIVITY: "Intervals with transfers or unresolved activity",
};
const valuationGapLabels: Record<string, string> = {
  UNSUPPORTED_SNAPSHOT_SOURCE: "Unsupported account snapshot source",
  BROKER_NET_ASSETS_UNAVAILABLE: "Broker net assets unavailable",
  SNAPSHOT_NOT_VISIBLE: "Snapshot was unavailable at the read time",
  SNAPSHOT_QUALITY_UNVERIFIED: "Broker snapshot quality could not be verified",
  DAILY_EQUITY_NOT_VISIBLE: "No Daily Equity record visible at the read time",
  DAILY_EQUITY_UNVERIFIED: "Daily Equity record could not be verified against the snapshot",
};

function validValuationWindow(window: Result["window"], accounts: Account[], reference: boolean, needsFx: boolean) {
  if (!window) return true;
  if (!Array.isArray(window.sources) || window.sources.length !== accounts.length
      || accounts.some((account, index) => window.sources[index]?.account_snapshot_id !== account.snapshot_id)) return false;
  const points = reference ? window.fx_valuations : window.valuations;
  const rates = reference ? window.rates : [];
  if (!reference && points === undefined) return true;
  if (!Array.isArray(rates) || !rates.every(isReferenceRate) || !Array.isArray(points)
      || points.length !== window.valuation_count || points.length < 2) return false;
  const byVersion = new Map(rates.map(rate => [rate.version, rate]));
  return points.every((point, index) => {
    const at = historicalTime(point.at);
    const rate = point.rate_version === null ? null : byVersion.get(point.rate_version);
    return at !== null && (!index || at > historicalTime(points[index - 1].at)!)
      && Array.isArray(point.gaps) && point.gaps.every(gap => typeof gap === "string")
      && (point.rate_version === null || Boolean(rate && referenceRateVisible(rate, point.at)))
      && (!needsFx || Boolean(rate) || point.gaps.length > 0)
      && (point.accounts === undefined || (Array.isArray(point.accounts) && point.accounts.length === accounts.length
        && point.accounts.every((value, accountIndex) => {
          const source = window.sources[accountIndex];
          return value.source_currency === accounts[accountIndex].currency && Boolean(value.source_id)
            && (value.valuation_uses_fetch_time === undefined || typeof value.valuation_uses_fetch_time === "boolean")
            && (index !== 0 || value.source_id === source.opening_snapshot_id)
            && (index !== points.length - 1 || value.source_id === source.closing_snapshot_id)
            && (value.rate_version === null || value.rate_version === point.rate_version);
        })))
      && (window.twr === null || (point.equity !== null && point.gaps.length === 0));
  }) && historicalTime(points[0].at) === historicalTime(window.period_start)
    && historicalTime(points.at(-1)?.at) === historicalTime(window.period_end)
    && points[0].equity === window.opening_equity && points.at(-1)?.equity === window.closing_equity;
}

export function CombinedTransferFreeReturns({ percent }: { percent: (value: unknown) => string }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [offset, setOffset] = useState(0);
  const [cutoff, setCutoff] = useState("");
  const [through, setThrough] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const accountLabel = useAccountLabel();
  const contextRoute = "/api/portfolio/budget/context"
    + (through ? "?" + new URLSearchParams({ through }) : "");
  const query = useApi<{ data: { accounts: Account[]; execution_effect: false; through?: string } }>(
    contextRoute, { enabled: open },
  );
  const catalog = query.dataRoute === contextRoute ? query.data?.data : null;
  const validCatalog = catalog?.execution_effect === false && (catalog.through ?? "") === through
    && Array.isArray(catalog.accounts);
  const pinned = new Map(accounts.map(account => [account.snapshot_id, account]));
  const catalogConflict = validCatalog && catalog.accounts.some(account => {
    const original = pinned.get(account.snapshot_id);
    return original && (!sameBudgetAccount(original, account)
      || historicalTime(original.account_as_of) !== historicalTime(account.account_as_of));
  });
  const choices = [...accounts, ...(validCatalog && !catalogConflict
    ? catalog.accounts.filter(account => account.environment === "real" && !pinned.has(account.snapshot_id))
    : [])];
  const mixed = new Set(accounts.map(account => account.currency)).size > 1;
  const needsFx = Boolean(target) && accounts.some(account => account.currency !== target);
  const supported = accounts.every(account => referenceCurrencies.some(currency => currency === account.currency));
  const ready = accounts.length >= 2 && accounts.length <= 10 && (target ? supported : !mixed);
  const { clear, run, result, busy, error } = useScopedRead<Result, Scope>(
    "/api/portfolio/performance/combined-transfer-free", (data, scope) =>
      Array.isArray(data.accounts) && data.accounts.length === scope.accounts.length
      && scope.accounts.every((account, index) => Object.entries(account).every(
        ([key, value]) => data.accounts[index]?.[key as keyof SavedAccountIdentity] === value,
      ))
      && data.reference_currency === scope.reference_currency
      && data.currency === (scope.reference_currency ?? accounts[0]?.currency)
      && validCash(data, data.blocking_cash, data.blocking_cash_total, false)
      && validCash(data, data.internal_cash, data.internal_cash_total, true)
      && validValuationWindow(data.window, accounts, Boolean(scope.reference_currency), needsFx),
  );
  const window = result?.window;
  const evidence = window?.fx_valuations ?? window?.valuations ?? [];
  const usesFetchTime = evidence.some(point => point.accounts?.some(account => account.valuation_uses_fetch_time));
  const reference = Boolean(result?.reference_currency);
  const rates = new Map(window?.rates?.map(rate => [rate.version, rate]));
  return <Disclosure title="Combined Return Between Transfers" variant="panel" onToggle={setOpen}>
    {open && <>
      <p>Choose 2–10 real accounts. The check uses common valuation times, complete activity coverage and no transfers in the selected accounts.</p>
      {query.loading && <p role="status">Reading saved accounts…</p>}
      {query.error && <><ErrorNote>{query.error}</ErrorNote><Button onClick={query.refresh}>Retry Account Read</Button></>}
      {!query.loading && !query.error && catalog && !validCatalog && <ErrorNote>Saved accounts do not match the requested cutoff.</ErrorNote>}
      {catalogConflict && <ErrorNote>Account read did not match a selected snapshot. The previous comparison and selection are still available.</ErrorNote>}
      <FormField label="Combined Return Snapshot Cutoff (UTC)">
        <Input type="date" value={cutoff} onChange={event => setCutoff(event.target.value)} />
      </FormField>
      <Button disabled={query.loading} onClick={() => {
        if (through === cutoff) query.refresh();
        else setThrough(cutoff);
      }}>Read Saved Return Accounts</Button>
      <p>Leave the date empty for the latest saved snapshots. The list keeps selected snapshots when you read another date.</p>
      {validCatalog && choices.length === 0 && <Empty>No saved real accounts are available for this cutoff.</Empty>}
      {choices.length > 0 && <>
        <SavedSnapshotsSelect accounts={choices} value={[...pinned.keys()]} onChange={ids => {
          clear(); setAccounts(ids.flatMap(id => choices.find(account => account.snapshot_id === id) ?? []));
        }} />
        <FormField label="Combined Return Currency" required={mixed}>
          <Select value={target} required={mixed} onChange={event => { clear(); setTarget(event.target.value); }}>
            <option value="" disabled={mixed}>{mixed ? "Choose a reference currency" : "Account currency"}</option>
            {referenceCurrencies.map(currency => <option key={currency}>{currency}</option>)}
          </Select>
        </FormField>
        {!supported && (mixed || target) && <p>Reference rates cover USD, EUR, CNY and HKD accounts.</p>}
        <Button disabled={!ready || busy} onClick={() => {
          setOffset(0);
          void run({ accounts: accounts.map(accountIdentity), ...(target ? { reference_currency: target } : {}) }, { keepResult: true });
        }}>
          {busy ? "Checking Saved Returns…" : "Check Combined Return"}
        </Button>
      </>}
      {error && <ErrorNote>{error}{result && " Showing the last verified combined return."}</ErrorNote>}
      {result && <section aria-label="Combined Return Result">
        <p>Requested interval {formatDate(result.start)} → {formatDate(result.end)} · {result.common_valuation_count} common valuation times.</p>
        {result.reporting_currency_boundaries && <Disclosure title="Reporting Currency Changes" variant="compact" defaultOpen>
          <p>Only valuation times after the last snapshot in a different reporting currency are eligible.</p>
          <ul>{result.accounts.map(account => {
            const change = result.reporting_currency_boundaries?.[account.snapshot_id];
            return change && <li key={account.snapshot_id}>
              <strong>{accountLabel(account)}</strong> · {change.previous_currency} → {change.selected_currency}
              <br /><small>Last {change.previous_currency} snapshot · {change.at} · {change.snapshot_id}</small>
            </li>;
          })}</ul>
        </Disclosure>}
        {Object.entries(result.gaps).map(([code, count]) => <p key={code}>{gapLabels[code] ?? code} · {count}</p>)}
        {result.first_common_valuation_gaps && <Disclosure title="First Unverified Common Valuations" variant="compact">
          <ul>{result.accounts.map(account => {
            const gap = result.first_common_valuation_gaps?.[account.snapshot_id];
            return gap && <li key={account.snapshot_id}>
              <strong>{accountLabel(account)}</strong> · {gap.at} · {gap.candidate_count === 1
                ? `${valuationGapLabels[gap.reason ?? ""] ?? "Snapshot could not be verified"} · ${gap.candidate_snapshot_id}`
                : `${gap.candidate_count} snapshots at the same time`}
            </li>;
          })}</ul>
        </Disclosure>}
        {result.requested_activity_coverage_gaps && <ActivityCoverageGaps title="Requested Period Activity Coverage Gaps"
          accounts={result.accounts} gaps={result.requested_activity_coverage_gaps} />}
        {result.first_activity_coverage_gaps && <ActivityCoverageGaps title="First Activity Coverage Gaps"
          accounts={result.accounts} gaps={result.first_activity_coverage_gaps} />}
        {!!result.blocking_cash?.length && <CashHistory key={`blocking-${result.blocking_cash_id}`} result={result} />}
        {!!result.internal_cash?.length && <CashHistory key={`internal-${result.blocking_cash_id}`} result={result} internal />}
        {window ? <>
          <DescriptionList items={[
            { label: "Verified Interval", value: `${formatDate(window.period_start)} → ${formatDate(window.period_end)}` },
            { label: "Time-Weighted Return", value: window.twr === null ? "Unavailable" : percent(window.twr) },
            { label: "Opening / Closing Equity", value: `${window.opening_equity ?? "Unavailable"} → ${window.closing_equity ?? "Unavailable"} ${result.currency}` },
            { label: "Common Valuations Used", value: window.valuation_count },
          ]} />
          {usesFetchTime && <p>Some valuations use local retrieval time. Confirming simultaneous broker valuations requires a broker valuation timestamp for each account.</p>}
          <Disclosure title="Combined Return Sources" variant="compact">
            {window.sources.map((source, index) => <DescriptionList key={source.account_snapshot_id} items={[
              { label: "Account", value: accountLabel(result.accounts[index]) },
              { label: "Opening / Closing Snapshots", value: `${source.opening_snapshot_id} → ${source.closing_snapshot_id}` },
              { label: "Coverage Receipts", value: source.coverage_receipt_ids.join(" · ") },
            ]} />)}
          </Disclosure>
          {evidence.length > 0 && <Disclosure title={reference ? "Historical Reference Rates" : "Historical Valuations"} variant="compact">
            {reference && <p>Each valuation uses the EU Official Journal issue available before that day in Brussels.</p>}
            <div className={styles.table} role="region" aria-label="Combined Valuation History" tabIndex={0}>
              <Table><thead><tr><th scope="col">Valuation Time</th><th scope="col">Equity ({result.currency})</th>{reference && <th scope="col">Official Journal</th>}</tr></thead>
              <tbody>{evidence.slice(offset, offset + 20).map(point => {
                const rate = point.rate_version ? rates.get(point.rate_version) : undefined;
                return <tr key={point.at}><th scope="row">{point.at}</th>
                  <td>{point.equity === null ? "Unavailable" : formatDecimal(point.equity, 4)}
                    {point.accounts && <Disclosure title="Account Valuations" variant="compact">
                      <ul>{point.accounts.map((value, index) => <li key={value.source_id}>
                        <strong>{accountLabel(result.accounts[index])}</strong> · {value.source_amount} {value.source_currency}
                        {value.source_currency !== result.currency && (value.reference_amount === null
                          ? ` · ${referenceGapLabels[value.status] ?? value.status}`
                          : ` → ${value.reference_amount} ${result.currency}`)}
                        <br /><small>{value.source_id}{value.valuation_uses_fetch_time && " · Local Retrieval Time"}</small>
                      </li>)}</ul>
                    </Disclosure>}
                  </td>
                  {reference && <td>{rate && <><TextLink href={rate.source_url} target="_blank" rel="noreferrer">{rate.document}</TextLink>
                    <br />Published {rate.published_on} · 1 EUR = {Object.entries(rate.units_per_eur).filter(([code]) => code !== "EUR").map(([code, value]) => `${value} ${code}`).join(" · ")}</>}
                    {point.gaps.map(gap => <div key={gap}>{referenceGapLabels[gap] ?? gapLabels[gap] ?? gap}</div>)}
                    {!rate && point.gaps.length === 0 && "Account currency"}
                  </td>}</tr>;
              })}</tbody></Table>
            </div>
            {evidence.length > 20 && <Paginator step={20} offset={offset} hasMore={offset + 20 < evidence.length}
              onOffsetChange={setOffset} summary={`${offset + 1}–${Math.min(offset + 20, evidence.length)} / ${evidence.length}`} />}
          </Disclosure>}
        </> : <Empty>No common interval has enough verified valuations and activity coverage.</Empty>}
      </section>}
    </>}
  </Disclosure>;
}
