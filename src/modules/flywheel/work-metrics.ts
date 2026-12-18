/**
 * 作品读数的唯一口径（Harness v2 §2 资产 ③ + Codex #10）：数据页（desktop/data-page.ts）与《账号成绩单》
 * （modules/draft/account-dossier.ts）共用这一份，零漂移。纯函数，读盘在调用方。
 *
 * - 回流流水 → 作品：buildWorks（同一作品的多次快照收在一起）；
 * - 稿件 → 关联用的 ContentRef（发布记录里各平台的标题 / 作品 id / 发布日）；
 * - 每万播涨粉：最近一条「同时有涨粉和播放」的快照（同一时刻的两个数），没有才用手填；
 * - 31 岁+：最近一条带 age31Plus 的快照，没有才用手填。
 */
import { firstPublishTime, type PublishRecord } from "../../storage/publish-record.js";
import type { Content } from "../../storage/local-store.js";
import type { PerformanceOutcome } from "./outcome-schema.js";
import type { ManualData } from "./data-manual.js";
import { buildWorks, latest, shanghaiDay, type ContentRef, type Snapshot, type Work } from "./data-rows.js";

const LIVE_STATES = new Set(["public", "manual", "overdue"]);

/** 回流流水（已按调用方口径过滤）→ 作品 */
export function worksFromOutcomes(outcomes: PerformanceOutcome[]): Work[] {
  return buildWorks(outcomes.map((o) => ({ ...o, metrics: o.metrics as unknown as Record<string, number | null> })));
}

/** 稿件 + 发布记录 → 关联用的引用 */
export function contentRef(c: Content, record: PublishRecord | null): ContentRef {
  const platforms = record && record.kind !== "none" ? record.platforms.map((p) => ({
    platform: p.platform, title: p.title ?? null, postId: p.postId ?? null,
    day: shanghaiDay(p.time), published: LIVE_STATES.has(p.state),
  })) : [];
  const first = record ? firstPublishTime(record) : null;
  return { id: c.id, title: c.title, day: shanghaiDay(c.publishedAt ?? first), platforms };
}

export interface MetricReading { value: number; from: "auto" | "import" | "manual"; at: string | null }

const fromSnap = (s: Snapshot): MetricReading["from"] => (s.source === "auto" ? "auto" : "import");

function lastSnap(w: Work, has: (m: Snapshot["metrics"]) => boolean): Snapshot | undefined {
  for (let i = w.snapshots.length - 1; i >= 0; i -= 1) if (has(w.snapshots[i].metrics)) return w.snapshots[i];
  return undefined;
}

/** 每万播涨粉 = follows / views × 10000，分子分母取同一快照；快照里没有才用手填 */
export function followsPer10k(w: Work, manual: ManualData): MetricReading | null {
  const s = lastSnap(w, (m) => typeof m.follows === "number" && typeof m.views === "number" && m.views > 0);
  if (s) return { value: ((s.metrics.follows as number) / (s.metrics.views as number)) * 10000, from: fromSnap(s), at: s.metricDate };
  const m = manual.works[w.key];
  return m && typeof m.follows === "number" && m.views ? { value: (m.follows / m.views) * 10000, from: "manual", at: m.at ?? null } : null;
}

/** 31 岁+：最近一条带它的快照（回流只抓发布 14 天内的）；没有才用手填 */
export function age31(w: Work, manual: ManualData): MetricReading | null {
  const s = lastSnap(w, (m) => typeof m.age31Plus === "number");
  if (s) return { value: s.metrics.age31Plus as number, from: fromSnap(s), at: s.metricDate };
  const m = manual.works[w.key];
  return m && typeof m.age31 === "number" ? { value: m.age31, from: "manual", at: m.at ?? null } : null;
}

/** 最近一条带这个指标的快照里的值；没有 = null（不当 0） */
export function latestMetric(w: Work, key: string): number | null {
  const s = lastSnap(w, (m) => typeof m[key] === "number");
  return s ? (s.metrics[key] as number) : null;
}

export const latestSnapshot = latest;
