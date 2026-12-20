/**
 * B-roll 与视听 Eval 门禁执行与落盘（镜像 sliver/check.ts）。
 *
 * 调用 `skills/personal-ip-video-loop/scripts/av_eval_gate.py` 对当前成片跑 7 道 Code Eval（可选 --with-judge 跑 4 道单点二元 Judge），
 * 结果持久化到 `production.json -> av_eval_checks`（保留最近 30 条）与 `04-edit/<version>/av-eval-report.json`。
 */
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { contentRoot } from "../../../storage/content-project.js";
import { newId, readProductionDocOrEmpty } from "../../../storage/production-store.js";
import type { AvEvalCheck, AvEvalItem, Fact } from "../../../storage/production-types.js";
import { mutateProduction } from "../service.js";
import { currentCut, cutOf } from "../sliver/check.js";

const execFileAsync = promisify(execFile);
const KEEP = 30;

export interface AvEvalRunOptions {
  version?: string;
  cutPath?: string;
  structure?: "auto" | "checklist" | "narrative";
  withJudge?: boolean;
  judgeModel?: string;
  runner?: AvEvalScriptRunner;
}

export interface AvEvalRawReport {
  gate_version?: string;
  version?: string;
  cut_sha?: string | null;
  with_judge?: boolean;
  status?: "pass" | "fail" | "unchecked";
  hard_blockers_failed?: string[];
  hard_blockers_unchecked?: string[];
  review_flags?: string[];
  items?: AvEvalItem[];
  report_path?: string;
  reason?: string;
  checked_at?: string;
}

export type AvEvalScriptRunner = (args: {
  scriptPath: string;
  projectDir: string;
  cutPath?: string;
  version?: string;
  structure?: string;
  withJudge?: boolean;
  judgeModel?: string;
}) => Promise<AvEvalRawReport>;

/** 定位随仓库分发的 av_eval_gate.py（兼容 src/ 与 dist/ 运行路径） */
export async function resolveAvEvalScript(): Promise<string | null> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../../skills/personal-ip-video-loop/scripts/av_eval_gate.py"),
    path.resolve(here, "../../../../../skills/personal-ip-video-loop/scripts/av_eval_gate.py"),
    path.resolve(process.cwd(), "skills/personal-ip-video-loop/scripts/av_eval_gate.py"),
  ];
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // try next
    }
  }
  return null;
}

/** 真实剪辑工程判定：项目根下是否存在 03-broll 或 05-audio 目录 */
export async function hasProductionAvAssets(projectDir: string): Promise<boolean> {
  for (const sub of ["03-broll", "05-audio"]) {
    try {
      const st = await fs.stat(path.join(projectDir, sub));
      if (st.isDirectory()) return true;
    } catch {
      // ignore missing
    }
  }
  return false;
}

async function defaultRunner(args: Parameters<AvEvalScriptRunner>[0]): Promise<AvEvalRawReport> {
  const cliArgs = [args.scriptPath, "--project", args.projectDir];
  if (args.version) cliArgs.push("--version", args.version);
  if (args.cutPath) cliArgs.push("--cut", args.cutPath);
  if (args.structure) cliArgs.push("--structure", args.structure);
  if (args.withJudge) cliArgs.push("--with-judge");
  if (args.judgeModel) cliArgs.push("--judge-model", args.judgeModel);

  try {
    const { stdout } = await execFileAsync("python3", cliArgs, {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 300_000,
    });
    return JSON.parse(stdout) as AvEvalRawReport;
  } catch (err: unknown) {
    // av_eval_gate.py exits with code 1 when overall_pass is false while still writing valid JSON to stdout
    const e = err as { stdout?: string; stderr?: string; message?: string };
    if (typeof e.stdout === "string" && e.stdout.trim().startsWith("{")) {
      return JSON.parse(e.stdout) as AvEvalRawReport;
    }
    throw new Error(e.stderr?.trim() || e.message || "av_eval_gate.py failed");
  }
}

function makeFingerprint(cutSha: string, gateVersion: string, withJudge: boolean): string {
  return crypto.createHash("sha256").update(`${cutSha}|${gateVersion}|${withJudge ? "judge" : "code"}`).digest("hex").slice(0, 16);
}

