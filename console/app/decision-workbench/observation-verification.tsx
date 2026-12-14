"use client";

import { displayCode } from "../lib/display-code";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Disclosure, ErrorNote, formatDate } from "../components/ui";
import { NoteAccountContext, useNoteAccountContext } from "../components/note-account-context";
import { listOf, useApi } from "../lib/api";
import { asObject, textStringified as text } from "../lib/coerce";
import { comparisonResearchState, exactThesisRevision, sourceComparisons } from "../lib/observation-verification";
import styles from "../styles/observation-verification.module.css";

type Dict = Record<string, unknown>;
const GAP = {
  NO_CITATIONS: "此草稿无来源引用。使用前请检查完整笔记。",
  SOURCE_UNAVAILABLE: "此修订中引用的段落缺失或模糊。",
  AUTHOR_MISMATCH: "所引用的段落作者不同。该段落被排除在此对比之外。",
};

function CurrentTheses({ subjectId, instrumentId }: { subjectId: string; instrumentId: string }) {
  const request = useApi<Dict>(`/api/research?scope=subject&subject_id=${encodeURIComponent(subjectId)}`);
  const state = !request.loading && !request.error ? comparisonResearchState(request.data, subjectId, instrumentId) : null;
  const theses = listOf<Dict>(state, "theses").filter(thesis => text(thesis.status).toUpperCase() !== "ARCHIVED");
  return <section aria-label="当前投资判断对比" className={styles.thesis}>
    <header className={styles.columnHeading}><h4>当前投资判断</h4><span>已确认的投资判断</span></header>
    <p className={styles.context}>已保存该研究标的的投资判断。它并未解释此前交易的原因。</p>
    {request.loading ? <p role="status">加载当前投资判断…</p> : !state ? <ErrorNote>该笔记及研究标的的投资判断无法得到验证。</ErrorNote> : <>
      {theses.length === 0 && <p>当前无投资判断记录。笔记或交易均无需记录。</p>}
      {theses.map((thesis, index) => {
        const revision = exactThesisRevision(thesis, state);
        return <article className={styles.thesisEntry} key={text(thesis.thesis_id, String(index))}>
          <h5>{text(thesis.title)}</h5>
          <p><Badge value={text(thesis.status).toUpperCase()} /> · {displayCode(thesis.role)} · v{text(thesis.current_revision_no)}</p>
          {revision ? <>
            <p className={styles.passage}>{text(revision.statement)}</p>
            <Disclosure title="判断依据与失效条件" variant="compact">
              <p className={styles.passage}>{text(revision.rationale)}</p>
              <p className={styles.passage}>{text(revision.invalidation_check_note)}</p>
              <p>已确认 {formatDate(revision.confirmed_at)}</p>
            </Disclosure>
          </> : <ErrorNote>无法读取对应版本的投资判断，其他版本未用于替代。</ErrorNote>}
        </article>;
      })}
    </>}
    <Button disabled={request.loading} onClick={request.refresh}>重新加载当前投资判断</Button>
  </section>;
}

function ComparisonAccounts({ revisionId, instrumentId }: { revisionId: string; instrumentId: string }) {
  const { reload, ...accounts } = useNoteAccountContext(revisionId, instrumentId);
  return <>
    <NoteAccountContext {...accounts} />
    <Button disabled={accounts.loading} onClick={reload}>重新加载已保存的交易和持仓</Button>
  </>;
}

export function ObservationVerification({ revision, interpretation, instrumentId, subjectId }: {
  revision: Dict; interpretation: Dict; instrumentId: string; subjectId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const comparisonRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) comparisonRef.current?.scrollIntoView({ block: "start" });
  }, [open]);
  const comparisons = sourceComparisons(revision, interpretation);
  const payload = comparisons !== null ? asObject(interpretation.payload) : {};
  const revisionId = text(revision.note_revision_id, "");
  if (revision.coverage !== "FULL" || !revisionId) return null;
  return <div ref={comparisonRef} className={styles.anchor}><Disclosure title="检查解读、投资判断和交易记录" onToggle={setOpen}>
    {open && <section aria-label="笔记验证" className={styles.root}>
      <p className={styles.context}>笔记版本{text(revision.version)} · 观测到 {formatDate(revision.observed_at)}. 比较不同来源段落、草稿和当前保存的判断。正式复核仍为独立操作。</p>
      <div className={styles.comparison}>
        <section aria-label="草拟与引用来源" className={styles.sourcesAndDrafts}>
          <div className={styles.headings}><header className={styles.columnHeading}><h4>原文段落</h4><span>对应的笔记版本</span></header><header className={styles.columnHeading}><h4>解读</h4><span>草稿 · 等待您的复核</span></header></div>
          {comparisons === null || comparisons.length === 0 ? <p className={styles.empty}>目前没有与来源关联的解读可供此版本参考。完整来源内容仍保留在下方可阅读。</p> : comparisons.map(({ viewpoint, sources, gaps }, index) => <article className={styles.viewpoint} key={index} aria-label={`观点 ${index + 1}`}>
            <div className={styles.source}>
              <span className={styles.mobileLabel}>原文段落</span>
              {gaps.map(gap => <ErrorNote key={gap}>{GAP[gap]}</ErrorNote>)}
              {sources.map(source => <blockquote key={String(source.ordinal)}>
                <p className={styles.attribution}>{text(source.section_date, "日期未记录")} · {text(source.speaker_label)}</p>
                <div className={styles.passage}>{text(source.body)}</div>
              </blockquote>)}
            </div>
            <div className={styles.draft}>
              <span className={styles.mobileLabel}>解读草稿</span>
              <Badge value={viewpoint.speaker_kind === "USER" ? "本人观点草稿" : "引用观点"} />
              <h5>{text(viewpoint.speaker_label)} · {text(viewpoint.holding_horizon, "时间范围不可用")}</h5>
              <p className={styles.passage}>{text(viewpoint.summary)}</p>
              <p className={styles.passage}>{text(viewpoint.structure, "")}</p>
            </div>
          </article>)}
          <p className={styles.context}>引用定位文本，它并不证明草案正确。</p>
          {([['contradictions', '存在冲突的点'], ['missing_evidence', '缺失证据']] as const).map(([key, label]) => listOf<string>(payload, key).length > 0 && <section className={styles.gaps} key={key}><h5>{label}</h5><ul>{listOf<string>(payload, key).map((value, index) => <li key={index}>{value}</li>)}</ul></section>)}
        </section>
        {subjectId && instrumentId ? <CurrentTheses key={subjectId} subjectId={subjectId} instrumentId={instrumentId} /> : <section aria-label="当前投资判断对比" className={styles.thesis}><header className={styles.columnHeading}><h4>当前投资判断</h4><span>已确认的投资判断</span></header><p className={styles.context}>当多个研究标的匹配时，请选择最准确的标的。若无匹配标的，您仍可将笔记与已保存的交易和持仓进行对比。</p></section>}
      </div>
      {instrumentId ? <ComparisonAccounts key={revisionId} revisionId={revisionId} instrumentId={instrumentId} /> : <p>暂无指定的标的映射，账户匹配不会从标题中推断得出。</p>}
    </section>}
  </Disclosure></div>;
}
