/**
 * 把创始人勾选的记忆提案写回 `我的说话/`（Harness v2 §3；Codex #4、B04/B05/B07/B08）。
 *
 * - 按规范化后的记忆根目录串行（进程内互斥 + 跨进程锁文件）：两篇稿同时定稿不会互相覆盖；
 * - 锁内重读 draft-final.json 里的提案，调用 verifyProposalIntegrity 重算完整提案哈希并核 expected_proposal_hash；
 * - 定稿提交前（freezeMemoryAuthorization）就冻结 proposal_hash + authorized_ids（空勾选也落盘），
 *   防止首次空选后重复定稿重新授权，或定稿与首次写回执之间崩溃丢授权；
 * - 按文件在内存中完整算出整批候选正文，复核删除/新增后净数量 ≤ 15、禁止批内复用刚删除 ID，
 *   提交前重新读取真实磁盘基线哈希（防中途被外部人工修改覆盖），最后整文件原子提交一次并记录 intent_hash。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { assertDataDirWritable } from "../../storage/storage-roots.js";
import { contentFile, isMissing } from "../../storage/content-project.js";
import { writeJsonAtomicMkdir } from "../../storage/json-atomic.js";
import { MAX_TASTE_ITEMS, parseTaste, readIfExists, resolveMemoryRoot, sha256, targetFile, type MemoryTarget } from "./founder-memory.js";
import { duplicateReplaceTarget, FILE_OF, MemoryError, verifyProposalIntegrity, type MemoryDiffItem, type MemoryDiffProposal } from "./memory-proposal.js";
import { renderMemoryItem } from "./memory-render.js";
import { loadChecklist } from "./draft-final.js";

export const RECEIPT_FILE = "memory-apply.json";
export type ItemStatus = "pending" | "applied" | "conflict" | "failed";
export interface ReceiptItem { status: ItemStatus; at: string; error?: string; intent_hash?: string }
export interface MemoryReceipt {
  proposal_hash: string;
  /** B04：回执绑定本次定稿的正文指纹与定稿代次，撤回改稿重新定稿后旧授权一律失效 */
  draft_hash?: string;
  finalized_at?: string;
  authorized_ids: string[];
  authorized_at: string;
  /** 每份文件「现在应该是」的哈希：起点是提案基线，每写成一批更新一次 */
  file_hashes: Partial<Record<MemoryTarget, string>>;
  items: Record<string, ReceiptItem>;
}
export interface MemoryResult {
  proposal_hash: string;
  skipped: boolean;
  items: Array<{ id: string; target: string; op: string; status: ItemStatus; error?: string }>;
  applied: string[];
  conflicts: string[];
  failed: string[];
}

const locks = new Map<string, Promise<unknown>>();
const LOCK_STALE_MS = 60_000;
const LOCK_WAIT_MS = 5_000;

