/**
 * 「定了」顺带写回记忆（Harness v2 §3 第 5 项；Codex #3、#4、B04/B05）。
 * 定稿前先核：提案完整性哈希重算 + expected_proposal_hash + 无未知/重复/冲突目标 ID；
 * 定稿锁内冻结授权集合（即使空选也落盘 authorized_ids: []），之后重复定稿只能按原集合续跑，不能二次授权。
 */
import { draftHash } from "../../storage/draft-hash.js";
import { getContent, type Content } from "../../storage/local-store.js";
import type { FinalChecklist } from "./draft-final.js";
import { applyMemoryProposal, freezeMemoryAuthorization, readReceipt } from "./memory-apply.js";
import { duplicateReplaceTarget, MemoryError, verifyProposalIntegrity } from "./memory-proposal.js";

type R = Record<string, unknown>;
export interface MemoryInput { expectedProposalHash?: string; applyMemoryIds?: string[] }

const fail = (code: string, error: string): R => ({ ok: false, code, error });

/** 定稿前的核对；null = 可以定 */
export function memoryPrecheck(c: Content, checklist: FinalChecklist | null, input: MemoryInput): R | null {
  const ids = input.applyMemoryIds ?? [];
  if (!ids.length) return null;
  const p = checklist?.memory_proposal;
  if (!p) return fail("no_proposal", "这篇没有记忆提案，却勾了要记的条目：刷新页面再定");
  const integrity = verifyProposalIntegrity(p, c.id, draftHash(c));
  if (integrity) return fail("proposal_corrupt", integrity);
  if (!input.expectedProposalHash || input.expectedProposalHash !== p.proposal_hash) {
    return fail("proposal_mismatch", "页面上的记忆提案和存着的不一样（重新出过清单）：刷新看一眼再勾");
  }
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) return fail("duplicate_ids", `勾选里有重复的条目：${[...new Set(dup)].join("、")}`);
  const unknown = ids.filter((x) => !p.items.some((i) => i.id === x));
  if (unknown.length) return fail("unknown_ids", `勾选里有提案外的条目：${unknown.join("、")}`);
  const dupTarget = duplicateReplaceTarget(p.items.filter((i) => ids.includes(i.id)));
  if (dupTarget) return fail("bad_memory_diff", dupTarget);
  return null;
}

/** 锁内冻结授权（定稿提交前调用；空勾选或新版无提案也会落盘当前 draftHash+finalizedAt 的空回执，隔离旧授权） */
export async function freezeBeforeFinalize(
  c: Content,
  checklist: FinalChecklist | null,
  input: MemoryInput,
  dataDir?: string,
  finalizedAt?: string,
): Promise<R | null> {
  const curHash = draftHash(c);
  const p = checklist?.memory_proposal;
  const validProposal = p && p.draft_hash === curHash ? p : null;
  if (!validProposal && input.applyMemoryIds?.length) {
    return fail("stale_proposal", "记忆提案已过期或不存在，拒绝定稿");
  }
  try {
    await freezeMemoryAuthorization({
      contentId: c.id,
      draftHash: curHash,
      finalizedAt,
      proposal: validProposal,
      expectedProposalHash: input.expectedProposalHash,
      applyIds: validProposal ? (input.applyMemoryIds ?? []) : [],
      dataDir,
    });
    return null;
  } catch (e) {
    if (e instanceof MemoryError) return fail(e.code, e.message);
    return fail("memory_freeze_failed", e instanceof Error ? e.message : String(e));
  }
}

