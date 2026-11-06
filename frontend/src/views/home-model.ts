/**
 * 首页「今天」的纯计算（管线重规划 §1、§5、§8-9，第 3 期）。
 * - 账号格：回流健康 + 第 4 期账号快照（粉丝、较昨天、昨天播放/阅读、7 天小折线）；没有的数不编。
 * - 刚发那条：数据页的同龄口径（home-latest.ts）。
 * - 管线一览：/api/pipeline 的列计数 + 一句短提示。
 */
import { pullHint, type PullPlatformStatus } from "../pull-lib";
import { fmtCompact } from "../num-format";
import { PIPELINE_COLUMNS, needsFounder, type PipelineColumn, type PipelineData } from "./pipeline-model";

/** 账号区的主格（mock 的五格）；YouTube / X 在下面一行小字 */
export const MAIN_PLATFORMS = ["douyin", "wechat_video", "xiaohongshu", "bilibili", "wechat_mp"] as const;
export const LATER_PLATFORMS = ["youtube", "x"] as const;
const ALL: readonly string[] = [...MAIN_PLATFORMS, ...LATER_PLATFORMS];

export type AccountState =
  | { kind: "ok"; at: string | null }
  | { kind: "login"; hint: string; consoleUrl: string; lastSuccessAt: string | null }
  | { kind: "problem"; text: string }
  | { kind: "off" }
  | { kind: "never" }
  | { kind: "running" }
  | { kind: "unsupported" }
  | { kind: "unknown"; error: string };
export interface AccountCell { platform: string; label: string; state: AccountState }

/** 勾了的平台 ∩ 视频 / 图文平台，按 mock 顺序 */
export function enabledPlatforms(profile: string[]): { main: string[]; later: string[] } {
  const on = new Set(profile);
  return { main: MAIN_PLATFORMS.filter((p) => on.has(p)), later: LATER_PLATFORMS.filter((p) => on.has(p)) };
}

/** 一个平台的回流健康：读不了就说读不了；不支持的平台写「还不能自动回流」 */
export function accountState(platform: string, pull: PullPlatformStatus[] | null, pullError: string | null): AccountState {
  if (pullError || !pull) return { kind: "unknown", error: pullError ?? "读取中" };
  const r = pull.find((x) => x.platform === platform);
  if (!r) return { kind: "unsupported" };
  if (r.inFlight) return { kind: "running" };
  if (r.writeRefusal) return { kind: "problem", text: pullHint(r) ?? "自动回流暂停" };
  if (!r.enabled) return { kind: "off" };
  if (r.lastStatus === "never") return { kind: "never" };
  if (r.lastStatus === "ok") return { kind: "ok", at: r.lastSuccessAt };
  if (r.lastStatus === "needs_login") return { kind: "login", hint: pullHint(r) ?? "登录态过期", consoleUrl: r.consoleUrl, lastSuccessAt: r.lastSuccessAt };
  return { kind: "problem", text: pullHint(r) ?? "上次没抓成" };
}

export function accountCells(platforms: string[], pull: PullPlatformStatus[] | null, pullError: string | null, label: (p: string) => string): AccountCell[] {
  return platforms.filter((p) => ALL.includes(p)).map((platform) => ({ platform, label: label(platform), state: accountState(platform, pull, pullError) }));
}

// ── 账号快照的数（后端 flywheel:pull_status 每平台带 account） ────────────────

export interface AccountTileData {
  health: { lastStatus: string; lastSuccessAt: string | null; lastErrorCode?: string } | null;
  latest: { metricDate: string; followers: number | null; newFollowers: number | null; views: number | null; viewsKind: "plays" | "reads"; complete: boolean } | null;
  followersDelta: number | null;
  compare: "ok" | "no_prev" | "no_data";
  series: Array<{ date: string; views: number }>;
}

export type AccountNumbers =
  | { kind: "none"; text: string }
  | { kind: "data"; followers: number | null; deltaText: string; deltaTone: "up" | "down" | "flat" | "none"; viewsText: string; staleText: string | null; failText: string | null; series: number[] };

const fmtN = (n: number): string => n.toLocaleString("zh-CN");
/** 北京时间的昨天 YYYY-MM-DD */
export const beijingYesterday = (now: number): string => new Date(now + 8 * HOUR_MS - 86_400_000).toISOString().slice(0, 10);
const HOUR_MS = 3_600_000;

/** 回流错误码 → 人话（§N.79：不给创始人看原始错误码）；认不出的只说没抓成 */
export function failWords(code: string): string {
  if (code === "same_as_work_pull") return "作品数据也没抓成，账号数跟着停了";
  if (code === "needs_login" || code === "envelope:8") return "登录过期，账号数据没抓成";
  return "账号数据没抓成";
}

