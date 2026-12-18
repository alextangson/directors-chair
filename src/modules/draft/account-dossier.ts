/**
 * 《账号成绩单》（Harness v2 §2 资产 ③；Codex #10）：确定性串账，无模型调用。
 *
 * 数据：outcomes.jsonl（经 reviewedRow 去掉被复核点名的指标）+ outcome-links.json（手动关联 / 合并 / 拆开）
 * + data-manual.json（可选，不在不算错）+ 稿件（定稿正文前 120 字当开头 15 秒快照、立意主线）。
 * 作品与读数口径和数据页共用 flywheel/work-metrics（同快照 follows/views×10000、最近一条有效 31 岁+）。
 * 按实际发布日 >= 2026-10-24（可覆盖）切新旧定位；新定位按「31 岁+ 与每万播涨粉」复合信号排；
 * 缺核心指标的作品绝不进哑火榜；视频号单独汇总；周线索单列，不摊到单条作品。
 */
import { getDataDir, listContents, type Content } from "../../storage/local-store.js";
import { readPublishRecord } from "../../storage/publish-record.js";
import { listOutcomes } from "../flywheel/outcome-store.js";
import { normalizePlatform, type PerformanceOutcome } from "../flywheel/outcome-schema.js";
import { reviewedRow } from "../insights/metric-review.js";
import { readDecisions, type LinkDecision } from "../flywheel/outcome-links.js";
import { readManual, type ManualData } from "../flywheel/data-manual.js";
import { buildRows } from "../flywheel/data-assemble.js";
import type { ContentRef, DataRow, Work } from "../flywheel/data-rows.js";
import { age31, contentRef, followsPer10k, latestMetric, worksFromOutcomes } from "../flywheel/work-metrics.js";

export const NEW_POSITIONING_CUTOFF = "2026-10-24";
export const LEGACY_WARNING = "旧定位偏个人工具/学生，切勿仅凭播放复刻题材";
const PUBLISH_STATUSES = new Set(["publish_ready", "publishing", "published"]);
const OPENING_CHARS = 120;
const RANKED_MAX = 10;
const FLOPS_MAX = 5;
const LEGACY_TOP = 5;
const WECHAT_MAX = 10;

export interface DossierRow {
  title: string;
  content_id: string | null;
  published_day: string | null;
  pillar: string | null;
  opening: string | null;
  main_line: string | null;
  views: number | null;
  follows_per_10k: number | null;
  age31Plus: number | null;
  bounce2s: number | null;
  completion5s: number | null;
  avgWatchSeconds: number | null;
  shares: number | null;
  favorites: number | null;
  score?: number;
  missing?: string[];
}

export interface WechatVideoRow { title: string; content_id: string | null; published_day: string | null; views: number | null; shares: number | null; favorites: number | null; follows: number | null; follows_per_10k: number | null; completionRate: number | null }

export interface AccountDossier {
  generated_at: string;
  cutoff: string;
  snapshot_date: string | null;
  counts: { new_positioning: number; legacy_positioning: number; missing_date: number; new_incomplete: number; wechat_video: number };
  new_positioning_ranked: DossierRow[];
  new_positioning_flops: DossierRow[];
  new_positioning_incomplete: Array<Pick<DossierRow, "title" | "content_id" | "published_day" | "missing">>;
  unclassified_missing_date: Array<Pick<DossierRow, "title" | "content_id" | "views" | "follows_per_10k" | "age31Plus">>;
  wechat_video_summary: { rows: WechatVideoRow[]; note: string };
  legacy_top_reference: { warning: string; items: DossierRow[] };
  weekly_leads: { note: string; weeks: Array<{ week: string; company: number; coop: number; at: string }> };
  warnings: string[];
}

export interface DossierInputs { outcomes: PerformanceOutcome[]; contents: Content[]; refs: ContentRef[]; decisions: LinkDecision[]; manual: ManualData }

const round = (n: number | null, d = 1) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);
const workOn = (r: DataRow, platform: string): Work | undefined => r.works.find((w) => normalizePlatform(w.platform) === platform);
const CORE = ["views", "follows_per_10k", "age31Plus"] as const;

