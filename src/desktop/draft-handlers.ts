/**
 * 工作台上的薄路径定稿（会审 #1）：读定稿清单（含 agent 附的 Codex 审稿意见）、「定了」。
 * 「定了」只认浏览器会话（创始人本人点的）；令牌调用宿主也拿得到，一律拒——AI 不能批准稿件（09-29 批准伪造漏洞）。
 */
import { finalizeByFounder, finalPanel } from "../modules/draft/draft-finalize.js";
import { finalizeScript, finalState } from "../modules/draft/script-finalize.js";
import { resumeMemory, type MemoryInput } from "../modules/draft/memory-finalize.js";
import type { IpcHandler } from "./ipc.js";

const dirOf = (p: Record<string, unknown>) => (typeof p._dataDir === "string" && p._dataDir) || undefined;
const idOf = (p: Record<string, unknown>) => (typeof p.id === "string" ? p.id.trim() : "");
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const FOUNDER_ONLY_FINALIZE = "「定了」只能由创始人在工作台点；AI 宿主不能代点。把工作台链接交给创始人。";

const finalGet: IpcHandler = async (p, ctx) => {
  // 替换 / 删除条目的「改前」原文含创始人不公开的记忆：只给浏览器会话
  try { return await finalPanel(idOf(p), dirOf(p), { withBefore: ctx?.authMethod === "session" }); }
  catch (err) { return { ok: false, error: errText(err) }; }
};

/** 记忆勾选：expected_proposal_hash + apply_memory_ids；ids 传了但不是字符串数组 → 拒（不当空数组） */
function memoryOf(p: Record<string, unknown>): MemoryInput | string {
  const raw = p.apply_memory_ids;
  const hash = typeof p.expected_proposal_hash === "string" && p.expected_proposal_hash ? p.expected_proposal_hash : undefined;
  if (raw === undefined || raw === null) return { expectedProposalHash: hash };
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) return "apply_memory_ids 要是字符串数组";
  return { expectedProposalHash: hash, applyMemoryIds: raw };
}

const finalize: IpcHandler = async (p, ctx) => {
  if (ctx?.authMethod !== "session") return { ok: false, code: "founder_only", error: FOUNDER_ONLY_FINALIZE };
  const keep = Array.isArray(p.keep) ? p.keep.filter((k): k is string => typeof k === "string") : [];
  const memory = memoryOf(p);
  if (typeof memory === "string") return { ok: false, code: "bad_param", error: memory };
  try { return await finalizeByFounder(idOf(p), { draftHash: String(p.draft_hash ?? ""), keep, ...memory }, dirOf(p)); }
  catch (err) { return { ok: false, error: errText(err) }; }
};

const scriptState: IpcHandler = async (p) => {
  try { return await finalState(idOf(p), dirOf(p)); }
  catch (err) { return { ok: false, error: errText(err) }; }
};

/** 顶栏「定稿」：同样只认浏览器会话 */
const scriptFinalize: IpcHandler = async (p, ctx) => {
  if (ctx?.authMethod !== "session") return { ok: false, code: "founder_only", error: FOUNDER_ONLY_FINALIZE };
  const memory = memoryOf(p);
  if (typeof memory === "string") return { ok: false, code: "bad_param", error: memory };
  try { return await finalizeScript(idOf(p), { expectedBodyHash: String(p.expected_body_hash ?? ""), ...memory }, dirOf(p)); }
  catch (err) { return { ok: false, error: errText(err) }; }
};

/** 定稿后记忆没写完：只续跑已授权的 pending / failed 条目；同样只认浏览器会话 */
const applyMemory: IpcHandler = async (p, ctx) => {
  if (ctx?.authMethod !== "session") return { ok: false, code: "founder_only", error: FOUNDER_ONLY_FINALIZE };
  const memory = memoryOf(p);
  if (typeof memory === "string") return { ok: false, code: "bad_param", error: memory };
  try { return await resumeMemory(idOf(p), memory, dirOf(p)); }
  catch (err) { return { ok: false, error: errText(err) }; }
};

export const DRAFT_IPC_HANDLERS = {
  "script:final_get": scriptState,
  "script:finalize": scriptFinalize,
  "draft:final_get": finalGet,
  "draft:finalize": finalize,
  "draft:apply_memory": applyMemory,
} as const;
