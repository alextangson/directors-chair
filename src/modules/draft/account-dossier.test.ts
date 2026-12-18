/**
 * 《账号成绩单》（Harness v2 §2 资产 ③、§7；Codex #10）：与数据页同一口径（work-metrics），纯计算直接喂输入。
 */
import { describe, expect, it } from "vitest";
import type { Content } from "../../storage/local-store.js";
import type { PerformanceOutcome } from "../flywheel/outcome-schema.js";
import type { LinkDecision } from "../flywheel/outcome-links.js";
import type { ManualData } from "../flywheel/data-manual.js";
import { contentRef } from "../flywheel/work-metrics.js";
import { computeDossier, LEGACY_WARNING, type DossierInputs } from "./account-dossier.js";

const NEW_DAY = "2026-10-24T04:00:00Z"; // 北京时间 10-24 中午
const OLD_DAY = "2026-10-23T04:00:00Z";

function outcome(id: string, publishedAt: string, metricDate: string, metrics: Record<string, number>, extra: Partial<PerformanceOutcome> = {}): PerformanceOutcome {
  return { contentId: null, platform: "douyin", platformTitle: `作品${id}`, publishedAt, metricDate, platformItemId: id, metrics: metrics as PerformanceOutcome["metrics"],
    source: "auto", recordedAt: `${metricDate}T00:00:00Z`, needsReview: false, reviewReasons: [], ...extra };
}
const full = (views: number, follows: number, age31Plus: number) => ({ views, follows, age31Plus });
const noManual: ManualData = { works: {}, leads: {} };
const inputs = (outcomes: PerformanceOutcome[], extra: Partial<DossierInputs> = {}): DossierInputs => ({ outcomes, contents: [], refs: [], decisions: [], manual: noManual, ...extra });

describe("计算口径（与数据页共用 work-metrics）", () => {
  it("每万播涨粉取同一快照的分子分母；31 岁+ 取最近一条有效值", () => {
    const d = computeDossier(inputs([
      outcome("a", NEW_DAY, "2026-10-25", { views: 1000, follows: 10, age31Plus: 30 }),
      outcome("a", NEW_DAY, "2026-10-27", { views: 5000, age31Plus: 42 }),
    ]));
    const row = d.new_positioning_ranked[0];
    expect(row.follows_per_10k).toBe(100); // 10 / 1000 × 10000，不是 10 / 5000
    expect(row.age31Plus).toBe(42);
    expect(row.views).toBe(5000);
  });

  it("outcome-links 的手动关联生效：作品挂到稿件，带出开头快照与主线", () => {
    const c = { id: "content-1790000000001-aaaaaa", title: "稿", body: "开头第一句。后面正文。", draftPath: { kind: "thin", startedAt: "", angle: { main_line: "我们的判断" } } } as unknown as Content;
    const decisions: LinkDecision[] = [{ id: "d1", at: "2026-10-26T00:00:00Z", op: "link", works: ["douyin#p9"], contentId: c.id }];
    const d = computeDossier(inputs([outcome("p9", NEW_DAY, "2026-10-25", full(2000, 20, 50))], { contents: [c], refs: [contentRef(c, null)], decisions }));
    expect(d.new_positioning_ranked[0]).toMatchObject({ content_id: c.id, opening: "开头第一句。后面正文。", main_line: "我们的判断" });
  });

  it("按发布日 >= 2026-10-24 切新旧定位；旧定位只作参考并带警示", () => {
    const d = computeDossier(inputs([outcome("new", NEW_DAY, "2026-10-30", full(100, 1, 40)), outcome("old", OLD_DAY, "2026-10-30", full(999999, 1, 10))]));
    expect(d.counts).toMatchObject({ new_positioning: 1, legacy_positioning: 1 });
    expect(d.new_positioning_ranked.map((r) => r.title)).toEqual(["作品new"]);
    expect(d.legacy_top_reference).toMatchObject({ warning: LEGACY_WARNING, items: [expect.objectContaining({ title: "作品old" })] });
  });
});

describe("视图", () => {
  it("视频号单独汇总，不混进抖音榜", () => {
    const d = computeDossier(inputs([
      outcome("w1", NEW_DAY, "2026-10-30", { views: 3000, shares: 50, favorites: 20, follows: 6 }, { platform: "wechat_video" }),
      outcome("d1", NEW_DAY, "2026-10-30", full(100, 1, 40)),
    ]));
    expect(d.counts.wechat_video).toBe(1);
    expect(d.wechat_video_summary.rows).toEqual([expect.objectContaining({ title: "作品w1", shares: 50, favorites: 20, follows: 6, follows_per_10k: 20 })]);
    expect(d.new_positioning_ranked.map((r) => r.title)).toEqual(["作品d1"]);
  });

  it("周线索单列，不摊到单条作品", () => {
    const manual: ManualData = { works: {}, leads: { "2026-10-26": { company: 3, coop: 1, at: "2026-11-01" } } };
    const d = computeDossier(inputs([outcome("d1", NEW_DAY, "2026-10-30", full(100, 1, 40))], { manual }));
    expect(d.weekly_leads.weeks).toEqual([{ week: "2026-10-26", company: 3, coop: 1, at: "2026-11-01" }]);
    expect(JSON.stringify(d.new_positioning_ranked)).not.toContain("company");
  });

  it("缺核心指标的作品不进哑火榜，单列在 incomplete", () => {
    const d = computeDossier(inputs([
      outcome("good", NEW_DAY, "2026-10-30", full(10000, 100, 60)),
      outcome("mid", NEW_DAY, "2026-10-30", full(5000, 20, 40)),
      outcome("bad", NEW_DAY, "2026-10-30", full(1000, 1, 10)),
      outcome("bad2", NEW_DAY, "2026-10-30", full(900, 1, 5)),
      outcome("noage", NEW_DAY, "2026-10-30", { views: 50, follows: 0 }),
    ]));
    expect(d.new_positioning_flops.map((r) => r.title)).toEqual(["作品bad2", "作品bad"]);
    expect(d.new_positioning_flops.some((r) => r.title === "作品noage")).toBe(false);
    expect(d.new_positioning_incomplete).toEqual([expect.objectContaining({ title: "作品noage", missing: ["age31Plus"] })]);
    expect(d.counts.new_incomplete).toBe(1);
    // S05：高表现榜与哑火榜互不重叠
    const rankedTitles = new Set(d.new_positioning_ranked.map((r) => r.title));
    for (const f of d.new_positioning_flops) expect(rankedTitles.has(f.title)).toBe(false);
  });

  it("S05：缺发布日期的作品单列在 unclassified_missing_date，不误归旧定位", () => {
    const noDate = outcome("nodate", "", "2026-10-30", full(5000, 50, 50), { publishedAt: undefined });
    const d = computeDossier(inputs([noDate, outcome("new1", NEW_DAY, "2026-10-30", full(2000, 20, 45))]));
    expect(d.counts).toMatchObject({ new_positioning: 1, legacy_positioning: 0, missing_date: 1 });
    expect(d.unclassified_missing_date.map((r) => r.title)).toEqual(["作品nodate"]);
    expect(d.legacy_top_reference.items).toHaveLength(0);
  });
});
