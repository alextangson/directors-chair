/**
 * 说明变短之后，流程守则由工具返回兜住（spec v1.3 M2）：被拒的调用若没自带 next_action，
 * 在 MCP 层补一个指向正确动作的 next_action；实在认不出就指向该工具的完整用法资源。
 * 只补不改：工具自己给了 next_action 的原样返回。
 */
import { TOOL_GUIDE_PREFIX } from "./tool-docs.js";

type Json = Record<string, unknown>;
interface Rule { tool: string; action?: string; match?: RegExp; next: Json }

const RULES: Rule[] = [
  { tool: "autocrew_draft", match: /要带 content_id|not_found/, next: { tool: "autocrew_draft", params: { action: "start" }, why: "先 start{inspiration} 建稿或 start{content_id} 接手，用它返回的 content_id / version 再调" } },
  { tool: "autocrew_draft", match: /要带 base_version/, next: { tool: "autocrew_draft", params: { action: "start" }, why: "base_version 是你最后读到的版本号：start{content_id} 读一次 version 再带上" } },
  { tool: "autocrew_draft", action: "save", match: /needs_angle/, next: { tool: "autocrew_draft", params: { action: "angle" }, why: "先出观点卡让创始人选，用 angle 记下（founder_words 照抄原话）再 save" } },
  { tool: "autocrew_draft", action: "verify_quote", match: /quote_not_found|quote_unverifiable|fetch_failed/, next: { tool: "autocrew_draft", params: { action: "verify_quote" }, why: "从原网页逐字复制 15–60 字原句再核；核不到就不写成事实" } },
  { tool: "autocrew_draft", action: "prepare_final", match: /bad_citations|unsourced_open/, next: { tool: "autocrew_draft", params: { action: "verify_quote" }, why: "没出处的事实句先 verify_quote 补证据，或删掉、改成判断（kind:judgment），再 prepare_final" } },
  { tool: "autocrew_editorial", match: /用户明确|确认/, next: { tool: "autocrew_editorial", why: "先向创作者确认，确认后带 user_confirmed:true 重调" } },
  { tool: "autocrew_video", action: "register", next: { tool: "autocrew_video", params: { action: "status" }, why: "先看 status：登记要用交接包里的 manifest_hash 等字段" } },
  { tool: "autocrew_publish", match: /pre_publish/, next: { tool: "autocrew_pre_publish", params: { action: "check" }, why: "先跑发布前检查，全过再发布" } },
];

/** autocrew_video report 的执行汇报必填字段（与 validateReport 同一份）：缺哪个就点名哪个 */
const REPORT_REQUIRED = ["request_id", "generation", "binding_revision", "session_id", "files", "result", "next_action"];

function reportGuide(args: Json): Json | null {
  const report = args.report && typeof args.report === "object" && !Array.isArray(args.report) ? (args.report as Json) : {};
  const missing = REPORT_REQUIRED.filter((k) => report[k] === undefined);
  return {
    resource: `${TOOL_GUIDE_PREFIX}autocrew_video`,
    ...(missing.length ? { missing } : {}),
    why: `report 的结构与每个字段的含义见完整用法资源（参数 report 一节）${missing.length ? `；这次缺：${missing.join("、")}` : "；字段类型或格式不对，照资源里的结构改"}`,
  };
}

export function withMisuseGuide(tool: string, args: Json, result: Json): Json {
  if (result.ok !== false || result.next_action !== undefined) return result;
  if (tool === "autocrew_video" && args.action === "report" && /report/.test(String(result.error ?? ""))) return { ...result, next_action: reportGuide(args) };
  const action = typeof args.action === "string" ? args.action : "";
  const text = `${String(result.error ?? "")} ${String(result.code ?? "")}`;
  const rule = RULES.find((r) => r.tool === tool && (!r.action || r.action === action) && (!r.match || r.match.test(text)));
  const next = rule?.next ?? { resource: `${TOOL_GUIDE_PREFIX}${tool}`, why: "看这个工具的完整用法后再调" };
  const params = { ...((next.params as Json | undefined) ?? {}), ...(typeof args.content_id === "string" ? { content_id: args.content_id } : {}), ...(typeof args.topic_id === "string" ? { topic_id: args.topic_id } : {}) };
  return { ...result, next_action: next.tool ? { ...next, params } : next };
}
