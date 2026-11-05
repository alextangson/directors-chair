/**
 * 抖音作品观众年龄（31 岁+ 占比）—— 列表抓完后逐条进作品详情页「观众分析」，旁听页面自己请求的画像。
 *
 * 字段来源（2026-11-06 创始人后台真实抓包，fixture `__fixtures__/douyin/fans-item-portrait.json`）：
 * 详情页 `creator-micro/work-management/work-detail/<作品 id>` 点「观众分析」标签后，页面请求
 * `/janus/douyin/creator/data/fans/item/portrait?item_id=<作品 id>`，`age.ratio_list[]` = `{key: "31-40", value: 0.454}`，
 * 六档比例之和为 1，与页面年龄分布柱状图一致。31 岁+ = 31-40 + 41-50 + 50- 三档之和 ×100。
 *
 * 红线同列表：只开官方页面、像人一样点标签、旁听响应，不向后台发任何请求。只看最近 14 天发布的作品
 * （年龄分布几天就稳定，D+3/D+7 都在窗口里），一次最多 12 条，从新到旧；条与条之间随机停 2–6 秒。
 * 没抓到的条目不猜：不落 age31Plus，并在 audienceError 里写明几条没抓到、为什么（回流状态与工作日志可见）。
 */
import { EgoSession, type CapturedResponse, type CapturedVisit, type EgoRunner, type VisitOutcome } from "./ego-session.js";
import type { VisitParams } from "./ego-scripts.js";
import type { PullResult, TypedRow } from "./pull-types.js";
import { classifyThrown, envelopeOf, failure, isRecord, sanitizeErrorCode, schemaChanged } from "./pull-shared.js";
import { LOGIN_TEXT_COMMON, RISK_TEXT_COMMON, RISK_URL_COMMON } from "./gates.js";
import { PAUSE_RANGE_MS } from "./passive-pull.js";

export const PORTRAIT_URL_PATTERN = "/janus/douyin/creator/data/fans/item/portrait";
export const AUDIENCE_TAB = { css: "[role=tab]", texts: ["观众分析"] };
export const AUDIENCE_LOOKBACK_DAYS = 14;
export const AUDIENCE_MAX_WORKS = 12;
/** 12 条 × 约 15 秒，留余量；超时被杀时已拿到的条目照样用 */
export const AUDIENCE_TIMEOUT_MS = 360_000;
const ENVELOPE_NOT_LOGGED_IN = 8;

const AGE_31_PLUS = ["31-40", "41-50", "50-"];
const AGE_BUCKETS = new Set(["-18", "18-23", "24-30", ...AGE_31_PLUS]);

/**
 * 在 ego 子进程里跑（自包含）：一条画像响应本身是不是终止态——HTTP 401/403 或信封 status_code 8 = 没登录，
 * 461/471 = 风控（与 pull-shared.httpFailure 同口径）。是就当场停手，不再开下一条作品；细判仍交给 parseDouyinPortrait。
 */
export const DOUYIN_PORTRAIT_TERMINAL_SRC = `(responses) => {
  for (const r of responses) {
    if (r.status === 461 || r.status === 471) return "risk";
    if (r.status === 401 || r.status === 403) return "login";
    let j; try { j = JSON.parse(r.body); } catch { continue; }
    if (j && j.status_code === 8) return "login";
  }
  return null;
}`;

/** 作品详情页（从内容管理点作品打开的就是这个地址） */
export function douyinDetailUrl(itemId: string): string {
  return `https://creator.douyin.com/creator-micro/work-management/work-detail/${itemId}?enter_from=content`;
}

export type PortraitParse = { kind: "ok"; age31Plus: number } | { kind: "empty" } | { kind: "stop"; result: PullResult };

