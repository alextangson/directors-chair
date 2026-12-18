/**
 * autocrew_draft start（Harness v2 §3 第 1 项；Codex #2）：建稿或接手，返回活资产与当前进度。
 * 按稿件来源分派：
 * ① 普通视频稿 / 独立非视频稿：platform 默认 douyin，支持 DRAFT_PLATFORMS；
 * ② 由视频派生的公众号文章：接手时继承源视频底稿（articleSource）与调研台账，底稿说明照记进发布包；
 * ③ 英文版派生稿：一律拒，只走 en_edition set_script。
 */
import { contentTransaction, getContent, getDataDir, getTopic, saveContent, saveTopic, transitionStatus, updateContent, type Content, type Topic } from "../storage/local-store.js";
import { modelWrite } from "../storage/first-body-guard.js";
import { SCRIPT_FROZEN } from "../storage/production-store.js";
import { restoreEvidenceLedger } from "../modules/research/evidence-ledger.js";
import { articleSource, type ArticleSource } from "../modules/wechat-article/source.js";
import { readArticlePackage, withArticleLock, writeArticlePackage } from "../modules/wechat-article/package.js";
import { DRAFT_PLATFORM, DRAFT_PLATFORMS, bodyHash, currentVersion, draftNextNote, summarizeTestReads, workbenchUrl } from "../modules/draft/draft-types.js";
import { activeClaimRefusal } from "./draft-version.js";
import { startContext } from "./draft-start-context.js";
import type { DraftArgs } from "./draft-args.js";

type R = Record<string, unknown>;
const FROZEN = new Set(["editing", "cover_pending", "publish_ready", "publishing"]);

export function platformRefusal(platform: string | undefined): R | null {
  if (!platform || (DRAFT_PLATFORMS as readonly string[]).includes(platform)) return null;
  return { ok: false, code: "platform_not_supported", error: `autocrew_draft 不认识平台 ${platform}；可选 ${DRAFT_PLATFORMS.join(" / ")}` };
}

export const EN_EDITION_REFUSAL: R = {
  ok: false, code: "en_edition_not_supported",
  error: "英文版的正文由双语脚本生成，不走 autocrew_draft：用 autocrew_content en_edition set_script 改对应的段",
  next_action: { tool: "autocrew_content", params: { action: "en_edition", edition: { op: "set_script" } } },
};

/** 这篇还能不能在写稿段接手 / 写：null = 能 */
export function stageRefusal(c: Content): R | null {
  if (c.derivedFrom?.kind === "en_edition") return EN_EDITION_REFUSAL;
  const platform = platformRefusal(c.platform);
  if (platform) return platform;
  if (c.status === "published") return { ok: false, code: "published", error: "这篇已经发布，不再接手改稿" };
  if (c.status === "archived" || c.deletedAt) return { ok: false, code: "archived", error: "这篇已归档或在回收站" };
  if (FROZEN.has(c.status)) return { ok: false, code: "script_frozen", error: SCRIPT_FROZEN };
  if (c.status === "approved") return { ok: false, code: "finalized", error: "这篇已经定稿。要改稿请创始人先在看板把它拉回写稿段，再来接手。" };
  return null;
}

function newDraft(topic: Topic, a: DraftArgs, inspiration?: string): Promise<Content> {
  return saveContent({
    title: topic.title, body: "", platform: a.platform ?? DRAFT_PLATFORM, topicId: topic.id, status: "drafting", tags: [],
    draftPath: { kind: "thin", startedAt: new Date().toISOString(), ...(inspiration ? { inspiration } : {}) }, _provenance: modelWrite(a.host),
  }, a.dataDir);
}

async function create(a: DraftArgs): Promise<Content | R> {
  if (a.topicId) {
    const topic = await getTopic(a.topicId, a.dataDir);
    if (!topic || topic.deletedAt) return { ok: false, code: "topic_not_found", error: `选题不存在或已删除：${a.topicId}。不带 topic_id 就从灵感新建选题` };
    return newDraft(topic, a, a.inspiration);
  }
  if (!a.inspiration) return { ok: false, code: "bad_param", error: "start 要带 inspiration（创始人的一句灵感原话）、topic_id（复用已有选题）或 content_id（接手已有稿）" };
  const title = Array.from(a.inspiration.replace(/\s+/g, " ").trim()).slice(0, 40).join("");
  const topic = await saveTopic({ title, description: a.inspiration.trim(), tags: [], source: "autocrew_draft" }, a.dataDir);
  return newDraft(topic, a, a.inspiration.trim());
}

