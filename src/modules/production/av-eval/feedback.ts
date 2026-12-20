/**
 * 双向反哺闭环账本：
 * 1) `evals/cut-rejections.jsonl`：每次主人 `reject_cut` 自动追加一条不可变 Trace（原话 + 修改意见 + 当时门禁快照），
 *    供 `error-discovery` 定期聚类成新失败模式。
 * 2) `evals/polish-lessons.jsonl`：每次精修完一条视频（`approve_cut` 自动触发或 `autocrew_content action=record_polish_lesson` 主动记），
 *    沉淀本片踩坑清单、已验证有效的修法、建议更新的 Eval 题与剪辑 Skill 补丁，以及 Golden 回归正反样本。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getContent, getDataDir } from "../../../storage/local-store.js";
import { readProductionDocOrEmpty } from "../../../storage/production-store.js";
import type { Decision, Fact, ProductionDoc } from "../../../storage/production-types.js";
import { latestAvEvalCheck } from "./verdict.js";

export interface CutRejectionTrace {
  ts: string;
  content_id: string;
  title?: string;
  round: number;
  decision_id: string;
  cut_fact_id?: string;
  cut_sha: string;
  cut_path?: string;
  founder_words: string;
  note: string;
  av_eval_snapshot: {
    check_id: string;
    status: string;
    hard_blockers_failed: string[];
    report_path?: string;
  } | null;
  status: "unclassified" | "clustered" | "eval_added";
}

export interface PolishLessonRecord {
  ts: string;
  content_id: string;
  title?: string;
  round: number;
  source: "approve_cut_auto" | "agent_recorded";
  versions: string[];
  approved_cut_sha?: string;
  approved_cut_path?: string;
  pits_hit: string[];
  fixes_verified: string[];
  prior_rejections?: Array<{ at: string; founder_words?: string; note?: string; cut_sha?: string }>;
  eval_delta?: {
    first_status?: string;
    first_failed?: string[];
    latest_status?: string;
    latest_failed?: string[];
    latest_report_path?: string;
  };
  proposed_eval_updates: string[];
  proposed_skill_updates: string[];
  golden_samples_added: Array<{ shot: string; label: "Pass" | "Fail"; note?: string }>;
  applied_to_repo: boolean;
}

async function appendJsonl(filePath: string, record: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(record)}\n`, "utf8");
}

export function cutRejectionsPath(dataDir: string): string {
  return path.join(dataDir, "evals", "cut-rejections.jsonl");
}

export function polishLessonsPath(dataDir: string): string {
  return path.join(dataDir, "evals", "polish-lessons.jsonl");
}

/** 每次 reject_cut 落盘时自动沉淀到 `<dataDir>/evals/cut-rejections.jsonl` */
export async function appendCutRejection(
  dataDir: string,
  args: { contentId: string; title?: string; doc: ProductionDoc; decision: Decision; cutFact?: Fact },
): Promise<CutRejectionTrace> {
  const cutSha = args.decision.sha256 ?? args.cutFact?.sha256 ?? "";
  const latest = cutSha ? latestAvEvalCheck(args.doc, cutSha) : null;
  const trace: CutRejectionTrace = {
    ts: args.decision.at || new Date().toISOString(),
    content_id: args.contentId,
    ...(args.title ? { title: args.title } : {}),
    round: args.doc.round,
    decision_id: args.decision.id,
    ...(args.cutFact?.id || args.decision.fact_id ? { cut_fact_id: args.cutFact?.id ?? args.decision.fact_id } : {}),
    cut_sha: cutSha,
    ...(args.cutFact?.path ? { cut_path: args.cutFact.path } : {}),
    founder_words: args.decision.founder_words ?? args.decision.note ?? "",
    note: args.decision.note ?? "",
    av_eval_snapshot: latest
      ? {
          check_id: latest.id,
          status: latest.status,
          hard_blockers_failed: latest.hard_blockers_failed,
          ...(latest.report_path ? { report_path: latest.report_path } : {}),
        }
      : null,
    status: "unclassified",
  };
  await appendJsonl(cutRejectionsPath(dataDir), trace);
  return trace;
}

/** 成片 approve_cut 时若本轮经历过打回或多次迭代/Eval 演进，自动写入 `<dataDir>/evals/polish-lessons.jsonl` */
export async function appendApproveCutPolishLesson(
  dataDir: string,
  args: { contentId: string; title?: string; doc: ProductionDoc; decision: Decision; cutFact?: Fact },
): Promise<PolishLessonRecord | null> {
  const r = args.doc.round;
  const rejections = args.doc.decisions.filter((d) => d.round === r && d.type === "cut_reject");
  const cuts = args.doc.facts.filter((f) => f.round === r && f.kind === "cut" && f.state === "accepted");
  const checks = (args.doc.av_eval_checks ?? []).filter((c) => c.round === r);
  if (rejections.length === 0 && cuts.length <= 1 && checks.length === 0) return null;

  const firstCheck = checks[0];
  const lastCheck = checks.at(-1);
  const versions = [...new Set(checks.map((c) => c.version))];
  if (!versions.length) {
    versions.push(...cuts.map((_, i) => `v${String(i + 1).padStart(3, "0")}`));
  }

  const record: PolishLessonRecord = {
    ts: args.decision.at || new Date().toISOString(),
    content_id: args.contentId,
    ...(args.title ? { title: args.title } : {}),
    round: r,
    source: "approve_cut_auto",
    versions,
    ...(args.decision.sha256 ? { approved_cut_sha: args.decision.sha256 } : {}),
    ...(args.cutFact?.path ? { approved_cut_path: args.cutFact.path } : {}),
    pits_hit: rejections.map((d) => d.note || d.founder_words || "审片打回").filter(Boolean),
    fixes_verified: [],
    prior_rejections: rejections.map((d) => ({
      at: d.at,
      ...(d.founder_words ? { founder_words: d.founder_words } : {}),
      ...(d.note ? { note: d.note } : {}),
      ...(d.sha256 ? { cut_sha: d.sha256 } : {}),
    })),
    ...(firstCheck || lastCheck
      ? {
          eval_delta: {
            ...(firstCheck ? { first_status: firstCheck.status, first_failed: firstCheck.hard_blockers_failed } : {}),
            ...(lastCheck
              ? {
                  latest_status: lastCheck.status,
                  latest_failed: lastCheck.hard_blockers_failed,
                  ...(lastCheck.report_path ? { latest_report_path: lastCheck.report_path } : {}),
                }
              : {}),
          },
        }
      : {}),
    proposed_eval_updates: [],
    proposed_skill_updates: [],
    golden_samples_added: [],
    applied_to_repo: false,
  };
  await appendJsonl(polishLessonsPath(dataDir), record);
  return record;
}

function normalizeStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === "string" && v.trim()) {
    const s = v.trim();
    if (s.startsWith("[")) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
      } catch {
        // fall through to single item
      }
    }
    return [s];
  }
  return [];
}

function normalizeGoldenSamples(v: unknown): Array<{ shot: string; label: "Pass" | "Fail"; note?: string }> {
  let arr: unknown[] = [];
  if (Array.isArray(v)) {
    arr = v;
  } else if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      const parsed = JSON.parse(v.trim());
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const out: Array<{ shot: string; label: "Pass" | "Fail"; note?: string }> = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const shot = typeof rec.shot === "string" ? rec.shot.trim() : "";
    const label = rec.label === "Pass" || rec.label === "Fail" ? rec.label : null;
    if (!shot || !label) continue;
    const note = typeof rec.note === "string" && rec.note.trim() ? rec.note.trim() : undefined;
    out.push({ shot, label, ...(note ? { note } : {}) });
  }
  return out;
}

function unwrapAvEvalParams(params: Record<string, unknown>): Record<string, unknown> {
  const raw = params.av_eval;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return { ...params, ...(raw as Record<string, unknown>) };
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw.trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { ...params, ...(parsed as Record<string, unknown>) };
    } catch {
      // ignore malformed wrapper
    }
  }
  return params;
}

/** `autocrew_content action=record_polish_lesson`：每精修完一条视频主动沉淀踩坑与有效技法 */
export async function recordPolishLesson(rawParams: Record<string, unknown>): Promise<Record<string, unknown>> {
  const params = unwrapAvEvalParams(rawParams);
  const id = typeof params.content_id === "string" && params.content_id.trim()
    ? params.content_id.trim()
    : typeof params.id === "string" && params.id.trim()
      ? params.id.trim()
      : "";
  if (!id) return { ok: false, code: "bad_param", error: "record_polish_lesson 要带 content_id" };
  const dataDir = getDataDir(typeof params._dataDir === "string" ? params._dataDir : undefined);
  const content = await getContent(id, dataDir);
  if (!content || content.deletedAt) return { ok: false, code: "not_found", error: `找不到这篇稿（${id}）` };

  const pitsHit = normalizeStringArray(params.pits_hit);
  const fixesVerified = normalizeStringArray(params.fixes_verified);
  if (pitsHit.length === 0 && fixesVerified.length === 0) {
    return { ok: false, code: "bad_param", error: "record_polish_lesson 至少要填 pits_hit（踩坑）或 fixes_verified（已验证修法）" };
  }

  const doc = await readProductionDocOrEmpty(id, dataDir);
  const checks = (doc.av_eval_checks ?? []).filter((c) => c.round === doc.round);
  const firstCheck = checks[0];
  const lastCheck = checks.at(-1);
  const versions = normalizeStringArray(params.versions);
  const record: PolishLessonRecord = {
    ts: new Date().toISOString(),
    content_id: id,
    title: content.title,
    round: doc.round,
    source: "agent_recorded",
    versions: versions.length ? versions : [...new Set(checks.map((c) => c.version))],
    ...(lastCheck?.cut_sha ? { approved_cut_sha: lastCheck.cut_sha } : {}),
    pits_hit: pitsHit,
    fixes_verified: fixesVerified,
    ...(firstCheck || lastCheck
      ? {
          eval_delta: {
            ...(firstCheck ? { first_status: firstCheck.status, first_failed: firstCheck.hard_blockers_failed } : {}),
            ...(lastCheck
              ? {
                  latest_status: lastCheck.status,
                  latest_failed: lastCheck.hard_blockers_failed,
                  ...(lastCheck.report_path ? { latest_report_path: lastCheck.report_path } : {}),
                }
              : {}),
          },
        }
      : {}),
    proposed_eval_updates: normalizeStringArray(params.proposed_eval_updates),
    proposed_skill_updates: normalizeStringArray(params.proposed_skill_updates),
    golden_samples_added: normalizeGoldenSamples(params.golden_samples_added),
    applied_to_repo: false,
  };

  const filePath = polishLessonsPath(dataDir);
  await appendJsonl(filePath, record);
  return {
    ok: true,
    content_id: id,
    recorded: true,
    path: filePath,
    lesson: record,
    next_action: "精修复盘已写入 evals/polish-lessons.jsonl。可据此发起导演椅 Eval 题库与 personal-ip-video-loop Skill 增量迭代。",
  };
}
