/**
 * autocrew_draft angle（Harness v2 §3 第 3 项；Codex #9）：记创始人选定的观点卡（含开头 15 秒和 1–16 行推进骨架）。
 * 不再锁 5 体裁手册、不再锁范文；genre 只是自由标签。
 * 选题上的 founderAngle 只由这个选题的第一篇稿写：派生稿、同选题已有别的真稿时，立意只记在这篇上，不覆写共享选题。
 * 可选 expected_angle_version：读到的立意版本和现在对不上就拒（防两个会话互相盖立意）。
 */
import { getTopic, listContents, saveTopic, type Content, type ContentTx } from "../storage/local-store.js";
import { isRealDraft } from "../storage/first-body-guard.js";
import { recordFounderAngle } from "../modules/research/angle-gate.js";
import { currentVersion, workbenchUrl, type DraftAngle } from "../modules/draft/draft-types.js";
import { fail, withVersion } from "./draft-version.js";
import { normalizeChain, type DraftArgs } from "./draft-args.js";

type R = Record<string, unknown>;
export const CHAIN_MAX = 16;

async function topicFor(c: Content, tx: ContentTx, dataDir?: string) {
  const existing = c.topicId ? await getTopic(c.topicId, dataDir) : null;
  if (existing && !existing.deletedAt) return existing;
  const topic = await saveTopic({ title: c.title, description: c.title, tags: [], source: "autocrew_draft" }, dataDir);
  await tx.write({ topicId: topic.id });
  return topic;
}

function angleRefusal(a: DraftArgs, chain: string[] | null): R | null {
  const missing = [["main_line", a.mainLine], ["for_whom", a.forWhom], ["opening", a.opening], ["why_viral", a.whyViral], ["founder_words", a.founderWords]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return fail("bad_param", `angle 缺：${missing.join("、")}。founder_words 照抄创始人选观点卡时的原话（说「你定」就记「你定」）`);
  if (!chain) return fail("bad_param", "chain 要是 1–16 行的数组（观点链 / 问题链 / 故事节拍），解析不了");
  if (chain.length < 1 || chain.length > CHAIN_MAX) return fail("bad_param", `chain 要 1–${CHAIN_MAX} 行，现在是 ${chain.length} 行`);
  if (typeof a.benchmarkIds === "string") return fail("bad_param", a.benchmarkIds);
  if (typeof a.memoryRefs === "string") return fail("bad_param", a.memoryRefs);
  return null;
}

const topicAngleLocks = new Map<string, Promise<unknown>>();
function withTopicAngleLock<T>(topicId: string, fn: () => Promise<T>): Promise<T> {
  const prev = topicAngleLocks.get(topicId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  topicAngleLocks.set(topicId, next.catch(() => undefined));
  return next;
}

/** 共享选题的 founderAngle 该不该由这篇写（B15）：派生稿不写；同选题已有别的真稿、或已有别的空白稿先占了共享立意时，不覆写 */
async function ownsTopicAngle(c: Content, topic: { id: string; founderAngle?: { ownerContentId?: string } }, dataDir?: string): Promise<boolean> {
  if (c.derivedFrom) return false;
  // R2-S01：本稿就是现有共享立意的所有者时，允许继续更新共享立意（即使同选题已有其他空白稿各自记了稿内立意）
  if (topic.founderAngle?.ownerContentId) return topic.founderAngle.ownerContentId === c.id;
  for (const x of await listContents(dataDir)) {
    if (x.id === c.id || x.topicId !== topic.id || x.deletedAt) continue;
    if (await isRealDraft(x, dataDir)) return false;
    if (x.draftPath?.angle?.founder_words?.trim()) return false;
  }
  return true;
}

function buildAngle(a: DraftArgs, prev: DraftAngle | undefined, chain: string[]): DraftAngle {
  const list = (v: DraftArgs["benchmarkIds"]) => (Array.isArray(v) && v.length ? v : undefined);
  const extra = { genre: a.genre, pillar: a.pillar, goal: a.goal, chosen_option: a.chosenOption, benchmark_ids: list(a.benchmarkIds), memory_refs: list(a.memoryRefs) };
  return {
    version: (prev?.version ?? 0) + 1, main_line: a.mainLine!, for_whom: a.forWhom!, opening: a.opening!, why_viral: a.whyViral!, chain, founder_words: a.founderWords!,
    ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)), at: new Date().toISOString(),
  };
}

export async function draftAngle(a: DraftArgs): Promise<R> {
  const chain = normalizeChain(a.chain);
  const refused = angleRefusal(a, chain);
  if (refused) return refused;
  return withVersion(a, async (c, tx) => {
    const prev = c.draftPath?.angle;
    if (a.expectedAngleVersion !== undefined && a.expectedAngleVersion !== (prev?.version ?? 0)) {
      return fail("angle_version_conflict", `你读到的立意是第 ${a.expectedAngleVersion} 版，现在是第 ${prev?.version ?? 0} 版（别的会话刚改过）：重新 start 看一眼再定`, { latest_angle: prev ?? null });
    }
    // 派生稿跟源视频的选题走：不建题、不换题、不写共享立意
    const topic = c.derivedFrom ? null : await topicFor(c, tx, a.dataDir);
    let shared = false;
    if (topic) {
      const ok = await withTopicAngleLock(topic.id, async () => {
        const latestTopic = (await getTopic(topic.id, a.dataDir)) ?? topic;
        shared = await ownsTopicAngle(c, latestTopic, a.dataDir);
        if (!shared) return true;
        return Boolean(await recordFounderAngle(latestTopic, a.mainLine!, a.founderWords!, a.dataDir, c.id));
      });
      if (!ok) return fail("angle_failed", "立意没记上：选题记录写不进去");
    }
    const angle = buildAngle(a, prev, chain!);
    await tx.write({ draftPath: { ...c.draftPath!, angle } });
    const hasBody = await isRealDraft(c, a.dataDir);
    const next = hasBody ? "已经有正文：按新观点卡改正文再 save" : "按选定的观点卡（开头 15 秒 + 推进骨架）写全文，再 save";
    return { ok: true, angle_version: angle.version, version: currentVersion(c), topic_angle_updated: shared,
      ...(shared ? {} : { topic_angle_note: c.derivedFrom ? "派生稿：立意只记在这篇上，不改源选题" : "同选题已有别的稿：立意只记在这篇上，不覆写选题上的立意" }),
      workbench_url: workbenchUrl(c.id), next_action: { note: next } };
  });
}
