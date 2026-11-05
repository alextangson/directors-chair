import { describe, expect, it } from "vitest";
import { latestOf } from "./home-latest";
import type { DataPageData, DataRow } from "./data-lib";
import type { PullPlatformStatus } from "../pull-lib";

/** 首页「刚发那条」= 数据页同龄口径（§P.93） */
const row = (over: Partial<DataRow>): DataRow => ({ id: "r", contentId: "c", contentTitle: null, title: "标题", day: "2026-11-01", works: [], publishedOn: [], link: "auto", decisionId: null, ...over });
const data = (rows: DataRow[]): DataPageData => ({ columns: ["douyin", "wechat_video", "xiaohongshu", "bilibili"], rows, contents: [], asOf: null, sources: [], covers: {}, upcoming: null, manual: { works: {}, leads: {} } });
/** 每天一个快照：views[i] = D+i 的播放 */
const work = (platform: string, day: string, views: number[]) => ({
  key: `${platform}-${day}`, platform, title: `作品 ${day} 很长的标题`, publishedAt: `${day}T02:00:00.000Z`, day,
  snapshots: views.map((v, i) => ({ metricDate: new Date(Date.parse(`${day}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), recordedAt: null, source: "auto", metrics: { views: v } })),
});
const NOW = Date.parse("2026-11-04T06:00:00.000Z"); // 北京 11-04 14:00
const peers = [1, 2, 3].map((i) => row({ id: `p${i}`, day: `2026-10-2${i}`, works: [work("douyin", `2026-10-2${i}`, [0, 500, 800, 1000 * i, 5000, 5000, 5000, 5000, 5000])] }));
const pull = (platform: string): PullPlatformStatus => ({ platform, label: platform, consoleUrl: "", inFlight: false, enabled: true, lastSuccessAt: null, lastAttemptAt: null, nextEligibleAt: null, failureCount: 0, lastStatus: "ok" });

describe("刚发那条：同龄口径", () => {
  it("D+N 取已发布天数，平时取别的作品同一天的中位数", () => {
    const fresh = row({ id: "n", day: "2026-11-01", works: [work("douyin", "2026-11-01", [0, 900, 1500, 4000])] });
    const l = latestOf(data([...peers, fresh]), NOW)!;
    expect(l.age).toBe(3);
    expect(l.lines).toEqual([expect.objectContaining({ platform: "douyin", kind: "data", age: 3, views: 4000, baseline: 2000, verdict: { text: "2.0×", tone: "up" } })]);
  });
  it("B站不上首页这一块，0 播放的 B站也不会写远低于平时", () => {
    const fresh = row({ id: "n", day: "2026-11-01", works: [work("bilibili", "2026-11-01", [0, 0, 0, 0]), work("douyin", "2026-11-01", [0, 900, 1500, 4000])] });
    const l = latestOf(data([...peers, fresh]), NOW)!;
    expect(l.lines.map((x) => x.platform)).toEqual(["douyin"]);
  });
  it("数据没回来 / 0 播放：写数据还没回来，不出结论", () => {
    const fresh = row({ id: "n", day: "2026-11-02", publishedOn: ["wechat_video"], works: [work("xiaohongshu", "2026-11-02", [0, 0, 0])] });
    const l = latestOf(data([...peers, fresh]), NOW)!;
    expect(l.lines).toEqual([{ platform: "wechat_video", kind: "pending" }, { platform: "xiaohongshu", kind: "pending" }]);
    expect(JSON.stringify(l)).not.toContain("远低于平时");
  });
  it("今天的数还没抓：取昨天的读数，平时也取昨天", () => {
    const fresh = row({ id: "n", day: "2026-11-01", works: [work("douyin", "2026-11-01", [0, 900, 1600])] });
    const l = latestOf(data([...peers, fresh]), NOW)!;
    expect(l.lines[0]).toMatchObject({ kind: "data", age: 2, views: 1600, baseline: 800 });
  });
  it("回流停了：写停在 D+N（最后一天的龄期），不和平时比", () => {
    const fresh = row({ id: "n", day: "2026-10-30", works: [work("douyin", "2026-10-30", [0, 700])] });
    const l = latestOf(data([...peers, fresh]), NOW, [pull("douyin")])!;
    expect(l.lines[0]).toEqual({ platform: "douyin", kind: "stopped", age: 1, views: 700 });
  });
  it("龄期最多 7；平时不够 3 条写样本太少", () => {
    const fresh = row({ id: "n", day: "2026-10-26", works: [work("douyin", "2026-10-26", [0, 1, 2, 3, 4, 5, 6, 7000, 8000, 9000])] });
    const l = latestOf(data([peers[0], fresh]), Date.parse("2026-11-05T06:00:00.000Z"))!;
    expect(l.lines[0]).toMatchObject({ kind: "data", age: 7, views: 7000, baseline: null, verdict: { tone: "none" } });
  });
  it("发出日期只看这三个平台：B站 11-02、抖音 11-05 → 写 11-05、第 0 天", () => {
    const r = row({ id: "n", day: "2026-11-02", platformDays: { douyin: "2026-11-05", bilibili: "2026-11-02" }, publishedOn: ["douyin", "bilibili"], works: [work("bilibili", "2026-11-02", [0, 30])] });
    const l = latestOf(data([...peers, r]), Date.parse("2026-11-05T06:00:00.000Z"))!;
    expect(l).toMatchObject({ day: "2026-11-05", age: 0 });
    expect(l.lines).toEqual([{ platform: "douyin", kind: "pending" }]);
  });
});
