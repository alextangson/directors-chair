/**
 * 近期原始反馈流（Harness v2 §2 资产 ②；Codex #7）：不提炼规则，把创始人最近的改稿原话原样交给写稿模型。
 * 取最近 15 篇（同平台优先）、不是示例稿、不在回收站的稿上的 draftPath.feedback，最多 30 条、总共不超过 12,000 字，
 * 按时间倒序（同平台的在前）。另附最近 5 条实拍口播 / 手改对照。读不了的部分进 warnings，不静默。
 */
import { listContents, type Content } from "../../storage/local-store.js";
import { recentContrastPairs } from "../learnings/diff-tracker.js";
import { SPOKEN_DIFF_NOTE } from "../video/handoff/spoken.js";

export const STREAM_DRAFTS = 15;
export const STREAM_ITEMS = 30;
export const STREAM_CHARS = 12_000;
export const CONTRAST_PAIRS = 5;

export interface FeedbackStreamItem { content_id: string; title: string; platform: string; at: string; founder_words: string }
export interface FeedbackStream {
  items: FeedbackStreamItem[];
  recent_contrast_pairs: Array<{ source: "spoken" | "hand_edit"; before: string; after: string; note?: string }>;
  note: string;
  warnings: string[];
}

const latestAt = (c: Content) => (c.draftPath?.feedback ?? []).reduce((m, f) => (f.at > m ? f.at : m), "");

/** 最近有意见的稿：同平台优先，各自按最近一条意见倒序，共取 15 篇 */
function pickDrafts(contents: Content[], platform: string): Content[] {
  const live = contents.filter((c) => !c.example && !c.deletedAt && (c.draftPath?.feedback?.length ?? 0) > 0)
    .sort((a, b) => latestAt(b).localeCompare(latestAt(a)));
  return [...live.filter((c) => c.platform === platform), ...live.filter((c) => c.platform !== platform)].slice(0, STREAM_DRAFTS);
}

function flatten(drafts: Content[], platform: string): FeedbackStreamItem[] {
  const all = drafts.flatMap((c) => (c.draftPath?.feedback ?? []).map((f) => ({ content_id: c.id, title: c.title, platform: c.platform ?? "", at: f.at, founder_words: f.founder_words })));
  const byTime = (a: FeedbackStreamItem, b: FeedbackStreamItem) => b.at.localeCompare(a.at);
  return [...all.filter((x) => x.platform === platform).sort(byTime), ...all.filter((x) => x.platform !== platform).sort(byTime)];
}

function capped(items: FeedbackStreamItem[]): FeedbackStreamItem[] {
  const out: FeedbackStreamItem[] = [];
  let total = 0;
  for (const it of items) {
    if (out.length >= STREAM_ITEMS) break;
    const n = it.founder_words.length;
    if (total + n > STREAM_CHARS) break;
    out.push(it);
    total += n;
  }
  return out;
}

export async function buildFeedbackStream(platform: string, dataDir?: string): Promise<FeedbackStream> {
  const warnings: string[] = [];
  let items: FeedbackStreamItem[] = [];
  let liveIds: Set<string> | null = null;
  try {
    const contents = await listContents(dataDir);
    liveIds = new Set(contents.filter((c) => !c.example && !c.deletedAt).map((c) => c.id));
    items = capped(flatten(pickDrafts(contents, platform), platform));
  } catch (e) {
    warnings.push(`近期改稿意见读不了：${e instanceof Error ? e.message : String(e)}`);
  }
  let pairs: FeedbackStream["recent_contrast_pairs"] = [];
  if (liveIds) {
    try {
      // B11：按未删、非示例的现有稿件过滤历史 diff，已删稿件与孤儿 diff 绝不泄露进改稿对照
      pairs = (await recentContrastPairs(CONTRAST_PAIRS, dataDir, { platform, allowedContentIds: liveIds })).map((p) => ({
        source: p.note === SPOKEN_DIFF_NOTE ? "spoken" as const : "hand_edit" as const, before: p.before, after: p.after,
        ...(p.note && p.note !== SPOKEN_DIFF_NOTE ? { note: p.note } : {}),
      }));
    } catch (e) {
      warnings.push(`改稿对照读取失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    items, recent_contrast_pairs: pairs, warnings,
    note: "创始人近期的原话（逐字，没有提炼成规则）和他亲手改 / 实拍说出口的对照：直接从里面感受他最近的口味和避坑。spoken = 拍摄时实际说出口的版本（含口误即兴，只学说法）",
  };
}
