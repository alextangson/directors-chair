/**
 * 数据页 v2 的同龄口径（数据页规格 §J.59–64、§K.66）：全部纯函数，结论句由数字按模板生成，不调模型。
 * - 龄期 = 数据日 − 发布日（北京时间）的整天数；D+N 取龄期正好 N 的快照，没有取 N−1、再取 N+1 并标 ≈。
 * - 档位：抖音按 D+7 播放的绝对档；其他平台和「近 30 天发布」的平时比相对档。
 * - 平时 = 该平台近 30 天发布作品同一读数的中位数（锚点 = 该平台最后一个数据日），<3 条不给。
 */
import { pullBadge, pullHint, type PullPlatformStatus } from "../pull-lib";
import { platformLabel } from "../lib";
import { MIN_SAMPLES, latest, median, type DataRow, type Snapshot, type Work } from "./data-lib";
import { shortTitle, type Part } from "./data-answers";

const DAY_MS = 86_400_000;
export const dayDiff = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);
export const shanghaiDate = (t: number): string => new Date(t + 8 * 3600_000).toISOString().slice(0, 10);

/** 发布日（北京时间）：有发布时间按北京时间取日，否则用作品的日期 */
export function pubDay(w: Work): string | null {
  const t = w.publishedAt ? Date.parse(w.publishedAt) : NaN;
  if (w.publishedAt && /^\d{4}-\d{2}-\d{2}$/.test(w.publishedAt)) return w.publishedAt;
  return Number.isFinite(t) ? shanghaiDate(t) : w.day;
}

const ageOf = (w: Work, s: Snapshot): number | null => { const d = pubDay(w); return d ? dayDiff(s.metricDate, d) : null; };
/** 最后一个数据日的龄期 */
export const lastAge = (w: Work): number | null => { const a = ageOf(w, latest(w)); return a === null ? null : Math.max(0, a); };

/** 有效读数：发布当天抓到的 0 播放是占位（还没统计），不算读数 */
const usable = (w: Work, s: Snapshot): boolean => !(s.metrics.views === 0 && ageOf(w, s) === 0);

export interface Reading { n: number; age: number; approx: boolean; metrics: Snapshot["metrics"] }

/** §J.59：D+N 读数。N−1 只在数据已经走过第 N 天时才拿来顶（不然「还没到」会被当成 ≈） */
export function readAt(w: Work, n: number): Reading | null {
  const la = lastAge(w);
  if (la === null || la < n) return null;
  for (const age of [n, n - 1, n + 1]) {
    // 同一天可能抓了几次：取那天最后一次
    const s = [...w.snapshots].reverse().find((x) => ageOf(w, x) === age && usable(w, x));
    if (s) return { n, age, approx: age !== n, metrics: s.metrics };
  }
  return null;
}

const viewsAt = (w: Work, n: number): { value: number; reading: Reading } | null => {
  const r = readAt(w, n);
  return r && typeof r.metrics.views === "number" ? { value: r.metrics.views, reading: r } : null;
};

const norm = (t: string): string => t.toLowerCase().replace(/[^\p{Script=Han}\p{L}\p{N}]/gu, "");
/** 同一条视频：同一发布日，归一后的标题互相包含（≥6 字，同 data-rows 的 titlesSimilar 包含规则） */
function sameVideo(a: Work, b: Work): boolean {
  if (pubDay(a) === null || pubDay(a) !== pubDay(b)) return false;
  const x = norm(a.title), y = norm(b.title);
  return Math.min(x.length, y.length) >= 6 && (x.includes(y) || y.includes(x));
}
const autoCount = (w: Work) => w.snapshots.filter((s) => s.source !== "csv").length;
/** a 比 b 更该当主作品：快照多；一样多时自动回流的多；再一样 = 不分高下（-0） */
const rank = (a: Work, b: Work): number => (a.snapshots.length - b.snapshots.length) || (autoCount(a) - autoCount(b));

export interface Entry { row: DataRow; work: Work | null; day: string | null }

/**
 * §J.60（跨行）：该平台的每条视频一条——行内取主作品；不同行里同一天、标题互相包含的两条作品
 * （CSV 标题后面拼了视频描述，自动关联又没并进同一行）算同一条，留快照多的。全部作品表不受影响。
 * 发布日：作品自己的 → 该平台的发布记录 → 行的日期。
 */
