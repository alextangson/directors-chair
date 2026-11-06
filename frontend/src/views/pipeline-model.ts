/**
 * 内容管线页面模型（管线重规划 §2、§8，纯函数）：一个主题一张卡。服务端 /api/pipeline 已把分组、列、去向状态算好，
 * 这里只管：列的进度图、去向条每一格的颜色、卡上只显示例外、空列收成竖条、拖动落到旧看板的哪一列。
 */
import type { BoardColumn, BoardData, BoardItem, BoardTopic } from "./board-columns";
import type { TargetAction } from "./publish-targets";
import { handoffLine } from "./handoff-line";

export const PIPELINE_COLUMNS = ["选题", "写稿", "录制", "剪辑", "待发布", "发布中", "全部发完"] as const;
export type PipelineColumn = (typeof PIPELINE_COLUMNS)[number];
export type ThemeColumn = Exclude<PipelineColumn, "选题">;

/** 待核 = 定时过点、还没核到公开（旧看板「应已公开，等核对」）：琥珀色提示，不是没发成 */
export type DestState = "没开始" | "在做" | "待你定" | "已定时" | "待核" | "已发" | "没发成";
export interface DestRow {
  platform: string;
  state: DestState;
  detail: string;
  at?: string;
  content_id: string | null;
  tag?: string;
  required: boolean;
  skipped?: { by: string; founder_words: string; at: string };
  paused?: boolean;
  history?: boolean;
  actions?: TargetAction[];
  slot_id?: string;
  fact_id?: string;
  url?: string;
  /** 这个去向的派生稿（英文版 / 公众号文章）有一件认稿在「等你拍板」里：行上直接给「认英文稿 →」 */
  review?: DerivedKind;
}
export type DerivedKind = "en_edition" | "wechat_article";
export interface ReshootRecord {
  round_ended: number; round: number; at: string; founder_words: string; via: "board" | "chat"; host?: string;
  published: Array<{ platform: string; content_id: string | null }>;
  to_cancel: Array<{ platform: string; content_id: string | null; at?: string }>;
}
export interface ThemeCard {
  id: string;
  kind: "video" | "text" | "orphan";
  title: string;
  column: ThemeColumn;
  item: BoardItem;
  children: BoardItem[];
  destinations: DestRow[];
  sent: number;
  required: number;
  exceptions: string[];
  plan: { required: string[]; skipped: Array<{ platform: string; by: string; founder_words: string; at: string }>; persisted: boolean };
  reshoot: ReshootRecord | null;
  date: string | null;
}
export interface TopicSupply { today: number; target: number; refills: number; short: boolean; reason: string | null }
export interface PipelineData extends BoardData { themes: ThemeCard[]; planErrors: Array<{ id: string; error: string }>; topicSupply?: TopicSupply }

/** 4–5 星 = 钉住 */
export const isPinned = (t: Pick<BoardTopic, "stars">) => typeof t.stars === "number" && t.stars >= 4;

/** 选题列排序：钉住的（星多的在前）→ 本周片单 → 雷达分 → 最近动过的 */
export function sortPipelineTopics(topics: BoardTopic[]): BoardTopic[] {
  const time = (s: string | null | undefined) => (s ? new Date(s).getTime() || 0 : 0);
  return [...topics].sort((a, b) =>
    Number(isPinned(b)) - Number(isPinned(a)) || (isPinned(a) && isPinned(b) ? (b.stars ?? 0) - (a.stars ?? 0) : 0)
    || Number(!!b.inSlate) - Number(!!a.inSlate) || (b.score ?? -1) - (a.score ?? -1) || time(b.renewedAt ?? b.createdAt) - time(a.renewedAt ?? a.createdAt));
}

/** 卡右下角：钉住 / N 天后进回收站 / 不老化（3 星、捞回过）；本周片单不写 */
export function topicAgeLine(t: Pick<BoardTopic, "stars" | "agingDaysLeft" | "inSlate">): { kind: "pin" | "clock"; text: string } | null {
  if (isPinned(t)) return { kind: "pin", text: "已钉住" };
  if (typeof t.agingDaysLeft === "number") return { kind: "clock", text: t.agingDaysLeft <= 0 ? "今天进回收站" : `${t.agingDaysLeft} 天后进回收站` };
  return null;
}

