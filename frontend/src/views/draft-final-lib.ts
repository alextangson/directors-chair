/** 薄路径定稿面板的纯逻辑：「定了」能不能点、不能点时在按钮位置写什么原因 */
import type { MemoryProposal, MemoryReceipt } from "./draft-memory-lib";
export interface DraftItem { id: string; status: "sourced" | "unsourced" | "exempt"; kind?: "example" | "judgment"; text: string; evidence_ids: string[]; reason?: string; needs_human?: string[] }
export interface DraftVerdict { verdict: "pass" | "fail"; reason: string; quotes?: string[] }
export interface StructuredReview { main_line: DraftVerdict; payoff: DraftVerdict; opening: DraftVerdict; advisories?: Array<{ text: string; quote?: string }> }
export interface DraftReviewNote { version: number; notes: unknown; at: string }
/** 观众试读（spec 2026-10-15 §15.12）：current = 读的就是现在这版正文 */
export interface DraftTestRead { version: number; status: "ok" | "failed" | "unsupported"; notes: string; at: string; current: boolean }
export type TestReadRole = "logic" | "audience" | "voice" | "viewer";
export interface TestReadRoleSummary { status: "ok" | "failed" | "unsupported"; version: number; current: boolean; done: boolean; at: string; model?: string; notes: string }
/** 服务端 summarizeTestReads：按角色取最新一条；done = 读的是当前正文且 ok */
export interface TestReadsSummary { roles: Partial<Record<TestReadRole, TestReadRoleSummary>>; done: TestReadRole[]; versions: number[] }
export interface DraftPanelData {
  status: string; draft_hash: string; version: number; review_notes: DraftReviewNote[]; test_reads?: DraftTestRead[];
  test_reads_summary?: TestReadsSummary;
  checklist: { draft_hash: string; items: DraftItem[]; current: boolean } | null;
  memory_proposal?: MemoryProposal | null;
  memory_receipt?: MemoryReceipt | null;
  finalized: { at: string; current: boolean } | null;
}

export const ROLE_LABEL: Record<TestReadRole, string> = { logic: "逻辑读者", audience: "老板观众读者", voice: "口吻对照读者", viewer: "观众试读" };
const ROLE_ORDER: TestReadRole[] = ["logic", "audience", "voice", "viewer"];

/** 多路自检一行一路：状态照实说（失败 / 不支持不算已审）；自报模型名只作声明；读的不是当前版就写明 */
export function testReadRows(s: TestReadsSummary | null | undefined): Array<{ role: TestReadRole; label: string; status: string; model: string | null; version: string; done: boolean; notes: string }> {
  if (!s?.roles) return [];
  return ROLE_ORDER.flatMap((role) => {
    const r = s.roles[role];
    if (!r) return [];
    const status = r.status === "ok" ? "读完" : r.status === "failed" ? "没跑成（不算已审）" : "这个宿主做不了（不算已审）";
    const version = r.current ? `读的是当前版（第 ${r.version} 版）` : `读的是第 ${r.version} 版，之后又改过`;
    return [{ role, label: ROLE_LABEL[role], status, model: r.model ?? null, version, done: r.done === true, notes: r.notes }];
  });
}

export function finalizeBlock(d: DraftPanelData, keep: ReadonlySet<string>, dirty: boolean): string | null {
  if (d.status !== "draft_ready") return null;
  if (dirty) return "先保存修改；保存后要让 agent 重新出清单";
  if (!d.checklist) return "还没有定稿清单：在对话里说「定了」，agent 会先出清单";
  if (!d.checklist.current) return "清单出完之后稿子又改过：让 agent 重新出清单再点";
  const open = d.checklist.items.filter((i) => i.status === "unsourced" && !keep.has(i.id)).length;
  return open ? `还有 ${open} 处没出处：逐条点「保留」，或让 agent 补出处 / 删掉` : null;
}

/** 要创始人过目的出处项 vs agent 标成示意 / 判断、不需要出处的项（折叠另放） */
export function splitChecklist(items: DraftItem[]): { listed: DraftItem[]; exempt: DraftItem[] } {
  return { listed: items.filter((i) => i.status !== "exempt"), exempt: items.filter((i) => i.status === "exempt") };
}

/** 审稿记录的版本标签：总显示最近一次，审的不是当前版就说明 */
export function reviewVersionLabel(reviewed: number, current: number): string {
  return reviewed === current ? `审的是当前版（第 ${reviewed} 版）` : `审的是第 ${reviewed} 版，之后又改过`;
}

export const VERDICT_LABEL: Record<string, string> = { main_line: "主线", payoff: "收获", opening: "开头" };

/** 审稿意见是不是按提示词的三项结论结构交的（全形状都对才算；不是就原文展示，不崩） */
export function structuredReview(notes: unknown): StructuredReview | null {
  const n = notes as Record<string, unknown> | null;
  const isStr = (x: unknown) => typeof x === "string";
  const verdict = (v: unknown) => {
    const x = v as Record<string, unknown> | null;
    return Boolean(x && typeof x === "object" && (x.verdict === "pass" || x.verdict === "fail") && isStr(x.reason)
      && (x.quotes === undefined || (Array.isArray(x.quotes) && x.quotes.every(isStr))));
  };
  const advice = (a: unknown) => { const x = a as Record<string, unknown> | null; return Boolean(x && typeof x === "object" && isStr(x.text) && (x.quote === undefined || isStr(x.quote))); };
  if (!n || typeof n !== "object" || !verdict(n.main_line) || !verdict(n.payoff) || !verdict(n.opening)) return null;
  if (n.advisories !== undefined && !(Array.isArray(n.advisories) && n.advisories.every(advice))) return null;
  return n as unknown as StructuredReview;
}

/** 观众试读的标签：失败 / 不支持照实说（不算已审）；读的是旧版就写明 */
export function testReadLabel(r: DraftTestRead): string {
  const status = r.status === "ok" ? "" : r.status === "failed" ? "试读没跑成（不算已审）" : "这个宿主做不了试读（不算已审）";
  const which = r.current ? `读的是当前版（第 ${r.version} 版）` : `这是修改前那版的试读（第 ${r.version} 版）`;
  return [which, status].filter(Boolean).join(" · ");
}

/** 试读收起时那一行：数每个小标题（「**划走**」/「## 没听懂」）下的条目，「划走 3 · 没听懂 7」；认不出结构就空串 */
export function testReadCounts(notes: string): string {
  const out: Array<[string, number]> = [];
  for (const line of notes.split("\n")) {
    const head = line.match(/^\s*(?:\*\*(.+?)\*\*|#{1,6}\s+(.+?))\s*[:：]?\s*$/);
    if (head) { out.push([(head[1] ?? head[2]).trim(), 0]); continue; }
    // 只数顶层条目：一条下面缩进的「原话 / 理由」子项不算新的一处
    if (out.length && /^ ?(?:\d+[.、)]|[-*•])\s+\S/.test(line)) out[out.length - 1][1]++;
  }
  return out.filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(" · ");
}
