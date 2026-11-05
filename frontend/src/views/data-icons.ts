/** 数据页用到的图标名和短名（数据页规格 §O.86–89）：信号列头、档位小标签共用一份。 */
import type { IconName } from "../components/Icon";
import type { SignalId, TierKind } from "./data-cohort";

export const SIGNAL_ICON: Record<SignalId, IconName> = { bounce2s: "exit", completion5s: "timer", favPerK: "bookmark", sharePerK: "share" };
export const SIGNAL_SHORT: Record<SignalId, string> = { bounce2s: "2秒跳出", completion5s: "5秒完播", favPerK: "收藏‰", sharePerK: "转发‰" };
/** 列头悬停看的算法 */
export const SIGNAL_FORMULA: Record<SignalId, string> = {
  bounce2s: "2 秒跳出：D+3 那天后台给的 2 秒内划走比例，越低越好",
  completion5s: "5 秒完播：D+3 那天后台给的看满 5 秒的比例",
  favPerK: "收藏‰：D+3 收藏 ÷ 播放 × 1000",
  sharePerK: "转发‰：D+3 转发 ÷ 播放 × 1000",
};

export const TIER_ICON: Record<TierKind, IconName> = {
  boom: "rocket", push: "trendUp", pool: "box", better: "rocket", same: "trendUp", worse: "box",
  testing: "hourglass", stopped: "pause", noread: "cloudOff", nodata: "cloudOff", thin: "hourglass",
};