/** 列头的进度图：0 = 虚线圈，1 = 实心勾（mock 的 ST0–ST6） */
export const COLUMN_PROGRESS: Record<PipelineColumn, number> = { 选题: 0, 写稿: 0.2, 录制: 0.4, 剪辑: 0.6, 待发布: 0.75, 发布中: 0.9, 全部发完: 1 };

export const DEST_LABEL: Record<string, string> = {
  douyin: "抖音", wechat_video: "视频号", xiaohongshu: "小红书", bilibili: "B站", wechat_mp: "公众号", youtube: "YouTube", x: "X",
};
export const destLabel = (p: string) => DEST_LABEL[p] ?? p;

/** 去向条的一格：已发 = 墨色、已定时 = 灰、在做 = 浅灰、待你定 / 没发成 = 橙、没开始 = 空框 */
export type MeterTone = "done" | "sched" | "check" | "wip" | "hot" | "none";
const TONE: Record<DestState, MeterTone> = { 已发: "done", 已定时: "sched", 待核: "check", 在做: "wip", 待你定: "hot", 没发成: "hot", 没开始: "none" };
export const meterTone = (s: DestState): MeterTone => TONE[s];

/** 去向条只画要发的（不出的不画、历史不画） */
export function meterRows(card: Pick<ThemeCard, "destinations">): DestRow[] {
  return card.destinations.filter((d) => d.required);
}

/** 行内状态的小图标 */
export type StateIcon = "done" | "sched" | "check" | "wip" | "you" | "fail" | "none" | "skip";
export function stateIcon(d: Pick<DestRow, "state" | "skipped" | "required">): StateIcon {
  if (d.skipped && d.state !== "已发") return "skip";
  return ({ 已发: "done", 已定时: "sched", 待核: "check", 在做: "wip", 待你定: "you", 没发成: "fail", 没开始: "none" } as const)[d.state];
}

/** 展开前的卡只显示例外（mock：「YouTube 英文版在做」「X 没开始」只在发布段出现；前几列不出去向） */
export function showMeter(card: Pick<ThemeCard, "column">): boolean {
  return card.column === "待发布" || card.column === "发布中" || card.column === "全部发完";
}

/** 不出的那一行脚注：「YouTube、X 不出 · 你定的」 */
export function skippedLine(card: Pick<ThemeCard, "plan">): string | null {
  const s = card.plan.skipped;
  if (!s.length) return null;
  const who = s.every((x) => x.by === "你在看板上") ? "你定的" : "你在对话里定的";
  return `${s.map((x) => destLabel(x.platform)).join("、")} 不出 · ${who}`;
}

/** 前几列的状态行（mock：「第 2 稿写好了，等你认」橙；「Claude 在写」灰；「稿已定 · 等你录 A-roll」虚线） */
export function statusLine(card: ThemeCard): { text: string; tone: "you" | "wip" | "none" } | null {
  const it = card.item;
  if (card.reshoot && (card.column === "录制")) return { text: "要重拍 · 等你录新的 A-roll", tone: "none" };
  if (it.status === "draft_ready") return { text: "稿子写好了，等你认", tone: "you" };
  if (it.alerts?.length) return { text: it.alerts[0], tone: "you" };
  if (card.column === "写稿") {
    const h = handoffLine(it.handoff);
    return h ? { text: h.text, tone: h.stale ? "you" : "wip" } : { text: it.status === "needs_evidence" ? "缺证据，等补" : "在写", tone: "wip" };
  }
  if (card.column === "录制") {
    const suspect = (it.badges ?? []).find((b) => b.includes("A-roll") || b.includes("原片"));
    return suspect ? { text: suspect, tone: "you" } : { text: "稿已定 · 等你录 A-roll", tone: "none" };
  }
  if (card.column === "剪辑") {
    const ask = (it.missing ?? []).find((m) => m.includes("待你") || m.startsWith("你说"));
    return ask ? { text: it.reason || ask, tone: "you" } : { text: it.reason || "在剪", tone: "wip" };
  }
  return null;
}