export function platformEntries(rows: DataRow[], platform: string): Entry[] {
  const all = rows.flatMap((row): Entry[] => {
    const found = mainWork(row, platform);
    if (!found && !row.publishedOn.includes(platform)) return [];
    const day = (found && pubDay(found)) ?? row.platformDays?.[platform] ?? row.day;
    // 作品自己没有发布日、只能靠发布记录兜底时，把兜底日带进作品，龄期 / 平时 / 分组才算得到它
    const work = found && !pubDay(found) && day ? { ...found, day } : found;
    return [{ row, work, day }];
  });
  return all.filter((e, i) => !e.work || !all.some((o, j) => {
    if (j === i || !o.work || !sameVideo(e.work!, o.work)) return false;
    const r = rank(o.work, e.work!);
    return r > 0 || (r === 0 && j < i);
  }));
}

/** §J.60：一行在某平台有多条作品时，取快照最多的那条；一样多时自动回流的优先 */
export function mainWork(row: DataRow, platform: string): Work | null {
  const autos = (w: Work) => w.snapshots.filter((s) => s.source !== "csv").length;
  const ws = row.works.filter((w) => w.platform === platform);
  return [...ws].sort((a, b) => b.snapshots.length - a.snapshots.length || autos(b) - autos(a))[0] ?? null;
}

// ── 比率信号（§J.63）────────────────────────────────────────────────────────

export type SignalId = "bounce2s" | "completion5s" | "favPerK" | "sharePerK";
export interface Signal { id: SignalId; label: string; short: string; lowerBetter: boolean; pct: boolean }
export const SIGNALS: Signal[] = [
  { id: "bounce2s", label: "2 秒跳出", short: "2 秒跳出", lowerBetter: true, pct: true },
  { id: "completion5s", label: "5 秒完播", short: "5 秒完播", lowerBetter: false, pct: true },
  { id: "favPerK", label: "每千播收藏", short: "每千播收藏", lowerBetter: false, pct: false },
  { id: "sharePerK", label: "每千播转发", short: "每千播转发", lowerBetter: false, pct: false },
];

export function signalValue(m: Snapshot["metrics"], id: SignalId): number | null {
  const num = (k: string) => (typeof m[k] === "number" ? (m[k] as number) : null);
  if (id === "bounce2s" || id === "completion5s") return num(id);
  const v = num("views"), x = num(id === "favPerK" ? "favorites" : "shares");
  return v && x !== null ? (x / v) * 1000 : null;
}

/** 信号在 D+3 读；还不满 D+3 的用最新读数 */
export function signalReading(w: Work): Snapshot["metrics"] | null {
  const r = readAt(w, 3);
  if (r) return r.metrics;
  const la = lastAge(w);
  return la !== null && la < 3 && usable(w, latest(w)) ? latest(w).metrics : null;
}

/** 该平台数据里实际有的信号（看数据，不写死） */
export function availableSignals(rows: DataRow[], platform: string): Signal[] {
  const has = (id: SignalId) => rows.some((r) => r.works.some((w) => w.platform === platform && w.snapshots.some((s) => signalValue(s.metrics, id) !== null)));
  return SIGNALS.filter((s) => has(s.id));
}

export type Judge = "good" | "bad" | null;
/** 相对平时好 / 差 5% 以上 */
export function judge(sig: Signal, value: number, base: number | null): Judge {
  if (base === null || base === 0) return null;
  const rel = ((value - base) / base) * (sig.lowerBetter ? -1 : 1);
  return rel > 0.05 ? "good" : rel < -0.05 ? "bad" : null;
}

// ── 平时（§J.62）──────────────────────────────────────────────────────────

export interface Stat { value: number | null; count: number }
export interface Baseline { anchor: string | null; views: Stat; signals: Record<SignalId, Stat> }

const stat = (vs: number[]): Stat => ({ value: vs.length >= MIN_SAMPLES ? median(vs) : null, count: vs.length });

/** 该平台近 30 天发布的主作品（锚点 = 该平台最后一个数据日） */
export function recentWorks(rows: DataRow[], platform: string): { anchor: string | null; works: Work[] } {
  const works = platformEntries(rows, platform).flatMap((e) => (e.work ? [e.work] : []));
  const anchor = works.map((w) => latest(w).metricDate).sort().pop() ?? null;
  if (!anchor) return { anchor, works: [] };
  return { anchor, works: works.filter((w) => { const d = pubDay(w); return d !== null && dayDiff(anchor, d) <= 30 && dayDiff(anchor, d) >= 0; }) };
}

