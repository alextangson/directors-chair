/**
 * `autocrew_content action=check_av_eval`（镜像 sliver/self-check.ts）：
 * 剪辑 Agent 导出前 / mark_ready 前运行 7 道确定性 Code Eval（可选 with_judge=true 加跑 4 道单点二元 Judge）。
 * 若本轮已有 accepted 成片，检查结果同步绑定 cut_sha 落盘到 production.json -> av_eval_checks，供 mark_ready 硬门禁读取。
 */
import { getContent, getDataDir } from "../../../storage/local-store.js";
import { isVideoPlatform } from "../../../storage/stage-guard.js";
import { runAvEvalCheck, type AvEvalScriptRunner } from "./check.js";

type R = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");

const NEXT_PASS = "B-roll 与视听 Eval 全部 Hard Blocker 通过：可以导出并执行 mark_ready 送审。";
const NEXT_FAIL = "存在 Hard Blocker 未通过：请按每项 offending 列表与 fix_hint 逐项修复后重跑 check_av_eval，全部通过后再 mark_ready。";
const NEXT_UNCHECKED = "视听 Eval 未跑成：按 reason 补齐分轨/coverage.json 或依赖后重跑 check_av_eval；实在无法检查时如实向创始人申请 waive_av_eval。";

function unwrapAvEvalParams(params: R): R {
  const raw = params.av_eval;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...params, ...(raw as R) };
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { ...params, ...(parsed as R) };
    } catch {
      // ignore malformed wrapper
    }
  }
  return params;
}

export async function checkAvEval(
  rawParams: R,
  deps?: { runner?: AvEvalScriptRunner },
): Promise<R> {
  const params = unwrapAvEvalParams(rawParams);
  const id = str(params.content_id) || str(params.id);
  if (!id) return { ok: false, code: "bad_param", error: "check_av_eval 要带 content_id" };
  const dataDir = getDataDir(params._dataDir as string | undefined);
  const content = await getContent(id, dataDir);
  if (!content || content.deletedAt) return { ok: false, code: "not_found", error: `找不到这篇稿（${id}）` };
  if (!isVideoPlatform(content.platform)) return { ok: false, code: "not_video", error: "图文稿没有成片，不查 B-roll 与视听 Eval" };

  const version = str(params.version) || undefined;
  const cutPath = str(params.path) || undefined;
  const rawStruct = str(params.structure);
  const structure = rawStruct === "checklist" || rawStruct === "narrative" ? rawStruct : "auto";
  const withJudge = params.with_judge === true || params.with_judge === "true";
  const judgeModel = str(params.judge_model) || undefined;
  const cutSha = str(params.cut_sha) || undefined;

  const check = await runAvEvalCheck(id, dataDir, cutSha, {
    version,
    cutPath,
    structure,
    withJudge,
    judgeModel,
    runner: deps?.runner,
  });

  const failedDetails = check.items
    .filter((x) => x.verdict !== "Pass")
    .map((x) => ({
      id: x.id,
      name: x.name,
      severity: x.severity,
      verdict: x.verdict,
      offending: x.offending ?? [],
      ...(x.critique ? { critique: x.critique } : {}),
      ...(x.reason ? { reason: x.reason } : {}),
      ...(x.fix_hint ? { fix_hint: x.fix_hint } : {}),
    }));

  return {
    ok: true,
    content_id: id,
    check_id: check.id,
    cut_sha: check.cut_sha,
    version: check.version,
    status: check.status,
    overall_pass: check.status === "pass",
    hard_blockers_failed: check.hard_blockers_failed,
    hard_blockers_unchecked: check.hard_blockers_unchecked,
    review_flags: check.review_flags,
    failed_details: failedDetails,
    items: check.items,
    ...(check.report_path ? { report_path: check.report_path } : {}),
    ...(check.reason ? { reason: check.reason } : {}),
    next_action: check.status === "pass" ? NEXT_PASS : check.status === "fail" ? NEXT_FAIL : NEXT_UNCHECKED,
  };
}
