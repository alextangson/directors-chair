/**
 * 自动回流状态区与假设区的视图模型（回流 spec §4.4 / §5.3）——纯函数 + 类型，
 * 与后端 `flywheel:pull_status` / `flywheel:hypotheses_list` 的返回形状一一对应。
 * 单独成文件是因为 lib.ts 已经很厚；这里的映射有确定性用例锁着（pull-lib.test.ts）。
 */

export interface PullPlatformStatus {
  platform: string;
  label: string;
  consoleUrl: string;
  inFlight: boolean;
  enabled: boolean;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  nextEligibleAt: string | null;
  failureCount: number;
  lastStatus: string;
  lastErrorCode?: string;
  lastRowCount?: number;
  lastBatchId?: string;
  /** 封面下载失败（数据页规格 §I.57），如 cover_download_failed:2/12:http_403 */
  lastCoverError?: string;
  /** 抖音观众年龄没抓全（逐条进详情页），如 age_missing:3:10:tab_missing；列表数据照常入账 */
  lastAudienceError?: string;
  /** 本进程没有资料库写入权、回流被拒（只在服务内存里，资料库里的 lastStatus 还是旧的） */
  writeRefusal?: { code: string; at: string };
  /** 账号级快照（第 4 期）：null = 这个平台还不能抓账号数据；{error} = 读不出 */
  account?: import("./views/home-model").AccountTileData | { error: string } | null;
}

export type PullTone = "ok" | "warn" | "bad" | "idle";

/** 状态徽标：一格一个词，别的解释放行内那句话里（spec §4.4 的七种态 + 未启用/从未运行） */
export function pullBadge(row: PullPlatformStatus): { text: string; tone: PullTone } {
  if (row.writeRefusal) return { text: "回流暂停", tone: "bad" };
  if (!row.enabled) return { text: "未启用", tone: "idle" };
  switch (row.lastStatus) {
    case "never":
      return { text: "从未运行", tone: "idle" };
    case "ok":
      return { text: "已连接", tone: "ok" };
    case "needs_login":
      return { text: "需登录", tone: "warn" };
    case "risk_control":
      return { text: "风控暂停", tone: "warn" };
    case "schema_changed":
      return { text: "接口变更", tone: "bad" };
    case "browser_unreachable":
      return { text: "浏览器未连接", tone: "bad" };
    default:
      return { text: "抓取失败", tone: "bad" };
  }
}

