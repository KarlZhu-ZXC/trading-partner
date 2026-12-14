"use client";

import { displayCode, cycleStatusLabel } from "../lib/display-code";
import { useEffect, useState, type ReactNode } from "react";
import { behaviorQuestionRequest, matchesBehaviorAccounts, matchesBehaviorSubjects, matchesQuestionCohort, emptyMethod, type MethodFilter } from "../lib/behavior-question-scope";
import { postApi } from "../lib/api";
import { InvestmentProcessEntry } from "../components/investment-process-entry";
import { ReadLinkedPlan } from "../components/read-linked-plan";
import { useAccountLabel } from "../components/account-aliases";
import { ActionGroup, Badge, Button, DescriptionList, Disclosure, Empty, ErrorNote, FormField, Input, Paginator, Select, formatDate } from "../components/ui";
import { decisionSubject, historyIds } from "../lib/behavior-action-history";
import { asObject, textStringified as text } from "../lib/coerce";
import { historicalTime } from "../lib/historical-trade-plan";
import { exclusionLabel, metricLabel, payoffPresentation, secondaryMetricPresentation } from "../lib/journal-behavior";

type Row = Record<string, unknown>;
function sourceSubject(row: Row | undefined) {
  const canonical = row?.subject_id, legacy = row?.case_id;
  return canonical != null && legacy != null && canonical !== legacy ? null : canonical ?? legacy;
}

const questions = [
  { label: "该方法表现如何？", metrics: ["win_rate", "avg_win_return", "avg_loss_return", "payoff_ratio", "return_payoff_ratio"] },
  { label: "哪些交易在首次成交前已有决策？", metrics: ["recorded_pre_fill_decision_coverage", "pre_fill_decision_coverage", "plan_coverage"] },
  { label: "我持有这些交易多久了？", metrics: ["average_holding_duration", "median_holding_duration", "planned_holding_period_mismatch"] },
  { label: "记录中关于新增或重新输入的情况如何？", metrics: ["entry_attempt_count", "same_day_reentry", "add_confirmation_risk_control"] },
  { label: "我是否回看过决定不行动的理由？", metrics: ["no_action_review_completion", "no_action_count"] },
];

function CycleSample({ cycle, returnBasis, entryActivity }: {
  cycle: Row; returnBasis?: boolean; entryActivity?: (id: string) => Row | undefined;
}) {
  const [fill, setFill] = useState("");
  const accountLabel = useAccountLabel();
  const cycleIds = historyIds(cycle, "activity_ids");
  const count = Number(cycle.opening_count) + Number(cycle.add_count);
  const buys = entryActivity ? cycleIds.filter(id => {
    const row = entryActivity(id);
    return row && (row.kind === "trade" || row.kind === "TRADE")
      && (row.side === "buy" || row.side === "BUY")
      && row.instrument_id === cycle.instrument_id && row.currency === cycle.currency;
  }) : [];
  const verified = buys.length === count;
  const ids = entryActivity ? verified ? buys : [] : cycleIds;
  const account = typeof cycle.account_ref === "string" ? cycle.account_ref : "", provider = typeof cycle.provider === "string" ? cycle.provider : "";
  return <>
    <DescriptionList columns={2} items={[
      { label: "标的/账户", value: `${text(cycle.instrument_id)} · ${accountLabel(cycle)} · ${displayCode(cycle.provider)}` },
      { label: "周期状态", value: `${cycleStatusLabel(cycle.status)} · ${displayCode(cycle.quality)}` },
      { label: "开仓/平仓", value: `${formatDate(cycle.opened_at)} → ${formatDate(cycle.closed_at)}` },
      { label: "已实现净值盈亏", value: cycle.net_realized_pnl != null && cycle.currency ? `${cycle.net_realized_pnl} ${cycle.currency}` : "不可用" },
      ...(returnBasis ? [{ label: "最大部署资本",
        value: cycle.maximum_deployed_capital != null && cycle.currency ? `${cycle.maximum_deployed_capital} ${cycle.currency}` : "不可用" }] : []),
      { label: "加仓 / 减仓", value: `${text(cycle.add_count)} / ${text(cycle.reduce_count)}` },
      ...(entryActivity ? [{ label: "开仓/新增买入", value: `${text(cycle.opening_count)} / ${text(cycle.add_count)}` }] : []),
    ]} />
    {historyIds(cycle, "warning_codes").map(code => <p key={code}>{exclusionLabel(code)}</p>)}
    {entryActivity && !verified && <Empty>此笔买入记录无法核实。</Empty>}
    {ids.length > 0 && account && provider && <><FormField label={entryActivity ? "已计入的买入" : "活动来源"}><Select value={ids.includes(fill) ? fill : ""} onChange={e => setFill(e.target.value)}>
      <option value="">请选择具体活动</option>{ids.map(id => <option key={id} value={id}>{id}</option>)}
    </Select></FormField>{ids.includes(fill) && <InvestmentProcessEntry anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: fill }} />}</>}
  </>;
}

