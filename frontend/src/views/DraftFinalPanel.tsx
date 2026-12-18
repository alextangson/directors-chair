/**
 * 抖音口播薄路径（autocrew_draft）的定稿区（挂在正文下面：先读稿、再看反馈）：观众试读（旧稿是 Codex 审稿意见，只是提示）+ 出处清单。
 * 拍板在顶栏「定稿」（FinalizeButton）；独立非视频稿顶栏没有按钮，就在这里给「定稿」。没出处的项定稿时一律记成未核验。
 * 有效记忆提案时出「顺手记进『我的说话』」勾选；定稿后记忆没写完就常驻失败项和重试。
 */
import { invoke } from "../transport";
import { toast } from "../ui";
import { Button } from "../components/Button";
import { finalizeBlock, reviewVersionLabel, splitChecklist, structuredReview, testReadCounts, testReadLabel, testReadRows, VERDICT_LABEL, type DraftItem, type DraftPanelData, type DraftReviewNote, type DraftTestRead, type TestReadsSummary } from "./draft-final-lib";
import { memoryResultProblem, validProposal } from "./draft-memory-lib";
import { MemoryChecklist, MemoryReceiptPanel } from "./DraftMemoryList";
import { useGuardedAction } from "./guarded-action";
import type { DraftFinalState } from "./useDraftFinalState";

/** 观众试读：小林只拿正文读一遍，标出会划走 / 没听懂 / 会转发的地方；默认收成一行摘要，点开原文照摆 */
export function TestRead(p: { reads: DraftTestRead[] }) {
  const last = p.reads.at(-1);
  if (!last) return null;
  const counts = last.status === "ok" ? testReadCounts(last.notes) : "";
  return <details className="draft-final-review draft-final-testread">
    <summary><strong>观众试读</strong> <span className="muted">{[testReadLabel(last), counts].filter(Boolean).join(" · ")}</span></summary>
    <pre className="draft-final-notes">{last.notes}</pre>
  </details>;
}

/** agent 附的 Codex 审稿意见：认得出三项结论就分项摆，否则原文照摆（调不通时就是原因） */
export function ReviewNotes(p: { notes: DraftReviewNote[]; version: number }) {
  const last = p.notes.at(-1);
  if (!last) return null;
  const r = structuredReview(last.notes);
  return <div className="draft-final-review">
    <strong>Codex 审稿（只是参考）</strong> <span className="muted">{reviewVersionLabel(last.version, p.version)}</span>
    {r ? <ul>
      {(["main_line", "payoff", "opening"] as const).map((k) => <li key={k}>
        {VERDICT_LABEL[k]}：{r[k].verdict === "pass" ? "过" : "不过"} · {r[k].reason}
        {(r[k].quotes ?? []).map((q) => <blockquote key={q}>{q}</blockquote>)}
      </li>)}
      {(r.advisories ?? []).map((x, i) => <li key={`a${i}`}>建议：{x.text}{x.quote ? <blockquote>{x.quote}</blockquote> : null}</li>)}
    </ul> : <pre className="draft-final-notes">{typeof last.notes === "string" ? last.notes : JSON.stringify(last.notes, null, 2)}</pre>}
  </div>;
}

/** 清单一行：没出处的说明定稿时记成未核验；有没有出处都把要人看的模糊数字摆出来 */
export function ChecklistRow(p: { item: DraftItem }) {
  const i = p.item;
  return <li>
    {i.status === "sourced" ? "有出处" : "没出处"} · {i.text}
    {i.status === "sourced" ? <span className="muted"> （{i.evidence_ids.join("、")}）</span> : <>
      <span className="muted"> {i.reason} · 定稿时记为未核验</span>
    </>}
    {i.needs_human?.length ? <span className="muted"> · 要你看一眼的数字：{i.needs_human.join("、")}</span> : null}
  </li>;
}

