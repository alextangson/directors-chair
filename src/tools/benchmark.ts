/**
 * autocrew_benchmark：活爆款库（Harness v2 §2 资产 ④）。add 入库 / list 紧凑索引（绝不带全文）/ get 单篇全文与拆解。
 * 参数来自模型、不可信：track_tags / metrics 可能被中转序列化成字符串，这里解析而不是拒。
 */
import { Type } from "@sinclair/typebox";
import { maybeJson, UNPARSABLE } from "../modules/publish/review-gate/plan.js";
import {
  addBenchmark, BENCHMARK_GOALS, BenchmarkError, getBenchmark, listBenchmarks, METRIC_KEYS,
  type BenchmarkGoal, type BenchmarkInput, type BenchmarkMetrics,
} from "../modules/benchmarks/store.js";

const ACTIONS = ["add", "list", "get"] as const;

export const BENCHMARK_DESCRIPTION =
  "活爆款库：add{title,transcript,hook_analysis?,structure_notes?,takeaway?,avoid?,url?,source_platform?,track_tags?,goal?:reach|leads|both,metrics?} 入库（拆解至少一条）；" +
  "list{tag?,goal?,query?,limit?} 只回紧凑索引（不含全文）；get{id} 按需读一篇全文与拆解。写稿时按题材挑 2–3 篇 get 精读，学结构和钩子，不抄句子。";

export const benchmarkSchema = Type.Object({
  action: Type.Unsafe<(typeof ACTIONS)[number]>({ type: "string", enum: [...ACTIONS] }),
  id: Type.Optional(Type.String({ description: "get：list 给的 id" })),
  title: Type.Optional(Type.String()),
  url: Type.Optional(Type.String()),
  source_platform: Type.Optional(Type.String()),
  track_tags: Type.Optional(Type.Unknown({ description: "字符串数组" })),
  goal: Type.Optional(Type.String({ description: "reach / leads / both" })),
  metrics: Type.Optional(Type.Unknown({ description: "{views?,likes?,shares?,favorites?,comments?,duration?}" })),
  hook_analysis: Type.Optional(Type.String()),
  structure_notes: Type.Optional(Type.String()),
  takeaway: Type.Optional(Type.String()),
  avoid: Type.Optional(Type.String()),
  transcript: Type.Optional(Type.String({ description: "add：原文或逐字转写" })),
  tag: Type.Optional(Type.String()),
  query: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })),
});

type R = Record<string, unknown>;
const fail = (code: string, error: string): R => ({ ok: false, code, error });
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function tagsOf(raw: unknown): string[] | string {
  if (raw === undefined || raw === null || raw === "") return [];
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return "track_tags 看着是 JSON，但修过引号也解析不了";
  if (typeof v === "string") return v.split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return "track_tags 要是字符串数组";
  return [...new Set((v as string[]).map((x) => x.trim()).filter(Boolean))].slice(0, 12);
}

function metricsOf(raw: unknown): BenchmarkMetrics | string {
  if (raw === undefined || raw === null || raw === "") return {};
  const v = maybeJson(raw);
  if (v === UNPARSABLE || typeof v !== "object" || v === null || Array.isArray(v)) return "metrics 要是对象 {views?, likes?, shares?, favorites?, comments?, duration?}";
  const out: BenchmarkMetrics = {};
  for (const k of METRIC_KEYS) {
    const x = (v as R)[k];
    if (x === undefined || x === null || x === "") continue;
    const n = typeof x === "string" ? Number(x) : x;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return `metrics.${k} 要是非负数字`;
    out[k] = n;
  }
  return out;
}

function inputOf(p: R): BenchmarkInput | string {
  const title = str(p.title), transcript = typeof p.transcript === "string" ? p.transcript.trim() : "";
  if (!title) return "add 要带 title";
  if (!transcript) return "add 要带 transcript（原文或逐字转写）";
  const [hook, structure, takeaway] = [str(p.hook_analysis), str(p.structure_notes), str(p.takeaway)];
  if (!hook && !structure && !takeaway) return "add 至少要带一条拆解：hook_analysis / structure_notes / takeaway";
  const goal = (str(p.goal) ?? "reach") as BenchmarkGoal;
  if (!BENCHMARK_GOALS.includes(goal)) return "goal 只能是 reach / leads / both";
  const tags = tagsOf(p.track_tags);
  if (typeof tags === "string") return tags;
  const metrics = metricsOf(p.metrics);
  if (typeof metrics === "string") return metrics;
  return { title, transcript, goal, track_tags: tags, metrics, ...(hook ? { hook_analysis: hook } : {}), ...(structure ? { structure_notes: structure } : {}),
    ...(takeaway ? { takeaway } : {}), ...(str(p.avoid) ? { avoid: str(p.avoid) } : {}), ...(str(p.url) ? { url: str(p.url) } : {}), ...(str(p.source_platform) ? { source_platform: str(p.source_platform) } : {}) };
}

export async function executeBenchmark(params: R): Promise<R> {
  const dataDir = str(params._dataDir);
  const action = String(params.action ?? "");
  try {
    if (action === "add") {
      const input = inputOf(params);
      if (typeof input === "string") return fail("bad_param", input);
      return { ok: true, ...await addBenchmark(input, dataDir) };
    }
    if (action === "list") {
      const limit = typeof params.limit === "number" ? params.limit : str(params.limit) ? Number(params.limit) : undefined;
      return { ok: true, ...await listBenchmarks({ tag: str(params.tag), goal: str(params.goal), query: str(params.query), limit: Number.isFinite(limit) ? limit : undefined }, dataDir) };
    }
    if (action === "get") {
      const id = str(params.id);
      if (!id) return fail("bad_param", "get 要带 id（list 给的）");
      return { ok: true, ...await getBenchmark(id, dataDir) };
    }
    return fail("bad_param", `未知动作：${action || "（空）"}；可用 ${ACTIONS.join(" / ")}`);
  } catch (e) {
    if (e instanceof BenchmarkError) return fail(e.code, e.message);
    return fail("storage_error", `爆款库读写失败：${e instanceof Error ? e.message : String(e)}`);
  }
}
