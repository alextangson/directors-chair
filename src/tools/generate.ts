import { inheritCreativeTask } from "../modules/writing/creative-task.js";
/**
 * autocrew_generate — 进程内口播脚本生成工具（PRD §5 薄 loop 内层的宿主入口）。
 *
 * 调用生成管线（generate-script.ts），返回 {ok, data} 或 {ok, error}。
 * 引擎未配置的中文可执行提示必须原文透传，让用户知道如何修复。
 */
import { firstDraftRequestRefusal, inspectWritingReadiness, newDraftGate, writingContinueParams, writingReadinessFailure } from "./writing-readiness.js";
import { founderDirectionFor, meetingNext, newDraftAngleRefusal } from "../modules/research/angle-gate.js";
import { getDataDir } from "../storage/local-store.js";
import { Type } from "@sinclair/typebox";
import { generateScript } from "../modules/writing/generate-script.js";
import type { GeneratedScript, ScriptRequest } from "../modules/writing/generate-script.js";
import type { ClipboardPlatform } from "../modules/publish/clipboard-publisher.js";

// ─── Schema ───────────────────────────────────────────────────────────────────

export const generateSchema = Type.Object({
  action: Type.Unsafe<"script">({
    type: "string",
    enum: ["script"],
    description: "Generation action. Currently only 'script' is supported.",
  }),
  topic: Type.Optional(
    Type.String({ description: "Script topic (required for action=script)." }),
  ),
  platform: Type.Optional(
    Type.String({
      description:
        "Target platform (required for action=script). Valid values: douyin | xiaohongshu | wechat_mp | wechat_video | bilibili.",
    }),
  ),
  execution: Type.Optional(Type.Literal("engine", { description: "仅用户明确选择后台模型代写时传 engine；普通请求由宿主走 autocrew_draft 写" })),
  research_mode: Type.Optional(Type.Unsafe<"auto" | "provided">({ type: "string", enum: ["auto", "provided"] })),
  research: Type.Optional(
    Type.String({ description: "Optional research material to inject into the prompt." }),
  ),
  direction: Type.Optional(
    Type.String({ description: "创作者明确指定的本稿角度；优先于选中的立意卡。" }),
  ),
  requirements: Type.Optional(
    Type.String({ description: "创作者本次完整写作要求：受众、提纲、必写/禁写、篇幅、口吻与修改反馈。补充立意，不要混入 research。" }),
  ),
  topic_id: Type.Optional(
    Type.String({
      description:
        "MCP 必填：已准备的选题 id。没有立意时先 autocrew_draft start 建稿定立意，不允许裸写。",
    }),
  ),
});

// ─── Valid platforms ──────────────────────────────────────────────────────────

const VALID_PLATFORMS: ClipboardPlatform[] = [
  "douyin",
  "xiaohongshu",
  "wechat_mp",
  "wechat_video",
  "bilibili",
];

function isValidPlatform(p: string): p is ClipboardPlatform {
  return (VALID_PLATFORMS as string[]).includes(p);
}

// ─── Result types ─────────────────────────────────────────────────────────────

type GenerateSuccess = {
  ok: true;
  data: {
    contentId: string;
    title: string;
    body: string;
    hashtags: string[];
    violations: string[];
    gateFailures: string[];
    unverifiedNumbers: string[];
    blockedReason?: string;
    /** IA v4.2 §B5：本稿注入的个人规则数，draft 卡标注「越用越像你」 */
    rulesApplied: number;
    tokensUsed: number;
    writing_source: { kind: "engine" };
    review?: GeneratedScript["review"];
    quality_status: string;
    needs_attention: boolean;
  };
};

type GenerateFailure = { ok: false; error: string } & Record<string, unknown>;
type GenerateResult = GenerateSuccess | GenerateFailure;

// ─── Deps (for testability) ───────────────────────────────────────────────────

export interface GenerateDeps {
  generateScriptImpl?: (req: ScriptRequest, dataDir?: string) => Promise<GeneratedScript>;
}

/** A recovery step must preserve the same request, including user-supplied materials. 写稿主线是 autocrew_draft（Harness v2）。 */
function preparationHandoff(req: ScriptRequest): Record<string, unknown> {
  const continuation = writingContinueParams(req.topicId ?? "", req);
  const platform = req.platform ? { platform: req.platform } : {};
  if (req.topicId) return {
    continue_params: continuation,
    next_action: { tool: "autocrew_draft", params: { action: "start", topic_id: req.topicId, ...platform } },
  };
  delete continuation.topic_id;
  return {
    continue_params: continuation,
    next_action: { tool: "autocrew_draft", params: { action: "start", inspiration: req.topic, ...platform } },
    note: "按 write-script 技能用 autocrew_draft start 建稿（灵感即原始题目）；保留原始方向、要求与已有材料，不重新猜测调研方式。",
  };
}

/** Saving a draft or passing semantic review alone does not clear other checks. */
function generatedQualityStatus(result: GeneratedScript): string {
  if (result.needsEvidence) return "blocked";
  const review = result.review;
  if (!review || review.status === "skipped" || review.status === "stale") return "unreviewed";
  if (review.status === "failed" || review.issues.some((issue) => issue.severity === "blocker")) return "issues_remaining";
  const hasNotes = review.issues.length > 0 || (result.gateFailures?.length ?? 0) > 0
    || (result.violations?.length ?? 0) > 0 || (result.unverifiedNumbers?.length ?? 0) > 0;
  return hasNotes ? "passed_with_notes" : "passed";
}

