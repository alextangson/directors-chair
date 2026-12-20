import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostPolicy } from "../../../../mcp/host-policy.js";
import { HUMAN_WRITE } from "../../../storage/first-body-guard.js";
import { readProductionDocOrEmpty } from "../../../storage/production-store.js";
import { emptyProductionDoc, type AvEvalCheck } from "../../../storage/production-types.js";
import { executeContentSave } from "../../../tools/content-save.js";
import { executeReviewInbox } from "../../../tools/review-inbox.js";
import { founderDecision } from "../decisions.js";
import { founderApprove, makeEnv, projectRoot, put, record, videoContent, waiveSliverCheck, type Env } from "../testkit.js";
import { persistAvEvalCheck, type AvEvalRawReport } from "./check.js";
import { cutRejectionsPath, polishLessonsPath } from "./feedback.js";
import { checkAvEval } from "./self-check.js";
import { avEvalVerdict } from "./verdict.js";

let env: Env | null = null;
afterEach(async () => {
  await env?.cleanup();
  env = null;
});

function makePassReport(cutSha: string): AvEvalRawReport {
  return {
    gate_version: "1.0.0",
    version: "v001",
    cut_sha: cutSha,
    with_judge: false,
    status: "pass",
    hard_blockers_failed: [],
    hard_blockers_unchecked: [],
    review_flags: [],
    items: [
      { id: "CE-01", name: "真实 Motion 动效达标", failure_mode: "FM-1", severity: "hard_blocker", verdict: "Pass" },
      { id: "CE-02", name: "禁用 Python 合成 BGM", failure_mode: "FM-3", severity: "hard_blocker", verdict: "Pass" },
    ],
  };
}

function makeFailReport(cutSha: string): AvEvalRawReport {
  return {
    gate_version: "1.0.0",
    version: "v001",
    cut_sha: cutSha,
    with_judge: false,
    status: "fail",
    hard_blockers_failed: ["CE-01", "CE-02"],
    hard_blockers_unchecked: [],
    review_flags: [],
    items: [
      {
        id: "CE-01",
        name: "真实 Motion 动效达标",
        failure_mode: "FM-1",
        severity: "hard_blocker",
        verdict: "Fail",
        offending: [{ clip: "race.mp4", static_ratio: 0.871, max_static_hold_s: 6.0 }],
        fix_hint: "重做静态 PPT 片段，加入真实连续动作与贴纸微动效。",
      },
      {
        id: "CE-02",
        name: "禁用 Python 合成 BGM",
        failure_mode: "FM-3",
        severity: "hard_blocker",
        verdict: "Fail",
        offending: [{ synth_script: "05-audio/v001/compose.py" }],
        fix_hint: "改用真实生成配乐 MP3。",
      },
    ],
  };
}

describe("avEvalVerdict pure logic", () => {
  it("blocks when requireCheck=true and no check exists, passes when notApplicable", () => {
    const doc = emptyProductionDoc();
    expect(avEvalVerdict(doc, "sha1", { requireCheck: true })).toMatchObject({ ok: false, code: "av_eval_required" });
    expect(avEvalVerdict(doc, "sha1", { requireCheck: false })).toMatchObject({ ok: true, notApplicable: true });
  });

  it("blocks on failed hard blocker and allows explicit av_eval_waive for matching cut_sha only", () => {
    const doc = emptyProductionDoc();
    const failedCheck: AvEvalCheck = {
      id: "ave-1",
      round: 1,
      cut_sha: "sha-bad",
      fingerprint: "fp-1",
      version: "v001",
      gate_version: "1.0.0",
      with_judge: false,
      status: "fail",
      hard_blockers_failed: ["CE-01"],
      hard_blockers_unchecked: [],
      review_flags: [],
      items: [{ id: "CE-01", name: "动效", failure_mode: "FM-1", severity: "hard_blocker", verdict: "Fail" }],
      checked_at: "2026-12-20T00:00:00.000Z",
    };
    doc.av_eval_checks = [failedCheck];
    expect(avEvalVerdict(doc, "sha-bad", { requireCheck: true })).toMatchObject({ ok: false, code: "av_eval_blocked" });

    // Waive for a DIFFERENT sha does not unblock sha-bad
    doc.decisions.push({ id: "dec-1", type: "av_eval_waive", round: 1, at: "2026-12-20T00:01:00.000Z", source: "founder", sha256: "sha-other" });
    expect(avEvalVerdict(doc, "sha-bad", { requireCheck: true })).toMatchObject({ ok: false, code: "av_eval_blocked" });

    // Waive for sha-bad unblocks it
    doc.decisions.push({ id: "dec-2", type: "av_eval_waive", round: 1, at: "2026-12-20T00:02:00.000Z", source: "founder", sha256: "sha-bad" });
    expect(avEvalVerdict(doc, "sha-bad", { requireCheck: true })).toMatchObject({ ok: true, waived: true });
  });
});

