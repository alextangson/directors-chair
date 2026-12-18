/**
 * 定稿时的「顺手记进『我的说话』」提案（Harness v2 §3 第 5 项；Codex #3、#7）。
 *
 * 模型交的是结构化条目（参数不可信：数组可能被中转序列化成字符串，要解析而不是拒），这里校验、归一、
 * 给每条稳定编号，读四份目标文件的基线 sha256，算一个不可变的 proposal_hash
 * （稿件 id + draft_hash + 规范化条目 + 基线哈希）。工作台「定了」带 expected_proposal_hash + apply_memory_ids，
 * 对不上就拒——同正文换提案、旧页面误批新提案都过不去。
 * 文字全部由服务端渲染成安全 Markdown：换行压平、行首的 # > - * | 去掉，模型塞不进标题和结构行。
 * replace / remove 只认目标文件里唯一存在的条目 id，不做模糊匹配。
 */
import { maybeJson, UNPARSABLE } from "../publish/review-gate/plan.js";
import {
  MAX_TASTE_ITEMS, parseJudgments, parseTaste, readIfExists, resolveMemoryRoot, sha256, targetFile,
  type JudgmentKind, type JudgmentVisibility, type MemoryTarget,
} from "./founder-memory.js";

export type DiffTarget = "judgment" | "taste" | "vocab" | "audience";
export type DiffOp = "add" | "replace" | "remove";

export interface MemoryDiffItem {
  id: string;
  target: DiffTarget;
  op: DiffOp;
  source_quote: string;
  reason?: string;
  replaces_id?: string;
  title?: string;
  judgment?: string;
  kind?: Exclude<JudgmentKind, "unknown">;
  visibility?: JudgmentVisibility;
  applies_to?: string;
  text?: string;
  section?: string;
  prefer?: string;
  avoid?: string;
  /** 前端默认不勾：替换 / 删除、公开级别或亲历这类提权 */
  requires_explicit_opt_in: boolean;
}

export interface MemoryDiffProposal {
  proposal_hash: string;
  content_id: string;
  content_title: string;
  draft_hash: string;
  root: string;
  items: MemoryDiffItem[];
  /** 每份目标文件提案时的 sha256（不存在 = "absent"） */
  target_hashes: Partial<Record<MemoryTarget, string>>;
  created_at: string;
  warnings: string[];
}

export const FILE_OF: Record<DiffTarget, MemoryTarget> = { judgment: "judgment", taste: "taste", vocab: "voice", audience: "audience" };
const TARGETS: readonly DiffTarget[] = ["judgment", "taste", "vocab", "audience"];
const OPS: readonly DiffOp[] = ["add", "replace", "remove"];
const KINDS: Record<string, Exclude<JudgmentKind, "unknown">> = { 观点: "opinion", opinion: "opinion", 亲历: "firsthand", firsthand: "firsthand", 转述: "hearsay", hearsay: "hearsay", 假设: "hypothesis", hypothesis: "hypothesis" };
const VIS: Record<string, JudgmentVisibility> = { 可公开: "public", public: "public", 需确认: "confirm", confirm: "confirm", 不进稿: "private", private: "private" };
export const KIND_ZH: Record<string, string> = { opinion: "观点", firsthand: "亲历", hearsay: "转述", hypothesis: "假设" };
export const VIS_ZH: Record<JudgmentVisibility, string> = { public: "可公开", confirm: "需确认", private: "不进稿" };
export const MAX_ITEMS = 12;