function PreFillSources({ metric, cycle, subjectId, cutoff }: { metric: Row; cycle: Row; subjectId: string; cutoff: bigint | null }) {
  const [selectedId, select] = useState("");
  const evidence = metric.pre_fill_evidence;
  const cycleId = String(cycle.cycle_id);
  if (!evidence || !historyIds(metric, "eligible_cycle_ids").includes(cycleId)) return null;
  const source = asObject(asObject(evidence)[cycleId]);
  const opening = historicalTime(cycle.opened_at);
  const references = source.decisions;
  if (references === undefined) return <p>{opening === null ? "开仓成交时间不可用。"
    : "本样本中的任何决策均无确切关联且决策时间在首笔成交时间或之前。"}</p>;
  if (!Array.isArray(references) || opening === null || historicalTime(source.opening_fill_at) !== opening) return null;
  const matches = references.map(asObject).filter(value => value.decision_id === selectedId);
  const selected = matches.length === 1 ? matches[0] : undefined;
  const subject = sourceSubject(selected);
  const decided = historicalTime(selected?.decided_at), recorded = historicalTime(selected?.recorded_at);
  const exact = selected && typeof subject === "string" && (!subjectId || subject === subjectId)
    && decided !== null && recorded !== null && cutoff !== null
    && decided <= opening && decided <= recorded && recorded <= cutoff;
  return <section aria-label="预填决策来源">
    <p>开仓成交 · {text(source.opening_fill_at, "不可用")}</p>
    {historyIds(source, "review_flags").map(flag => <p key={flag}>复核标志 · {exclusionLabel(flag)}</p>)}
    {references.length > 0 && <FormField label="关联成交决策"><Select value={selectedId} onChange={event => select(event.target.value)}>
      <option value="">选择一个确切的决策</option>
      {references.map(asObject).map(value => <option key={String(value.decision_id)} value={String(value.decision_id)}>{String(value.decision_id)}</option>)}
    </Select></FormField>}
    {selectedId && !exact && <Empty>决策来源的精确信息在统计截止时不可用。</Empty>}
    {exact && <>
      <DescriptionList columns={2} items={[
        { label: "决策时间", value: text(selected.decided_at) },
        { label: "记录时间", value: text(selected.recorded_at) },
        { label: "贡献度", value: selected.contributes ? "已计入" : "不计入" },
      ]} />
      {recorded > opening && <p>成交后记录。</p>}
      <InvestmentProcessEntry key={selectedId} viewLabel="查看关联的成交前决策"
        expectedDecision={{ decidedAt: decided, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subject, decision_id: selectedId }} />
    </>}
  </section>;
}