/** 一格账号数：没快照就说为什么没有；有就给粉丝、较昨天、那天的播放/阅读；不是昨天的数写明截至哪天 */
export function accountNumbers(acct: AccountTileData | { error: string } | null | undefined, now: number): AccountNumbers {
  if (acct === null || acct === undefined) return { kind: "none", text: "还不能抓账号数据" };
  if ("error" in acct) return { kind: "none", text: acct.error };
  const h = acct.health;
  const failed = h && h.lastStatus !== "ok" && h.lastStatus !== "never" ? failWords(h.lastErrorCode ?? h.lastStatus)
    : h?.lastStatus === "ok" && h.lastErrorCode?.startsWith("partial:") ? "这次只抓到一部分，缺的数先空着" : null;
  const l = acct.latest;
  if (!l) return { kind: "none", text: failed ?? "还没有账号数据，下次回流后出现" };
  const d = acct.followersDelta;
  const deltaText = acct.compare !== "ok" || d === null ? "明天开始有对比" : d === 0 ? "持平" : `${d > 0 ? "+" : "−"}${fmtCompact(Math.abs(d))} 较昨天`;
  const deltaTone = acct.compare !== "ok" || d === null ? "none" : d > 0 ? "up" : d < 0 ? "down" : "flat";
  const yest = beijingYesterday(now);
  const when = l.metricDate === yest ? "昨天" : l.metricDate.slice(5);
  const unit = l.viewsKind === "reads" ? "阅读" : "播放";
  const viewsText = l.views === null ? `${when}${unit}没拿到` : `${when}${unit} ${fmtN(l.views)}`;
  const staleText = l.metricDate < yest ? `数据截至 ${l.metricDate.slice(5)}` : null;
  return { kind: "data", followers: l.followers, deltaText, deltaTone, viewsText, staleText, failText: failed, series: acct.series.length >= 2 ? acct.series.map((x) => x.views) : [] };
}

/** 小折线的点（viewBox 120×32，上下各留 4） */
export function sparkPoints(values: number[]): string {
  if (values.length < 2) return "";
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1;
  return values.map((v, i) => `${((i / (values.length - 1)) * 120).toFixed(1)},${(28 - ((v - min) / span) * 24).toFixed(1)}`).join(" ");
}

// ── 刚发那条：同龄口径在 home-latest.ts（§P.93）

export { barOf, latestOf, verdictOf, type Latest, type PerfLine } from "./home-latest";

// ── 管线一览 ───────────────────────────────────────────────────────────────

export interface Glance { col: PipelineColumn; n: number; hint: string; hot: boolean }

export function glanceOf(data: PipelineData): Glance[] {
  return PIPELINE_COLUMNS.map((col): Glance => {
    if (col === "选题") return { col, n: data.topics.length, hint: "", hot: false };
    const cards = data.themes.filter((t) => t.column === col);
    const n = cards.length;
    if (!n) return { col, n, hint: "", hot: false };
    if (col === "写稿") {
      const ready = cards.filter((t) => t.item.status === "draft_ready").length;
      return ready ? { col, n, hint: `${ready} 篇等你认`, hot: true } : { col, n, hint: "AI 在写", hot: false };
    }
    if (col === "录制" || col === "剪辑") {
      const you = cards.filter(needsFounder).length;
      if (you) return { col, n, hint: col === "剪辑" ? `${you} 条等你看` : `${you} 条要你处理`, hot: true };
      return { col, n, hint: col === "录制" ? "等你录 A-roll" : "在剪", hot: false };
    }
    const dests = cards.flatMap((t) => t.destinations.filter((d) => d.required || d.content_id));
    const ask = dests.filter((d) => d.state === "待你定" || d.state === "没发成").length;
    if (ask) return { col, n, hint: `${ask} 个去向等你${col === "待发布" ? "定" : "核对"}`, hot: true };
    const check = dests.filter((d) => d.state === "待核").length;
    if (check) return { col, n, hint: `${check} 个去向待核`, hot: false };
    return { col, n, hint: col === "全部发完" ? "" : col === "待发布" ? "等定时" : "", hot: false };
  });
}

// ── 让 AI 看看 ─────────────────────────────────────────────────────────────

/** 交出去之后卡上那一句：三种结果分开说（§8-11），打不开 / 剪贴板没写进去也照实说 */
export type AskOutcome = { tone: "ok" | "paste" | "fail"; text: string };
export function askOutcome(d: { host: string; label: string; opened: boolean; paste: boolean; open_error?: string }, copied: boolean): AskOutcome {
  if (d.host === "chief") return { tone: "ok", text: "已交给总编辑：右边对话框填好了，看一眼按发送" };
  if (!d.paste) return { tone: "ok", text: `已打开 ${d.label} 会话，指令已预填，按发送开始` };
  if (!copied) return { tone: "fail", text: `${d.label}${d.opened ? " 已打开，" : ""}但指令没能写进剪贴板` };
  if (d.open_error) return { tone: "paste", text: `${d.label} 没打开（${d.open_error}）。指令已复制，去 ${d.label} 里粘贴发送` };
  return { tone: "paste", text: d.opened ? `要你粘贴：${d.label} 已打开，指令已复制` : `要你粘贴：指令已复制，粘到 ${d.label} 里发出去` };
}

/** 点之前就知道交不出去：没接本机 AI 也没配模型钥匙 */
export function askBlocked(w: { writers: string[]; chief: boolean; error?: string } | null): string | null {
  if (!w) return null;
  if (w.error) return `读不出接了哪些 AI：${w.error}`;
  return w.writers.length || w.chief ? null : "没接本机 AI，也没配模型钥匙：先去设置接一个";
}

// ── 页头 ───────────────────────────────────────────────────────────────────

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
/** 「10 月 25 日 · 周日」（本机时区） */
export function dateEyebrow(now: Date): string {
  return `${now.getMonth() + 1} 月 ${now.getDate()} 日 · 周${WEEK[now.getDay()]}`;
}

/** 回流时间：「10-25 09:02」 */
export function shortTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