function toAvEvalCheck(round: number, cutSha: string, raw: AvEvalRawReport, reportPath?: string): AvEvalCheck {
  const gateVersion = raw.gate_version ?? "1.0.0";
  const withJudge = Boolean(raw.with_judge);
  const items = Array.isArray(raw.items) ? raw.items : [];
  const failed = Array.isArray(raw.hard_blockers_failed)
    ? raw.hard_blockers_failed
    : items.filter((x) => x.severity === "hard_blocker" && x.verdict === "Fail").map((x) => x.id);
  const unchecked = Array.isArray(raw.hard_blockers_unchecked)
    ? raw.hard_blockers_unchecked
    : items.filter((x) => x.severity === "hard_blocker" && x.verdict === "Unchecked").map((x) => x.id);
  const flags = Array.isArray(raw.review_flags)
    ? raw.review_flags
    : items.filter((x) => x.severity === "review_flag" && x.verdict !== "Pass").map((x) => x.id);
  const status: AvEvalCheck["status"] = raw.status ?? (failed.length ? "fail" : unchecked.length ? "unchecked" : "pass");
  return {
    id: newId("ave"),
    round,
    cut_sha: cutSha,
    fingerprint: makeFingerprint(cutSha, gateVersion, withJudge),
    version: raw.version ?? "v001",
    gate_version: gateVersion,
    with_judge: withJudge,
    status,
    hard_blockers_failed: failed,
    hard_blockers_unchecked: unchecked,
    review_flags: flags,
    items,
    ...(raw.report_path || reportPath ? { report_path: raw.report_path ?? reportPath } : {}),
    ...(raw.reason ? { reason: raw.reason } : {}),
    checked_at: raw.checked_at ?? new Date().toISOString(),
  };
}

/** 扫描 `04-edit/vNNN/av-eval-report.json`，若已有与 cutSha 匹配的最新报告则直接吸收进 doc.av_eval_checks */
export async function ingestDiskAvEvalReport(contentId: string, dataDir: string, cutSha: string): Promise<AvEvalCheck | null> {
  const root = contentRoot(contentId, dataDir);
  const editDir = path.join(root, "04-edit");
  let entries: string[];
  try {
    entries = await fs.readdir(editDir);
  } catch {
    return null;
  }
  const versions = entries.filter((x) => /^v\d+$/.test(x)).sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const v of versions) {
    const rp = path.join(editDir, v, "av-eval-report.json");
    try {
      const raw = JSON.parse(await fs.readFile(rp, "utf8")) as AvEvalRawReport;
      if (raw.cut_sha === cutSha) {
        const doc = await readProductionDocOrEmpty(contentId, dataDir);
        const check = toAvEvalCheck(doc.round, cutSha, raw, rp);
        await persistAvEvalCheck(contentId, dataDir, check);
        return check;
      }
    } catch {
      // skip invalid or missing
    }
  }
  return null;
}

export async function persistAvEvalCheck(contentId: string, dataDir: string, check: AvEvalCheck): Promise<AvEvalCheck> {
  await mutateProduction(contentId, dataDir, (d) => {
    d.av_eval_checks = [...(d.av_eval_checks ?? []), check].slice(-KEEP);
    return {
      value: check,
      events: [{
        type: "av_eval_checked",
        detail: {
          check_id: check.id,
          cut_sha: check.cut_sha,
          status: check.status,
          hard_blockers_failed: check.hard_blockers_failed,
          review_flags: check.review_flags,
        },
      }],
    };
  });
  return check;
}

/**
 * 运行 B-roll 与视听 Eval 检查；若存在 accepted cut 则绑定其 cut_sha 并持久化到 production.json。
 */
export async function runAvEvalCheck(
  contentId: string,
  dataDir: string,
  cutSha?: string,
  opts: AvEvalRunOptions = {},
): Promise<AvEvalCheck> {
  const doc = await readProductionDocOrEmpty(contentId, dataDir);
  const root = contentRoot(contentId, dataDir);
  const cut: Fact | null = cutSha ? cutOf(doc, cutSha) : currentCut(doc);
  const effectiveSha = cutSha ?? cut?.sha256 ?? "pre_export";
  const cutPath = opts.cutPath ?? (cut?.path ? (path.isAbsolute(cut.path) ? cut.path : path.join(root, cut.path)) : undefined);
  const runner = opts.runner ?? defaultRunner;

  let raw: AvEvalRawReport;
  if (!opts.runner) {
    const scriptPath = await resolveAvEvalScript();
    if (!scriptPath) {
      const unchecked = toAvEvalCheck(doc.round, effectiveSha, {
        status: "unchecked",
        reason: "找不到 av_eval_gate.py 检查脚本",
        items: [],
      });
      if (cut?.sha256) await persistAvEvalCheck(contentId, dataDir, unchecked);
      return unchecked;
    }
    try {
      raw = await runner({
        scriptPath,
        projectDir: root,
        cutPath,
        version: opts.version,
        structure: opts.structure,
        withJudge: opts.withJudge,
        judgeModel: opts.judgeModel,
      });
    } catch (e: unknown) {
      raw = {
        status: "unchecked",
        reason: e instanceof Error ? e.message : String(e),
        items: [],
      };
    }
  } else {
    try {
      raw = await runner({
        scriptPath: "av_eval_gate.py",
        projectDir: root,
        cutPath,
        version: opts.version,
        structure: opts.structure,
        withJudge: opts.withJudge,
        judgeModel: opts.judgeModel,
      });
    } catch (e: unknown) {
      raw = {
        status: "unchecked",
        reason: e instanceof Error ? e.message : String(e),
        items: [],
      };
    }
  }

  const check = toAvEvalCheck(doc.round, cut?.sha256 ?? raw.cut_sha ?? effectiveSha, raw);
  if (cut?.sha256) {
    await persistAvEvalCheck(contentId, dataDir, check);
  }
  return check;
}