/** 时间只给「几月几号几点」——秒级精度对人没用，反而看着累 */
export function formatPullTime(iso: string | null | undefined): string {
  if (!iso) return "从未成功";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 行内那句话：这一行现在到底在等什么。null = 没什么要说的 */
export function pullHint(row: PullPlatformStatus): string | null {
  if (row.writeRefusal?.code === "library_writer_lost") {
    return `资料库写入权已丢失，自动回流暂停（${formatPullTime(row.writeRefusal.at)}）——可能另一个导演椅服务占用了资料库。确认只有一个服务在跑后，重启导演椅拿回写入权。`;
  }
  if (row.writeRefusal) return `资料库暂时连不上，自动回流暂停（${formatPullTime(row.writeRefusal.at)}）——检查资料库所在磁盘/NAS 是否在线，恢复后会自动继续。`;
  if (!row.enabled) return "打开开关后，导演椅会定期从创作者后台把数据接回来。";
  // 刚开开关最容易以为「没反应」：说清最多等多久，想立刻看就有按钮
  if (row.lastStatus === "never") return "已开启——每天 9:00 自动抓一次（那会儿电脑没开就在开机后补抓）；想立刻看结果就点「立即抓取」。";
  switch (row.lastStatus) {
    case "needs_login":
      return `登录态过期——在 ego lite 里登录${row.label}后台，之后数据继续自己回来。`;
    case "risk_control":
      return "平台触发了风控，今天不再自动抓取，明早再试。";
    case "schema_changed":
      return `后台接口变了（${row.lastErrorCode ?? "schema"}），本次零写入，等适配。`;
    case "timeout":
    case "error":
      return `上次没抓成${row.lastErrorCode ? `（${row.lastErrorCode}）` : ""}，已连续失败 ${row.failureCount} 次，会自动重试。`;
    default:
      return null;
  }
}

/** ego lite 连不上是环境问题：三行合并成一条提示，不逐平台重复报错（spec §4.4） */
export function browserUnreachable(rows: PullPlatformStatus[]): boolean {
  return rows.some((r) => r.enabled && !r.writeRefusal && r.lastStatus === "browser_unreachable");
}

export interface PullAttemptView {
  platform: string;
  status: string;
  rowCount: number;
  imported?: number;
  errorCode?: string;
  /** 抓到分页上限：只说「还有更多」，不谎报精确丢弃数 */
  hasMore?: boolean;
  persistError?: string;
}

/** 「立即抓取」按完的那条 toast：每种结局都有一句人话，绝不只说「失败」 */
export function attemptMessage(label: string, attempt: PullAttemptView): string {
  const persistTail = attempt.persistError ? "（状态没写住，下轮会重抓，重复导入无害）" : "";
  switch (attempt.status) {
    case "in_flight":
      return `${label}正在抓——这一轮跑完会自己刷新`;
    case "not_picked":
      return `${label}没勾在运营平台里，不抓——要抓先去设置勾上${label}`;
    case "ok":
      return `${label}：抓回 ${attempt.rowCount} 条，入账 ${attempt.imported ?? 0} 条${
        attempt.hasMore ? "（作品数到上限，还有更多没抓完）" : ""
      }${persistTail}`;
    case "needs_login":
      return `${label}登录态过期——在 ego lite 里登录${label}后台后再抓一次`;
    case "risk_control":
      return `${label}触发风控，今天先停，明早自动再试`;
    case "browser_unreachable":
      return "浏览器未连接（ego lite）：先打开 ego lite 再试";
    case "schema_changed":
      return `${label}后台接口变了（${attempt.errorCode ?? "schema"}），这次一行都没写入`;
    case "timeout":
      return `${label}抓取超时，稍后再试`;
    default:
      if (attempt.errorCode === "library_writer_lost" && (attempt.imported ?? 0) > 0) return `${label}：已入账 ${attempt.imported} 条后失去资料库写入权（另一个导演椅服务在占用），之后不再写；确认只有一个服务在跑后重启导演椅`;
      if (attempt.errorCode === "library_writer_lost") return `${label}没抓：当前进程没有资料库写入权（另一个导演椅服务在占用），一行都没写`;
      if (attempt.errorCode === "library_unavailable") return `${label}没抓：资料库暂时连不上，一行都没写`;
      return `${label}抓取失败：${attempt.errorCode ?? "unknown"}`;
  }
}

// ── 假设台账 ─────────────────────────────────────────────────────────────────

export interface HypothesisEvidenceView {
  metricFocus: string;
  ageDays: number;
  platforms: string[];
  sampleSize: number;
  baselineSampleSize: number;
  testValue: number | null;
  baselineValue: number | null;
  relDiff: number | null;
  reason: string;
  note: string;
}

export interface HypothesisView {
  id: string;
  statement: string;
  metricFocus: string;
  direction: "up" | "down";
  scope: { platform?: string; tag?: string };
  contentIds: string[];
  proposedAt: string;
  status: string;
  verdictAt?: string;
  evidence?: HypothesisEvidenceView;
  nextAction?: string;
}

export const METRIC_FOCUS_LABELS: Record<string, string> = {
  views: "播放/阅读",
  impressions: "曝光",
  completionRate: "完播率",
  completion5s: "5s 完播",
  bounce2s: "2秒跳出",
  avgWatchSeconds: "平均播放时长",
  fanViewShare: "粉丝播放占比",
  likes: "点赞",
  comments: "评论",
  shares: "分享",
  favorites: "收藏",
  follows: "涨粉",
  engagementRate: "互动率",
};

export const HYPOTHESIS_STATUS_LABELS: Record<string, string> = {
  open: "待验证",
  supported: "支持",
  refuted: "推翻",
  inconclusive: "证据不足",
};

const round2 = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** 证据摘要：样本数 / 对照值 / 差值——全是代码算出来的数，模型不参与 */
export function evidenceSummary(evidence?: HypothesisEvidenceView): string | null {
  if (!evidence) return null;
  const parts = [`样本 ${evidence.sampleSize} 篇`, `对照 ${evidence.baselineSampleSize} 篇`];
  if (evidence.testValue !== null) parts.push(`试验 ${round2(evidence.testValue)}`);
  if (evidence.baselineValue !== null) parts.push(`基线 ${round2(evidence.baselineValue)}`);
  if (evidence.relDiff !== null) parts.push(`差 ${(evidence.relDiff * 100).toFixed(0)}%`);
  parts.push(`D+${evidence.ageDays} 定龄`);
  return parts.join(" · ");
}