function PlanCoverageSources({ metric, cycle, cutoff }: { metric: Row; cycle: Row; cutoff: bigint | null }) {
  const cycleId = String(cycle.cycle_id);
  if (metric.name !== "plan_coverage" || !historyIds(metric, "eligible_cycle_ids").includes(cycleId)) return null;
  if (!historyIds(metric, "cycle_ids").includes(cycleId)) return <p>本周期没有可核对的交易计划版本关联。</p>;
  const sources = asObject(metric.plan_coverage_evidence)[cycleId];
  if (!Array.isArray(sources) || !sources.length) return <Empty>此计数中使用的具体计划链接不可用。</Empty>;
  const activities = historyIds(cycle, "activity_ids");
  const { provider, account_ref: account } = cycle;
  const opened = historicalTime(cycle.opened_at);
  return <section aria-label="已计数的交易计划链接">
    {sources.map(asObject).map(source => {
      const { plan_id: planId, plan_version: version, activity_id: activity, decision_id: decision } = source;
      const subject = sourceSubject(source);
      const recorded = historicalTime(source.recorded_at);
      if (typeof planId !== "string" || typeof version !== "number" || !Number.isSafeInteger(version) || version < 1
        || (source.recorded_at != null && (recorded === null || cutoff === null || recorded > cutoff))
        || (typeof activity === "string" && recorded === null)
        || (typeof activity === "string" && !activities.includes(activity))) {
        return <Empty key={JSON.stringify(source)}>统计截止时无法获取完整的交易计划链接。</Empty>;
      }
      return <Disclosure key={JSON.stringify([provider, account, planId, version, activity, decision, subject, source.annotation_version, source.recorded_at])} title={`${planId} · v${version}`} variant="compact">
        <DescriptionList columns={2} items={[
          ...(typeof activity === "string" ? [
            { label: "活动来源", value: activity },
            { label: "关系版本", value: text(source.annotation_version) },
          ] : []),
          ...(recorded !== null ? [{ label: "记录时间", value: text(source.recorded_at) }] : []),
        ]} />
        {recorded !== null && opened !== null && recorded > opened && <p>成交后记录。</p>}
        {typeof activity === "string" && typeof provider === "string" && typeof account === "string" && <>
          <ReadLinkedPlan anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: activity }}
            source={{ ...source, subject_id: subject }} instrument={cycle.instrument_id} />
          <p>活动视图可能显示更新的关系。</p>
          <InvestmentProcessEntry viewLabel="查看源活动"
            anchor={{ kind: "activity", provider, account_ref: account, provider_transaction_id: activity }} />
        </>}
        {typeof subject === "string" && typeof decision === "string" && <InvestmentProcessEntry
          viewLabel="查看关联决策" anchor={{ kind: "decision", subject_id: subject, decision_id: decision }} />}
      </Disclosure>;
    })}
  </section>;
}

const groups = { eligible: "符合条件的记录", matched: "贡献记录", excluded: "已排除", related: "相关交易周期" } as const;
type Group = keyof typeof groups;
type SampleSelection = { group: Group; offset: number; id: string };
const emptySample: SampleSelection = { group: "eligible", offset: 0, id: "" };

function payoffMembership(metric: Row) {
  const wins = historyIds(metric, "cycle_ids");
  const eligible = historyIds(metric, "eligible_cycle_ids");
  const winSet = new Set(wins), eligibleSet = new Set(eligible);
  const losses = eligible.filter(id => !winSet.has(id));
  return wins.length === winSet.size && eligible.length === eligibleSet.size
    && wins.every(id => eligibleSet.has(id)) && losses.length === metric.denominator
    ? { wins, losses } : null;
}