/** 档位认不得 / 比例不是 0–1 小数 = 接口变了，不猜 */
function age31PlusOf(list: unknown[]): PortraitParse {
  let total = 0;
  let older = 0;
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry.key !== "string" || typeof entry.value !== "number" || !Number.isFinite(entry.value)) {
      return { kind: "stop", result: schemaChanged("age.ratio_list.entry") };
    }
    if (!AGE_BUCKETS.has(entry.key)) return { kind: "stop", result: schemaChanged("age.ratio_list.key") };
    if (entry.value < 0 || entry.value > 1) return { kind: "stop", result: schemaChanged("age.ratio_list.value") };
    total += entry.value;
    if (AGE_31_PLUS.includes(entry.key)) older += entry.value;
  }
  if (total === 0) return { kind: "empty" };
  if (total > 1.02) return { kind: "stop", result: schemaChanged("age.ratio_list.sum") };
  return { kind: "ok", age31Plus: Math.min(100, Math.round(older * 10_000) / 100) };
}

/**
 * 一条画像响应 → 31 岁+ 占比（纯函数，fixture 锚定）。响应必须属于这条作品（地址里的 item_id 对得上）。
 * 年龄档列表为空 = 平台还没出画像（刚发 / 播放太少），不算失败。
 */
export function parseDouyinPortrait(resp: CapturedResponse, itemId: string): PortraitParse {
  let urlItem: string | null = null;
  try {
    urlItem = new URL(resp.url).searchParams.get("item_id");
  } catch {
    // 地址都解析不了：当不是这一条
  }
  if (urlItem !== itemId) return { kind: "stop", result: failure("error", "portrait_item_mismatch") };
  const env = envelopeOf(resp, "portrait");
  if (!env.ok) return { kind: "stop", result: env.result };
  const code = typeof env.json.status_code === "number" ? env.json.status_code : 0;
  if (code === ENVELOPE_NOT_LOGGED_IN) return { kind: "stop", result: failure("needs_login", `envelope:${code}`) };
  if (code !== 0) return { kind: "stop", result: failure("error", `envelope:${code}`) };
  const age = env.json.age;
  if (!isRecord(age) || !Array.isArray(age.ratio_list)) return { kind: "stop", result: schemaChanged("age.ratio_list") };
  return age.ratio_list.length === 0 ? { kind: "empty" } : age31PlusOf(age.ratio_list);
}

/** 要进详情页的作品：有作品 id、已发布、最近 14 天内，从新到旧最多 12 条 */
export function audienceTargets(rows: TypedRow[], nowMs: number): TypedRow[] {
  const cutoff = nowMs - AUDIENCE_LOOKBACK_DAYS * 86_400_000;
  return rows
    .filter((r) => {
      const t = r.publishedAt ? Date.parse(r.publishedAt) : NaN;
      return !!r.platformItemId && t >= cutoff && t <= nowMs;
    })
    .sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!))
    .slice(0, AUDIENCE_MAX_WORKS);
}

type VisitVerdict = { age: number } | { empty: true } | { miss: string; terminal?: PullResult };

function judgeVisit(visit: CapturedVisit, itemId: string): VisitVerdict {
  if (visit.miss) return { miss: visit.miss };
  let firstMiss: VisitVerdict | null = null;
  for (const resp of visit.responses) {
    const parsed = parseDouyinPortrait(resp, itemId);
    if (parsed.kind === "ok") return { age: parsed.age31Plus };
    if (parsed.kind === "empty") return { empty: true };
    const status = parsed.result.status;
    const terminal = status === "needs_login" || status === "risk_control" ? parsed.result : undefined;
    firstMiss ??= { miss: parsed.result.errorCode ?? status, ...(terminal ? { terminal } : {}) };
  }
  return firstMiss ?? { miss: "no_response" };
}

/** 这次访问为什么没走完：给没访问到的条目当原因 */
function stopReason(o: VisitOutcome): { code: string; terminal?: PullResult } {
  if (o.end === "gate" && o.gate === "risk") return { code: "risk_page", terminal: failure("risk_control", "age:risk_page") };
  if (o.end === "gate" && o.gate === "login") return { code: "login_page", terminal: failure("needs_login", "age:login_page") };
  if (o.end === "error") return { code: classifyThrown(o.error).errorCode ?? "error" };
  return { code: "not_visited" };
}