describe("av-eval gate & feedback flywheel integration", () => {
  it("Codex host policy allows check_av_eval and record_polish_lesson", () => {
    expect(hostPolicy("codex", "autocrew_content", { action: "check_av_eval" })).toEqual({ ok: true });
    expect(hostPolicy("codex", "autocrew_content", { action: "record_polish_lesson" })).toEqual({ ok: true });
  });

  it("blocks mark_ready when 03-broll exists without check or when check fails, unblocks on pass or waive_av_eval", async () => {
    env = await makeEnv({ enabled: true });
    const c = await videoContent(env, "企业错题库测试");
    await founderApprove(env, c.id);
    const root = projectRoot(env, c.id);
    await fs.mkdir(path.join(root, "03-broll", "renders", "v001"), { recursive: true });
    const cutFile = await put(path.join(root, "07-delivery", "v001", "企业错题库测试-v001.mp4"), "fake-mp4-bytes-v1");
    const cutRec = await record(env, { content_id: c.id, kind: "cut", path: cutFile, request_id: "cut-v1" });
    expect(cutRec.ok).toBe(true);
    const doc0 = await readProductionDocOrEmpty(c.id, env.dir);
    const cutFact = doc0.facts.find((f) => f.id === cutRec.fact_id)!;

    // 1. Before running check_av_eval, mark_ready is hard-blocked (av_eval_required)
    const blockedReq = await executeContentSave({
      _provenance: HUMAN_WRITE, _dataDir: env.dir, _host: "codex", action: "mark_ready", content_id: c.id, fact_id: cutFact.id,
    }) as Record<string, unknown>;
    expect(blockedReq).toMatchObject({ ok: false, code: "av_eval_required" });

    // 2. Run checkAvEval with failing mock runner -> persists check & mark_ready returns av_eval_blocked with failed_details
    const failRes = await checkAvEval(
      { _dataDir: env.dir, content_id: c.id, version: "v001" },
      { runner: async () => makeFailReport(cutFact.sha256!) },
    );
    expect(failRes).toMatchObject({ ok: true, status: "fail", overall_pass: false, hard_blockers_failed: ["CE-01", "CE-02"] });

    const blockedFail = await executeContentSave({
      _provenance: HUMAN_WRITE, _dataDir: env.dir, _host: "codex", action: "mark_ready", content_id: c.id, fact_id: cutFact.id,
    }) as Record<string, unknown>;
    expect(blockedFail).toMatchObject({ ok: false, code: "av_eval_blocked", hard_blockers_failed: ["CE-01", "CE-02"] });
    expect(Array.isArray(blockedFail.failed_details)).toBe(true);

    // 3. Founder explicitly waives via review_inbox action=waive_av_eval -> mark_ready now succeeds
    const badWaive = await executeReviewInbox({ _dataDir: env.dir, _host: "codex", action: "waive_av_eval", content_id: c.id });
    expect(badWaive).toMatchObject({ ok: false, code: "founder_words_required" });

    const okWaive = await executeReviewInbox({
      _dataDir: env.dir, _host: "codex", action: "waive_av_eval", content_id: c.id, sha256: cutFact.sha256, founder_words: "这版特例放行，先给我看",
    });
    expect(okWaive.ok).toBe(true);

    const readyAfterWaive = await executeContentSave({
      _provenance: HUMAN_WRITE, _dataDir: env.dir, _host: "codex", action: "mark_ready", content_id: c.id, fact_id: cutFact.id,
    }) as Record<string, unknown>;
    expect(readyAfterWaive).toMatchObject({ ok: true, marked: true });
  });

  it("ingests matching 04-edit/vNNN/av-eval-report.json on disk automatically during mark_ready", async () => {
    env = await makeEnv({ enabled: true });
    const c = await videoContent(env, "盘上报告自动吸收测试");
    await founderApprove(env, c.id);
    const root = projectRoot(env, c.id);
    await fs.mkdir(path.join(root, "03-broll"), { recursive: true });
    const cutFile = await put(path.join(root, "07-delivery", "v001", "盘上报告自动吸收测试-v001.mp4"), "fake-mp4-bytes-pass");
    const cutRec = await record(env, { content_id: c.id, kind: "cut", path: cutFile, request_id: "cut-pass-1" });
    const doc0 = await readProductionDocOrEmpty(c.id, env.dir);
    const cutFact = doc0.facts.find((f) => f.id === cutRec.fact_id)!;

    // Write passing report on disk matching cut_sha
    const repPath = path.join(root, "04-edit", "v001", "av-eval-report.json");
    await fs.mkdir(path.dirname(repPath), { recursive: true });
    await fs.writeFile(repPath, JSON.stringify(makePassReport(cutFact.sha256!)), "utf8");

    const ready = await executeContentSave({
      _provenance: HUMAN_WRITE, _dataDir: env.dir, _host: "codex", action: "mark_ready", content_id: c.id, fact_id: cutFact.id,
    }) as Record<string, unknown>;
    expect(ready).toMatchObject({ ok: true, marked: true });
  });

  it("appends cut-rejections.jsonl on reject_cut, polish-lessons.jsonl on approve_cut, and supports record_polish_lesson with stringified arrays", async () => {
    env = await makeEnv({ enabled: true });
    const c = await videoContent(env, "飞轮沉淀测试");
    await founderApprove(env, c.id);
    const root = projectRoot(env, c.id);
    const cut1File = await put(path.join(root, "07-delivery", "v001", "飞轮沉淀测试-v001.mp4"), "cut-v1-bytes");
    const cut1Rec = await record(env, { content_id: c.id, kind: "cut", path: cut1File, request_id: "cut-fly-1" });
    const doc1 = await readProductionDocOrEmpty(c.id, env.dir);
    const cut1 = doc1.facts.find((f) => f.id === cut1Rec.fact_id)!;

    await persistAvEvalCheck(c.id, env.dir, {
      id: "ave-v1", round: 1, cut_sha: cut1.sha256!, fingerprint: "fp1", version: "v001", gate_version: "1.0.0",
      with_judge: false, status: "pass", hard_blockers_failed: [], hard_blockers_unchecked: [], review_flags: [],
      items: [], report_path: "04-edit/v001/av-eval-report.json", checked_at: new Date().toISOString(),
    });

    // Founder rejects v001 -> writes evals/cut-rejections.jsonl
    const rej = await founderDecision(c.id, "reject_cut", {
      fact_id: cut1.id, sha256: cut1.sha256, note: "00:58 买新车比喻处漏插 B-roll",
    }, env.dir);
    expect(rej.ok).toBe(true);

    const rejLines = (await fs.readFile(cutRejectionsPath(env.dir), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(rejLines).toHaveLength(1);
    expect(rejLines[0]).toMatchObject({
      content_id: c.id,
      cut_sha: cut1.sha256,
      note: "00:58 买新车比喻处漏插 B-roll",
      status: "unclassified",
      av_eval_snapshot: { check_id: "ave-v1", status: "pass" },
    });

    // Record v002 cut, pass av-eval, waive sliver (no ChatCut in temp env), approve_cut -> auto writes evals/polish-lessons.jsonl
    const cut2File = await put(path.join(root, "07-delivery", "v002", "飞轮沉淀测试-v002.mp4"), "cut-v2-bytes");
    const cut2Rec = await record(env, { content_id: c.id, kind: "cut", path: cut2File, request_id: "cut-fly-2" });
    const doc2 = await readProductionDocOrEmpty(c.id, env.dir);
    const cut2 = doc2.facts.find((f) => f.id === cut2Rec.fact_id)!;
    await waiveSliverCheck(env, c.id, cut2.sha256!);
    const appr = await founderDecision(c.id, "approve_cut", { fact_id: cut2.id, sha256: cut2.sha256 }, env.dir);
    expect(appr.ok).toBe(true);

    // Also test explicit autocrew_content action=record_polish_lesson with stringified JSON arrays (relay quirk)
    const recLesson = await executeContentSave({
      _provenance: HUMAN_WRITE,
      _dataDir: env.dir,
      _host: "codex",
      action: "record_polish_lesson",
      content_id: c.id,
      versions: JSON.stringify(["v001", "v002"]),
      pits_hit: JSON.stringify(["00:58 买新车比喻漏插 B-roll"]),
      fixes_verified: JSON.stringify(["补做买新车实景拼贴 B-roll + 真实配乐"]),
      proposed_eval_updates: JSON.stringify(["强化 JE-04 强比喻检测"]),
      proposed_skill_updates: JSON.stringify(["在 four-gate-workflow.md 加入比喻核对项"]),
      golden_samples_added: JSON.stringify([{ shot: "S07-买新车", label: "Fail", note: "13.4s 裸讲" }]),
    }) as Record<string, unknown>;
    expect(recLesson).toMatchObject({ ok: true, recorded: true });

    const lessonLines = (await fs.readFile(polishLessonsPath(env.dir), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(lessonLines).toHaveLength(2);
    expect(lessonLines[0]).toMatchObject({ content_id: c.id, source: "approve_cut_auto", applied_to_repo: false });
    expect(lessonLines[0].pits_hit).toContain("00:58 买新车比喻处漏插 B-roll");
    expect(lessonLines[1]).toMatchObject({
      content_id: c.id,
      source: "agent_recorded",
      versions: ["v001", "v002"],
      pits_hit: ["00:58 买新车比喻漏插 B-roll"],
      fixes_verified: ["补做买新车实景拼贴 B-roll + 真实配乐"],
      golden_samples_added: [{ shot: "S07-买新车", label: "Fail", note: "13.4s 裸讲" }],
    });
  });
});