/** 一行安全文字：压平换行、去行首结构符号、截长 */
export function safeLine(raw: unknown, max: number): string {
  const s = typeof raw === "string" ? raw : "";
  return Array.from(s.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[#>*\-|+`=\s]+/, "").trim()).slice(0, max).join("");
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type Draft = Omit<MemoryDiffItem, "id" | "requires_explicit_opt_in">;

function judgmentFields(o: Record<string, unknown>, at: string, d: Draft): string | null {
  d.title = safeLine(o.title, 60);
  d.judgment = safeLine(o.judgment ?? o.text, 300);
  const kind = KINDS[String(o.kind ?? "").trim()];
  const vis = VIS[String(o.visibility ?? "").trim()];
  if (!d.title || !d.judgment) return `${at} 是判断：要带 title 和 judgment`;
  if (!kind) return `${at}.kind 只能是 观点 / 亲历 / 转述 / 假设（opinion / firsthand / hearsay / hypothesis）`;
  // 判断的公开级别必须显式给：缺省不猜成可公开
  if (!vis) return `${at}.visibility 只能是 可公开 / 需确认 / 不进稿（public / confirm / private）`;
  d.kind = kind; d.visibility = vis;
  const applies = safeLine(o.applies_to, 120);
  if (applies) d.applies_to = applies;
  return null;
}

function fieldsOf(target: DiffTarget, o: Record<string, unknown>, at: string, d: Draft): string | null {
  if (d.op === "remove") return null;
  if (target === "judgment") return judgmentFields(o, at, d);
  if (target === "taste") { d.text = safeLine(o.text, 200); return d.text ? null : `${at} 是品味条目：要带 text`; }
  if (target === "vocab") {
    d.prefer = safeLine(o.prefer, 60); d.avoid = safeLine(o.avoid, 60);
    return d.prefer && d.avoid ? null : `${at} 是用词：要带 prefer（他的说法）和 avoid（不要用的说法）`;
  }
  d.section = safeLine(o.section, 30); d.text = safeLine(o.text, 300);
  return d.section && d.text ? null : `${at} 是受众：要带 section 和 text`;
}

function itemOf(raw: unknown, i: number): Draft | string {
  const o = maybeJson(raw);
  const at = `memory_diff[${i}]`;
  if (!isObj(o)) return `${at} 要是对象 {target, op, source_quote, …}`;
  const target = String(o.target ?? "").trim() as DiffTarget;
  if (!TARGETS.includes(target)) return `${at}.target 只能是 judgment / taste / vocab / audience`;
  const op = String(o.op ?? "add").trim() as DiffOp;
  if (!OPS.includes(op)) return `${at}.op 只能是 add / replace / remove`;
  if (op !== "add" && (target === "vocab" || target === "audience")) return `${at}：${target} 只支持 add（这两份没有条目编号，替换 / 删除请创始人直接改文件）`;
  const source_quote = safeLine(o.source_quote, 300);
  if (!source_quote) return `${at}.source_quote 必填：来自创始人哪句原话`;
  const d: Draft = { target, op, source_quote };
  const reason = safeLine(o.reason, 200);
  if (reason) d.reason = reason;
  if (op !== "add") {
    const rid = typeof o.replaces_id === "string" ? o.replaces_id.trim() : "";
    if (!rid) return `${at} 是 ${op}：要带 replaces_id（目标文件里那条的编号）`;
    d.replaces_id = rid;
  }
  return fieldsOf(target, o, at, d) ?? d;
}

/** 规范化后的键顺序固定，哈希才稳定 */
function canonical(d: Draft): Draft {
  const keys: Array<keyof Draft> = ["target", "op", "replaces_id", "title", "judgment", "kind", "visibility", "applies_to", "section", "text", "prefer", "avoid", "source_quote", "reason"];
  return Object.fromEntries(keys.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])) as Draft;
}

/** 解析模型交的 memory_diff：数组 / JSON 字符串都收；非数组绝不当空 */
export function parseMemoryDiff(raw: unknown): Draft[] | string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return "memory_diff 看着是 JSON，但修过引号也解析不了：检查括号与逗号";
  if (!Array.isArray(v)) return "memory_diff 要是数组";
  if (v.length > MAX_ITEMS) return `memory_diff 最多 ${MAX_ITEMS} 条：只留这篇最值得记的`;
  const out: Draft[] = [];
  for (const [i, x] of v.entries()) {
    const d = itemOf(x, i);
    if (typeof d === "string") return d;
    const c = canonical(d);
    if (!out.some((y) => JSON.stringify(y) === JSON.stringify(c))) out.push(c);
  }
  return out;
}

const optIn = (d: Draft) => d.op !== "add" || (d.target === "judgment" && (d.visibility === "public" || d.kind === "firsthand"));

/** 同一批提案内禁止多个操作修改同一目标 ID（B08） */
export function duplicateReplaceTarget(items: ReadonlyArray<Pick<Draft, "target" | "op" | "replaces_id">>): string | null {
  const seen = new Set<string>();
  for (const d of items) {
    if (d.op === "add" || !d.replaces_id) continue;
    const key = `${d.target}:${d.target === "judgment" ? d.replaces_id.toUpperCase() : d.replaces_id}`;
    if (seen.has(key)) return `同一批提案不能重复操作同一个条目：${d.replaces_id}`;
    seen.add(key);
  }
  return null;
}

/** 不可变提案哈希：与生成、预检、落盘、重试共用同一份纯函数（B05） */
export function computeProposalHash(contentId: string, draftHash: string, canonicalItems: readonly Draft[], targetHashes: Partial<Record<MemoryTarget, string>>): string {
  const sortedTargets = Object.fromEntries(Object.entries(targetHashes).sort(([a], [b]) => a.localeCompare(b)));
  return sha256(JSON.stringify({ contentId, draftHash, items: canonicalItems, target_hashes: sortedTargets }));
}

export function itemIdOf(d: Draft): string {
  return `m-${sha256(JSON.stringify(d)).slice(0, 12)}`;
}

/**
 * 在预检 / 冻结 / 写入 / 重试时重算完整提案指纹（B05）：
 * 防止清单被局部改坏、篡改条目内容或换稿后仍凭旧 proposal_hash 写入。
 */
