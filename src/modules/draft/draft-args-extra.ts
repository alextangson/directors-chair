/**
 * 自检、字符串列表这几样参数的归一（仓库约定：中转会把数组 / 对象变成字符串）。
 * 数组 → 用；像 JSON 的字符串 → 解析（修引号重试）；真解析不了才拒。返回 string = 拒绝原因；undefined = 没传。
 * 不是数组的绝不当空数组。
 */
import { maybeJson, UNPARSABLE } from "../publish/review-gate/plan.js";
import { TEST_READ_ROLES, type TestReadRecord, type TestReadRole } from "./draft-types.js";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const absent = (raw: unknown) => raw === undefined || raw === null || raw === "";

export type TestReadInput = Pick<TestReadRecord, "status" | "notes"> & { role: TestReadRole; model?: string };
const STATUSES = ["ok", "failed", "unsupported"];
const NOTES_MAX = 20_000;

function oneRead(raw: unknown, at: string): TestReadInput | string {
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return `${at} 看着是 JSON，但修过引号也解析不了`;
  if (!isObj(v)) return `${at} 要是对象 {role?, status: ok | failed | unsupported, notes, model?}`;
  const role = (v.role === undefined || v.role === null || v.role === "" ? "viewer" : v.role) as TestReadRole;
  if (!TEST_READ_ROLES.includes(role)) return `${at}.role 只能是 ${TEST_READ_ROLES.join(" / ")}`;
  if (typeof v.status !== "string" || !STATUSES.includes(v.status)) return `${at}.status 只能是 ok / failed / unsupported`;
  const notes = typeof v.notes === "string" ? v.notes : isObj(v.notes) || Array.isArray(v.notes) ? JSON.stringify(v.notes) : "";
  if (!notes.trim()) return `${at}.notes 必填：自检结果原文；失败或不支持就写原因`;
  const model = typeof v.model === "string" && v.model.trim() ? v.model.trim().slice(0, 80) : undefined;
  return { role, status: v.status as TestReadRecord["status"], notes: notes.slice(0, NOTES_MAX), ...(model ? { model } : {}) };
}

/** save.test_read：单个对象或数组 [{role, status, notes, model?}]；旧版 {status, notes} 记成 viewer */
export function parseTestRead(raw: unknown): TestReadInput[] | string | undefined {
  if (absent(raw)) return undefined;
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return "test_read 看着是 JSON，但修过引号也解析不了";
  const list = Array.isArray(v) ? v : [v];
  if (!list.length) return "test_read 是空数组：没做自检就不传";
  const out: TestReadInput[] = [];
  for (const [i, x] of list.entries()) {
    const r = oneRead(x, Array.isArray(v) ? `test_read[${i}]` : "test_read");
    if (typeof r === "string") return r;
    out.push(r);
  }
  return out;
}

/** 字符串列表（benchmark_ids / memory_refs）：数组、JSON 字符串、逗号分隔都收；元素不是字符串就拒 */
export function parseStringList(raw: unknown, name: string): string[] | string | undefined {
  if (absent(raw)) return undefined;
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return `${name} 看着是 JSON，但修过引号也解析不了`;
  if (typeof v === "string") return v.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return `${name} 要是字符串数组`;
  return [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))].slice(0, 20);
}
