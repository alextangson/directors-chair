/**
 * 「新定位走得对不对」（数据页规格 §K.68、§L.72–73）：只看 11-05 及之后在抖音发布、标了支柱的作品。
 * 涨粉、31 岁+ 优先用回流快照（抖音 2026-11-06 起自动抓），快照里没有才用手填；私信线索只有手填。
 * 没样本就写原因，不显示 0 / NaN。全部纯函数。
 */
import { shortTitle, type Part } from "./data-answers";
import { latest, median, type DataRow, type ManualData, type Pillar, type Snapshot, type Work } from "./data-lib";
import { dayDiff, platformEntries, pubDay, readAt, shanghaiDate, type Entry } from "./data-cohort";

/** 目标和日期出处：11-05 复盘报告 §3.4（新定位验收口径） */
export const POSITIONING = {
  start: "2026-11-05",
  review: "2026-12-03",
  goals: { aD7: 8000, aAge31: 55, bcFollowsPer10k: 20, leadsCompany: 5, leadsCoop: 2 },
} as const;

export const PILLAR_LABEL: Record<Pillar, string> = { A: "A 拆作业", B: "B 真实账", C: "C 验收单", old: "旧定位" };

/** 支柱：手动标的优先；没标的 11-05 之前 = 旧定位，之后 = 未标（null） */
export function pillarOf(w: Work, manual: ManualData): Pillar | null {
  const p = manual.works[w.key]?.pillar;
  if (p) return p;
  const d = pubDay(w);
  return d !== null && d < POSITIONING.start ? "old" : null;
}

/** 一个读数和它从哪来：回流快照（自动 / 导入）优先，手填只在快照里没有时兜底 */
export interface Reading { value: number; from: "auto" | "import" | "manual"; at: string | null }

const FROM_LABEL: Record<Reading["from"], string> = { auto: "自动", import: "导入", manual: "手填" };
const fromSnap = (s: Snapshot): Reading["from"] => (s.source === "auto" ? "auto" : "import");

function lastSnap(w: Work, has: (m: Snapshot["metrics"]) => boolean): Snapshot | undefined {
  for (let i = w.snapshots.length - 1; i >= 0; i -= 1) if (has(w.snapshots[i].metrics)) return w.snapshots[i];
  return undefined;
}

/** 每万播涨粉：最近一条同时有涨粉和播放的快照（同一时刻的两个数）；快照里没有才用 手填涨粉 ÷ 手填当时播放 × 10000 */
export function followsPer10kReading(w: Work, manual: ManualData): Reading | null {
  const s = lastSnap(w, (m) => typeof m.follows === "number" && typeof m.views === "number" && m.views > 0);
  if (s) return { value: ((s.metrics.follows as number) / (s.metrics.views as number)) * 10000, from: fromSnap(s), at: s.metricDate };
  const m = manual.works[w.key];
  return m && typeof m.follows === "number" && m.views ? { value: (m.follows / m.views) * 10000, from: "manual", at: m.at ?? null } : null;
}

/** 31 岁+：最近一条带 age31Plus 的快照（回流只抓发布 14 天内的，之后的快照没有、旧快照里有）；没有才用手填 */
export function age31Reading(w: Work, manual: ManualData): Reading | null {
  const s = lastSnap(w, (m) => typeof m.age31Plus === "number");
  if (s) return { value: s.metrics.age31Plus as number, from: fromSnap(s), at: s.metricDate };
  const m = manual.works[w.key];
  return m && typeof m.age31 === "number" ? { value: m.age31, from: "manual", at: m.at ?? null } : null;
}

/** 来源标签，如「手填 11-06」「自动 10-30」 */
export function readingTag(r: Reading): string {
  return r.at ? `${FROM_LABEL[r.from]} ${r.at.slice(5)}` : FROM_LABEL[r.from];
}

/** 表格里要不要挂来源：手填 / 导入总挂；自动的只在不是这条最新快照时挂（读数旧了要看得出） */
export function showTag(w: Work, r: Reading): boolean {
  return r.from !== "auto" || r.at !== latest(w).metricDate;
}

