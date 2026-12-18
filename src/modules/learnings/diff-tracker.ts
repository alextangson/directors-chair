/**
 * Diff Tracker — records before/after diffs when users edit content
 *
 * Stores diffs in ~/.autocrew/learnings/edits/ as JSON files.
 * Each diff captures: contentId, field changed, before/after text, timestamp.
 * These diffs feed into the LLM style distiller (style-distiller.ts) as training
 * signal for WritingRule generation.
 *
 * detectPatterns / getPatternFrequency：仅供即时反馈（不再产规则——规则唯一来源是 LLM 蒸馏）
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getContent, getDataDir } from "../../storage/local-store.js";

export interface EditDiff {
  id: string;
  contentId: string;
  /** 谁写的 after:创始人亲手改 = founder;模型改写/自审 = ai。旧数据缺省 = 不明,不当口味 */
  author?: DiffAuthor;
  field: "body" | "title" | "hashtags" | "other";
  /** 纠正发生的平台（纠正路由二分类的输入，PRD-v4 §4.3）。缺省 = 平台未知 */
  platform?: string;
  before: string;
  after: string;
  /** What specifically changed — short description */
  changeType?: string;
  /** Detected patterns in this edit */
  patterns: string[];
  createdAt: string;
}

export type DiffAuthor = "founder" | "ai";

export interface DiffAnalysis {
  /** Detected edit patterns */
  patterns: string[];
  /** Short human-readable summary */
  summary: string;
}


