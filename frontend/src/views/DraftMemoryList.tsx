/**
 * 定稿区里的「顺手记进『我的说话』」：定稿前的勾选清单，以及定稿后没写成的条目 + 重试。
 */
import { invoke } from "../transport";
import { toast } from "../ui";
import { useGuardedAction } from "./guarded-action";
import {
  memoryAfter, memoryBefore, memoryResultProblem, memoryTag, receiptProblems, RECEIPT_STATUS_ZH, RISK_TEXT,
  type MemoryItem, type MemoryProposal, type MemoryReceipt,
} from "./draft-memory-lib";

function MemoryRow(p: { item: MemoryItem; checked: boolean; disabled: boolean; onToggle: () => void }) {
  const i = p.item;
  const before = memoryBefore(i);
  return <li className={i.requires_explicit_opt_in ? "draft-memory-item is-risky" : "draft-memory-item"}>
    <label>
      <input type="checkbox" checked={p.checked} disabled={p.disabled} onChange={p.onToggle} />
      {" "}<span className="muted">[{memoryTag(i)}]</span> {memoryAfter(i)}
    </label>
    {i.requires_explicit_opt_in && <div className="stage-card-error" data-risk="1">风险：{RISK_TEXT}</div>}
    {before && <div className="draft-memory-diff"><div className="muted">改前：{before}</div><div>改后：{memoryAfter(i)}</div></div>}
    {i.source_quote && <blockquote>原话：{i.source_quote}</blockquote>}
    {i.reason && <div className="muted">为什么记：{i.reason}</div>}
  </li>;
}

export function MemoryChecklist(p: { proposal: MemoryProposal; selected: ReadonlySet<string>; toggle: (id: string) => void; disabled?: boolean }) {
  return <div className="draft-final-checklist draft-memory">
    <strong>顺手记进『我的说话』</strong>
    <span className="muted"> 勾上的条目在定稿时一起写进去（已勾 {p.proposal.items.filter((i) => p.selected.has(i.id)).length} / {p.proposal.items.length}）</span>
    {p.proposal.warnings?.length ? <ul className="muted">{p.proposal.warnings.map((w) => <li key={w}>{w}</li>)}</ul> : null}
    <ul>{p.proposal.items.map((i) => <MemoryRow key={i.id} item={i} checked={p.selected.has(i.id)} disabled={Boolean(p.disabled)} onToggle={() => p.toggle(i.id)} />)}</ul>
  </div>;
}

/** 定稿后记忆没写完（pending / failed / conflict）：照实摆状态和原因，给「重试写入记忆」 */
export function MemoryReceiptPanel(p: { contentId: string; receipt: MemoryReceipt; reload: () => Promise<void> }) {
  const g = useGuardedAction();
  const problems = receiptProblems(p.receipt);
  if (!problems.length) return null;
  const retry = () => void g.run("重试写入记忆", async () => {
    const r = await invoke("draft:apply_memory", { id: p.contentId, expected_proposal_hash: p.receipt.proposal_hash });
    await p.reload();
    if (!r.ok) return { ok: false, error: r.error ?? "重试没成功" };
    const problem = memoryResultProblem((r as { memory_result?: unknown }).memory_result);
    if (problem) return { ok: false, error: problem };
    toast("记忆已写入");
    return { ok: true };
  });
  const retryable = problems.some((x) => x.status === "pending" || x.status === "failed");
  const hasConflict = problems.some((x) => x.status === "conflict");
  return <div className="draft-final-checklist draft-memory-receipt" role="status">
    <strong>记忆还有 {problems.length} 条没写进『我的说话』</strong>
    <ul>{problems.map((x) => <li key={x.id}>{x.id} · {RECEIPT_STATUS_ZH[x.status]}{x.error ? <span className="muted"> · {x.error}</span> : null}</li>)}</ul>
    {retryable && <button disabled={g.busy} onClick={retry}>{g.busy ? "写入中…" : "重试写入记忆"}</button>}
    {hasConflict && <div className="muted">标为冲突的条目因目标文件被外部修改未覆盖，请人工检查后手动补充。</div>}
    {g.error && <span className="stage-card-error" role="alert"> 没写成：{g.error}</span>}
  </div>;
}
