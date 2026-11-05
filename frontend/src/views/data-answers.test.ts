import { describe, expect, it } from "vitest";
import { baselines, hypAnswer, hypState, latestVideo, platformLines, shortTitle } from "./data-answers";
import type { DataRow, Work } from "./data-lib";

let seq = 0;
function w(platform: string, views: number | null, publishedAt: string | null = null, metricDate = "2026-09-26"): Work {
  return { key: `${platform}#${++seq}`, platform, title: "t", publishedAt, day: null, snapshots: [{ metricDate, recordedAt: null, source: "csv", metrics: { views } }] };
}
function row(day: string, works: Work[], extra: Partial<DataRow> = {}): DataRow {
  return { id: `r${++seq}`, contentId: null, contentTitle: null, title: `视频${day}`, day, works, publishedOn: [], link: "none", decisionId: null, ...extra };
}
const text = (parts: Array<{ text: string }>) => parts.map((p) => p.text).join("");
const NOW = Date.parse("2026-09-28T12:00:00+08:00");

/** 平时：抖音 100，视频号 10 */
const history = [
  row("2026-08-01", [w("douyin", 100), w("wechat_video", 10)]),
  row("2026-08-02", [w("douyin", 100), w("wechat_video", 10)]),
  row("2026-08-03", [w("douyin", 100), w("wechat_video", 10)]),
];

describe("刚发的那条（首页 home-model 还在用）", () => {
  it("取最近一条已有数据的视频；没数据的新稿不算", () => {
    const fresh = row("2026-09-27", [], { publishedOn: ["douyin"] });
    const r = row("2026-09-24", [w("douyin", 100)]);
    expect(latestVideo([...history, r, fresh])).toBe(r);
  });
  it("发布不满 24 小时或没回流 → 数据还没回来，不写 0", () => {
    const r = row("2026-09-28", [w("douyin", 0, "2026-09-28T01:00:00Z"), w("wechat_video", 5)], { publishedOn: ["xiaohongshu"] });
    const lines = platformLines(r, ["douyin", "wechat_video", "xiaohongshu", "bilibili"], baselines(history), NOW);
    expect(lines.map((l) => l.kind)).toEqual(["pending", "data", "pending"]);
  });
});

describe("写法实验（§52）", () => {
  it("结论里的长标题截短", () => {
    expect(shortTitle("什么时候该用 Jev，什么时候该用大模型")).toBe("什么时候该用 Jev，什么时…");
  });
  it("状态映射", () => {
    expect(hypState({ status: "open" })).toBe("untested");
    expect(hypState({ status: "supported", evidence: { relDiff: 0.3 } })).toBe("better");
    expect(hypState({ status: "refuted", evidence: { relDiff: -0.2 } })).toBe("worse");
    expect(hypState({ status: "inconclusive", evidence: { relDiff: 0.5 } })).toBe("unclear");
    expect(hypState({ status: "supported", evidence: null })).toBe("unclear");
  });
  it("结论句", () => {
    expect(text(hypAnswer([]))).toBe("复盘还没提出要验证的写法");
    expect(text(hypAnswer([{ status: "open" }, { status: "open" }, { status: "open" }]))).toBe("3 个写法都还在等新稿检验，暂时没有结论");
    expect(text(hypAnswer([{ status: "open" }, { status: "supported", evidence: { relDiff: 1 } }]))).toBe("2 个写法：1 个变好、1 个还没检验");
  });
});