/** 管线筛选和首页提示共用：状态行、发布去向或重拍取消正在等创始人处理。 */
export function needsFounder(card: ThemeCard): boolean {
  return statusLine(card)?.tone === "you"
    || card.destinations.some((d) => (d.state === "待你定" || d.state === "没发成") && (d.required || Boolean(d.content_id)))
    || Boolean(card.reshoot?.to_cancel.length);
}

/** 空列收成竖条（mock 的「待发布 0」）；选题列永远展开 */
export function collapsedColumns(themes: ThemeCard[]): Set<ThemeColumn> {
  const out = new Set<ThemeColumn>();
  for (const c of PIPELINE_COLUMNS) if (c !== "选题" && !themes.some((t) => t.column === c)) out.add(c);
  return out;
}

/** 每列先显示几张；全部发完按日期倒序 */
export const PIPELINE_VISIBLE = 5;
export function columnCards(themes: ThemeCard[], col: ThemeColumn): ThemeCard[] {
  const list = themes.filter((t) => t.column === col);
  const key = (t: ThemeCard) => t.date ?? t.item.updatedAt;
  return list.sort((a, b) => key(b).localeCompare(key(a)));
}

/** 拖动：新列落到旧看板的哪一列（拖 = 真动作，规则仍是 board-columns.dropAction） */
export const DROP_TARGET: Record<PipelineColumn, BoardColumn> = {
  选题: "选题", 写稿: "写稿中", 录制: "待录制", 剪辑: "剪辑中", 待发布: "待发布", 发布中: "已发布", 全部发完: "已发布",
};

/** 「要你做的」按主题分组显示：同一主题的行挨在一起，组的顺序按组里最靠前的一行；每行原样保留 */
export function groupByTheme<R extends { items: Array<{ theme_id?: string; theme_title?: string; content_id: string | null }> }>(rows: R[]): Array<{ theme: { id: string; title: string } | null; rows: R[] }> {
  const groups: Array<{ theme: { id: string; title: string } | null; rows: R[] }> = [];
  const at = new Map<string, number>();
  for (const r of rows) {
    const first = r.items[0];
    const id = first?.theme_id ?? null;
    const key = id ?? `__none__`;
    if (!at.has(key)) { at.set(key, groups.length); groups.push({ theme: id ? { id, title: first.theme_title ?? "" } : null, rows: [] }); }
    groups[at.get(key)!].rows.push(r);
  }
  return groups;
}

