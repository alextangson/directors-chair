/**
 * 自动回流的事件文案（Report 页与工作日志共用）：一行人话说清发生了什么、人要不要动手。
 * 从 metrics-pull-cycle 拆出来，调度文件只管调度。
 */
import { PULL_PLATFORM_LABELS, type PullPlatform } from "../modules/flywheel/pull-state.js";
import type { PullAttempt } from "./metrics-pull-cycle.js";

const AUDIENCE_REASONS: Record<string, string> = {
  tab_missing: "详情页找不到「观众分析」标签",
  no_response: "页面没发观众画像请求",
  no_body: "观众画像响应读不出来",
  not_visited: "没来得及打开详情页",
  ego_timeout: "浏览器通道超时",
  ego_unreachable: "连不上 ego lite",
};

/**
 * 抖音观众年龄没抓全（age_missing:<没抓到>:<要抓>:<原因码>）：列表数据已入账，只是这几条缺 31 岁+——要看得见。
 * 原因码认不出就原样给（接口变了是 missing:age.ratio_list 之类，照写比瞎翻译好）。
 */
export function audienceNote(audienceError: string | undefined): string {
  const m = audienceError?.match(/^age_missing:(\d+):(\d+):(.*)$/);
  if (!m) return "";
  const reason = AUDIENCE_REASONS[m[3]] ?? (m[3].startsWith("missing:") ? `观众画像接口变了（${m[3]}）` : m[3]);
  return `（观众年龄 ${m[1]}/${m[2]} 条没抓到：${reason}）`;
}

function labelOf(platform: PullPlatform): string {
  return PULL_PLATFORM_LABELS[platform];
}

/** 登录/风控前已拿到的行（照常入账）——说清楚，不让人以为一条没进 */
function keptNote(attempt: PullAttempt): string {
  if (attempt.rowCount === 0) return "";
  if (attempt.importError) return `（此前已拿到的 ${attempt.rowCount} 条入库失败：${attempt.importError}）`;
  return `（此前已拿到的 ${attempt.rowCount} 条，入账 ${attempt.imported ?? 0} 条）`;
}

/** 成功但不完整：只拿到第 1 页 / 中途出错（已拿到的完整页照常入账）——都要看得见 */
function partialNote(errorCode: string | undefined): string {
  if (!errorCode) return "";
  if (errorCode === "only_first_page") return "（只拿到第 1 页）";
  if (errorCode.startsWith("incomplete:")) return `（没抓全：${errorCode === "incomplete:no_new_response" ? "翻页后页面没返回新数据" : "后面的翻页控件找不到"}；已拿到的页照常入账）`;
  if (errorCode.startsWith("partial:risk_control")) return "（中途出现风控提示，已停手；已拿到的页照常入账）";
  return `（中途出错：${errorCode}，已拿到的页照常入账）`;
}

/** 事件文案：一行人话，说清发生了什么、人要不要动手（Report 页与工作日志共用） */
export function eventLabel(attempt: PullAttempt): string {
  const name = labelOf(attempt.platform);
  switch (attempt.status) {
    case "ok":
      return `自动回流：${name} 抓回 ${attempt.rowCount} 条，入账 ${attempt.imported ?? 0} 条${partialNote(attempt.errorCode)}${audienceNote(attempt.audienceError)}`;
    case "needs_login":
      return `${name}登录态过期——在 ego lite 里登录${name}后台，之后数据继续回流${keptNote(attempt)}`;
    case "risk_control":
      return `${name}触发风控，已停手，今天不再自动抓取${keptNote(attempt)}`;
    case "browser_unreachable":
      return "浏览器未连接（ego lite）：打开 ego lite 并保持运行，自动回流一小时后再试";
    case "schema_changed":
      return `${name}后台接口变了（${attempt.errorCode ?? "schema"}），本次零写入`;
    case "timeout":
      return `${name}抓取超时，稍后重试`;
    default:
      if (attempt.errorCode === "library_writer_lost" && (attempt.imported ?? 0) > 0) return `${name}已入账 ${attempt.imported} 条后失去资料库写入权（另一个导演椅服务在占用），自动回流暂停`;
      if (attempt.errorCode === "library_writer_lost") return `${name}没抓：当前进程没有资料库写入权（另一个导演椅服务在占用），本次零写入`;
      if (attempt.errorCode === "library_unavailable") return `${name}没抓：资料库暂时连不上，本次零写入`;
      if (attempt.errorCode === "no_data_response") return `${name}页面没返回作品数据，本次零写入`;
      return `${name}抓取失败：${attempt.errorCode ?? "unknown"}`;
  }
}