function ReentrySources({ cycle, cycles }: { cycle: Row; cycles: Row[] }) {
  const { provider, account_ref, instrument_id, currency } = cycle;
  const parents = cycles.filter(row => row.cycle_id === cycle.reentry_of_cycle_id);
  const prior = parents[0];
  const closing = Array.isArray(prior?.activity_ids) ? prior.activity_ids.at(-1) : null;
  const opening = Array.isArray(cycle.activity_ids) ? cycle.activity_ids[0] : null;
  const closedAt = historicalTime(prior?.closed_at), openedAt = historicalTime(cycle.opened_at);
  if (parents.length !== 1 || prior.cycle_id === cycle.cycle_id || prior.status !== "CLOSED"
    || typeof provider !== "string" || typeof account_ref !== "string"
    || prior.provider !== provider || prior.account_ref !== account_ref
    || prior.instrument_id !== instrument_id || prior.currency !== currency
    || closedAt === null || openedAt === null || closedAt > openedAt
    || typeof closing !== "string" || !closing || typeof opening !== "string" || !opening || closing === opening) {
    return <Empty>确切的收盘和开盘活动信息不可用。</Empty>;
  }
  return <section aria-label="计数重入">
    <DescriptionList columns={2} items={[
      { label: "前收盘价", value: text(prior.closed_at) },
      { label: "重新打开", value: text(cycle.opened_at) },
    ]} />
    <ActionGroup>
      <InvestmentProcessEntry viewLabel="查看前一收盘"
        anchor={{ kind: "activity", provider, account_ref, provider_transaction_id: closing }} />
      <InvestmentProcessEntry viewLabel="查看重新开启"
        anchor={{ kind: "activity", provider, account_ref, provider_transaction_id: opening }} />
    </ActionGroup>
  </section>;
}

type CycleActivity = (cycle: Row, id: string) => Row | undefined;

