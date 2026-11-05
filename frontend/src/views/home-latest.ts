/**
 * 首页「刚发那条」（数据页规格 §P.93）：改用数据页的同龄口径。
 * - 只看抖音 / 视频号 / 小红书（B站不上首页这一块）。
 * - 龄期 N = 已发布天数（北京时间），最多 7；「平时」= 同平台此前 30 天内发布的别的作品在同一个 D+N 的播放中位数（≥3 条）。
 * - 没读数写「数据还没回来」，回流停了写「停在 D+N」——空数据不出结论；0 播放当作还没回来。
 */
import type { PullPlatformStatus } from "../pull-lib";
import { platformEntries, pubDay, readAt, shanghaiDate, stalePlatforms } from "./data-cohort";
import { MIN_SAMPLES, latest as lastSnap, median, type DataPageData, type DataRow, type Work } from "./data-lib";

export const LATEST_PLATFORMS = ["douyin", "wechat_video", "xiaohongshu"] as const;
const MAX_AGE = 7;
const DAY_MS = 86_400_000;
const days = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

export interface Verdict { text: string; tone: "up" | "down" | "flat" | "none" }
export type PerfLine =
  | { platform: string; kind: "data"; age: number; views: number; baseline: number | null; ratio: number | null; barPct: number; basePct: number | null; verdict: Verdict }
  | { platform: string; kind: "pending" }
  | { platform: string; kind: "stopped"; age: number; views: number | null };
export interface Latest { rowId: string; contentId: string | null; title: string; day: string | null; age: number | null; lines: PerfLine[] }

/** 比值 → 右侧那句：≥1.05 写倍数，<0.5 远低于，<0.9 低于，其余差不多 */
export function verdictOf(ratio: number | null): Verdict {
  if (ratio === null) return { text: "平时样本太少，暂不比较", tone: "none" };
  if (ratio >= 1.05) return { text: `${ratio.toFixed(1)}×`, tone: "up" };
  if (ratio < 0.5) return { text: "远低于平时", tone: "down" };
  if (ratio < 0.9) return { text: `平时的 ${Math.round(ratio * 100)}%`, tone: "down" };
  return { text: "和平时差不多", tone: "flat" };
}

/** 满格 = 两者里大的那个再留一点余量（大的那个落在 92%） */
export function barOf(views: number, baseline: number | null): { barPct: number; basePct: number | null } {
  const scale = Math.max(views, baseline ?? 0) / 0.92 || 1;
  const pct = (n: number) => Math.max(0, Math.min(100, (n / scale) * 100));
  return { barPct: pct(views), basePct: baseline ? pct(baseline) : null };
}

/** 一条作品在 D+n 的播放；0 播放不算读数（没统计到 ≠ 真的 0） */
function viewsAt(w: Work, n: number): number | null {
  const v = readAt(w, n)?.metrics.views;
  return typeof v === "number" && v > 0 ? v : null;
}

/** 同龄平时：同平台、发布在这条之前 30 天内的别的作品，D+n 播放的中位数；不够 3 条 = null */
export function sameDayBaseline(rows: DataRow[], self: DataRow, platform: string, day: string, n: number): number | null {
  const vals = platformEntries(rows, platform).flatMap((e) => {
    if (e.row.id === self.id || !e.work) return [];
    const d = pubDay(e.work);
    if (!d || days(day, d) <= 0 || days(day, d) > 30) return [];
    const v = viewsAt(e.work, n);
    return v === null ? [] : [v];
  });
  return vals.length >= MIN_SAMPLES ? median(vals) : null;
}

/** 每一行在这三个平台里最早的发布日（作品日 → 发布记录 → 行日期，同 platformEntries）；B站等别的平台的日期不算 */
export function ownDays(rows: DataRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of LATEST_PLATFORMS) for (const e of platformEntries(rows, p)) {
    const prev = out.get(e.row.id);
    if (e.day && (!prev || e.day < prev)) out.set(e.row.id, e.day);
  }
  return out;
}

/** 首页那条：这三个平台里最近发出的那一行（数据还没回来也算，页面写「数据还没回来」） */
export function latestRow(rows: DataRow[], own: Map<string, string> = ownDays(rows)): DataRow | null {
  return [...rows.filter((r) => own.has(r.id))].sort((a, b) => own.get(b.id)!.localeCompare(own.get(a.id)!) || a.id.localeCompare(b.id))[0] ?? null;
}

function lineOf(rows: DataRow[], row: DataRow, platform: string, today: string, stale: boolean): PerfLine | null {
  const entry = platformEntries(rows, platform).find((e) => e.row.id === row.id);
  if (!entry) return null;
  const w = entry.work, day = entry.day;
  if (!w || !day) return { platform, kind: "pending" };
  const n = Math.max(0, Math.min(MAX_AGE, days(today, day)));
  const lastAge = Math.max(0, days(lastSnap(w).metricDate, day));
  // 回流停了：最后一个数据日还没走到 D+N
  if (stale && lastAge < n) return { platform, kind: "stopped", age: lastAge, views: viewsAt(w, lastAge) };
  // 今天的数还没抓（每天定时回流）：取最近一天的读数，平时也取同一天
  const age = viewsAt(w, n) !== null ? n : lastAge >= n - 1 ? n - 1 : -1;
  const views = age >= 1 ? viewsAt(w, age) : null;
  if (views === null) return { platform, kind: "pending" };
  const baseline = sameDayBaseline(rows, row, platform, day, age);
  const ratio = baseline ? views / baseline : null;
  return { platform, kind: "data", age, views, baseline, ratio, ...barOf(views, baseline), verdict: verdictOf(ratio) };
}

export function latestOf(data: DataPageData | null, now: number, pull: PullPlatformStatus[] | null = null): Latest | null {
  if (!data) return null;
  const own = ownDays(data.rows);
  const row = latestRow(data.rows, own);
  if (!row) return null;
  const day = own.get(row.id)!;
  const today = shanghaiDate(now);
  const stale = new Set(stalePlatforms(data.rows, pull, now).map((s) => s.platform));
  const lines = LATEST_PLATFORMS.flatMap((p) => { const l = lineOf(data.rows, row, p, today, stale.has(p)); return l ? [l] : []; });
  return { rowId: row.id, contentId: row.contentId, title: row.contentTitle ?? row.title, day, age: Math.max(0, days(today, day)), lines };
}
