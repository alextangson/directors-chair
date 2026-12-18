/**
 * start 返回的活资产（Harness v2 §3 第 1 项）：memory / feedback_stream / dossier / benchmarks_index / series / firsthand / progress。
 * 每一份读失败都变成可见的 error / warnings，不拦开写，也绝不静默当成空。
 */
import { getTopic, type Content } from "../storage/local-store.js";
import { isRealDraft } from "../storage/first-body-guard.js";
import { draftHash } from "../storage/draft-hash.js";
import { firsthandContext, seriesContext } from "../modules/draft/draft-context.js";
import { loadChecklist } from "../modules/draft/draft-final.js";
import { readReceipt } from "../modules/draft/memory-apply.js";
import { firsthandJudgments, readFounderMemory } from "../modules/draft/founder-memory.js";
import { buildFeedbackStream } from "../modules/draft/feedback-stream.js";
import { buildAccountDossier } from "../modules/draft/account-dossier.js";
import { listBenchmarks } from "../modules/benchmarks/store.js";
import { bodyHash, currentVersion, DRAFT_PLATFORM, summarizeTestReads, workbenchUrl } from "../modules/draft/draft-types.js";

type R = Record<string, unknown>;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const BENCHMARK_INDEX_LIMIT = 30;

async function safe<T>(label: string, fn: () => Promise<T>): Promise<T | { error: string }> {
  try { return await fn(); } catch (e) { return { error: `${label}读不了：${errText(e)}。如实告诉创始人，别当成没有` }; }
}

/** 定稿时提的记忆提案还没被创始人处理：工作台上等他勾 */
async function pendingMemory(c: Content, dataDir?: string): Promise<R | null> {
  const checklist = await loadChecklist(c.id, dataDir);
  const p = checklist?.memory_proposal;
  if (!p) return null;
  const receipt = await readReceipt(c.id, dataDir);
  const settled = receipt?.proposal_hash === p.proposal_hash;
  return { proposal_hash: p.proposal_hash, items: p.items.length, authorized: settled, ...(settled ? { statuses: receipt!.items } : {}) };
}

export async function progressOf(c: Content, dataDir?: string): Promise<R> {
  const real = await isRealDraft(c, dataDir);
  const checklist = await loadChecklist(c.id, dataDir);
  const reads = summarizeTestReads(c.draftPath?.testReads, bodyHash(c.body ?? ""));
  return {
    status: c.status,
    version: currentVersion(c),
    angle: c.draftPath?.angle ? { version: c.draftPath.angle.version, main_line: c.draftPath.angle.main_line, opening: c.draftPath.angle.opening, chain: c.draftPath.angle.chain } : null,
    needs_angle: !real && !c.draftPath?.angle,
    has_body: real,
    review_notes_for: (c.draftPath?.reviewNotes ?? []).map((n) => n.version),
    test_reads_for: reads.versions,
    test_reads: reads,
    final: checklist ? { prepared_for_current: checklist.draft_hash === draftHash(c), workbench: workbenchUrl(c.id) } : null,
    pending_memory_diff: await pendingMemory(c, dataDir).catch((e: unknown) => ({ error: errText(e) })),
  };
}

/** 本选题的一手材料 + 判断库里能当亲历的条目（active + public + firsthand） */
async function firsthandOf(c: Content, memory: Awaited<ReturnType<typeof readFounderMemory>> | { error: string }, inspiration: string | undefined, dataDir?: string): Promise<R> {
  const topic = c.topicId ? await getTopic(c.topicId, dataDir) : null;
  const own = await firsthandContext(topic, dataDir, inspiration);
  const judgments = "error" in memory ? [] : firsthandJudgments(memory);
  return { ...own.firsthand, public_firsthand_judgments: judgments, voice_refs: own.voice_refs };
}

export async function startContext(c: Content, inspiration: string | undefined, dataDir?: string): Promise<R> {
  const platform = c.platform || DRAFT_PLATFORM;
  const memory = await safe("我的说话", () => readFounderMemory(dataDir));
  const [feedback_stream, dossier, benchmarks_index, series, firsthand, progress] = await Promise.all([
    safe("近期改稿意见", () => buildFeedbackStream(platform, dataDir)),
    safe("账号成绩单", () => buildAccountDossier(dataDir)),
    safe("活爆款库", () => listBenchmarks({ limit: BENCHMARK_INDEX_LIMIT }, dataDir)),
    safe("同系列", () => seriesContext(c, dataDir)),
    safe("一手材料", () => firsthandOf(c, memory, inspiration, dataDir)),
    progressOf(c, dataDir),
  ]);
  return { memory, feedback_stream, dossier, benchmarks_index, series, firsthand, progress };
}