function SampleList({ metric, cycles, subjects, subjectId, owners, reviewSources, cutoff, selection, select, cycleActivity }: {
  metric: Row; cycles: Row[]; subjects: Row[]; subjectId: string; owners: Row; reviewSources: Row;
  cutoff: bigint | null;
  selection: SampleSelection; select: (selection: SampleSelection) => void;
  cycleActivity: CycleActivity;
}) {
  const { id } = selection;
  const decisionMetric = metric.name === "no_action_count" || metric.name === "no_action_review_completion"
    || metric.name === "scenario_action_distribution" || String(metric.name).startsWith("scenario_action:");
  const isPayoff = metric.name === "payoff_ratio" || metric.name === "return_payoff_ratio";
  const payoff = isPayoff ? payoffMembership(metric) : null;
  const relatedCycles = decisionMetric ? historyIds(metric, "cycle_ids") : [];
  const group = selection.group === "related" && !relatedCycles.length ? "eligible" : selection.group;
  const prefix = group === "matched" || group === "related" ? "" : group + "_";
  const cycleIds = isPayoff && group === "eligible" ? payoff?.losses ?? []
    : isPayoff && group === "matched" ? payoff?.wins ?? []
    : group === "related" ? relatedCycles
    : group === "matched" && decisionMetric ? [] : historyIds(metric, prefix + "cycle_ids");
  const decisionIds = group === "related" || (group === "matched" && !decisionMetric)
    ? [] : historyIds(metric, prefix + "decision_ids");
  const samples = [...cycleIds.map(id => ({ type: "Cycle", id })), ...decisionIds.map(id => ({ type: "Decision", id }))];
  const offset = group === selection.group
    ? Math.min(selection.offset, Math.floor(Math.max(0, samples.length - 1) / 10) * 10) : 0;
  const page = samples.slice(offset, offset + 10);
  const selected = group === selection.group ? page.find(row => row.id === id) : undefined;
  const exclusions = asObject(selected?.type === "Decision"
    ? metric.excluded_decisions_by_reason : metric.excluded_cycles_by_reason);
  const exclusion = group === "excluded" && selected
    ? Object.keys(exclusions).filter(reason => historyIds(exclusions, reason).includes(id)) : [];
  const matches = selected?.type === "Cycle" ? cycles.filter(row => row.cycle_id === selected.id) : [];
  const savedOwner = selected?.type === "Decision" ? owners[selected.id] : null;
  const listedOwner = selected?.type === "Decision" ? decisionSubject(subjects, selected.id) : null;
  const candidates = [savedOwner, listedOwner, subjectId].filter((item): item is string => typeof item === "string" && Boolean(item));
  const subject = candidates.length && new Set(candidates).size === 1 ? candidates[0] : null;
  const reviewSample = metric.name === "no_action_review_completion" && selected?.type === "Decision";
  const eligibleReview = reviewSample && historyIds(metric, "eligible_decision_ids").includes(id);
  const countedReview = reviewSample && historyIds(metric, "decision_ids").includes(id);
  const source = asObject(reviewSources[id]);
  const followUp = source.follow_up_decision_id;
  const decided = historicalTime(source.follow_up_decided_at), recorded = historicalTime(source.follow_up_recorded_at);
  const due = historicalTime(source.review_due_at);
  const exactReview = countedReview && subject && sourceSubject(source) === subject && source.decision_id === id
    && eligibleReview
    && typeof followUp === "string" && followUp.trim() && followUp !== id
    && decided !== null && recorded !== null && due !== null && cutoff !== null
    && decided <= recorded && recorded <= cutoff && due <= cutoff;
  return <>
    <FormField label="示例归属关系"><Select value={group} onChange={e => select({ ...emptySample, group: e.target.value as Group })}>
      {Object.entries(groups).filter(([key]) => key !== "related" || relatedCycles.length > 0)
        .map(([key, value]) => <option key={key} value={key}>{isPayoff && key === "eligible" ? "亏损周期"
          : isPayoff && key === "matched" ? "盈利周期" : value}</option>)}
    </Select></FormField>
    {samples.length ? <><FormField label="数据源样本"><Select value={selected?.id ?? ""} onChange={e => select({ group, offset, id: e.target.value })}>
      <option value="">选择来源记录</option>{page.map(item => <option key={item.type + item.id} value={item.id}>{displayCode(item.type)} · {item.id}</option>)}
    </Select></FormField>{samples.length > 10 && <Paginator offset={offset} step={10} hasMore={offset + 10 < samples.length}
      onOffsetChange={next => select({ group, offset: next, id: "" })} summary={`${offset + 1}–${offset + page.length}，共 ${samples.length} 条引用`} />}</>
      : <Empty>{isPayoff && !payoff && group !== "excluded" ? "无法核实盈亏样本。"
        : "此归属关系未返回确切参考信息。"}</Empty>}
    {exclusion.length === 1 && <p>示例排除 · {exclusionLabel(exclusion[0])}</p>}
    {selected?.type === "Cycle" && (matches.length === 1 ? <>
      <CycleSample key={id} cycle={matches[0]} returnBasis={metric.name === "return_payoff_ratio"} entryActivity={metric.name === "entry_attempt_count"
        && group !== "excluded" ? activityId => cycleActivity(matches[0], activityId) : undefined} />
      <PreFillSources key={`pre-fill-${id}`} metric={metric} cycle={matches[0]} subjectId={subjectId} cutoff={cutoff} />
      <PlanCoverageSources metric={metric} cycle={matches[0]} cutoff={cutoff} />
      {metric.name === "same_day_reentry" && historyIds(metric, "cycle_ids").includes(id)
        && <ReentrySources key={id} cycle={matches[0]} cycles={cycles} />}
    </> : <Empty>该确切的交易周期在加载的历史中不可用。</Empty>)}
    {eligibleReview && !countedReview && <p>复核截止点未计任何跟进事项。</p>}
    {selected?.type === "Decision" && (subject ? <InvestmentProcessEntry anchor={{ kind: "decision", subject_id: subject, decision_id: selected.id }} /> : <Empty>该决策对应的研究标的无法核实。</Empty>)}
    {countedReview && (exactReview ? <section aria-label="已计数的后续决策">
      <DescriptionList columns={2} items={[
        { label: "原始复核截止日期", value: formatDate(source.review_due_at) },
        { label: "跟进决策时间", value: formatDate(source.follow_up_decided_at) },
        { label: "跟进记录时间", value: formatDate(source.follow_up_recorded_at) },
      ]} />
      <InvestmentProcessEntry key={JSON.stringify([id, followUp, source.follow_up_decided_at, source.follow_up_recorded_at])}
        viewLabel="查看已计数的跟进" expectedDecision={{ predecessorId: id, decidedAt: decided, recordedAt: recorded }}
        anchor={{ kind: "decision", subject_id: subject, decision_id: followUp }} />
    </section> : <Empty>本计数中所使用的具体跟进操作不可用。</Empty>)}
  </>;
}