export function baseline(rows: DataRow[], platform: string): Baseline {
  const { anchor, works } = recentWorks(rows, platform);
  const views = works.flatMap((w) => { const v = viewsAt(w, 7); return v ? [v.value] : []; });
  const signals = {} as Record<SignalId, Stat>;
  for (const s of SIGNALS) {
    signals[s.id] = stat(works.flatMap((w) => { const r = readAt(w, 3); const v = r ? signalValue(r.metrics, s.id) : null; return v === null ? [] : [v]; }));
  }
  return { anchor, views: stat(views), signals };
}

// ── 档位（§J.61）──────────────────────────────────────────────────────────

export type TierKind = "boom" | "push" | "pool" | "better" | "same" | "worse" | "testing" | "stopped" | "noread" | "nodata" | "thin";
export const TIER_LABEL: Record<TierKind, string> = {
  boom: "多轮放量", push: "加推一档", pool: "卡在测试池", better: "明显好于平时", same: "和平时差不多", worse: "明显低于平时",
  testing: "还在测", stopped: "数据停了", noread: "没有同龄读数", nodata: "数据还没回来", thin: "平时样本太少",
};
/** 定了档的（能进分组比较的），从高到低 */
export const DECIDED: TierKind[] = ["boom", "push", "better", "same", "pool", "worse"];
export const ABS_ORDER: TierKind[] = ["boom", "push", "pool"];
export const REL_ORDER: TierKind[] = ["better", "same", "worse"];
export interface Tier { kind: TierKind; provisional: boolean }

export const POOL_MAX = 2500, PUSH_MAX = 30_000;

/** staleToday：该平台回流停了时传今天（北京时间）——按今天算已满 3 天却没有 D+3 = 「数据停了」，不是「还在测」 */
export function tierOf(w: Work | null, platform: string, base: Baseline, staleToday: string | null = null): Tier {
  if (!w) return { kind: "nodata", provisional: false };
  const d7 = viewsAt(w, 7), d3 = d7 ? null : viewsAt(w, 3);
  const pick = d7 ?? d3;
  if (!pick) {
    const la = lastAge(w);
    if (la === null || la >= 3) return { kind: "noread", provisional: false };
    const d = pubDay(w);
    return { kind: staleToday && d && dayDiff(staleToday, d) >= 3 ? "stopped" : "testing", provisional: false };
  }
  const provisional = !d7;
  if (platform === "douyin") {
    const kind = pick.value < POOL_MAX ? "pool" : pick.value <= PUSH_MAX ? "push" : "boom";
    return { kind, provisional };
  }
  const b = base.views.value;
  if (!b) return { kind: "thin", provisional };
  const x = pick.value / b;
  return { kind: x >= 1.5 ? "better" : x < 0.67 ? "worse" : "same", provisional };
}

// ── 同龄播放一行（§K.66 + §J.64）──────────────────────────────────────────

export type CurvePart =
  | { kind: "value"; label: string; value: number; approx: string | null }
  | { kind: "gap" } // 那天过了，但没有读数：「—」
  | { kind: "stopped"; age: number } // 回流停了：「停在 D+N」
  | { kind: "pending" }; // 还没到：「没到」

export function curveOf(w: Work, stale: boolean): CurvePart[] {
  const la = lastAge(w) ?? 0;
  const parts: CurvePart[] = [];
  for (const n of [1, 3, 7]) {
    const v = viewsAt(w, n);
    if (v) { parts.push({ kind: "value", label: `D+${n}`, value: v.value, approx: v.reading.approx ? `D+${n} 实为 D+${v.reading.age}` : null }); continue; }
    if (la >= n) { parts.push({ kind: "gap" }); continue; }
    const now = latest(w).metrics.views;
    if (!parts.some((p) => p.kind === "value") && typeof now === "number" && usable(w, latest(w))) parts.push({ kind: "value", label: `D+${la}`, value: now, approx: null });
    parts.push(stale ? { kind: "stopped", age: la } : { kind: "pending" });
    break;
  }
  return parts;
}

// ── 回流停了（§J.64）──────────────────────────────────────────────────────

export interface Stale { platform: string; lastDay: string; days: number; reason: string | null }

export const STALE_PLATFORMS = ["douyin", "wechat_video", "xiaohongshu"];