/** 「（自动 2、手填 1）」 */
function fromSummary(rs: Reading[]): string {
  const parts = (["auto", "import", "manual"] as const).flatMap((f) => { const n = rs.filter((r) => r.from === f).length; return n ? [`${FROM_LABEL[f]} ${n}`] : []; });
  return parts.length ? `（${parts.join("、")}）` : "";
}

/** 北京时间那一周的周一 */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}

export interface Goal { value: number | null; sub: string; met: boolean | null }
export interface PositionStats {
  /** 11-05 起抖音发布的（含数据还没回来的） */
  newWorks: Entry[];
  unlabeled: number;
  aD7: Goal; aAge: Goal; bc: Goal;
  leads: { company: number; coop: number; weeks: number; thisWeek: boolean; met: boolean | null };
  reviewDue: boolean;
}

const goal = (vs: number[], target: number, sub: string): Goal => {
  const value = median(vs);
  return { value, sub, met: value === null ? null : value >= target };
};

export function positionStats(rows: DataRow[], manual: ManualData, now: number): PositionStats {
  const g = POSITIONING.goals;
  const newWorks = platformEntries(rows, "douyin").filter((e) => e.day !== null && e.day >= POSITIONING.start);
  const withWork = newWorks.flatMap((e) => (e.work ? [e.work] : []));
  const of = (ps: Pillar[]) => withWork.filter((w) => ps.includes(pillarOf(w, manual) as Pillar));
  const a = of(["A"]), bc = of(["B", "C"]);
  const d7 = a.flatMap((w) => { const r = readAt(w, 7); return typeof r?.metrics.views === "number" ? [r.metrics.views] : []; });
  const age = a.flatMap((w) => { const r = age31Reading(w, manual); return r ? [r] : []; });
  const fpk = bc.flatMap((w) => { const r = followsPer10kReading(w, manual); return r ? [r] : []; });
  const today = shanghaiDate(now);
  const weeks = Object.entries(manual.leads).filter(([wk]) => wk >= mondayOf(POSITIONING.start));
  const company = weeks.reduce((s, [, l]) => s + l.company, 0), coop = weeks.reduce((s, [, l]) => s + l.coop, 0);
  return {
    newWorks,
    unlabeled: withWork.filter((w) => pillarOf(w, manual) === null).length,
    aD7: goal(d7, g.aD7, a.length ? `A 拆作业 ${a.length} 条，${d7.length} 条到 D+7` : "还没有标 A 拆作业的作品，0 条到 D+7"),
    aAge: goal(age.map((r) => r.value), g.aAge31, age.length ? `A 拆作业 ${a.length} 条，${age.length} 条有 31 岁+${fromSummary(age)}`
      : a.length ? `A 拆作业 ${a.length} 条，都还没有 31 岁+（回流没抓到的可以手填）` : "还没有标 A 拆作业的作品，0 条"),
    bc: goal(fpk.map((r) => r.value), g.bcFollowsPer10k, bc.length ? `B、C ${bc.length} 条，${fpk.length} 条有涨粉${fromSummary(fpk)}` : "还没有标 B、C 的作品，0 条"),
    leads: { company, coop, weeks: weeks.length, thisWeek: Boolean(manual.leads[mondayOf(today)]), met: weeks.length ? company >= g.leadsCompany && coop >= g.leadsCoop : null },
    reviewDue: dayDiff(today, POSITIONING.review) >= 0,
  };
}

const GOAL_NAMES = ["A 拆作业 D+7", "A 拆作业 31 岁+", "B、C 每万播涨粉", "私信线索"];

