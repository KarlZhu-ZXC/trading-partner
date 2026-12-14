"use client";

import { displayCode } from "../lib/display-code";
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
const cashLabels = { transfer: "转账", other: "未解决的现金活动", corporate_action: "影响现金的公司事件" };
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
          label: "无连续覆盖的活动类型",
          value: diagnosis.activity_kinds_without_continuous_coverage.map(kind => activityCoverageLabelsEn[kind]).join(", "),
        }]} />}
        {!!diagnosis?.receipt_warning_codes.length && <Disclosure title="已保存的回执警告" variant="compact">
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
  return <Disclosure title={internal ? "已验证账户内的交易动向" : "可能中断收益的活动"} variant="compact">
    <p>显示 {current.offset + 1}–{current.offset + current.rows.length} 共 {total} 已保存事件。金额以记录的货币计。</p>
    {busy && <p role="status">正在读取保存的现金活动…</p>}
    {failedOffset !== null && <>
      <ErrorNote>现金页面无法验证。若证据发生变更，请重新检查合并收益。</ErrorNote>
      <Button onClick={() => { void readPage(failedOffset); }}>重试现金页面</Button>
    </>}
    <ul>{current.rows.map(row => <li key={cashKey(row)}>
      <strong>{internal ? "账户现金变动" : row.unresolved_security || row.quantity ? "待核实的证券流水" : cashLabels[row.kind]}</strong> · {row.occurred_at} · {row.cash_amount ?? "金额未知"} {row.currency}
      {row.instrument_id && <> · {row.instrument_id}</>}
      {row.quantity && <> · 数量 {row.quantity}</>}
      <br />{accountLabel(result.accounts.find(account => account.snapshot_id === row.account_snapshot_id)!)}
      <br /><small>{[row.provider_transaction_id, displayCode(row.source_type, ""), row.mapping_version].filter(Boolean).join(" · ")}</small>
      {row.counterpart_search && !comparableEntries(row, result.accounts) && <p>对手方证据无法验证。</p>}
      {row.counterpart_search && comparableEntries(row, result.accounts) && <Disclosure title="比较其他账户记录" variant="compact">
        <p>{row.counterpart_search.candidate_count} 七天内相同原生金额和货币的相反交易记录。费用可能影响金额。每笔转账将在收到双方记账凭证之前保留在账本中。</p>
        {row.counterpart_search.candidates.map(candidate => {
          const account = result.accounts.find(a => a.snapshot_id === candidate.account_snapshot_id);
          return account && <p key={JSON.stringify([account.snapshot_id, candidate.provider_transaction_id])}>
            {accountLabel(account)} · {candidate.occurred_at} · {candidate.cash_amount} {candidate.currency} · {candidate.provider_transaction_id}
          </p>;
        })}
        {row.counterpart_search.candidate_count > 3 && <p>显示三个候选对象。</p>}
      </Disclosure>}
      {row.interrupted_intervals?.map(interval => <div key={interval.start}>
        中断的间隔 · {interval.start} → {interval.end}
      </div>)}
      {row.interrupted_intervals?.length === 0 && <div>无经过验证的估值区间涵盖此活动。</div>}
    </li>)}</ul>
    {total > 20 && result.blocking_cash_id && <Paginator step={20} offset={current.offset}
      hasMore={!busy && current.offset + 20 < total} onOffsetChange={offset => { void readPage(offset); }} />}
  </Disclosure>;
}
const gapLabels: Record<string, string> = {
  UNVERIFIED_COMMON_VALUATION: "共同估值尚未核实",
  NONPOSITIVE_COMBINED_EQUITY: "合并估值非正值",
  ACTIVITY_COVERAGE_GAP: "活动覆盖不完整的区间",
  TRANSFER_OR_UNVERIFIED_ACTIVITY: "存在转账或未解决活动的区间",
};
const valuationGapLabels: Record<string, string> = {
  UNSUPPORTED_SNAPSHOT_SOURCE: "不支持的账户快照来源",
  BROKER_NET_ASSETS_UNAVAILABLE: "券商净资产不可用",
  SNAPSHOT_NOT_VISIBLE: "读取时快照不可用",
  SNAPSHOT_QUALITY_UNVERIFIED: "券商快照质量无法验证",
  DAILY_EQUITY_NOT_VISIBLE: "在读取时刻无法看到每日权益记录",
  DAILY_EQUITY_UNVERIFIED: "无法验证每日股权记录与快照数据",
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
  return <Disclosure title="两次转账之间的合并收益" variant="panel" onToggle={setOpen}>
    {open && <>
      <p>选择2至10个真实账户。该检查使用通用估值时间，涵盖所选账户的全部活动且账户内无资金划转。</p>
      {query.loading && <p role="status">读取已保存账户…</p>}
      {query.error && <><ErrorNote>{query.error}</ErrorNote><Button onClick={query.refresh}>重试账户读取</Button></>}
      {!query.loading && !query.error && catalog && !validCatalog && <ErrorNote>已保存的账户与请求的截止日期不匹配。</ErrorNote>}
      {catalogConflict && <ErrorNote>账户读取结果与选定快照不匹配。之前的对比和选择仍可使用。</ErrorNote>}
      <FormField label="合并收益快照截止时间（UTC）">
        <Input type="date" value={cutoff} onChange={event => setCutoff(event.target.value)} />
      </FormField>
      <Button disabled={query.loading} onClick={() => {
        if (through === cutoff) query.refresh();
        else setThrough(cutoff);
      }}>阅读已保存的收益账户</Button>
      <p>日期留空表示最新保存的快照。当您查看其他日期时，列表将保留所选快照。</p>
      {validCatalog && choices.length === 0 && <Empty>此截止日期下无可用的已保存实盘账户。</Empty>}
      {choices.length > 0 && <>
        <SavedSnapshotsSelect accounts={choices} value={[...pinned.keys()]} onChange={ids => {
          clear(); setAccounts(ids.flatMap(id => choices.find(account => account.snapshot_id === id) ?? []));
        }} />
        <FormField label="合并收益币种" required={mixed}>
          <Select value={target} required={mixed} onChange={event => { clear(); setTarget(event.target.value); }}>
            <option value="" disabled={mixed}>{mixed ? "选择参考货币" : "账户货币"}</option>
            {referenceCurrencies.map(currency => <option key={currency}>{currency}</option>)}
          </Select>
        </FormField>
        {!supported && (mixed || target) && <p>参考汇率涵盖美元、欧元、人民币和港元账户。</p>}
        <Button disabled={!ready || busy} onClick={() => {
          setOffset(0);
          void run({ accounts: accounts.map(accountIdentity), ...(target ? { reference_currency: target } : {}) }, { keepResult: true });
        }}>
          {busy ? "检查已保存收益…" : "检查合并收益"}
        </Button>
      </>}
      {error && <ErrorNote>{error}{result && " 显示最后验证的合并收益。"}</ErrorNote>}
      {result && <section aria-label="合并收益结果">
        <p>请求间隔 {formatDate(result.start)} → {formatDate(result.end)} · {result.common_valuation_count} 个共同估值时点。</p>
        {result.reporting_currency_boundaries && <Disclosure title="报告货币变更" variant="compact" defaultOpen>
          <p>仅纳入最后一份使用其他报告币种的快照之后的估值时点。</p>
          <ul>{result.accounts.map(account => {
            const change = result.reporting_currency_boundaries?.[account.snapshot_id];
            return change && <li key={account.snapshot_id}>
              <strong>{accountLabel(account)}</strong> · {change.previous_currency} → {change.selected_currency}
              <br /><small>最后 {change.previous_currency} 快照 · {change.at} · {change.snapshot_id}</small>
            </li>;
          })}</ul>
        </Disclosure>}
        {Object.entries(result.gaps).map(([code, count]) => <p key={code}>{gapLabels[code] ?? code} · {count}</p>)}
        {result.first_common_valuation_gaps && <Disclosure title="首次未核实的共同估值" variant="compact">
          <ul>{result.accounts.map(account => {
            const gap = result.first_common_valuation_gaps?.[account.snapshot_id];
            return gap && <li key={account.snapshot_id}>
              <strong>{accountLabel(account)}</strong> · {gap.at} · {gap.candidate_count === 1
                ? `${valuationGapLabels[gap.reason ?? ""] ?? "快照无法验证"} · ${gap.candidate_snapshot_id}`
                : `${gap.candidate_count} 份快照时间相同`}
            </li>;
          })}</ul>
        </Disclosure>}
        {result.requested_activity_coverage_gaps && <ActivityCoverageGaps title="请求期间的活动覆盖范围缺口"
          accounts={result.accounts} gaps={result.requested_activity_coverage_gaps} />}
        {result.first_activity_coverage_gaps && <ActivityCoverageGaps title="首次活动覆盖范围缺失"
          accounts={result.accounts} gaps={result.first_activity_coverage_gaps} />}
        {!!result.blocking_cash?.length && <CashHistory key={`blocking-${result.blocking_cash_id}`} result={result} />}
        {!!result.internal_cash?.length && <CashHistory key={`internal-${result.blocking_cash_id}`} result={result} internal />}
        {window ? <>
          <DescriptionList items={[
            { label: "验证间隔", value: `${formatDate(window.period_start)} → ${formatDate(window.period_end)}` },
            { label: "时间加权收益率", value: window.twr === null ? "不可用" : percent(window.twr) },
            { label: "开市/收盘权益", value: `${window.opening_equity ?? "不可用"} → ${window.closing_equity ?? "不可用"} ${result.currency}` },
            { label: "常用估值方法", value: window.valuation_count },
          ]} />
          {usesFetchTime && <p>部分估值使用本地读取时间。要核对各账户是否在同一时刻估值，需要各券商提供估值时间。</p>}
          <Disclosure title="合并收益数据来源" variant="compact">
            {window.sources.map((source, index) => <DescriptionList key={source.account_snapshot_id} items={[
              { label: "账户", value: accountLabel(result.accounts[index]) },
              { label: "开仓/平仓快照", value: `${source.opening_snapshot_id} → ${source.closing_snapshot_id}` },
              { label: "覆盖范围回执", value: source.coverage_receipt_ids.join(" · ") },
            ]} />)}
          </Disclosure>
          {evidence.length > 0 && <Disclosure title={reference ? "历史参考汇率" : "历史估值"} variant="compact">
            {reference && <p>每项估值使用的是布鲁塞尔在该日前发布的欧盟官方日志公告。</p>}
            <div className={styles.table} role="region" aria-label="合并估值历史" tabIndex={0}>
              <Table><thead><tr><th scope="col">估值时间</th><th scope="col">股票（{result.currency})</th>{reference && <th scope="col">官方日志</th>}</tr></thead>
              <tbody>{evidence.slice(offset, offset + 20).map(point => {
                const rate = point.rate_version ? rates.get(point.rate_version) : undefined;
                return <tr key={point.at}><th scope="row">{point.at}</th>
                  <td>{point.equity === null ? "不可用" : formatDecimal(point.equity, 4)}
                    {point.accounts && <Disclosure title="账户估值" variant="compact">
                      <ul>{point.accounts.map((value, index) => <li key={value.source_id}>
                        <strong>{accountLabel(result.accounts[index])}</strong> · {value.source_amount} {value.source_currency}
                        {value.source_currency !== result.currency && (value.reference_amount === null
                          ? ` · ${referenceGapLabels[value.status] ?? value.status}`
                          : ` → ${value.reference_amount} ${result.currency}`)}
                        <br /><small>{value.source_id}{value.valuation_uses_fetch_time && " · 本地获取时间"}</small>
                      </li>)}</ul>
                    </Disclosure>}
                  </td>
                  {reference && <td>{rate && <><TextLink href={rate.source_url} target="_blank" rel="noreferrer">{rate.document}</TextLink>
                    <br />已发布 {rate.published_on} · 1 EUR = {Object.entries(rate.units_per_eur).filter(([code]) => code !== "EUR").map(([code, value]) => `${value} ${code}`).join(" · ")}</>}
                    {point.gaps.map(gap => <div key={gap}>{referenceGapLabels[gap] ?? gapLabels[gap] ?? gap}</div>)}
                    {!rate && point.gaps.length === 0 && "账户货币"}
                  </td>}</tr>;
              })}</tbody></Table>
            </div>
            {evidence.length > 20 && <Paginator step={20} offset={offset} hasMore={offset + 20 < evidence.length}
              onOffsetChange={setOffset} summary={`${offset + 1}–${Math.min(offset + 20, evidence.length)} / ${evidence.length}`} />}
          </Disclosure>}
        </> : <Empty>目前没有常见的区间具备足够的已验证估值和活动覆盖范围。</Empty>}
      </section>}
    </>}
  </Disclosure>;
}