export function BehaviorQuestions({ summary: baseline, cycles, subjects, selectedSubjects, accounts, method, apply, ready: loaded, scope, renderMetrics, cycleActivity }: {
  summary: Row; cycles: Row[]; subjects: Row[]; selectedSubjects: string[]; accounts: string[]; method: MethodFilter;
  apply: (next: MethodFilter) => void; ready: boolean; scope: string; renderMetrics: (summary: Row) => ReactNode;
  cycleActivity: CycleActivity;
}) {
  const subjectId = selectedSubjects.length === 1 ? selectedSubjects[0] : "";
  const baseCohort = asObject(baseline.cohort);
  const ready = loaded && matchesBehaviorSubjects(baseCohort, selectedSubjects, baseline.algorithm_version)
    && matchesBehaviorAccounts(baseCohort, accounts);
  const filtered = Boolean(method.strategy || method.version || method.horizon);
  const request = ready && filtered ? behaviorQuestionRequest(baseCohort, subjectId, accounts, method) : null;
  const requestKey = request ? JSON.stringify({ scope, request }) : "";
  const [read, setRead] = useState<{ key: string; summary: Row | null; status: "loading" | "ready" | "failed" } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!requestKey) return;
    const controller = new AbortController();
    const { request } = JSON.parse(requestKey);
    setRead(previous => ({
      key: requestKey, summary: previous?.key === requestKey ? previous.summary : null, status: "loading",
    }));
    void postApi<Row>("/api/tools/invoke", { tool_name: "portfolio_get", arguments: { request }, preserve_full_result: true }, { signal: controller.signal })
      .then(response => {
        const envelope = asObject(response.result), result = asObject(envelope.data);
        if (envelope.ok !== true || !matchesQuestionCohort(asObject(result.cohort), request)) throw new Error();
        if (!controller.signal.aborted) setRead({ key: requestKey, summary: result, status: "ready" });
      }).catch(() => {
        if (!controller.signal.aborted) setRead(previous => previous?.key === requestKey
          ? { ...previous, status: "failed" } : previous);
      });
    return () => controller.abort();
  }, [requestKey, attempt]);
  const current = read?.key === requestKey ? read : null;
  const summary = filtered ? current?.summary ?? {} : baseline;
  const [question, setQuestion] = useState("");
  const [selectedMetric, setMetric] = useState("");
  const [draft, setDraft] = useState(method);
  const [sample, setSample] = useState<{ key: string; selection: SampleSelection }>();
  const scenario = Array.isArray(summary.scenario_action_distribution) ? summary.scenario_action_distribution.map(asObject) : [];
  const metrics = new Map([...Object.values(summary).map(asObject), ...scenario]
    .filter(row => typeof row.name === "string" && "excluded_count" in row).map(row => [String(row.name), row]));
  const available = question === "all" ? [...metrics.keys()] : questions.find(q => q.label === question)?.metrics ?? [];
  const name = available.includes(selectedMetric) ? selectedMetric : available[0];
  const sampleKey = JSON.stringify([scope, method, name]);
  const cohort = asObject(summary.cohort);
  const baselineMethod = String(baseCohort.strategy_code ?? "");
  const scoped = ready && typeof summary.algorithm_version === "string"
    && (cohort.strategy_code ?? "") === (method.strategy || baselineMethod)
    && (cohort.strategy_version ?? "") === method.version && (cohort.horizon ?? "") === method.horizon;
  const metric = scoped && name ? metrics.get(name) ?? {} : {};
  const valid = scoped && metric.name === name && Boolean(name);
  const isPayoff = name === "payoff_ratio" || name === "return_payoff_ratio";
  const result = !valid ? null : isPayoff
    ? payoffPresentation(summary, name === "payoff_ratio" ? "amount" : "return") : secondaryMetricPresentation(name, metric);
  return <><section aria-label="行为问题">
    <FormField label="复核问题"><Select value={question} onChange={e => { setQuestion(e.target.value); setMetric(""); setSample(undefined); }}>
      <option value="">选择一个问题</option>{questions.map(q => <option key={q.label}>{q.label}</option>)}<option value="all">查看另一个已报告的指标</option>
    </Select></FormField>
    {question && <>
      <Disclosure title="方法与时间范围筛选" variant="compact">
        <form onSubmit={event => { event.preventDefault(); apply({ strategy: draft.strategy.trim(), version: draft.version.trim(), horizon: draft.horizon.trim() }); }}>
          <FormField label="方法代码"><Input maxLength={128} value={draft.strategy} placeholder={baselineMethod || "所有方法"} onChange={e => setDraft({ ...draft, strategy: e.target.value })} /></FormField>
          <FormField label="方法版本"><Input maxLength={128} value={draft.version} onChange={e => setDraft({ ...draft, version: e.target.value })} /></FormField>
          <FormField label="记录的展望周期"><Input maxLength={128} value={draft.horizon} onChange={e => setDraft({ ...draft, horizon: e.target.value })} /></FormField>
          <Button type="submit">应用方法筛选</Button> <Button type="button" onClick={() => { setDraft(emptyMethod); apply(emptyMethod); }}>重置方法筛选</Button>
        </form>
      </Disclosure>
      <FormField label="问题指标"><Select value={name ?? ""} onChange={e => { setMetric(e.target.value); setSample(undefined); }}>{available.map(key => <option key={key} value={key}>{metricLabel(key)}</option>)}</Select></FormField>
      {!result ? <Empty>{!ready || (filtered && requestKey && (!current || current.status === "loading")) ? "阅读选定的群体…" : "此问题及群体的验证结果不可用。"}</Empty> : <>
        <p>{text(cohort.strategy_code, "所有方法")} · 版本 {text(cohort.strategy_version, "all")} · 持有周期 {text(cohort.horizon, "all")} · {text(summary.algorithm_version)}</p>
        <p><strong>{result.result}</strong> · {result.formula} · <Badge value={result.status} /></p>
        <p>{!isPayoff && <>分子 {text(metric.numerator)} · 分母 {text(metric.denominator)} · </>}已排除 {text(metric.excluded_count)} · {historyIds(metric, "exclusion_reasons").map(exclusionLabel).join(", ") || "无记录的排除原因"}</p>
        <p>{text(metric.note, "")} {metric.unavailable_reason ? exclusionLabel(String(metric.unavailable_reason)) : ""}</p>
        {name === "pre_fill_decision_coverage" && <p>覆盖范围使用决策时间。请打开源文件以核实决策实际记录的时间。</p>}
        <p>原币种 {historyIds(summary, "native_currencies").join("、") || "不可用"} · 收益口径 {displayCode(summary.return_basis)}。计算平均收益率时，各符合条件的交易周期等权。</p>
        <SampleList key={sampleKey} metric={metric} cycles={cycles} subjects={subjects} subjectId={subjectId} cycleActivity={cycleActivity}
          selection={sample?.key === sampleKey ? sample.selection : emptySample}
          select={selection => setSample({ key: sampleKey, selection })}
          owners={asObject(summary.decision_subject_ids)} reviewSources={asObject(summary.no_action_review_sources)}
          cutoff={historicalTime(cohort.end)} />
      </>}
    </>}
    {loaded && !ready && <Empty>所选群体的研究标的成员身份无法验证。</Empty>}
    {current?.status === "failed" && <ErrorNote role="alert">该群体无法重新加载。{current.summary && " 显示此范围最后经过验证的结果。"}</ErrorNote>}
    {current?.status === "loading" && current.summary && <p role="status">正在重新加载所选群体…</p>}
    {filtered && current && <Button disabled={current.status === "loading"} onClick={() => setAttempt(n => n + 1)}>
      {current.status === "failed" ? "重试群体读取" : "重新加载队列"}
    </Button>}
  </section>{ready && (!filtered || current?.summary) && renderMetrics(summary)}</>;
}