function platformDay(r: DataRow, w: Work, platform: string): string | null {
  return w.day ?? r.platformDays[platform] ?? null;
}

function douyinRow(r: DataRow, w: Work, byId: Map<string, Content>, manual: ManualData): DossierRow {
  const c = r.contentId ? byId.get(r.contentId) : undefined;
  const body = c?.body?.trim() ?? "";
  const row: DossierRow = {
    title: r.title, content_id: r.contentId, published_day: platformDay(r, w, "douyin"), pillar: manual.works[w.key]?.pillar ?? null,
    opening: body ? Array.from(body).slice(0, OPENING_CHARS).join("") : null, main_line: c?.draftPath?.angle?.main_line ?? null,
    views: latestMetric(w, "views"), follows_per_10k: round(followsPer10k(w, manual)?.value ?? null, 2), age31Plus: age31(w, manual)?.value ?? null,
    bounce2s: latestMetric(w, "bounce2s"), completion5s: latestMetric(w, "completion5s"), avgWatchSeconds: latestMetric(w, "avgWatchSeconds"),
    shares: latestMetric(w, "shares"), favorites: latestMetric(w, "favorites"),
  };
  const missing = CORE.filter((k) => row[k] === null);
  return missing.length ? { ...row, missing } : row;
}

/** 名次百分位（0–1，越大越好）；并列取平均 */
function percentile(values: number[], v: number): number {
  if (values.length <= 1) return 1;
  const below = values.filter((x) => x < v).length;
  const equal = values.filter((x) => x === v).length;
  return (below + (equal - 1) / 2) / (values.length - 1);
}

/** 复合信号：31 岁+ 0.4、每万播涨粉 0.4、播放 0.2（都按样本内百分位） */
function scored(rows: DossierRow[]): DossierRow[] {
  const age = rows.map((r) => r.age31Plus!), fpk = rows.map((r) => r.follows_per_10k!), views = rows.map((r) => r.views!);
  return rows.map((r) => ({ ...r, score: round(0.4 * percentile(age, r.age31Plus!) + 0.4 * percentile(fpk, r.follows_per_10k!) + 0.2 * percentile(views, r.views!), 3)! }));
}

function wechatRow(r: DataRow, w: Work, manual: ManualData): WechatVideoRow {
  return {
    title: r.title, content_id: r.contentId, published_day: platformDay(r, w, "wechat_video"), views: latestMetric(w, "views"), shares: latestMetric(w, "shares"),
    favorites: latestMetric(w, "favorites"), follows: latestMetric(w, "follows"), follows_per_10k: round(followsPer10k(w, manual)?.value ?? null, 2), completionRate: latestMetric(w, "completionRate"),
  };
}