async function acquireFileLock(lockFile: string): Promise<() => Promise<void>> {
  const dir = path.dirname(lockFile);
  await fs.mkdir(dir, { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    try {
      const h = await fs.open(lockFile, "wx");
      await h.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
      await h.close();
      return async () => { await fs.unlink(lockFile).catch(() => undefined); };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const st = await fs.stat(lockFile).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        await fs.unlink(lockFile).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new MemoryError("memory_lock_busy", "另一处正在写入记忆目录，请稍后重试");
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

function withRootLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(root);
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(async () => {
    const release = await acquireFileLock(path.join(key, ".memory-write.lock"));
    try { return await fn(); } finally { await release(); }
  }, async () => {
    const release = await acquireFileLock(path.join(key, ".memory-write.lock"));
    try { return await fn(); } finally { await release(); }
  });
  locks.set(key, next.catch(() => undefined));
  return next;
}

export async function readReceipt(contentId: string, dataDir?: string): Promise<MemoryReceipt | null> {
  try { return JSON.parse(await fs.readFile(contentFile(contentId, dataDir, RECEIPT_FILE), "utf8")) as MemoryReceipt; }
  catch (e) { if (isMissing(e)) return null; throw e; }
}
const writeReceipt = (contentId: string, r: MemoryReceipt, dataDir?: string) => writeJsonAtomicMkdir(contentFile(contentId, dataDir, RECEIPT_FILE), r);

export interface ApplyInput {
  contentId: string;
  expectedProposalHash?: string;
  expectedDraftHash?: string;
  expectedFinalizedAt?: string;
  applyIds?: string[];
  dataDir?: string;
  resumeOnly?: boolean;
}

function checkIds(p: MemoryDiffProposal, ids: string[]): void {
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) throw new MemoryError("duplicate_ids", `勾选里有重复的条目：${[...new Set(dup)].join("、")}`);
  const unknown = ids.filter((x) => !p.items.some((i) => i.id === x));
  if (unknown.length) throw new MemoryError("unknown_ids", `勾选里有提案外的条目：${unknown.join("、")}`);
  const chosen = p.items.filter((i) => ids.includes(i.id));
  const dupTarget = duplicateReplaceTarget(chosen);
  if (dupTarget) throw new MemoryError("bad_memory_diff", dupTarget);
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * 在定稿事务提交前冻结授权集合（B04）：
 * - 即使空勾选或新版定稿没有有效提案，也落盘绑定当前 draftHash + finalizedAt 的空授权回执，
 *   彻底隔离上一版定稿遗留的旧授权（防撤回改稿重定后旧删除操作悄悄执行）。
 */
export async function freezeMemoryAuthorization(opts: {
  contentId: string;
  draftHash: string;
  finalizedAt?: string;
  proposal: MemoryDiffProposal | null;
  expectedProposalHash?: string;
  applyIds?: string[];
  dataDir?: string;
}): Promise<MemoryReceipt> {
  const ids = opts.applyIds ?? [];
  const at = opts.finalizedAt ?? new Date().toISOString();
  if (!opts.proposal) {
    if (ids.length) throw new MemoryError("stale_proposal", "当前正文没有有效记忆提案，拒绝授权写入");
    const emptyReceipt: MemoryReceipt = {
      proposal_hash: "",
      draft_hash: opts.draftHash,
      finalized_at: at,
      authorized_ids: [],
      authorized_at: at,
      file_hashes: {},
      items: {},
    };
    await writeReceipt(opts.contentId, emptyReceipt, opts.dataDir);
    return emptyReceipt;
  }
  const integrity = verifyProposalIntegrity(opts.proposal, opts.contentId, opts.draftHash);
  if (integrity) throw new MemoryError("proposal_corrupt", integrity);
  if (ids.length) {
    if (!opts.expectedProposalHash || opts.expectedProposalHash !== opts.proposal.proposal_hash) {
      throw new MemoryError("proposal_mismatch", "页面上的记忆提案和存着的不一样（重新出过清单）：刷新看一眼再勾");
    }
    checkIds(opts.proposal, ids);
  }
  const prior = await readReceipt(opts.contentId, opts.dataDir);
  if (
    prior
    && prior.proposal_hash === opts.proposal.proposal_hash
    && (!prior.draft_hash || prior.draft_hash === opts.draftHash)
    && (!prior.finalized_at || !opts.finalizedAt || prior.finalized_at === opts.finalizedAt)
  ) {
    if (!sameSet(ids, prior.authorized_ids)) {
      throw new MemoryError("authorized_set_mismatch", "这份提案已经按另一组勾选授权过：不能换勾选，只能续跑原来那几条");
    }
    return prior;
  }
  const receipt: MemoryReceipt = {
    proposal_hash: opts.proposal.proposal_hash,
    draft_hash: opts.draftHash,
    finalized_at: at,
    authorized_ids: ids,
    authorized_at: at,
    file_hashes: { ...opts.proposal.target_hashes },
    items: Object.fromEntries(ids.map((id) => [id, { status: "pending" as const, at }])),
  };
  await writeReceipt(opts.contentId, receipt, opts.dataDir);
  return receipt;
}

/** 锁内：取提案、重算完整性哈希、核对授权回执与当前定稿身份（B04/B05） */
async function authorize(input: ApplyInput): Promise<{ proposal: MemoryDiffProposal; receipt: MemoryReceipt }> {
  const proposal = (await loadChecklist(input.contentId, input.dataDir))?.memory_proposal;
  if (!proposal) throw new MemoryError("no_proposal", "这篇没有记忆提案（prepare_final 没带 memory_diff）");
  const integrity = verifyProposalIntegrity(proposal, input.contentId, input.expectedDraftHash);
  if (integrity) throw new MemoryError("proposal_corrupt", integrity);
  if (!input.expectedProposalHash || proposal.proposal_hash !== input.expectedProposalHash) {
    throw new MemoryError("proposal_mismatch", "页面上的记忆提案和存着的不一样（重新出过清单）：刷新看一眼再勾");
  }
  const prior = await readReceipt(input.contentId, input.dataDir);
  const sameFinal = Boolean(
    prior
    && prior.proposal_hash === proposal.proposal_hash
    && (!input.expectedDraftHash || !prior.draft_hash || prior.draft_hash === input.expectedDraftHash)
    && (!input.expectedFinalizedAt || !prior.finalized_at || prior.finalized_at === input.expectedFinalizedAt),
  );
  const sameProposal = sameFinal ? prior : null;
  if (input.resumeOnly) {
    if (!sameProposal) throw new MemoryError("not_authorized", "这份提案还没在当前定稿时勾选过（或已因改稿重定作废）：重试只能续跑当前定稿已授权的条目");
    if (input.applyIds !== undefined && !sameSet(input.applyIds, sameProposal.authorized_ids)) {
      throw new MemoryError("authorized_set_mismatch", "重试不能换勾选：只续跑定稿时勾的那几条");
    }
    return { proposal, receipt: sameProposal };
  }
  const ids = input.applyIds ?? [];
  checkIds(proposal, ids);
  if (sameProposal) {
    if (!sameSet(ids, sameProposal.authorized_ids)) {
      throw new MemoryError("authorized_set_mismatch", "这份提案已经按另一组勾选授权过：不能换勾选，只能续跑原来那几条");
    }
    return { proposal, receipt: sameProposal };
  }
  const at = new Date().toISOString();
  const receipt: MemoryReceipt = {
    proposal_hash: proposal.proposal_hash,
    authorized_ids: ids,
    authorized_at: at,
    file_hashes: { ...proposal.target_hashes },
    items: Object.fromEntries(ids.map((id) => [id, { status: "pending" as const, at }])),
  };
  await writeReceipt(input.contentId, receipt, input.dataDir);
  return { proposal, receipt };
}

const runnable = (r: MemoryReceipt, id: string) => r.items[id]?.status === "pending" || r.items[id]?.status === "failed";

/** 品味按整批净结果卡上限：现有 − 删 + 加 */
function tasteOverCap(text: string | null, items: MemoryDiffItem[]): string | null {
  const now = text ? parseTaste(text).length : 0;
  const net = now + items.filter((i) => i.op === "add").length - items.filter((i) => i.op === "remove").length;
  return net > MAX_TASTE_ITEMS ? `品味与避坑现有 ${now} 条，这批写完是 ${net} 条，超过上限 ${MAX_TASTE_ITEMS}：没写。请创始人先合并或删掉旧条，再重试` : null;
}

interface FileRun { contentId: string; dataDir?: string; root: string; proposal: MemoryDiffProposal; receipt: MemoryReceipt }

/**
 * 整文件批量计算 + 提交前复核磁盘真实基线（B07/B08）：
 * - 先把同一文件所有待办条目在内存中演算出完整候选内容；
 * - 校验删除/新增不复用同批刚删 ID、且最终品味条目数 ≤ MAX_TASTE_ITEMS；
 * - 落盘前再读一次真实磁盘哈希，若中途被外部编辑器改动则整批记 conflict 不覆盖；
 * - 落盘前把整批 intent_hash 写进回执，崩溃后重试发现磁盘已是 intent_hash 即全部认 applied，零重复追加。
 */
async function runFile(ctx: FileRun, key: MemoryTarget, items: MemoryDiffItem[]): Promise<void> {
  const { receipt } = ctx;
  const markMany = async (ids: string[], status: ItemStatus, extra: Partial<ReceiptItem> = {}) => {
    const at = new Date().toISOString();
    for (const id of ids) receipt.items[id] = { status, at, ...extra };
    await writeReceipt(ctx.contentId, receipt, ctx.dataDir);
  };
  const file = await targetFile(ctx.root, key);
  const diskBefore = await readIfExists(file.path);
  const cur = diskBefore === null ? "absent" : sha256(diskBefore);

  // 崩溃恢复：上次整批文件已写入、回执未更新
  const alreadyCommitted = items.filter((i) => receipt.items[i.id]?.intent_hash && receipt.items[i.id]?.intent_hash === cur);
  if (alreadyCommitted.length) {
    receipt.file_hashes[key] = cur;
    await markMany(alreadyCommitted.map((i) => i.id), "applied", { intent_hash: cur });
  }
  const todo = items.filter((i) => !alreadyCommitted.some((a) => a.id === i.id));
  if (!todo.length) return;

  const expected = receipt.file_hashes[key] ?? ctx.proposal.target_hashes[key];
  if (cur !== expected) {
    await markMany(todo.map((i) => i.id), "conflict", { error: "这份文件在提案之后被改过：没覆盖，请创始人看一眼再手动加" });
    return;
  }

  const dupTarget = duplicateReplaceTarget(todo);
  if (dupTarget) {
    await markMany(todo.map((i) => i.id), "failed", { error: dupTarget });
    return;
  }

  if (key === "taste") {
    const capError = tasteOverCap(diskBefore, todo);
    if (capError) {
      await markMany(todo.map((i) => i.id), "failed", { error: capError });
      return;
    }
  }

  // 禁止同批新增复用本批刚删除的编号（B08）
  const forbiddenIds = new Set<string>(todo.filter((i) => i.op === "remove" && i.replaces_id).map((i) => i.replaces_id!));
  const render = { contentId: ctx.contentId, contentTitle: ctx.proposal.content_title, date: new Date().toISOString().slice(0, 10), forbiddenIds };
  let candidate = diskBefore;
  const succeeded: MemoryDiffItem[] = [];
  for (const item of todo) {
    try {
      candidate = renderMemoryItem(candidate, item, render);
      succeeded.push(item);
    } catch (e) {
      await markMany([item.id], "failed", { error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (!succeeded.length || candidate === null) return;

  // 实际渲染后再次复核品味净上限（B08）
  if (key === "taste") {
    const finalCount = parseTaste(candidate).length;
    if (finalCount > MAX_TASTE_ITEMS) {
      await markMany(succeeded.map((i) => i.id), "failed", { error: `品味与避坑写完实际为 ${finalCount} 条，超过上限 ${MAX_TASTE_ITEMS}：未写入` });
      return;
    }
  }

  // B07：先准备 pending/intent_hash 回执与临时文件，在真正 rename 替换目标文件前做最后一次磁盘基线复核；
  // 若外部人工在回执提交期间改过文件，直接记 conflict 并删除临时文件，不覆盖人工修改。
  const after = sha256(candidate);
  await markMany(succeeded.map((i) => i.id), "pending", { intent_hash: after });
  const tmpFile = `${file.path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.mkdir(path.dirname(file.path), { recursive: true });
    await fs.writeFile(tmpFile, candidate, "utf8");
    const diskCheck = await readIfExists(file.path);
    const checkHash = diskCheck === null ? "absent" : sha256(diskCheck);
    if (checkHash !== cur) {
      await fs.unlink(tmpFile).catch(() => undefined);
      await markMany(succeeded.map((i) => i.id), "conflict", { error: "这份文件在写入前刚被外部修改：没覆盖，请创始人看一眼再手动加" });
      return;
    }
    await fs.rename(tmpFile, file.path);
  } catch (e) {
    await fs.unlink(tmpFile).catch(() => undefined);
    await markMany(succeeded.map((i) => i.id), "failed", { error: `写不进去：${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  receipt.file_hashes[key] = after;
  await markMany(succeeded.map((i) => i.id), "applied", { intent_hash: after });
}

function summarize(proposal: MemoryDiffProposal, receipt: MemoryReceipt): MemoryResult {
  const items = receipt.authorized_ids.map((id) => {
    const p = proposal.items.find((i) => i.id === id)!;
    const r = receipt.items[id];
    return { id, target: p.target, op: p.op, status: r.status, ...(r.error ? { error: r.error } : {}) };
  });
  const by = (s: ItemStatus) => items.filter((i) => i.status === s).map((i) => i.id);
  return { proposal_hash: proposal.proposal_hash, skipped: receipt.authorized_ids.length === 0, items, applied: by("applied"), conflicts: by("conflict"), failed: by("failed") };
}

/** 写回勾选的记忆条目；空勾选 = 什么都不做（但已冻结空授权时传非空会拒） */
export async function applyMemoryProposal(input: ApplyInput): Promise<MemoryResult | { applied: []; skipped: true }> {
  if (!input.resumeOnly && !input.applyIds?.length) return { applied: [], skipped: true };
  const root = await resolveMemoryRoot(input.dataDir);
  if (!root.ok) throw new MemoryError("memory_root_invalid", root.error);
  return withRootLock(root.root, async () => {
    assertDataDirWritable(input.dataDir);
    const { proposal, receipt } = await authorize(input);
    if (path.resolve(proposal.root) !== path.resolve(root.root)) {
      throw new MemoryError("memory_root_changed", `提案写的是 ${proposal.root}，现在的记忆目录是 ${root.root}：不写，请重新出清单`);
    }
    const todo = proposal.items.filter((i) => receipt.authorized_ids.includes(i.id) && runnable(receipt, i.id));
    const keys = [...new Set(todo.map((i) => FILE_OF[i.target]))];
    for (const key of keys) {
      await runFile({ contentId: input.contentId, dataDir: input.dataDir, root: root.root, proposal, receipt }, key, todo.filter((i) => FILE_OF[i.target] === key));
    }
    return summarize(proposal, receipt);
  });
}