/** 多路自检（逻辑 / 老板观众 / 口吻 / 观众试读）：每路一行，原文点开看 */
export function MultiReads(p: { summary: TestReadsSummary }) {
  const rows = testReadRows(p.summary);
  if (!rows.length) return null;
  return <div className="draft-final-review draft-final-reads">
    <strong>自检</strong> <span className="muted">当前版读完 {rows.filter((r) => r.done).length} / {rows.length} 路</span>
    <ul>{rows.map((r) => <li key={r.role} data-role={r.role}>
      <details>
        <summary>{r.label} · {r.status} · {r.version}{r.model ? <span className="muted"> · 自报模型 {r.model}</span> : null}</summary>
        <pre className="draft-final-notes">{r.notes}</pre>
      </details>
    </li>)}</ul>
  </div>;
}

function Reviews(p: { d: DraftPanelData }) {
  const d = p.d;
  if (testReadRows(d.test_reads_summary).length) return <MultiReads summary={d.test_reads_summary!} />;
  return d.test_reads?.length ? <TestRead reads={d.test_reads} /> : <ReviewNotes notes={d.review_notes} version={d.version} />;
}

/** 独立非视频稿（顶栏没有定稿按钮）：面板里给「定稿」，没出处的项一律记为未核验 */
function StandaloneFinalize(p: { contentId: string; state: DraftFinalState; dirty: boolean }) {
  const g = useGuardedAction();
  const d = p.state.data!;
  const keep = d.checklist ? d.checklist.items.filter((i) => i.status === "unsourced").map((i) => i.id) : [];
  const block = finalizeBlock(d, new Set(keep), p.dirty);
  const run = () => void g.run("定稿", async () => {
    const r = await invoke("draft:finalize", { id: p.contentId, draft_hash: d.draft_hash, keep, ...p.state.memory });
    await p.state.load();
    if (!r.ok) return { ok: false, error: r.error ?? "没定上，刷新再试" };
    const problem = memoryResultProblem((r as { memory_result?: unknown }).memory_result);
    toast(problem ? "定稿成功，部分记忆待重试" : "定稿了");
    return { ok: true };
  });
  return <div className="draft-final-actions">
    <Button variant="primary" disabled={Boolean(block) || g.busy} onClick={run}>{g.busy ? "定稿中…" : "定稿"}</Button>
    {block && <span className="muted"> {block}</span>}
    {g.error && <span className="stage-card-error" role="alert"> 没定上：{g.error}</span>}
  </div>;
}

/** 定稿区。state 由 Editor 的 useDraftFinalState 持有（和顶栏定稿共用勾选）；standalone = 顶栏没有定稿按钮的独立非视频稿 */
export function DraftFinalPanel(p: { contentId: string; state: DraftFinalState; dirty?: boolean; standalone?: boolean }) {
  const { data: d, loadError, load } = p.state;
  if (loadError) return <section className="draft-final card" aria-label="定稿">
    <p className="muted">定稿清单没读出来：{loadError}</p>
    <Button onClick={() => void load()}>重试</Button>
  </section>;
  if (!d) return null;
  const groups = d.checklist ? splitChecklist(d.checklist.items) : null;
  const open = !d.finalized?.current;
  const proposal = open && validProposal(d.memory_proposal) ? d.memory_proposal : null;
  return <section className="draft-final card" aria-label="定稿">
    <Reviews d={d} />
    {d.checklist && open && <div className="draft-final-checklist">
      <strong>出处清单</strong>{!d.checklist.current && <span className="muted"> （是改稿前出的，让 agent 重新出）</span>}
      <ul>{groups!.listed.map((i) => <ChecklistRow key={i.id} item={i} />)}</ul>
      {groups!.exempt.length > 0 && <details>
        <summary>示意/判断，不需要出处（{groups!.exempt.length}）</summary>
        <ul>{groups!.exempt.map((i) => <li key={i.id}>{i.kind === "judgment" ? "判断" : "示意"} · {i.text}</li>)}</ul>
      </details>}
    </div>}
    {proposal && <MemoryChecklist proposal={proposal} selected={p.state.selected} toggle={p.state.toggle} />}
    {d.memory_receipt && <MemoryReceiptPanel contentId={p.contentId} receipt={d.memory_receipt} reload={load} />}
    {p.standalone && open && d.status === "draft_ready" && <StandaloneFinalize contentId={p.contentId} state={p.state} dirty={Boolean(p.dirty)} />}
  </section>;
}