/**
 * 访问结果 → 带年龄的行 + 状态（纯函数）。列表行永远原样交回；只有详情页碰到登录/风控才把状态升级
 * （调度当天不再碰、待办提示登录），其余没抓到的写进 audienceError，状态仍是 ok。
 */
export function judgeAudience(list: PullResult, targets: TypedRow[], o: VisitOutcome): PullResult {
  const byKey = new Map(o.visits.map((v) => [v.key, v]));
  const stop = stopReason(o);
  const ages = new Map<string, number>();
  let missed = 0;
  let firstMiss = "";
  let terminal: PullResult | undefined;
  for (const row of targets) {
    const id = row.platformItemId!;
    const visit = byKey.get(id);
    const verdict: VisitVerdict = visit ? judgeVisit(visit, id) : { miss: stop.code, terminal: stop.terminal };
    if ("age" in verdict) ages.set(id, verdict.age);
    if (!("miss" in verdict)) continue;
    missed += 1;
    firstMiss ||= verdict.miss;
    terminal ??= verdict.terminal;
  }
  terminal ??= stop.terminal;
  const rows = list.rows.map((r) => {
    const age = r.platformItemId ? ages.get(r.platformItemId) : undefined;
    return age === undefined ? r : { ...r, metrics: { ...r.metrics, age31Plus: age } };
  });
  const audienceError = missed > 0 ? sanitizeErrorCode(`age_missing:${missed}:${targets.length}:${firstMiss}`) : undefined;
  const base: PullResult = { ...list, rows, ...(audienceError ? { audienceError } : {}) };
  if (!terminal) return base;
  return { ...base, status: terminal.status, errorCode: terminal.errorCode };
}

export interface AudienceOptions {
  now?: () => Date;
  /** 测试注入点：默认真 ego lite 会话 */
  session?: { visit(p: Omit<VisitParams, "space">): Promise<VisitOutcome> };
  runner?: EgoRunner;
  totalTimeoutMs?: number;
  pauseMs?: [number, number];
  waitMs?: number;
}

/** 列表抓成功后补年龄；列表没成功（登录/风控/失败）就不再多开任何页面 */
export async function attachDouyinAudience(list: PullResult, opts: AudienceOptions = {}): Promise<PullResult> {
  if (list.status !== "ok") return list;
  const targets = audienceTargets(list.rows, (opts.now ?? (() => new Date()))().getTime());
  if (targets.length === 0) return list;
  const [pauseMinMs, pauseMaxMs] = opts.pauseMs ?? PAUSE_RANGE_MS;
  let outcome: VisitOutcome;
  try {
    const session = opts.session ?? new EgoSession({ label: "douyin-audience", runner: opts.runner, totalTimeoutMs: opts.totalTimeoutMs ?? AUDIENCE_TIMEOUT_MS });
    outcome = await session.visit({
      visits: targets.map((r) => ({ key: r.platformItemId!, url: douyinDetailUrl(r.platformItemId!), match: `item_id=${r.platformItemId}` })),
      tab: AUDIENCE_TAB,
      patterns: [PORTRAIT_URL_PATTERN],
      gates: { riskUrl: RISK_URL_COMMON, loginText: LOGIN_TEXT_COMMON, riskText: RISK_TEXT_COMMON },
      terminalSrc: DOUYIN_PORTRAIT_TERMINAL_SRC,
      waitMs: opts.waitMs ?? 20_000,
      settleMs: 800,
      navTimeoutMs: 30_000,
      pauseMinMs,
      pauseMaxMs,
    });
  } catch (err) {
    outcome = { visits: [], end: "error", gate: null, error: err };
  }
  return judgeAudience(list, targets, outcome);
}