export function verifyProposalIntegrity(proposal: MemoryDiffProposal, expectedContentId: string, expectedDraftHash?: string): string | null {
  if (!proposal || typeof proposal !== "object") return "记忆提案缺失或已损坏";
  if (proposal.content_id !== expectedContentId) return "记忆提案不属于这篇稿件";
  if (expectedDraftHash && proposal.draft_hash !== expectedDraftHash) return "记忆提案绑定的是旧版正文，已失效";
  if (!Array.isArray(proposal.items)) return "记忆提案条目损坏";
  const canonItems: Draft[] = [];
  for (const [i, item] of proposal.items.entries()) {
    const { id, requires_explicit_opt_in, ...rest } = item;
    const checked = itemOf(rest, i);
    if (typeof checked === "string") return `记忆提案第 ${i + 1} 条已损坏：${checked}`;
    const c = canonical(checked);
    // B05：校验与执行必须严格同形（不允许原始字段带尾随空格如 "replace " 通过校验却在渲染期落入 remove 分支）
    if (JSON.stringify(rest) !== JSON.stringify(c)) return `记忆提案第 ${i + 1} 条字段格式与规范形式不一致（文件可能被篡改或损坏）`;
    if (id !== itemIdOf(c)) return `记忆提案第 ${i + 1} 条编号与内容对不上（文件可能被篡改或损坏）`;
    if (requires_explicit_opt_in !== optIn(c)) return `记忆提案第 ${i + 1} 条风险标记与内容对不上`;
    canonItems.push(c);
  }
  const dupTarget = duplicateReplaceTarget(canonItems);
  if (dupTarget) return dupTarget;
  const expected = computeProposalHash(proposal.content_id, proposal.draft_hash, canonItems, proposal.target_hashes ?? {});
  if (expected !== proposal.proposal_hash) return "记忆提案内容与指纹对不上（清单可能被改坏）：拒绝写入，请重新 prepare_final";
  return null;
}

/** replace / remove 的编号在目标文件里必须唯一存在 */
function idProblem(d: Draft, i: number, text: string | null): string | null {
  if (d.op === "add") return null;
  const ids = d.target === "judgment" ? parseJudgments(text ?? "").map((j) => j.id) : parseTaste(text ?? "").map((t) => t.id);
  const want = d.target === "judgment" ? d.replaces_id!.toUpperCase() : d.replaces_id!;
  const n = ids.filter((x) => x === want).length;
  if (n === 0) return `memory_diff[${i}].replaces_id「${d.replaces_id}」在目标文件里找不到`;
  if (n > 1) return `memory_diff[${i}].replaces_id「${d.replaces_id}」在目标文件里不唯一，请创始人先手动整理`;
  return null;
}

export class MemoryError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/**
 * 生成提案：校验条目 → 读目标文件基线 → 稳定 id → proposal_hash。
 * 记忆目录不安全（symlink 逃逸等）直接抛，prepare_final 回可见错误。
 */
export async function buildMemoryProposal(contentId: string, contentTitle: string, draftHash: string, rawItems: unknown, dataDir?: string): Promise<MemoryDiffProposal | null> {
  const parsed = parseMemoryDiff(rawItems);
  if (parsed === undefined) return null;
  if (typeof parsed === "string") throw new MemoryError("bad_memory_diff", parsed);
  const root = await resolveMemoryRoot(dataDir);
  if (!root.ok) throw new MemoryError("memory_root_invalid", root.error);
  const texts: Partial<Record<MemoryTarget, string | null>> = {};
  const target_hashes: Partial<Record<MemoryTarget, string>> = {};
  for (const d of parsed) {
    const key = FILE_OF[d.target];
    if (key in texts) continue;
    const f = await targetFile(root.root, key);
    texts[key] = f.exists ? await readIfExists(f.path) : null;
    target_hashes[key] = texts[key] === null ? "absent" : sha256(texts[key]!);
  }
  const dupTarget = duplicateReplaceTarget(parsed);
  if (dupTarget) throw new MemoryError("bad_memory_diff", dupTarget);
  const warnings: string[] = [];
  for (const [i, d] of parsed.entries()) {
    const bad = idProblem(d, i, texts[FILE_OF[d.target]] ?? null);
    if (bad) throw new MemoryError("bad_memory_diff", bad);
  }
  const tasteNow = texts.taste ? parseTaste(texts.taste).length : 0;
  const net = tasteNow + parsed.filter((d) => d.target === "taste" && d.op === "add").length - parsed.filter((d) => d.target === "taste" && d.op === "remove").length;
  if (parsed.some((d) => d.target === "taste") && net > MAX_TASTE_ITEMS) warnings.push(`品味与避坑现有 ${tasteNow} 条，全部勾选后是 ${net} 条，超过上限 ${MAX_TASTE_ITEMS}：要么少勾新增，要么改成替换 / 删除旧条`);
  const items: MemoryDiffItem[] = parsed.map((d) => ({ id: itemIdOf(d), ...d, requires_explicit_opt_in: optIn(d) }));
  const proposal_hash = computeProposalHash(contentId, draftHash, parsed, target_hashes);
  return { proposal_hash, content_id: contentId, content_title: contentTitle, draft_hash: draftHash, root: root.root, items, target_hashes, created_at: new Date().toISOString(), warnings };
}