/** 派生公众号文章：源视频台账并进本文台账（编号带 src: 命名空间，幂等），底稿说明记进发布包；所有写入都在锁内重核活认领（B16） */
async function inheritArticleSource(c: Content, a: DraftArgs): Promise<{ source: ArticleSource } | R> {
  const dir = getDataDir(a.dataDir);
  const src = await articleSource(c, dir);
  if (!src.ok) return { ok: false, code: src.code, error: src.error };
  const pkgRefusal = await withArticleLock(c.id, async () => {
    const latest = await getContent(c.id, a.dataDir);
    if (!latest) return { ok: false, code: "not_found", error: `稿件不存在：${c.id}` };
    const pkg = await readArticlePackage(c.id, dir);
    if (pkg.sourceNote === src.source.note) return null;
    const claimed = activeClaimRefusal(latest, a.host, a.claimToken);
    if (claimed) return claimed;
    await writeArticlePackage(c.id, { ...pkg, sourceNote: src.source.note }, dir);
    return null;
  });
  if (pkgRefusal) return pkgRefusal;
  const ledgerRefusal = await contentTransaction(c.id, a.dataDir, async (tx) => {
    const cur = await tx.read();
    if (!cur) return null;
    const ledger = restoreEvidenceLedger(cur.evidenceLedger ?? { entries: [], lookups: [], budget: { max: 0, used: 0 } });
    const before = ledger.entries().length;
    for (const e of src.source.ledger) ledger.add(e);
    if (ledger.entries().length === before) return null;
    const claimed = activeClaimRefusal(cur, a.host, a.claimToken);
    if (claimed) return claimed;
    await tx.write({ evidenceLedger: { ...(cur.evidenceLedger ?? { lookups: [], budget: { max: 0, used: 0 } }), entries: [...ledger.entries()] } });
    return null;
  });
  if (ledgerRefusal) return ledgerRefusal;
  return { source: src.source };
}

async function resume(a: DraftArgs): Promise<Content | R> {
  let content = await getContent(a.contentId!, a.dataDir);
  if (!content) return { ok: false, code: "not_found", error: `稿件不存在：${a.contentId}` };
  const stage = stageRefusal(content);
  if (stage) return stage;
  // B16：所有接手落盘副作用（draftPath、writingHandoff）都在单稿事务内重读并复核活认领
  const mutated = await contentTransaction(content.id, a.dataDir, async (tx): Promise<Content | R> => {
    const cur = await tx.read();
    if (!cur) return { ok: false, code: "not_found", error: `稿件不存在：${a.contentId}` };
    const st = stageRefusal(cur);
    if (st) return st;
    const patch: Record<string, unknown> = {};
    if (!cur.draftPath) patch.draftPath = { kind: "thin", startedAt: new Date().toISOString() };
    const h = cur.writingHandoff;
    if (h && !h.pickedUpAt) patch.writingHandoff = { ...h, pickedUpAt: new Date().toISOString(), pickedUpBy: a.host };
    if (!Object.keys(patch).length) return cur;
    const claimed = activeClaimRefusal(cur, a.host, a.claimToken);
    if (claimed) return claimed;
    return (await tx.write(patch)) ?? cur;
  });
  if (!("id" in mutated)) return mutated;
  content = mutated as Content;
  if (content.status === "topic_saved") {
    const moved = await transitionStatus(content.id, "drafting", {
      host: a.host,
      beforeCommit: async (cur) => {
        const claimed = activeClaimRefusal(cur, a.host, a.claimToken);
        return claimed ? { ok: false, code: String(claimed.code ?? "claim_held"), error: String(claimed.error ?? "认领被占用") } : { ok: true };
      },
    }, a.dataDir);
    if (!moved.ok) return { ok: false, code: moved.code ?? "transition_failed", error: moved.error ?? "没能推到写作中" };
    content = moved.content ?? content;
  }
  return content;
}

function articleBlock(source: ArticleSource): R {
  return {
    kind: source.kind, note: source.note, text: source.text, ledger: source.ledger,
    rule: "派生公众号文章：观点、案例、数字只用底稿和台账里有的；补新引文先 verify_quote。立意跟源视频走，angle 只记在这篇上；批准走 wechat_article status 的整包审阅",
  };
}

export async function draftStart(a: DraftArgs): Promise<R> {
  const refused = platformRefusal(a.platform);
  if (refused) return refused;
  const got = a.contentId ? await resume(a) : await create(a);
  if (!("id" in got)) return got;
  let content = got as Content;
  let article: R | undefined;
  if (content.derivedFrom?.kind === "wechat_article") {
    const inherited = await inheritArticleSource(content, a);
    if (!("source" in inherited)) return inherited;
    article = articleBlock(inherited.source as ArticleSource);
    content = await getContent(content.id, a.dataDir) ?? content;
  }
  const ctx = await startContext(content, a.inspiration ?? content.draftPath?.inspiration, a.dataDir);
  const p = ctx.progress as R;
  const curSummary = summarizeTestReads(content.draftPath?.testReads, bodyHash(content.body ?? ""));
  const curLegacy = (content.draftPath?.reviewNotes ?? []).some((n) => n.version === currentVersion(content));
  const note = draftNextNote({ id: content.id, status: content.status, needsAngle: p.needs_angle as boolean, hasBody: p.has_body as boolean,
    reviewed: curSummary.done.length > 0 || curLegacy,
    checklistCurrent: Boolean((p.final as { prepared_for_current?: boolean } | null)?.prepared_for_current),
    isDerived: Boolean(content.derivedFrom) });
  return {
    ok: true, content_id: content.id, topic_id: content.topicId ?? null, platform: content.platform, resumed: Boolean(a.contentId),
    version: p.version, ...ctx, ...(article ? { article_source: article } : {}),
    workbench_url: workbenchUrl(content.id), next_action: { note },
  };
}
