/**
 * 数据页 v1 问答卡留下来的纯计算：首页（home-model）还在用的「刚发那条」三件套，和写法实验的状态句（§H.52）。
 * 数据页 v2 的同龄口径在 data-cohort（数据页规格 §J–§K）；v1 的三张卡已撤（§K.70）。
 */
import { boldThresholds, latest, type DataRow, type Work } from "./data-lib";

/** 一段结论：hot = 用强调色（变差的部分） */
export interface Part { text: string; hot?: boolean }
const DAY_MS = 86_400_000;
/** 结论句里的标题太长就截短（完整标题在证据里） */
export const shortTitle = (t: string, max = 14): string => ([...t].length > max ? `${[...t].slice(0, max).join("")}…` : t);

/** 平时：各平台全部作品播放中位数（与表格加粗同一把尺子） */
export const baselines = (allRows: DataRow[]): Map<string, number> => boldThresholds(allRows);

const viewsOf = (w: Work): number | null => { const v = latest(w).metrics.views; return typeof v === "number" ? v : null; };
const workOn = (row: DataRow, platform: string): Work | undefined => row.works.find((w) => w.platform === platform);

// ── 卡 1：刚发的那条 ───────────────────────────────────────────────────────

/** 最近一条已有数据（任一平台有播放数）的视频 */
export function latestVideo(rows: DataRow[]): DataRow | null {
  const withData = rows.filter((r) => r.day && r.works.some((w) => viewsOf(w) !== null));
  return [...withData].sort((a, b) => b.day!.localeCompare(a.day!) || a.id.localeCompare(b.id))[0] ?? null;
}

export type PlatformLine =
  | { platform: string; kind: "data"; views: number; ratio: number | null; baseline: number | null }
  | { platform: string; kind: "pending" }; // 发布不满 24 小时 / 还没数据：不显示 0

/** 这条视频每个平台一行：发了的平台都列，数据没回来的写「数据还没回来」 */
export function platformLines(row: DataRow, columns: string[], base: Map<string, number>, now: number): PlatformLine[] {
  const platforms = columns.filter((p) => workOn(row, p) || row.publishedOn.includes(p));
  return platforms.map((platform) => {
    const w = workOn(row, platform);
    const v = w ? viewsOf(w) : null;
    const fresh = w?.publishedAt ? now - Date.parse(w.publishedAt) < DAY_MS : false;
    if (!w || v === null || fresh) return { platform, kind: "pending" };
    const b = base.get(platform) ?? null;
    return { platform, kind: "data", views: v, baseline: b, ratio: b ? v / b : null };
  });
}

/** 数据截至发布后第几天 */
export function daysAfter(row: DataRow): number | null {
  const dates = row.works.map((w) => latest(w).metricDate).sort();
  const last = dates[dates.length - 1];
  if (!row.day || !last) return null;
  return Math.max(0, Math.round((Date.parse(last) - Date.parse(row.day)) / DAY_MS));
}

// ── 卡 4：写法实验 ─────────────────────────────────────────────────────────

export interface HypLike { status: string; evidence?: { relDiff: number | null } | null }
export type HypState = "untested" | "better" | "worse" | "unclear";
export const HYP_STATE_TEXT: Record<HypState, string> = {
  untested: "还没有新稿检验", better: "已检验：变好", worse: "已检验：变差", unclear: "已检验：看不出",
};

/** §52 状态：还没判 = 还没有新稿检验；判过的按实际差值的正负说变好 / 变差，没差值或证据不足 = 看不出 */
export function hypState(h: HypLike): HypState {
  if (h.status === "open") return "untested";
  if (h.status === "inconclusive") return "unclear";
  const d = h.evidence?.relDiff;
  if (typeof d !== "number" || d === 0) return "unclear";
  return d > 0 ? "better" : "worse";
}

export function hypAnswer(hs: HypLike[]): Part[] {
  if (!hs.length) return [{ text: "复盘还没提出要验证的写法" }];
  const count = (s: HypState) => hs.filter((h) => hypState(h) === s).length;
  if (count("untested") === hs.length) return [{ text: `${hs.length} 个写法都还在等新稿检验，` }, { text: "暂时没有结论", hot: true }];
  const bits = ([["better", "变好"], ["worse", "变差"], ["unclear", "看不出"], ["untested", "还没检验"]] as const)
    .filter(([s]) => count(s) > 0).map(([s, t]) => `${count(s)} 个${t}`);
  return [{ text: `${hs.length} 个写法：${bits.join("、")}` }];
}
