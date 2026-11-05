/**
 * 抓取结果契约(spec §4.1)—— 三平台抓取器与入库漏斗之间唯一的数据形状。
 *
 * 抓取器产出 TypedRow(结构化行),不再绕 `rows → CSV 文本 → 再 parse` 的有损弯路;
 * 状态是 7 值结构化码,不是 `error + 一句人话`——调用方要按状态分流(扫码/退避/风控)。
 */
import type { OutcomeMetrics } from "../../modules/flywheel/outcome-schema.js";

export type PullStatus =
  | "ok"
  | "needs_login"
  | "risk_control"
  | "browser_unreachable"
  | "schema_changed"
  | "timeout"
  | "error";

export interface TypedRow {
  title: string;
  /** 平台发布时间 ISO;拿不到就是 null(不猜) */
  publishedAt: string | null;
  /** 抖音 item_id / 视频号 objectId / xhs note_id。**属性,不进幂等键**(codex #5) */
  platformItemId?: string;
  /** 行自带数据日期 YYYY-MM-DD(CSV 的「数据日期」列);缺省用批次默认值 */
  metricDate?: string;
  metrics: Partial<OutcomeMetrics>;
  /**
   * 平台返回的封面地址（数据页规格 §I.57）。只有抓包核实过字段的平台才填：
   * 目前只有抖音（2026-09-27 真实 work_list 响应里的 `Cover` / `cover`）。
   */
  coverUrl?: string;
}

export interface PullResult {
  status: PullStatus;
  /**
   * status="ok" 时的行；needs_login / risk_control 也可能非空——中途碰到登录/风控前已拿到的完整页（照常入库，
   * 状态仍是登录/风控，调度与待办按状态走）。其余失败状态恒空。
   */
  rows: TypedRow[];
  /**
   * 脱敏错误码:HTTP 状态 / schema 缺失字段名。**永不含响应原文**(codex #22)。
   * status="ok" 时也可能有:`only_first_page`(翻页控件找不到)/ `partial:<状态>:<码>`(中途出错,已拿到的页照常交回)。
   */
  errorCode?: string;
  /** 达到分页上限:"至少还有更多",不谎报精确丢弃数(codex #23) */
  hasMore?: boolean;
  /** 实际拿到并通过校验的页数（旁听翻页） */
  pages?: number;
  /**
   * 抖音观众年龄（逐条进详情页）有几条没抓到：`age_missing:<没抓到>:<要抓>:<第一个原因码>`。
   * 列表行照常入账，这一项只说明哪些行缺 age31Plus、为什么——不吞（回流状态与工作日志可见）。
   */
  audienceError?: string;
}
