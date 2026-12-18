/**
 * 稿件页顶栏「定稿」（视频稿，2026-10-26）：不管 AI 是不是还占着、状态是不是还在写稿中，创始人看过就能定。
 * 只由浏览器会话调（入口在 desktop/draft-handlers 判认证方式）。一次落盘做三件事：
 * 释放写手认领（照 handoff revoke 的做法清掉认领、记一笔交接账）→ 推到「等 A-roll」（approved）→
 * 由现有的创始人流转写认稿决定（production-hooks，绑正文哈希）。
 * 薄路径（autocrew_draft）不等出处清单：清单对得上就把没出处的项全记成未核验（同「定了」的保留语义），
 * 没清单 / 清单是旧稿的就照定，并在 draftFinal 上记下来——交接出处门照旧把关，这里不替它放行。
 */
import { draftHash } from "../../storage/draft-hash.js";
import { getContent, getDataDir, LOCAL_HOST, transitionStatus, withHandoff, type Content, type ContentStatus, type ContentUpdates } from "../../storage/local-store.js";
import { bodyHash, readProductionDoc, scriptApprovalFor } from "../../storage/production-store.js";
import { isVideoPlatform } from "../../storage/stage-guard.js";
import { saveCoverage, type CitationCoverage } from "../video/handoff/project-evidence.js";
import { loadChecklist, type FinalChecklist } from "./draft-final.js";
import { citationsFor, withKeptEntries } from "./draft-finalize.js";
import { applyAfterFinalize, freezeBeforeFinalize, memoryPrecheck, resumeAlreadyFinalized, type MemoryInput } from "./memory-finalize.js";

type R = Record<string, unknown>;
const fail = (code: string, error: string): R => ({ ok: false, code, error });

/** 还在写稿段：这些状态下顶栏给「定稿」按钮；approved 及之后只显示「已定稿」 */
export const WRITING_PHASE: ReadonlySet<ContentStatus> = new Set(["topic_saved", "drafting", "needs_evidence", "draft_ready", "reviewing", "revision"]);

const inScope = (c: Content) => isVideoPlatform(c.platform) && !c.derivedFrom && c.source !== "imported_history";

/** 薄路径的出处清单状态：current = 绑的就是现在这版稿 */
async function checklistOf(c: Content, dataDir?: string): Promise<{ list: FinalChecklist | null; current: boolean }> {
  if (!c.draftPath) return { list: null, current: false };
  const list = await loadChecklist(c.id, dataDir);
  return { list, current: Boolean(list && list.draft_hash === draftHash(c)) };
}

/** 和状态同一次落盘的补丁：清掉写手认领（记账）、薄路径盖 draftFinal */
function finalizePatch(c: Content, check: { list: FinalChecklist | null; current: boolean }, at: string) {
  return (cur: Content): ContentUpdates => {
    const out: ContentUpdates = {};
    // 只放写手的认领：封面 / 剪辑等工位占着的照旧归它（Codex 审 P2）
    if (cur.claim?.employee === "writer") {
      out.claim = undefined;
      out.handoffs = withHandoff(cur, { from: cur.claim.host, to: LOCAL_HOST, by: LOCAL_HOST, note: "创始人定稿，写手认领释放" });
    }
    if (c.draftPath) {
      const kept = check.current ? check.list!.items.filter((i) => i.status === "unsourced").map((i) => i.id) : [];
      out.draftFinal = {
        draftHash: draftHash(cur), finalizedAt: at, source: "founder-workbench", kept,
        ...(check.current ? {} : { checklist: check.list ? "stale" as const : "none" as const }),
        ...(cur.draftPath?.angle?.playbook ? { playbook: cur.draftPath.angle.playbook } : {}),
      };
    }
    return out;
  };
}

const STALE = "刚才稿子或清单变过了：刷新看一眼再定";