/** 卡右下角的日期：MM-DD（北京时间） */
export function mmdd(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = new Date(t + 8 * 3600_000);
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** 「不出」看发布状态：要发、还没动（没开始 / 在做），不看平台槽上有没有通用动作 */
export function canSkipRow(card: Pick<ThemeCard, "kind">, r: Pick<DestRow, "required" | "state">): boolean {
  return card.kind === "video" && r.required && (r.state === "没开始" || r.state === "在做");
}

/** 「重拍」看本轮有没有素材：剪辑及之后的列 = 本轮已有原片 / 成片事实；不看这一轮是不是重拍开出来的（可以再重拍） */
const RESHOOT_COLUMNS: ReadonlySet<string> = new Set(["剪辑", "待发布", "发布中", "全部发完"]);
export function canReshoot(card: Pick<ThemeCard, "kind" | "column" | "item">): boolean {
  return card.kind === "video" && Boolean(card.item.active) && RESHOOT_COLUMNS.has(card.column);
}

/** 「等你拍板」里还没认的派生稿：content_id → 哪种（只看认稿那件，detail.derived 由服务端标） */
export function pendingDerivedDrafts(items: Array<{ type: string; content_id: string | null; detail: Record<string, unknown> }>): Map<string, DerivedKind> {
  const out = new Map<string, DerivedKind>();
  for (const i of items) {
    const k = i.detail.derived;
    if (i.type === "draft" && i.content_id && (k === "en_edition" || k === "wechat_article")) out.set(i.content_id, k);
  }
  return out;
}

export const REVIEW_LABEL: Record<DerivedKind, { action: string; waiting: string }> = {
  en_edition: { action: "认英文稿 →", waiting: "英文稿等你认" },
  wechat_article: { action: "认公众号稿 →", waiting: "公众号稿等你认" },
};

/**
 * 卡上的去向行盖上「等你认稿」（2026-10-25：中文版已发、卡在发布中 / 全部发完，英文稿认不了）：
 * 派生稿有一件待认 → 这一行 = 待你定、写「英文稿等你认」，带上 review 让行上直接给按钮。没有待认的原样返回。
 */
export function withPendingReviews(card: ThemeCard, pending: ReadonlyMap<string, DerivedKind>): ThemeCard {
  if (!pending.size) return card;
  const kids = new Set(card.children.map((c) => c.id));
  if (card.kind === "orphan") kids.add(card.item.id);
  let hit = false;
  const destinations = card.destinations.map((r) => {
    const k = r.content_id && kids.has(r.content_id) ? pending.get(r.content_id) : undefined;
    if (!k || r.paused) return r;
    hit = true;
    // 已经投出去的行（不该有，但别把已发说成待你定）：状态照旧，只挂按钮
    if (r.state === "已发" || r.state === "已定时" || r.state === "待核") return { ...r, review: k };
    return { ...r, state: "待你定" as const, detail: REVIEW_LABEL[k].waiting, review: k };
  });
  return hit ? { ...card, destinations } : card;
}

// ── 第四批 §Q.95–96：卡上一排平台小标 + 状态点、meta 行一句最要紧的 ─────────────

/** 状态点颜色与页头图例一一对应：已发 ink、已定时灰、待核琥珀、在做浅灰、待你定 / 没发成 hot、没开始空心圈 */
export interface DestDot { key: string; platform: string; tone: MeterTone; text: string }

/** 卡上要画的去向：不出且没发的不画；等新成片算在做、派生稿等你认算待核（同原来卡上的琥珀行） */
export function destDots(card: Pick<ThemeCard, "destinations">): DestDot[] {
  return card.destinations.filter((r) => (r.required || r.content_id) && !(r.skipped && r.state !== "已发")).map((r) => {
    const name = `${destLabel(r.platform)}${r.tag ? ` ${r.tag}` : ""}`;
    // 已发 / 已定时 / 待核的行挂着待认的派生稿：状态照旧，等你认另起一句（withPendingReviews 特意保留了这些状态）
    const kept = r.review && (r.state === "已发" || r.state === "已定时" || r.state === "待核");
    const tone: MeterTone = r.paused ? "wip" : r.review && !kept ? "check" : meterTone(r.state);
    const base = r.paused ? `${name} 等新成片` : r.review && !kept ? REVIEW_LABEL[r.review].waiting : `${name} ${r.detail || r.state}`;
    const text = kept && r.review ? `${base} · ${REVIEW_LABEL[r.review].waiting}` : base;
    return { key: `${r.platform}-${r.content_id ?? "none"}-${r.tag ?? ""}`, platform: r.platform, tone, text };
  });
}

/** meta 行：有要你处理的写最要紧的一句（没发成 > 等你定 > 要你去撤 > 稿等你认 > 等核对），否则「N/M 已发」 */
export function cardMeta(card: Pick<ThemeCard, "destinations" | "reshoot" | "sent" | "required">): { text: string; tone: "hot" | "check" | "none" } {
  const n = (pick: (d: DestRow) => boolean) => card.destinations.filter((d) => (d.required || d.content_id) && !d.paused && pick(d)).length;
  const failed = n((d) => !d.review && d.state === "没发成");
  const ask = n((d) => !d.review && d.state === "待你定");
  const cancel = card.reshoot?.to_cancel.length ?? 0;
  const review = new Set(card.destinations.filter((d) => d.review && d.content_id).map((d) => d.content_id)).size;
  const check = n((d) => !d.review && d.state === "待核");
  if (failed) return { text: `${failed} 个没发成`, tone: "hot" };
  if (ask) return { text: `${ask} 个等你定`, tone: "hot" };
  if (cancel) return { text: `${cancel} 个要你去撤`, tone: "hot" };
  if (review) return { text: `${review} 篇稿等你认`, tone: "check" };
  if (check) return { text: `${check} 个等核对`, tone: "check" };
  return { text: card.required > 0 ? `${card.sent}/${card.required} 已发` : "没定去向", tone: "none" };
}
