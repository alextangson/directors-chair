/**
 * 定稿时「顺手记进『我的说话』」的纯逻辑（Harness v2 §6；Codex #3 #4 #6）。
 * 字段名照抄服务端 finalPanel / memory-apply：memory_proposal{proposal_hash, items, warnings, current}、
 * memory_receipt{proposal_hash, items:{[id]:{status, error}}}、memory_result{failed, conflicts, error}。
 */
export type MemoryTarget = "judgment" | "taste" | "vocab" | "audience";
export interface MemoryItem {
  id: string; target: MemoryTarget; op: "add" | "replace" | "remove"; source_quote: string;
  reason?: string; replaces_id?: string; title?: string; judgment?: string; kind?: string; visibility?: string;
  applies_to?: string; text?: string; section?: string; prefer?: string; avoid?: string;
  requires_explicit_opt_in: boolean;
  /** 替换 / 删除的原条目原文（只在工作台会话里有）；没有 = 原条目已不存在 */
  before?: string;
}
export interface MemoryProposal { proposal_hash: string; items: MemoryItem[]; warnings?: string[]; current: boolean }
export type ReceiptStatus = "pending" | "applied" | "conflict" | "failed";
export interface MemoryReceipt { proposal_hash: string; authorized_ids: string[]; items: Record<string, { status: ReceiptStatus; at: string; error?: string }> }

const TARGET_ZH: Record<MemoryTarget, string> = { judgment: "判断", taste: "口味", vocab: "用词", audience: "受众" };
const OP_ZH = { add: "新增", replace: "替换", remove: "删除" } as const;
const KIND_ZH: Record<string, string> = { opinion: "观点", firsthand: "亲历", hearsay: "转述", hypothesis: "假设" };
const VIS_ZH: Record<string, string> = { public: "可公开", confirm: "需确认", private: "不进稿" };

/** 有效提案：绑的是当前稿、有条目 */
export function validProposal(p: MemoryProposal | null | undefined): p is MemoryProposal {
  return Boolean(p && p.current === true && Array.isArray(p.items) && p.items.length > 0);
}

/** 勾选的隔离键：换稿或换提案都换键，旧勾选不带过去 */
export function memoryKey(contentId: string, p: MemoryProposal | null | undefined): string | null {
  return validProposal(p) ? `${contentId}:${p.proposal_hash}` : null;
}

/** 默认勾选：普通新增默认勾；替换 / 删除 / 提权（requires_explicit_opt_in）默认不勾 */
export function defaultMemorySelection(p: MemoryProposal): Set<string> {
  return new Set(p.items.filter((i) => i.requires_explicit_opt_in !== true).map((i) => i.id));
}

/** 定稿入参：没有有效提案 → 不带哈希、应用 0 条；只交提案里真有的 id */
export function memoryPayload(p: MemoryProposal | null | undefined, selected: ReadonlySet<string>): { expected_proposal_hash?: string; apply_memory_ids: string[] } {
  if (!validProposal(p)) return { apply_memory_ids: [] };
  return { expected_proposal_hash: p.proposal_hash, apply_memory_ids: p.items.filter((i) => selected.has(i.id)).map((i) => i.id) };
}

export function memoryTag(i: MemoryItem): string {
  return [TARGET_ZH[i.target] ?? i.target, OP_ZH[i.op] ?? i.op, i.kind ? KIND_ZH[i.kind] ?? i.kind : "", i.visibility ? VIS_ZH[i.visibility] ?? i.visibility : ""].filter(Boolean).join(" · ");
}

/** 这一条要写进去的内容（改后） */
export function memoryAfter(i: MemoryItem): string {
  if (i.op === "remove") return "（删掉这一条）";
  if (i.target === "judgment") return [i.title, i.judgment].filter(Boolean).join("：");
  if (i.target === "vocab") return [i.prefer ? `用「${i.prefer}」` : "", i.avoid ? `不用「${i.avoid}」` : ""].filter(Boolean).join("，") || (i.text ?? "");
  return [i.section ? `[${i.section}]` : "", i.text ?? ""].filter(Boolean).join(" ");
}

/** 改前：新增没有改前；替换 / 删除给原条目原文，找不到就明说 */
export function memoryBefore(i: MemoryItem): string | null {
  if (i.op === "add") return null;
  return i.before ?? `原条目已不存在（${i.replaces_id ?? "没给编号"}）`;
}

export const RISK_TEXT = "改动已有记忆或提高公开级别：默认不勾，看清再勾";

/** 定稿后没写成的条目：pending / failed / conflict 都要常驻显示 */
export function receiptProblems(r: MemoryReceipt | null | undefined): Array<{ id: string; status: ReceiptStatus; error?: string }> {
  if (!r?.items) return [];
  return Object.entries(r.items).filter(([, x]) => x.status !== "applied").map(([id, x]) => ({ id, status: x.status, ...(x.error ? { error: x.error } : {}) }));
}

export const RECEIPT_STATUS_ZH: Record<ReceiptStatus, string> = { pending: "还没写", applied: "已写入", conflict: "冲突（记忆文件被别处改过）", failed: "写入失败" };

/** 定稿 / 重试回来的 memory_result 有没有没写成的：整体报错，或 failed / conflicts 非空 */
export function memoryResultProblem(mr: unknown): string | null {
  const m = mr as { error?: { message?: string }; failed?: unknown[]; conflicts?: unknown[] } | null | undefined;
  if (!m || typeof m !== "object") return null;
  if (m.error) return m.error.message ?? "记忆没写进去";
  const n = (m.failed?.length ?? 0) + (m.conflicts?.length ?? 0);
  return n ? `${n} 条记忆没写成` : null;
}