export async function finalizeScript(contentId: string, input: { expectedBodyHash: string } & MemoryInput, dataDir?: string): Promise<R> {
  const c = await getContent(contentId, dataDir);
  if (!c) return fail("not_found", `稿件不存在：${contentId}`);
  if (!inScope(c)) return fail("not_video", "这篇不是视频口播稿，按原来的流程走");
  const doc = await readProductionDoc(c.id, dataDir);
  if (doc && scriptApprovalFor(doc, c.body) && !WRITING_PHASE.has(c.status)) {
    if (!c.draftPath) return { ok: true, already: true, status: c.status };
    const res = await resumeAlreadyFinalized(c.id, input, dataDir);
    const err = res.error as { code?: string; message?: string } | undefined;
    if (err?.code === "authorized_set_mismatch" || err?.code === "not_authorized" || err?.code === "proposal_mismatch") {
      return fail(err.code, err.message ?? "重复定稿不能更改已冻结的记忆授权");
    }
    return { ok: true, already: true, status: c.status, memory_result: res };
  }
  if (!WRITING_PHASE.has(c.status)) return fail("wrong_status", "这篇已经过了写稿段：要重新定，先在「更多」里撤回定稿");
  if (!input.expectedBodyHash || input.expectedBodyHash !== bodyHash(c.body)) return fail("body_changed", "页面上的稿和存着的不一样（别处刚改过）：刷新看一眼再定");
  const check = await checklistOf(c, dataDir);
  const pre = memoryPrecheck(c, check.list, input);
  if (pre) return pre;
  const at = new Date().toISOString();
  // B03/B04：锁内重核清单 + 合并台账 + 写 citations.json + 冻结记忆授权 + 推状态，完全消除旧请求覆写新版 citations.json
  const moved = await transitionStatus(c.id, "approved", {
    force: true, trustedApproval: "workbench_finalize", expectedStatus: c.status, expectedBodyHash: input.expectedBodyHash, expectedDraft: { title: c.title, body: c.body, platform: c.platform },
    decidedBy: "founder", host: LOCAL_HOST,
    beforeCommit: async (cur) => {
      let nextLedger: Content["evidenceLedger"] | undefined;
      if (check.list && check.current) {
        const again = await loadChecklist(c.id, dataDir);
        if (again?.draft_hash !== check.list.draft_hash || again.prepared_at !== check.list.prepared_at) {
          return { ok: false, code: "stale_checklist", error: STALE };
        }
        const preAgain = memoryPrecheck(cur, again, input);
        if (preAgain) return { ok: false, code: String(preAgain.code ?? "proposal_mismatch"), error: String(preAgain.error ?? "记忆提案校验失败") };
        const kept = again.items.filter((i) => i.status === "unsourced");
        const { entries, keptIds } = withKeptEntries(cur, kept);
        nextLedger = { ...(cur.evidenceLedger ?? { lookups: [], budget: { max: 0, used: 0 } }), entries };
        const simulated = { ...cur, evidenceLedger: nextLedger } as Content;
        const coverage: CitationCoverage = { draft_hash: draftHash(simulated), citations: citationsFor(cur.body, again.items, entries, keptIds), reviewed_by: "founder-workbench", reviewed_at: at };
        try { await saveCoverage(simulated, coverage, getDataDir(dataDir)); }
        catch (err) { return { ok: false, code: "citations_invalid", error: `出处映射没写进去：${err instanceof Error ? err.message : String(err)}` }; }
        const frozen = await freezeBeforeFinalize(cur, again, input, dataDir, at);
        if (frozen) return { ok: false, code: String(frozen.code ?? "memory_freeze_failed"), error: String(frozen.error ?? "记忆授权冻结失败") };
      } else if (c.draftPath) {
        const again = await loadChecklist(c.id, dataDir);
        const frozen = await freezeBeforeFinalize(cur, again, input, dataDir, at);
        if (frozen) return { ok: false, code: String(frozen.code ?? "memory_freeze_failed"), error: String(frozen.error ?? "记忆授权冻结失败") };
      }
      return { ok: true, ...(nextLedger ? { patch: { evidenceLedger: nextLedger } } : {}) };
    },
    patch: finalizePatch(c, check, at),
  }, dataDir);
  if (!moved.ok) return fail(moved.code ?? "transition_failed", moved.error ?? "没能定稿");
  return { ok: true, status: "approved", ...(c.draftPath ? { memory_result: await applyAfterFinalize(c.id, input, dataDir) } : {}) };
}

/** 顶栏读的那一份：在不在范围、认稿时刻、薄路径还剩几处没核出处 */
export async function finalState(contentId: string, dataDir?: string): Promise<R> {
  const c = await getContent(contentId, dataDir);
  if (!c) return fail("not_found", `稿件不存在：${contentId}`);
  if (!inScope(c)) return { ok: true, data: null };
  const doc = await readProductionDoc(c.id, dataDir);
  const approval = doc ? scriptApprovalFor(doc, c.body) : null;
  const check = await checklistOf(c, dataDir);
  const gaps = !c.draftPath ? null
    : check.list && check.current ? { kind: "unsourced" as const, count: check.list.items.filter((i) => i.status === "unsourced").length }
      : { kind: check.list ? "stale" as const : "none" as const, count: 0 };
  return { ok: true, data: { status: c.status, approved_at: approval?.at ?? null, writing: WRITING_PHASE.has(c.status), gaps } };
}
