/**
 * B-roll 与视听 Eval 门禁裁决（纯函数，镜像 sliver/verdict.ts）。
 *
 * 规则：
 * - 任一 Hard Blocker 为 Fail，或检查未跑成（unchecked）→ 拦，除非本轮同 cut_sha 已被创始人显式 waive_av_eval。
 * - 没有任何检查结果时：若项目已有 03-broll / 05-audio 资产（真实剪辑工程）→ 拦（av_eval_required），必须先跑 check_av_eval；
 *   若项目既无历史检查又无真实 B-roll/音频目录（纯文本/测试桩）→ not_applicable，放行。
 */
import type { AvEvalCheck, AvEvalItem, ProductionDoc } from "../../../storage/production-types.js";

export const AV_EVAL_NO_RESULT = "本版成片尚未跑过 B-roll 与视听 Eval 门禁检查（autocrew_content action=check_av_eval）";

export interface AvEvalVerdict {
  ok: boolean;
  code?: "av_eval_required" | "av_eval_blocked";
  missing?: string;
  check: AvEvalCheck | null;
  failedItems: AvEvalItem[];
  uncheckedItems: AvEvalItem[];
  reviewFlags: AvEvalItem[];
  waived: boolean;
  notApplicable?: boolean;
}

/** 本轮针对同一 cut_sha 最近一条检查记录 */
export function latestAvEvalCheck(doc: ProductionDoc, cutSha: string): AvEvalCheck | null {
  return [...(doc.av_eval_checks ?? [])].reverse().find((c) => c.round === doc.round && c.cut_sha === cutSha) ?? null;
}

/** 本轮针对同一 cut_sha 是否已有创始人显式放行（av_eval_waive） */
export function avEvalWaived(doc: ProductionDoc, cutSha: string): boolean {
  return doc.decisions.some((d) => d.type === "av_eval_waive" && d.round === doc.round && d.sha256 === cutSha);
}

/**
 * 门禁判定纯函数。
 * `requireCheck`：为 true 表示项目已存在 03-broll 或 05-audio 真实制作目录，缺检查结果一律拦。
 */
export function avEvalVerdict(
  doc: ProductionDoc,
  cutSha: string,
  opts: { requireCheck?: boolean } = {},
): AvEvalVerdict {
  const check = latestAvEvalCheck(doc, cutSha);
  const waived = avEvalWaived(doc, cutSha);
  if (!check) {
    if (waived) return { ok: true, check: null, failedItems: [], uncheckedItems: [], reviewFlags: [], waived: true };
    if (!opts.requireCheck) {
      return { ok: true, check: null, failedItems: [], uncheckedItems: [], reviewFlags: [], waived: false, notApplicable: true };
    }
    return {
      ok: false,
      code: "av_eval_required",
      missing: AV_EVAL_NO_RESULT,
      check: null,
      failedItems: [],
      uncheckedItems: [],
      reviewFlags: [],
      waived: false,
    };
  }

  const failedItems = check.items.filter((x) => x.severity === "hard_blocker" && x.verdict === "Fail");
  const uncheckedItems = check.items.filter((x) => x.severity === "hard_blocker" && x.verdict === "Unchecked");
  const reviewFlags = check.items.filter((x) => x.severity === "review_flag" && x.verdict !== "Pass");

  if (waived) {
    return { ok: true, check, failedItems, uncheckedItems, reviewFlags, waived: true };
  }
  if (check.status === "pass" && failedItems.length === 0 && uncheckedItems.length === 0) {
    return { ok: true, check, failedItems: [], uncheckedItems: [], reviewFlags, waived: false };
  }

  const ids = failedItems.map((x) => x.id);
  const missing = failedItems.length > 0
    ? `视听与 B-roll 硬门禁未通过（${failedItems.length} 项：${ids.join("、")}）`
    : check.reason
      ? `视听与 B-roll Eval 检查未跑成：${check.reason}`
      : `视听与 B-roll 硬门禁有 ${uncheckedItems.length} 项未完成校验（${uncheckedItems.map((x) => x.id).join("、")}）`;

  return {
    ok: false,
    code: "av_eval_blocked",
    missing,
    check,
    failedItems,
    uncheckedItems,
    reviewFlags,
    waived: false,
  };
}