/** §J.64：最后一个数据日早于今天（北京时间）超过 1 天就算停了，不看回流状态；原因：回流毛病 > 回流没开 > 不写 */
export function stalePlatforms(rows: DataRow[], pull: PullPlatformStatus[] | null, now: number): Stale[] {
  const today = shanghaiDate(now);
  return STALE_PLATFORMS.flatMap((platform) => {
    const lastDay = rows.flatMap((r) => r.works.filter((w) => w.platform === platform).map((w) => latest(w).metricDate)).sort().pop();
    if (!lastDay || dayDiff(today, lastDay) <= 1) return [];
    const p = pull?.find((x) => x.platform === platform);
    const tone = p ? pullBadge(p).tone : null;
    const reason = p && (tone === "bad" || tone === "warn") ? pullHint(p) ?? pullBadge(p).text : p && !p.enabled ? "自动回流没开" : null;
    return [{ platform, lastDay, days: dayDiff(today, lastDay), reason }];
  });
}

export function staleText(list: Stale[]): string {
  // 回流状态的原因自带句末标点（「…自己回来。」），先去掉再接「；」「。」，免得出现「。；」「。。」
  const reason = (r: string | null | undefined) => (r ? `：${r.replace(/[。；;.!！\s]+$/u, "")}` : "");
  return list.map((s) => `${platformLabel(s.platform)}数据停在 ${s.lastDay.slice(5)}，已经 ${s.days} 天没更新${reason(s.reason)}`).join("；") + "。下面的数字都截至停的那天。";
}

// ── 最近 10 条（§K.66）────────────────────────────────────────────────────

export interface RecentItem {
  row: DataRow;
  work: Work | null;
  day: string | null;
  tier: Tier;
  curve: CurvePart[];
  signals: Partial<Record<SignalId, { value: number; judge: Judge }>>;
}

/** staleToday：该平台回流停了时传今天（北京时间），否则 null */
export function recentItems(rows: DataRow[], platform: string, base: Baseline, staleToday: string | null, limit = 10): RecentItem[] {
  const cands = platformEntries(rows, platform);
  cands.sort((a, b) => (b.day ?? "").localeCompare(a.day ?? "") || a.row.id.localeCompare(b.row.id));
  return cands.slice(0, limit).map(({ row, work, day }) => {
    const signals: RecentItem["signals"] = {};
    const m = work ? signalReading(work) : null;
    for (const s of SIGNALS) {
      const v = m ? signalValue(m, s.id) : null;
      if (v !== null) signals[s.id] = { value: v, judge: judge(s, v, base.signals[s.id].value) };
    }
    return { row, work, day, tier: tierOf(work, platform, base, staleToday), curve: work ? curveOf(work, staleToday !== null) : [], signals };
  });
}

const SUMMARY_ORDER: TierKind[] = ["boom", "push", "better", "same", "pool", "worse", "testing", "stopped", "noread", "thin", "nodata"];
const NAMED: TierKind[] = ["boom", "pool", "better", "worse"];
const HOT: TierKind[] = ["pool", "worse"];

/** 「最近 10 条：2 条多轮放量（标题、标题），5 条加推一档，1 条卡在测试池（标题），2 条还在测」 */
export function recentAnswer(items: RecentItem[]): Part[] {
  if (!items.length) return [{ text: "还没有作品" }];
  const parts: Part[] = [{ text: `最近 ${items.length} 条：` }];
  SUMMARY_ORDER.forEach((k) => {
    const hit = items.filter((i) => i.tier.kind === k);
    if (!hit.length) return;
    const names = NAMED.includes(k) ? `（${hit.map((i) => shortTitle(i.row.title, 12)).join("、")}）` : "";
    if (parts.length > 1) parts.push({ text: "，" });
    parts.push({ text: `${hit.length} 条${TIER_LABEL[k]}${names}`, hot: HOT.includes(k) });
  });
  return parts;
}

// ── 第四批：档位小标签、回流停了的小标签（§O.85–86）────────────────────────────

/** 档位短名（小标签、横条图例用） */
export const TIER_SHORT: Record<TierKind, string> = {
  boom: "放量", push: "加推", pool: "卡池", better: "好于平时", same: "差不多", worse: "低于平时",
  testing: "还在测", stopped: "数据停了", noread: "没同龄读数", nodata: "没回来", thin: "平时样本少",
};

/** §O.86：出现的档位和条数，按从高到低 */
export function tierCounts(items: RecentItem[]): Array<{ kind: TierKind; count: number }> {
  return SUMMARY_ORDER.flatMap((kind) => {
    const count = items.filter((i) => i.tier.kind === kind).length;
    return count ? [{ kind, count }] : [];
  });
}

/** §O.85：「抖音停在 11-02 · 视频号停在 10-29」（原因和几天没更新放悬停，用 staleText） */
export function stalePill(list: Stale[]): string {
  return list.map((s) => `${platformLabel(s.platform)}停在 ${s.lastDay.slice(5)}`).join(" · ");
}
