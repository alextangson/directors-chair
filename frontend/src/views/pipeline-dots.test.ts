import { describe, expect, it } from "vitest";
import { cardMeta, destDots, type DestRow, type ThemeCard } from "./pipeline-model";

/** 第四批 §Q.95–96：去向小标的状态点 + meta 行 */
const d = (platform: string, state: DestRow["state"], extra: Partial<DestRow> = {}): DestRow => ({ platform, state, detail: state === "待核" ? "应已公开，等核对" : state, content_id: "c", required: true, ...extra });
const card = (destinations: DestRow[], extra: Partial<ThemeCard> = {}) => ({ destinations, reshoot: null, sent: destinations.filter((x) => x.state === "已发").length, required: destinations.filter((x) => x.required).length, ...extra }) as ThemeCard;

describe("去向状态点", () => {
  it("颜色与图例一一对应；悬停文字 = 原来那一行", () => {
    const dots = destDots(card([d("douyin", "已发"), d("wechat_video", "已定时"), d("xiaohongshu", "待核"), d("bilibili", "在做"), d("wechat_mp", "待你定"), d("youtube", "没发成"), d("x", "没开始", { content_id: null })]));
    expect(dots.map((x) => x.tone)).toEqual(["done", "sched", "check", "wip", "hot", "hot", "none"]);
    expect(dots[2].text).toBe("小红书 应已公开，等核对");
    expect(dots[6].text).toBe("X 没开始");
  });
  it("不出且没发的不画；等新成片算在做；派生稿等你认算待核", () => {
    const dots = destDots(card([d("bilibili", "没开始", { skipped: { by: "你在看板上", founder_words: "不发", at: "" } }), d("wechat_mp", "在做", { paused: true }), d("youtube", "待你定", { review: "en_edition" })]));
    expect(dots.map((x) => [x.platform, x.tone, x.text])).toEqual([["wechat_mp", "wip", "公众号 等新成片"], ["youtube", "check", "英文稿等你认"]]);
  });
});

describe("已发 / 已定时 + 待认派生稿", () => {
  it("状态点和文字保留发布状态，等你认另起一句；meta 行仍提示稿等你认", () => {
    const c = card([d("youtube", "已发", { detail: "已发", review: "en_edition" }), d("x", "已定时", { detail: "已定时 11-07", review: "en_edition" })]);
    expect(destDots(c).map((x) => [x.tone, x.text])).toEqual([["done", "YouTube 已发 · 英文稿等你认"], ["sched", "X 已定时 11-07 · 英文稿等你认"]]);
    expect(cardMeta(c)).toEqual({ text: "1 篇稿等你认", tone: "check" });
  });
});

describe("卡片 meta 行", () => {
  it("有要你处理的写最要紧的一句", () => {
    expect(cardMeta(card(["douyin", "wechat_video", "xiaohongshu", "bilibili"].map((p) => d(p, "待核")).concat(d("x", "没开始"))))).toEqual({ text: "4 个等核对", tone: "check" });
    expect(cardMeta(card([d("douyin", "待核"), d("x", "待你定"), d("youtube", "没发成")]))).toEqual({ text: "1 个没发成", tone: "hot" });
    expect(cardMeta(card([d("douyin", "待核"), d("x", "待你定")]))).toEqual({ text: "1 个等你定", tone: "hot" });
    expect(cardMeta(card([d("douyin", "已发")], { reshoot: { to_cancel: [{ platform: "xiaohongshu", content_id: null }] } as ThemeCard["reshoot"] }))).toEqual({ text: "1 个要你去撤", tone: "hot" });
  });
  it("没有要处理的：N/M 已发；没定去向照说", () => {
    expect(cardMeta(card([d("douyin", "已发"), d("x", "没开始")]))).toEqual({ text: "1/2 已发", tone: "none" });
    expect(cardMeta(card([]))).toEqual({ text: "没定去向", tone: "none" });
  });
});
