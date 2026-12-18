/**
 * 把一条已校验的记忆提案渲染进目标 Markdown（纯函数）：文字已经由 safeLine 压平，这里只按固定格式拼。
 * 判断库：### J<NN> 标题 + 字段行；删除 = 状态改成已撤回（软删，可恢复）。
 * 品味与避坑：- [t<N>] 原则（出处：…「原话」）；删除 = 删这一行。
 * 用词表 / 受众：在对应二级标题下追加一行，没有标题就建。
 */
import { JUDGMENT_HEAD, TASTE_LINE } from "./founder-memory.js";
import { KIND_ZH, safeLine, VIS_ZH, type MemoryDiffItem } from "./memory-proposal.js";

export interface RenderCtx { contentId: string; contentTitle: string; date: string; forbiddenIds?: ReadonlySet<string> }

const lines = (text: string | null) => (text ?? "").replace(/\s+$/, "").split(/\r?\n/);
const join = (ls: string[]) => `${ls.join("\n").replace(/\s+$/, "")}\n`;

function nextId(ids: string[], prefix: string, pad: number, forbidden?: ReadonlySet<string>): string {
  const re = new RegExp(`^${prefix}(\\d+)$`, "i");
  const all = forbidden ? [...ids, ...forbidden] : ids;
  const max = all.reduce((m, id) => { const hit = re.exec(id); return hit ? Math.max(m, Number(hit[1])) : m; }, 0);
  let n = max + 1;
  while (all.some((x) => x.toLowerCase() === `${prefix}${String(n).padStart(pad, "0")}`.toLowerCase())) n += 1;
  return `${prefix}${String(n).padStart(pad, "0")}`;
}

// 稿件标题不受模型提案约束：同样压成一行，防止标题里带换行 / 标题符号注入结构行
const origin = (c: RenderCtx) => `稿件《${safeLine(c.contentTitle, 60)}》（${safeLine(c.contentId, 80)}）${c.date} 定稿`;

function judgmentBlock(id: string, i: MemoryDiffItem, c: RenderCtx): string[] {
  return [
    `### ${id} ${i.title}`,
    `- 判断：${i.judgment}`,
    `- 原话：${i.source_quote}`,
    `- 类型：${KIND_ZH[i.kind!]}`,
    ...(i.applies_to ? [`- 适用：${i.applies_to}`] : []),
    `- 出处：${origin(c)}`,
    `- 能否公开：${VIS_ZH[i.visibility!]}`,
    "- 状态：生效",
  ];
}

/** 判断块的行范围：从 ### <id> 到下一个 1–3 级标题 */
function blockRange(ls: string[], id: string): [number, number] | null {
  const start = ls.findIndex((l) => JUDGMENT_HEAD.exec(l)?.[1]?.toUpperCase() === id.toUpperCase());
  if (start < 0) return null;
  let end = start + 1;
  while (end < ls.length && !/^#{1,3}\s/.test(ls[end])) end += 1;
  return [start, end];
}

function applyJudgment(text: string | null, i: MemoryDiffItem, c: RenderCtx): string {
  const ls = lines(text);
  if (i.op === "add") {
    const ids = ls.flatMap((l) => { const m = JUDGMENT_HEAD.exec(l); return m ? [m[1]] : []; });
    const head = text?.trim() ? ls : ["# 判断库"];
    return join([...head, "", ...judgmentBlock(nextId(ids, "J", 2, c.forbiddenIds), i, c)]);
  }
  const range = blockRange(ls, i.replaces_id!);
  if (!range) throw new Error(`判断库里找不到 ${i.replaces_id}`);
  const [s, e] = range;
  if (i.op === "replace") return join([...ls.slice(0, s), ...judgmentBlock(i.replaces_id!.toUpperCase(), i, c), "", ...ls.slice(e)]);
  if (i.op !== "remove") throw new Error(`判断库不支持的操作类型：${String(i.op)}`);
  const block = ls.slice(s, e).filter((l) => !/^\s*(?:[-*]\s*)?(?:状态|status)\s*[:：]/i.test(l));
  const lastField = block.reduce((at, l, k) => (l.trim() ? k : at), 0);
  block.splice(lastField + 1, 0, `- 状态：已撤回（${origin(c)}，原话「${i.source_quote}」）`);
  return join([...ls.slice(0, s), ...block, ...ls.slice(e)]);
}

function applyTaste(text: string | null, i: MemoryDiffItem, c: RenderCtx): string {
  const ls = lines(text);
  const line = (id: string) => `- [${id}] ${i.text}（出处：${origin(c)}「${i.source_quote}」）`;
  if (i.op === "add") {
    const ids = ls.flatMap((l) => { const m = TASTE_LINE.exec(l); return m ? [m[1]] : []; });
    const head = text?.trim() ? ls : ["# 品味与避坑"];
    return join([...head, line(nextId(ids, "t", 1, c.forbiddenIds))]);
  }
  const at = ls.findIndex((l) => TASTE_LINE.exec(l)?.[1] === i.replaces_id);
  if (at < 0) throw new Error(`品味与避坑里找不到 ${i.replaces_id}`);
  if (i.op === "replace") return join([...ls.slice(0, at), line(i.replaces_id!), ...ls.slice(at + 1)]);
  if (i.op === "remove") return join([...ls.slice(0, at), ...ls.slice(at + 1)]);
  throw new Error(`品味与避坑不支持的操作类型：${String(i.op)}`);
}

/** 在 ## <section> 下追加一行；没有这个标题就在文末建 */
function appendUnder(text: string | null, section: string, line: string, title: string): string {
  const ls = text?.trim() ? lines(text) : [`# ${title}`];
  const at = ls.findIndex((l) => l.trim() === `## ${section}`);
  if (at < 0) return join([...ls, "", `## ${section}`, line]);
  let end = at + 1;
  while (end < ls.length && !/^#{1,2}\s/.test(ls[end])) end += 1;
  while (end > at + 1 && !ls[end - 1].trim()) end -= 1;
  return join([...ls.slice(0, end), line, ...ls.slice(end)]);
}

/** 渲染一条；找不到要替换的条目抛错（调用方记成 failed） */
export function renderMemoryItem(text: string | null, i: MemoryDiffItem, c: RenderCtx): string {
  if (i.target === "judgment") return applyJudgment(text, i, c);
  if (i.target === "taste") return applyTaste(text, i, c);
  if (i.target === "vocab") {
    if (i.op !== "add") throw new Error(`用词表不支持的操作类型：${String(i.op)}`);
    return appendUnder(text, "用词表", `- 他的说法：${i.prefer} → 不要用：${i.avoid}（「${i.source_quote}」）`, "口吻语料");
  }
  if (i.target === "audience") {
    if (i.op !== "add") throw new Error(`受众与获客不支持的操作类型：${String(i.op)}`);
    return appendUnder(text, i.section!, `- ${i.text}（「${i.source_quote}」，${origin(c)}）`, "受众与获客");
  }
  throw new Error(`未知记忆目标：${String((i as { target?: unknown }).target)}`);
}
