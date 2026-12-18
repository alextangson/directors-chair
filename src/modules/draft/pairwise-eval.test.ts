/**
 * 历史「爆款 vs 扑街」成对盲排评测集生成器（短视频 Eval 第二层）测试。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Content } from "../../storage/local-store.js";
import type { PerformanceOutcome } from "../flywheel/outcome-schema.js";
import type { LinkDecision } from "../flywheel/outcome-links.js";
import type { ManualData } from "../flywheel/data-manual.js";
import { contentRef } from "../flywheel/work-metrics.js";
import { computeDossier } from "./account-dossier.js";
import { buildPairwiseEval } from "./pairwise-eval.js";
import { executeInsights } from "../../tools/insights.js";

const DAY1 = "2026-10-28T04:00:00Z";
const DAY2 = "2026-11-05T04:00:00Z";
const noManual: ManualData = { works: {}, leads: {} };

function mkContent(id: string, title: string, body: string): Content {
  return {
    id, title, body, platform: "douyin", status: "published", tags: [],
    createdAt: DAY1, updatedAt: DAY1, versions: [],
  } as unknown as Content;
}

function mkOutcome(id: string, publishedAt: string, views: number, follows: number, age31Plus: number): PerformanceOutcome {
  return {
    contentId: null, platform: "douyin", platformTitle: `标题-${id}`, publishedAt, metricDate: "2026-11-10",
    platformItemId: id, metrics: { views, follows, age31Plus },
    source: "auto", recordedAt: "2026-11-10T00:00:00Z", needsReview: false, reviewReasons: [],
  };
}

describe("buildPairwiseEval", () => {
  it("同定位期按时间相近配对，blind_pairs 彻底剥离数据指标，顺序确定性可复现", () => {
    const contents = [
      mkContent("c-win1", "爆款一", "昨天某大厂裁了半个研发部，老板其实算错了一笔账。"),
      mkContent("c-win2", "爆款二", "签 AI 外包之前，先问对方这三个验收问题。"),
      mkContent("c-flop1", "扑街一", "今天聊聊 AI 赋能企业数字化转型的三个维度。"),
      mkContent("c-flop2", "扑街二", "大模型时代已经到来，未来属于拥抱变化的人。"),
    ];
    const decisions: LinkDecision[] = [
      { id: "d1", at: DAY1, op: "link", works: ["douyin#w1"], contentId: "c-win1" },
      { id: "d2", at: DAY2, op: "link", works: ["douyin#w2"], contentId: "c-win2" },
      { id: "d3", at: DAY1, op: "link", works: ["douyin#f1"], contentId: "c-flop1" },
      { id: "d4", at: DAY2, op: "link", works: ["douyin#f2"], contentId: "c-flop2" },
    ];
    const dossier = computeDossier({
      outcomes: [
        mkOutcome("w1", DAY1, 80000, 1200, 62),
        mkOutcome("w2", DAY2, 60000, 900, 58),
        mkOutcome("f1", DAY1, 1500, 2, 18),
        mkOutcome("f2", DAY2, 1200, 1, 15),
      ],
      contents,
      refs: contents.map((c) => contentRef(c, null)),
      decisions,
      manual: noManual,
    });

    const pack1 = buildPairwiseEval(dossier, contents);
    const pack2 = buildPairwiseEval(dossier, contents);
    expect(pack1).toEqual(pack2);
    expect(pack1.total_pairs).toBe(2);
    expect(pack1.target_win_rate).toBe(0.8);

    // blind_pairs 不得泄漏任何数字指标、分数或日期
    const blindJson = JSON.stringify(pack1.blind_pairs);
    for (const leak of ["80000", "1200", "follows_per_10k", "age31Plus", "score", "2026-10-28"]) {
      expect(blindJson).not.toContain(leak);
    }
    // 答案表与题面一一对应且指向真正的赢家
    for (let i = 0; i < pack1.blind_pairs.length; i++) {
      const pair = pack1.blind_pairs[i];
      const ans = pack1.answer_key[i];
      expect(pair.pair_id).toBe(ans.pair_id);
      const chosen = ans.winner === "A" ? pair.a : pair.b;
      expect(chosen.title).toBe(ans.winner_meta.title);
      expect(chosen.text_source).toBe("body");
      expect(ans.score_gap).toBeGreaterThanOrEqual(0.15);
    }
  });

  it("autocrew_insights dossier 默认紧凑，传 focus='pairwise_eval' 返回盲排题库", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "insights-eval-"));
    try {
      const compact = await executeInsights({ action: "dossier", _dataDir: dir });
      expect(compact).toMatchObject({ ok: true, pairwise_eval_ready: { total_pairs: 0, target_win_rate: 0.8 } });
      expect(compact).not.toHaveProperty("pairwise_eval");

      const full = await executeInsights({ action: "dossier", focus: "pairwise_eval", _dataDir: dir });
      expect(full).toMatchObject({ ok: true, pairwise_eval: { total_pairs: 0, blind_pairs: [], answer_key: [] } });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