/** 纯计算：给定读好的输入算成绩单（测试直接喂） */
export function computeDossier(inp: DossierInputs, opts: { cutoff?: string; now?: number } = {}): Omit<AccountDossier, "warnings"> {
  const cutoff = opts.cutoff ?? NEW_POSITIONING_CUTOFF;
  const outcomes = inp.outcomes.map(reviewedRow).filter((o): o is PerformanceOutcome => o !== null);
  const rows = buildRows(worksFromOutcomes(outcomes), inp.refs, inp.decisions);
  const byId = new Map(inp.contents.map((c) => [c.id, c]));
  const douyin = rows.flatMap((r) => { const w = workOn(r, "douyin"); return w ? [douyinRow(r, w, byId, inp.manual)] : []; });
  const fresh = douyin.filter((r) => r.published_day !== null && r.published_day >= cutoff);
  const legacy = douyin.filter((r) => r.published_day !== null && r.published_day < cutoff);
  const missingDate = douyin.filter((r) => r.published_day === null);
  const complete = scored(fresh.filter((r) => !r.missing));
  const ranked = [...complete].sort((a, b) => b.score! - a.score!);
  // 高表现榜与哑火榜互不重叠：小样本下先保证哑火榜只取倒数一半，高表现榜只取剩余靠前部分
  const flopCount = Math.min(FLOPS_MAX, Math.floor(ranked.length / 2));
  const topCount = Math.min(RANKED_MAX, ranked.length - flopCount);
  const wechat = rows.flatMap((r) => { const w = workOn(r, "wechat_video"); return w ? [wechatRow(r, w, inp.manual)] : []; })
    .sort((a, b) => (b.published_day ?? "").localeCompare(a.published_day ?? ""));
  return {
    generated_at: new Date(opts.now ?? Date.now()).toISOString(), cutoff,
    snapshot_date: outcomes.map((o) => o.metricDate).sort().pop() ?? null,
    counts: { new_positioning: fresh.length, legacy_positioning: legacy.length, missing_date: missingDate.length, new_incomplete: fresh.length - complete.length, wechat_video: wechat.length },
    new_positioning_ranked: ranked.slice(0, topCount),
    new_positioning_flops: [...ranked].reverse().slice(0, flopCount),
    new_positioning_incomplete: fresh.filter((r) => r.missing).map((r) => ({ title: r.title, content_id: r.content_id, published_day: r.published_day, missing: r.missing })),
    unclassified_missing_date: missingDate.map((r) => ({ title: r.title, content_id: r.content_id, views: r.views, follows_per_10k: r.follows_per_10k, age31Plus: r.age31Plus })),
    wechat_video_summary: { rows: wechat.slice(0, WECHAT_MAX), note: "视频号单独看（30 岁+ 浓度高的阵地）：转发、收藏、涨粉比播放更说明问题" },
    legacy_top_reference: { warning: LEGACY_WARNING, items: [...legacy].filter((r) => r.views !== null).sort((a, b) => b.views! - a.views!).slice(0, LEGACY_TOP) },
    weekly_leads: {
      note: "每周私信线索是手填的账号级数字：只能整体看，不能摊到单条作品",
      weeks: Object.entries(inp.manual.leads).sort(([a], [b]) => b.localeCompare(a)).map(([week, l]) => ({ week, company: l.company, coop: l.coop, at: l.at })),
    },
  };
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 读盘 + 计算。回流流水或关联决定读坏是硬错（抛）；手填读坏只记 warnings（不是必需数据源） */
export async function buildAccountDossier(dataDir?: string, opts: { cutoff?: string; now?: number } = {}): Promise<AccountDossier> {
  const warnings: string[] = [];
  const [outcomes, contents, decisions] = await Promise.all([listOutcomes(dataDir), listContents(dataDir), readDecisions(dataDir)]);
  const manual = await readManual(dataDir).catch((e: unknown) => { warnings.push(`data-manual.json 读不了，手填数据没算进来：${errText(e)}`); return { works: {}, leads: {} } as ManualData; });
  const refs: ContentRef[] = [];
  for (const c of contents) {
    const record = PUBLISH_STATUSES.has(c.status) ? await readPublishRecord(c.id, c.manualPublications, getDataDir(dataDir)).catch((e: unknown) => { warnings.push(`「${c.title}」的发布记录读不了：${errText(e)}`); return null; }) : null;
    refs.push(contentRef(c, record));
  }
  const d = computeDossier({ outcomes, contents, refs, decisions, manual }, opts);
  if (!outcomes.length) warnings.push("还没有任何回流数据：成绩单为空");
  return { ...d, warnings };
}

/** 选题雷达用的一句方向信号：新定位里 31 岁+ 与每万播涨粉都高的样本 */
export function dossierHint(d: AccountDossier): Record<string, unknown> {
  return {
    cutoff: d.cutoff,
    note: "新定位里 31 岁+ 占比与每万播涨粉都高的题，是老板受众买账的方向；旧定位的高播放不作参考",
    top: d.new_positioning_ranked.slice(0, 3).map((r) => ({ title: r.title, age31Plus: r.age31Plus, follows_per_10k: r.follows_per_10k, main_line: r.main_line })),
    flops: d.new_positioning_flops.slice(0, 2).map((r) => ({ title: r.title, age31Plus: r.age31Plus, follows_per_10k: r.follows_per_10k })),
    ...(d.warnings.length ? { warnings: d.warnings } : {}),
  };
}