/** 定稿已落盘之后写记忆：只跑与当前定稿身份匹配的已冻结授权（B04），错误不抛，进 memory_result */
export async function applyAfterFinalize(contentId: string, input: MemoryInput, dataDir?: string): Promise<R> {
  const c = await getContent(contentId, dataDir);
  const curHash = c ? draftHash(c) : undefined;
  const curFinalizedAt = c?.draftFinal?.finalizedAt;
  const receipt = await readReceipt(contentId, dataDir);
  const matchesCurrent = Boolean(
    receipt
    && (!curHash || !receipt.draft_hash || receipt.draft_hash === curHash)
    && (!curFinalizedAt || !receipt.finalized_at || receipt.finalized_at === curFinalizedAt),
  );
  if (!matchesCurrent || !receipt || receipt.authorized_ids.length === 0) {
    if (input.applyMemoryIds?.length) {
      return { skipped: true, applied: [], error: { code: "authorized_set_mismatch", message: "这篇当前定稿未授权记忆写入，不能重复定稿再追加勾选" } };
    }
    return { skipped: true, applied: [] };
  }
  try {
    return {
      ...await applyMemoryProposal({
        contentId,
        expectedProposalHash: input.expectedProposalHash ?? receipt.proposal_hash,
        expectedDraftHash: curHash,
        expectedFinalizedAt: curFinalizedAt,
        applyIds: input.applyMemoryIds,
        dataDir,
        resumeOnly: true,
      }),
    };
  } catch (e) {
    const code = e instanceof MemoryError ? e.code : "memory_write_failed";
    return { skipped: false, error: { code, message: e instanceof Error ? e.message : String(e) }, retry: "draft:apply_memory" };
  }
}

/** 已定稿重入：绝不允许首次空选或改稿重定后再执行旧授权（B04），只能续跑当前定稿已冻结的授权 */
export async function resumeAlreadyFinalized(contentId: string, input: MemoryInput, dataDir?: string): Promise<R> {
  const c = await getContent(contentId, dataDir);
  const curHash = c ? draftHash(c) : undefined;
  const curFinalizedAt = c?.draftFinal?.finalizedAt;
  const receipt = await readReceipt(contentId, dataDir);
  const ids = input.applyMemoryIds ?? [];
  const matchesCurrent = Boolean(
    receipt
    && (!curHash || !receipt.draft_hash || receipt.draft_hash === curHash)
    && (!curFinalizedAt || !receipt.finalized_at || receipt.finalized_at === curFinalizedAt),
  );
  if (!matchesCurrent || !receipt) {
    if (ids.length) return { skipped: true, applied: [], error: { code: "not_authorized", message: "这篇当前定稿没有授权记忆写入，重复定稿不能重新授权" } };
    return { skipped: true, applied: [] };
  }
  if (ids.length && (!input.expectedProposalHash || input.expectedProposalHash !== receipt.proposal_hash)) {
    return { skipped: true, applied: [], error: { code: "proposal_mismatch", message: "重复定稿的提案指纹和当前定稿冻结的不一致" } };
  }
  return applyAfterFinalize(contentId, { expectedProposalHash: receipt.proposal_hash, ...(ids.length ? { applyMemoryIds: ids } : {}) }, dataDir);
}

/** draft:apply_memory：只续跑当前定稿时已授权、还没写成（pending / failed）的条目，不接受换勾选或旧版定稿回执（B04） */
export async function resumeMemory(contentId: string, input: MemoryInput, dataDir?: string): Promise<R> {
  const c = await getContent(contentId, dataDir);
  if (!c) return fail("not_found", `稿件不存在：${contentId}`);
  if (!c.draftFinal) return fail("not_finalized", "这篇还没定稿：记忆只在「定了」时勾选写回，重试也只续跑定稿时勾的那几条");
  const curHash = draftHash(c);
  if (c.draftFinal.draftHash !== curHash) return fail("not_finalized", "定稿后正文已经改过，旧授权已作废，请重新定稿");
  try {
    const r = await applyMemoryProposal({
      contentId,
      expectedProposalHash: input.expectedProposalHash,
      expectedDraftHash: curHash,
      expectedFinalizedAt: c.draftFinal.finalizedAt,
      applyIds: input.applyMemoryIds,
      dataDir,
      resumeOnly: true,
    });
    return { ok: true, memory_result: r };
  } catch (e) {
    if (e instanceof MemoryError) return fail(e.code, e.message);
    throw e;
  }
}
