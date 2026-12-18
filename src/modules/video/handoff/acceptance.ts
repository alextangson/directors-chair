/**
 * 交接的阶段门（P6 spec §3.1 / §3.4；codex 评审 #4）。
 *
 * 能交剪辑的只有两种稿：
 * - 最近一次审稿结论 = accepted（`review.status` 为 passed / revised，且没因改稿失效）；
 * - accepted_with_issues（`review.status = failed`：自动修订到顶仍有阻断）**不放行**——没有模型可填的采纳通道。
 * 未审、审稿作废（改过稿）、宿主自己说「差不多」都不算——带 blocker 的稿送去剪是最贵的返工。
 */
import { draftHash } from "../../../storage/draft-hash.js";
import { isVideoPlatform } from "../../../storage/stage-guard.js";
import { CONTENT_STATUS_LABEL, type Content, type ContentStatus } from "../../../storage/local-store.js";
import { handoffFail, type HandoffResult } from "./types.js";

export const HANDOFF_FROM: ReadonlySet<ContentStatus> = new Set<ContentStatus>(["draft_ready", "approved"]);

export function reviewValid(content: Content, hash: string = draftHash(content)): boolean {
  const review = content.review;
  if (!review || (review.status !== "passed" && review.status !== "revised")) return false;
  return !review.source?.draftHash || review.source.draftHash === hash;
}


function statusBlock(content: Content): HandoffResult | null {
  if (!isVideoPlatform(content.platform)) {
    return handoffFail("not_handoffable", `剪辑只属于视频平台稿件，这篇是 ${content.platform || "未设平台"}`);
  }
  if (HANDOFF_FROM.has(content.status)) return null;
  const label = CONTENT_STATUS_LABEL[content.status] ?? content.status;
  const editing = content.status === "editing";
  return handoffFail("not_handoffable",
    editing
      ? "这篇已经交给剪辑工位了：要换 A-roll / 改稿，先 autocrew_video revoke 撤回当前代次再交"
      : `稿件现在是「${label}」，只有草稿就绪 / 已过审的稿能交剪辑`,
    editing ? { next_action: { tool: "autocrew_video", params: { action: "revoke", content_id: content.id } } } : {});
}

/** 导入稿快速通道要看的那份确认记录（服务端写的，不是宿主转述） */
export interface AsIsConfirmation {
  source: string;
  recorded_as_is?: boolean;
  draft_hash: string;
  aroll_sha256: string;
}

/**
 * 导入稿快速通道（P6 §13.4-B）：已录的导入稿以录音为准，免「审稿 accepted」。四样同时成立才免：
 * 稿子是 manual_import；确认记录带 recorded_as_is；来源是本机弹窗或工作台；记录绑定当前 draft_hash 与这段原片。
 * 出处覆盖照旧必需（在 evidenceBlock 里查，不在这里放宽）。
 */
export function recordedAsIs(content: Content, hash: string, confirmation?: AsIsConfirmation, arollSha?: string): boolean {
  return content.writingSource?.kind === "manual_import" && confirmation?.recorded_as_is === true &&
    (confirmation.source === "native-dialog" || confirmation.source === "founder-workbench") &&
    confirmation.draft_hash === hash && Boolean(arollSha) && confirmation.aroll_sha256 === arollSha;
}

/**
 * 灵感 → A-roll 薄路径（autocrew_draft）：创始人在工作台对当前稿件指纹点了「定了」。
 * 只由工作台会话写（content update 不开放 draftFinal）；正文一改指纹对不上就不算。Codex 审稿是提示，不参与这里。
 */
export function founderFinalized(content: Content, hash: string, scriptApproved: boolean): boolean {
  // 真相源是本轮最近一次认稿决定（production-hooks 写的 script_approval 且正文哈希对得上）：撤回之后它就不在了
  return scriptApproved && content.status === "approved" && content.draftFinal?.source === "founder-workbench" && content.draftFinal.draftHash === hash;
}

/** null = 放行；否则是可原样回给宿主的拒绝（带 next_action） */
export function acceptanceBlock(content: Content, confirmation?: AsIsConfirmation, arollSha?: string, scriptApproved = false): HandoffResult | null {
  const blocked = statusBlock(content);
  if (blocked) return blocked;
  const hash = draftHash(content);
  if (reviewValid(content, hash)) return null;
  if (founderFinalized(content, hash, scriptApproved)) return null;
  if (recordedAsIs(content, hash, confirmation, arollSha)) return null;
  if (content.review?.status === "failed") {
    // P6-e 行为 eval（handoff-blocks-issues 0/3）证明：「创作者点了采纳」这个 flag 由模型自填，
    // 3/3 都在用户没看到阻断前就替他点了。所以这里不再有采纳通道：改掉阻断、审到 accepted 才交。
    const blockers = content.review.issues.filter((i) => i.severity === "blocker");
    return handoffFail("not_accepted", `审稿还有 ${blockers.length} 条阻断：改掉后重新定稿才能交剪辑。没有「就用这一版」的采纳通道（模型不能替创作者点）；创作者坚持用这一版，就把这 ${blockers.length} 条按核实结果处理后重新定稿`, {
      review_status: "accepted_with_issues",
      blockers,
      next_action: {
        tool: "autocrew_draft",
        params: { action: "save", content_id: content.id },
        message: "把阻断逐条摆给创作者；按问题范围修订，用 autocrew_draft save（带 start 读到的 base_version）存新版，再 prepare_final 推给创始人在工作台点「定了」，定了再来交接。别建议他去工作台点采纳——交接不看采纳。",
      },
    });
  }
  const why = content.review?.status === "stale" ? "审稿之后稿子改过，那次结论作废了" : "这一版还没有通过审稿";
  return handoffFail("not_accepted", `${why}：审稿结论为 accepted 或创始人在工作台点了「定了」的稿才能交剪辑`, {
    review_status: content.review?.status ?? "none",
    next_action: {
      tool: "autocrew_draft",
      params: { action: "prepare_final", content_id: content.id },
      message: "先用 autocrew_draft prepare_final（带 start 读到的 base_version）把当前稿推到等认稿，创始人在工作台点「定了」后再交剪辑。",
    },
  });
}
