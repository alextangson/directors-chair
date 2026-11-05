/** 数据页 v2 测试用的作品夹具：数字取自创始人真实回流（抖音，截至 11-02 登录过期）。只给测试用。 */
import type { DataRow, ManualData, Snapshot, Work } from "./data-lib";
import type { PullPlatformStatus } from "../pull-lib";

type M = Record<string, number | null>;
export const snap = (metricDate: string, views: number | null, extra: M = {}, source = "auto"): Snapshot =>
  ({ metricDate, recordedAt: null, source, metrics: { views, ...extra } });

export const work = (key: string, platform: string, publishedAt: string, snapshots: Snapshot[], title = key): Work =>
  ({ key, platform, title, publishedAt, day: publishedAt.slice(0, 10), snapshots });

export const row = (id: string, title: string, works: Work[], publishedOn: string[] = []): DataRow =>
  ({ id, contentId: null, contentTitle: null, title, day: works[0]?.day ?? null, works, publishedOn, link: "none", decisionId: null });

const sig = (b: number, c: number, fav: number, sh: number): M => ({ bounce2s: b, completion5s: c, favorites: fav, shares: sh });

/** 10-24「2026主流Agent从夯到拉」：D+1 13,543 → D+3 85,318 → D+7 108,535，多轮放量 */
export const hang = work("douyin@7699320082375232818", "douyin", "2026-10-24T10:00:00.000Z", [
  snap("2026-10-24", 0), snap("2026-10-25", 13543, sig(33.4, 45.9, 113, 24)), snap("2026-10-26", 64114, sig(31.4, 48.1, 431, 73)),
  snap("2026-10-27", 85318, sig(31.4, 47.9, 543, 87)), snap("2026-10-28", 91954), snap("2026-10-29", 100492), snap("2026-10-30", 104516),
  snap("2026-10-31", 108535, sig(30.7, 49.3, 788, 123)), snap("2026-11-01", 112198), snap("2026-11-02", 114696),
], "2026主流Agent从夯到拉，垫底的不是你想的");

/** 10-30「AI 用得最狠的公司」：D+1 991 → D+3 1,444，没有 D+7，按 D+3 暂定卡在测试池；11-02 当天抓了两次 */
export const meeting = work("douyin@meeting", "douyin", "2026-10-30T10:00:00.000Z", [
  snap("2026-10-30", 0), snap("2026-10-31", 991, sig(42.7, 31.8, 4, 0)), snap("2026-11-01", 1383),
  snap("2026-11-02", 1418, sig(41.1, 33.0, 6, 0)), snap("2026-11-02", 1444, sig(41.5, 32.7, 6, 0)),
], "AI 用得最狠的公司，员工开会反而多");

/** 11-01「AI时代，公司还有岗位吗？」：回流停在 D+1 */
export const jobs = work("douyin@jobs", "douyin", "2026-11-01T10:00:00.000Z", [
  snap("2026-11-01", 0), snap("2026-11-02", 1420), snap("2026-11-02", 1554, sig(51.7, 20.7, 22, 1)),
], "AI时代，公司还有岗位吗？");

/** 11-02「两个月100万播放」：回流停在 D+0（发布当天先抓到 0 占位，后一次 4,658） */
export const million = work("douyin@million", "douyin", "2026-11-02T10:00:00.000Z", [
  snap("2026-11-02", 0), snap("2026-11-02", 4658, sig(38.7, 32.6, 65, 3)),
], "两个月100万播放，背后就我一个人加AI");

/** 9 月的老作品：只有一次 CSV 读数（发布后第 15 天），没有同龄读数 */
export const oldCsv = work("douyin@agent-kit", "douyin", "2026-09-11T16:29:03+08:00", [
  snap("2026-09-26", 14426, { completion5s: 22.7, favorites: 255, shares: 41 }, "csv"),
], "AI入职四件套｜MCP、Skills、RAG、Memory");

export const emptyManual = (): ManualData => ({ works: {}, leads: {} });

export const pullRow = (platform: string, lastStatus: string, label = "抖音"): PullPlatformStatus => ({
  platform, label, consoleUrl: "https://creator.douyin.com", inFlight: false, enabled: true, lastSuccessAt: "2026-11-02T01:00:00Z",
  lastAttemptAt: "2026-11-06T01:00:00Z", nextEligibleAt: null, failureCount: 3, lastStatus,
});

/** 北京时间 11-06 中午 */
export const NOV6 = Date.parse("2026-11-06T04:00:00Z");