export function positionAnswer(s: PositionStats): Part[] {
  const mets = [s.aD7.met, s.aAge.met, s.bc.met, s.leads.met];
  if (s.reviewDue) {
    const ok = mets.filter((m) => m === true).length;
    const miss = GOAL_NAMES.filter((_, i) => mets[i] === false), none = GOAL_NAMES.filter((_, i) => mets[i] === null);
    const tail = [miss.length ? `没达标：${miss.join("、")}` : "", none.length ? `没样本：${none.join("、")}` : ""].filter(Boolean).join("；");
    return [{ text: `到验收日了：4 项里达标 ${ok} 项` }, ...(tail ? [{ text: `（${tail}）`, hot: true }] : [])];
  }
  const n = s.newWorks.length;
  const pending = s.newWorks.filter((e) => !e.work).length;
  const titles = `${s.newWorks.slice(0, 3).map((x) => shortTitle(x.row.title, 12)).join("、")}${n > 3 ? "等" : ""}`;
  const names = !n ? "" : pending === n ? `（${titles}，数据还没回来）` : pending ? `（${titles}；${pending} 条数据还没回来）` : `（${titles}）`;
  const parts: Part[] = [{ text: `还早：新定位下发了 ${n} 条${names}` }];
  if (s.unlabeled) parts.push({ text: "，" }, { text: `${s.unlabeled} 条还没标支柱`, hot: true });
  if (!s.leads.weeks) parts.push({ text: "，" }, { text: "线索还没开始记", hot: true });
  return parts;
}

// ── 第四批（§O.90）：状态小标签、进度条、露在外面的提醒 ───────────────────────

/** 标题旁的小标签：「还早 · 发了 N 条」/「到验收日 · 达标 N 项」 */
export function positionBadge(s: PositionStats): string {
  if (!s.reviewDue) return `还早 · 发了 ${s.newWorks.length} 条`;
  return `到验收日 · 达标 ${[s.aD7.met, s.aAge.met, s.bc.met, s.leads.met].filter((m) => m === true).length} 项`;
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** 进度 = 数值 ÷ 目标，上限 100%；没样本 = 0 */
export const goalProgress = (g: Goal, target: number): number => (g.value === null ? 0 : clamp01(g.value / target));

/** 线索格：「讲公司 ÷ 5」和「问合作 ÷ 2」取较小的；还没开始记 = 0 */
export function leadsProgress(l: PositionStats["leads"]): number {
  if (!l.weeks) return 0;
  const g = POSITIONING.goals;
  return clamp01(Math.min(l.company / g.leadsCompany, l.coop / g.leadsCoop));
}

/** 必须你动手的（§N.80）：没标支柱、线索还没开始记；验收日之后不再催 */
export function positionAlerts(s: PositionStats): string[] {
  if (s.reviewDue) return [];
  return [s.unlabeled ? `${s.unlabeled} 条还没标支柱` : "", s.leads.weeks ? "" : "线索还没开始记"].filter(Boolean);
}

// ── 手填弹层的输入（§L.71、§L.73）：留空 = 不改；前端先挡一遍，服务端还会再校验 ─────────────

export type ManualInput = { follows: string; views: string; age31: string };
export type ManualPayload = { follows?: number; views?: number; age31?: number };

const intOf = (s: string): number | null => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

export function manualPayload(i: ManualInput): { ok: true; data: ManualPayload } | { ok: false; error: string } {
  const data: ManualPayload = {};
  if (i.follows.trim()) { const v = intOf(i.follows); if (v === null) return { ok: false, error: "涨粉要填 0 或正整数" }; data.follows = v; }
  if (i.views.trim()) { const v = intOf(i.views); if (!v) return { ok: false, error: "当时播放要填大于 0 的整数" }; data.views = v; }
  if (i.age31.trim()) {
    const t = i.age31.trim().replace(/%$/, "");
    if (!/^\d{1,3}(\.\d)?$/.test(t) || Number(t) > 100) return { ok: false, error: "31 岁+ 要填 0–100，最多一位小数" };
    data.age31 = Number(t);
  }
  if (!Object.keys(data).length) return { ok: false, error: "三个框都空着，没有要存的" };
  return { ok: true, data };
}

export function leadsPayload(company: string, coop: string): { ok: true; data: { company: number; coop: number } } | { ok: false; error: string } {
  const a = intOf(company || "0"), b = intOf(coop || "0");
  if (a === null || a > 999 || b === null || b > 999) return { ok: false, error: "两个框都要填 0–999 的整数" };
  return { ok: true, data: { company: a, coop: b } };
}