async function editsDir(dataDir?: string): Promise<string> {
  const dir = path.join(getDataDir(dataDir), "learnings", "edits");
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/**
 * Record a content edit diff.
 * `note` (e.g. the user's diff_note) is stored into `changeType`.
 */
export async function recordDiff(
  contentId: string,
  author: DiffAuthor,
  field: EditDiff["field"],
  before: string,
  after: string,
  dataDir?: string,
  note?: string,
  platform?: string,
): Promise<EditDiff> {
  const dir = await editsDir(dataDir);
  const id = `diff-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const patterns = detectPatterns(before, after);

  const diff: EditDiff = {
    id,
    contentId,
    author,
    field,
    ...(platform ? { platform } : {}),
    before: before.slice(0, 2000),
    after: after.slice(0, 2000),
    ...(note ? { changeType: note } : {}),
    patterns,
    createdAt: new Date().toISOString(),
  };

  // O20：示例稿的改动不进学习样本（不落盘；风格提炼只读落盘的 diff）
  if ((await getContent(contentId, dataDir).catch(() => null))?.example) return diff;
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(diff, null, 2), "utf-8");
  return diff;
}

/**
 * List all recorded diffs, optionally filtered by contentId.
 */
export async function listDiffs(
  opts?: { contentId?: string; limit?: number },
  dataDir?: string,
): Promise<EditDiff[]> {
  const dir = await editsDir(dataDir);
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }

  const diffs: EditDiff[] = [];
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    try {
      const raw = await fs.readFile(path.join(dir, f), "utf-8");
      const diff: EditDiff = JSON.parse(raw);
      // Defensive: the same dir holds ad-hoc transition snapshots (local-store
      // revision trigger) that lack createdAt/before/after — skip non-EditDiff shapes
      if (
        typeof diff.createdAt !== "string" ||
        typeof diff.before !== "string" ||
        typeof diff.after !== "string"
      ) continue;
      if (opts?.contentId && diff.contentId !== opts.contentId) continue;
      diffs.push(diff);
    } catch {
      /* skip corrupted files */
    }
  }

  diffs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (opts?.limit) return diffs.slice(0, opts.limit);
  return diffs;
}

/** 只取创始人亲手改的 diff——AI 改写和旧的无作者记录都不能当创作者口味 */
export async function listFounderDiffs(dataDir?: string): Promise<EditDiff[]> {
  return (await listDiffs(undefined, dataDir)).filter((d) => d.author === "founder");
}

// ─── 对比对(V5.7 活人感):创始人亲手改过的 before/after 注入写稿 prompt ────────

export interface ContrastPair {
  /** 被改掉的写法(变更区 ± 上下文) */
  before: string;
  /** 改成的样子(同窗口) */
  after: string;
  /** 创作者改稿时留的"为什么改" */
  note?: string;
}

const PAIR_CONTEXT = 40;
const PAIR_SIDE_MAX = 160;
/** 变更核心两侧都短于此 = 标点/错字修正,无风格信号 */
const PAIR_MIN_CORE = 6;

/** 掐掉公共前后缀,取变更核心 ± 上下文窗口——整篇 diff 直接注入太噪,改动点才是信号 */
export function changedWindow(
  before: string,
  after: string,
): { before: string; after: string; coreLen: number } {
  let s = 0;
  while (s < before.length && s < after.length && before[s] === after[s]) s++;
  let eB = before.length;
  let eA = after.length;
  while (eB > s && eA > s && before[eB - 1] === after[eA - 1]) {
    eB--;
    eA--;
  }
  const from = Math.max(0, s - PAIR_CONTEXT);
  const clip = (text: string, end: number) => {
    const win = text.slice(from, Math.min(text.length, end + PAIR_CONTEXT));
    return win.length > PAIR_SIDE_MAX ? win.slice(0, PAIR_SIDE_MAX) + "…" : win;
  };
  return { before: clip(before, eB), after: clip(after, eA), coreLen: Math.max(eB - s, eA - s) };
}

/**
 * 最近的有效改稿对比对(正文编辑,按时间倒序):喂给写稿 prompt 学"改动方向"。
 * 过滤标点级微调;整篇重写窗口自动截断到 PAIR_SIDE_MAX。
 */
export async function recentContrastPairs(limit = 3, dataDir?: string, opts: { platform?: string; allowedContentIds?: ReadonlySet<string> } = {}): Promise<ContrastPair[]> {
  const diffs = await listFounderDiffs(dataDir);
  const pairs: ContrastPair[] = [];
  for (const d of diffs) {
    if (d.field !== "body" || d.before === d.after) continue;
    if (opts.allowedContentIds && !opts.allowedContentIds.has(d.contentId)) continue;
    if (opts.platform && d.platform !== opts.platform) continue;
    const win = changedWindow(d.before, d.after);
    if (win.coreLen < PAIR_MIN_CORE) continue;
    pairs.push({
      before: win.before,
      after: win.after,
      ...(d.changeType ? { note: d.changeType } : {}),
    });
    if (pairs.length >= limit) break;
  }
  return pairs;
}

/**
 * Analyze a before/after pair to detect common edit patterns.
 */
export function detectPatterns(before: string, after: string): string[] {
  const patterns: string[] = [];

  // Pattern: removed progression words (首先/其次/最后)
  const progressionBefore = (before.match(/首先|其次|最后|第一|第二|第三/g) || []).length;
  const progressionAfter = (after.match(/首先|其次|最后|第一|第二|第三/g) || []).length;
  if (progressionBefore > progressionAfter && progressionBefore - progressionAfter >= 2) {
    patterns.push("remove_progression_words");
  }

  // Pattern: shortened paragraphs
  const parasBefore = before.split(/\n{2,}/).filter((p) => p.trim());
  const parasAfter = after.split(/\n{2,}/).filter((p) => p.trim());
  if (parasAfter.length > parasBefore.length && after.length <= before.length) {
    patterns.push("break_long_paragraphs");
  }

  // Pattern: removed AI-style phrases
  const aiPhrases = /值得一提的是|需要注意的是|综上所述|总而言之|总的来说|可以说|毫不夸张地说|赋能|助力|打通|闭环|深度|全方位|多维度/g;
  const aiBefore = (before.match(aiPhrases) || []).length;
  const aiAfter = (after.match(aiPhrases) || []).length;
  if (aiBefore > aiAfter && aiBefore - aiAfter >= 2) {
    patterns.push("remove_ai_phrases");
  }

  // Pattern: added colloquial expressions
  const colloquial = /说白了|你想啊|问题来了|讲真|说实话|老实说|不瞒你说|坦白讲/g;
  const collBefore = (before.match(colloquial) || []).length;
  const collAfter = (after.match(colloquial) || []).length;
  if (collAfter > collBefore) {
    patterns.push("add_colloquial_tone");
  }

  // Pattern: reduced "我们" usage
  const weBefore = (before.match(/我们/g) || []).length;
  const weAfter = (after.match(/我们/g) || []).length;
  if (weBefore > weAfter && weBefore - weAfter >= 2) {
    patterns.push("reduce_we_pronoun");
  }

  // Pattern: shortened overall length
  if (after.length < before.length * 0.8) {
    patterns.push("shorten_content");
  }

  // Pattern: added emoji
  const emojiBefore = (before.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length;
  const emojiAfter = (after.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length;
  if (emojiAfter > emojiBefore + 2) {
    patterns.push("add_emoji");
  }

  // Pattern: replaced formal words with casual
  const formalWords = /因此|然而|此外|尽管|虽然|但是|不过/g;
  const formalBefore = (before.match(formalWords) || []).length;
  const formalAfter = (after.match(formalWords) || []).length;
  if (formalBefore > formalAfter && formalBefore - formalAfter >= 2) {
    patterns.push("casualize_tone");
  }

  return patterns;
}

/**
 * Get pattern frequency across all diffs.
 * Returns patterns sorted by frequency (most common first).
 */
export async function getPatternFrequency(
  dataDir?: string,
): Promise<Array<{ pattern: string; count: number }>> {
  const diffs = await listFounderDiffs(dataDir);
  const freq = new Map<string, number>();

  for (const diff of diffs) {
    for (const p of diff.patterns) {
      freq.set(p, (freq.get(p) || 0) + 1);
    }
  }

  return Array.from(freq.entries())
    .map(([pattern, count]) => ({ pattern, count }))
    .sort((a, b) => b.count - a.count);
}