// ─── Core execute ─────────────────────────────────────────────────────────────

export async function executeGenerate(
  params: Record<string, unknown>,
  deps: GenerateDeps = {},
): Promise<GenerateResult> {
  const action = params.action as string;

  if (action !== "script") {
    return { ok: false, error: `未知 action：${action}。当前支持：script` };
  }

  const topic = params.topic as string | undefined;
  if (!topic || topic.trim() === "") {
    return { ok: false, error: "缺少必填参数 topic：请提供脚本选题" };
  }

  const platformRaw = params.platform as string | undefined;
  if (!platformRaw || platformRaw.trim() === "") {
    return {
      ok: false,
      error: `缺少必填参数 platform。有效值：${VALID_PLATFORMS.join(" | ")}`,
    };
  }

  if (!isValidPlatform(platformRaw)) {
    return {
      ok: false,
      error: `无效 platform "${platformRaw}"。有效值：${VALID_PLATFORMS.join(" | ")}`,
    };
  }

  const dataDir = (params._dataDir as string) || undefined;

  let req: ScriptRequest = {
    topic: topic.trim(),
    platform: platformRaw,
    // 知识库检索已下沉到生成管线(runGeneration)统一做——这里再检索会让 MCP 路径双份注入
    research: (params.research as string) || undefined,
    ...(typeof params.direction === "string" ? { direction: params.direction } : {}),
    ...(typeof params.requirements === "string" ? { requirements: params.requirements } : {}),
    researchMode: params.research_mode as ScriptRequest["researchMode"],
    ...(typeof params.research_reason === "string" ? { researchReason: params.research_reason } : {}),
    ...(typeof params.skip_reason === "string" ? { angleSkipReason: params.skip_reason } : {}),
    // 简报注入与选题血缘都挂在 topicId 上——空串视为未提供，口径同桌面 IPC(ipc.ts)
    topicId: typeof params.topic_id === "string" ? params.topic_id.trim() || undefined : undefined,
  };

  // The MCP host must not silently replace itself with a configured engine.
  if (typeof params._host === "string") {
    if (params.execution !== "engine") return {
      ok: false, code: "host_writer_default",
      error: "默认由当前宿主写作：走 autocrew_draft（start → verify_quote → angle → save → prepare_final）；仅用户明确要后台代写时传 execution=engine。",
      ...preparationHandoff(req),
    };
    if (!req.topicId) return {
      ok: false, code: "topic_required",
      error: "后台代写也需要已准备的 topic_id；先用 autocrew_draft start 建稿并定立意，再保留 execution=engine 继续后台代写。",
      ...preparationHandoff(req),
      requested_execution: "engine",
    };
    const refused = await newDraftGate(req.topicId, req, getDataDir(dataDir));
    // 就绪检查是旧写稿链的状态机，它的下一步指向已退役的工具；读失败那种「先报原始错误」的下一步保留
    if (refused) return (refused.code === "angle_gate_read_failed" ? refused : { ...refused, next_action: meetingNext(req.topicId) }) as GenerateResult;
    const preparation = await inspectWritingReadiness(req.topicId, req, getDataDir(dataDir));
    if (!preparation.ready) return { ...writingReadinessFailure(preparation), next_action: meetingNext(req.topicId) };
    req = inheritCreativeTask(req, preparation.creativeTask);
  }
  // 选题会闸口：generate 每次都开新稿（不改已有稿），选题必须先由创始人定了角度（宿主路径已在上面判过）
  if (typeof params._host !== "string") {
    const refused = await newDraftAngleRefusal(req.topicId, dataDir);
    if (refused) return refused;
    // 没带方向而创始人最近一次是自定角度：沿用他那句（不让生成按「没有方向」写）
    if (!req.direction?.trim()) {
      const own = await founderDirectionFor(req.topicId, getDataDir(dataDir));
      if (own) req = { ...req, direction: own };
    }
    // 与 MCP 宿主路径同样按请求核：第一篇不许跳过，带来的方向必须是创始人自定的那句
    const mismatch = await firstDraftRequestRefusal(req.topicId, req, getDataDir(dataDir)).catch((err: unknown) =>
      ({ ok: false, code: "angle_gate_read_failed", error: err instanceof Error ? err.message : String(err) }));
    if (mismatch) return mismatch as GenerateResult;
  }
  const generateFn = deps.generateScriptImpl ?? generateScript;

  try {
    const result = await generateFn(req, dataDir);
    const qualityStatus = generatedQualityStatus(result);
    return {
      ok: true,
      data: {
        contentId: result.contentId,
        title: result.title,
        body: result.body,
        hashtags: result.hashtags,
        violations: result.violations,
        gateFailures: result.gateFailures ?? [],
        unverifiedNumbers: result.unverifiedNumbers ?? [],
        ...(result.blockedReason ? { blockedReason: result.blockedReason } : {}),
        rulesApplied: result.rulesApplied ?? 0,
        tokensUsed: result.tokensUsed,
        writing_source: { kind: "engine" },
        review: result.review,
        quality_status: qualityStatus,
        needs_attention: qualityStatus !== "passed",
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
