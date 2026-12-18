/**
 * autocrew_draft start：一句灵感建选题 + 抖音稿（写稿中），或接手已有稿；返回三份上下文与当前进度。
 */
import { getContent, getTopic, saveContent, saveTopic, transitionStatus, updateContent, type Content, type Topic } from "../storage/local-store.js";
import { isRealDraft, modelWrite } from "../storage/first-body-guard.js";
import { SCRIPT_FROZEN } from "../storage/production-store.js";
import { contrastContext, firsthandContext, founderInput, hitsContext, profileContext, seriesContext } from "../modules/draft/draft-context.js";
import { loadChecklist } from "../modules/draft/draft-final.js";
import { pinnedPlaybook, playbookIndex } from "../modules/playbook/read.js";
import { draftHash } from "../storage/draft-hash.js";
import { currentVersion, DRAFT_PLATFORM, draftNextNote, needsOpening, openingState, workbenchUrl } from "../modules/draft/draft-types.js";
import { lockedContext, openingAndReads } from "./draft-locks.js";
import type { DraftArgs } from "./draft-args.js";

const FROZEN = new Set(["editing", "cover_pending", "publish_ready", "publishing"]);

export function notDouyin(platform: string | undefined): Record<string, unknown> | null {
  if (!platform || platform === DRAFT_PLATFORM) return null;
  return {
    ok: false, code: "platform_not_supported",
    error: `autocrew_draft 只做抖音口播（douyin）；${platform} 走旧流程`,
    next_action: { tool: "autocrew_workflow", params: { action: "prepare", platform } },
  };
}

/** 这篇还能不能在写稿段接手 / 写：null = 能 */
export function stageRefusal(c: Content): Record<string, unknown> | null {
  const platform = notDouyin(c.platform);
  if (platform) return platform;
  if (c.status === "published") return { ok: false, code: "published", error: "这篇已经发布，不再接手改稿" };
  if (c.status === "archived" || c.deletedAt) return { ok: false, code: "archived", error: "这篇已归档或在回收站" };
  if (FROZEN.has(c.status)) return { ok: false, code: "script_frozen", error: SCRIPT_FROZEN };
  if (c.status === "approved") return { ok: false, code: "finalized", error: "创始人已经点了「定了」，稿子在等 A-roll。要改稿请创始人先在看板把它拉回写稿段，再来接手。" };
  return null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 立意时记下的那本手册那一版全文（续写一直用它）；没记 = 未归版本的旧立意，照常续写 */
async function pinnedOf(c: Content, dataDir?: string): Promise<Record<string, unknown>> {
  const pin = c.draftPath?.angle?.playbook;
  if (!c.draftPath?.angle) return {};
  if (!pin) return { playbook: null, playbook_note: "这篇的立意是手册上线前出的，未归版本：照常续写；重新出立意时要带 genre" };
  try {
    return { playbook: await pinnedPlaybook(pin, dataDir) };
  } catch (e) {
    return { playbook: { id: pin.id, version: pin.version }, playbook_error: `立意记下的手册读不了：${errText(e)}。如实告诉创始人` };
  }
}

/** 5 本手册的索引（名称、什么时候选它、当前版本），不带全文；读不了照实报 */
async function playbooksContext(dataDir?: string): Promise<Record<string, unknown>> {
  try {
    return { playbooks_index: await playbookIndex(dataDir) };
  } catch (e) {
    return { playbooks_index: [], playbooks_error: `体裁手册读不了：${errText(e)}。停下告诉创始人，别凭记忆写` };
  }
}

async function progressOf(c: Content, dataDir?: string, compact = false): Promise<Record<string, unknown>> {
  const real = await isRealDraft(c, dataDir);
  const checklist = await loadChecklist(c.id, dataDir);
  return {
    status: c.status,
    angle: c.draftPath?.angle ? { version: c.draftPath.angle.version, main_line: c.draftPath.angle.main_line } : null,
    ...(compact ? { pinned: c.draftPath?.angle?.playbook ?? null }
      : { ...await pinnedOf(c, dataDir), ...await lockedContext(c, dataDir) }),
    ...openingAndReads(c),
    needs_angle: !real && !c.draftPath?.angle,
    needs_opening: !real && needsOpening(c.draftPath?.angle),
    version: currentVersion(c),
    has_body: real,
    review_notes_for: (c.draftPath?.reviewNotes ?? []).map((n) => n.version),
    test_reads_for: (c.draftPath?.testReads ?? []).map((n) => n.version),
    final: checklist ? { prepared_for_current: checklist.draft_hash === draftHash(c), workbench: workbenchUrl(c.id) } : null,
  };
}

function newDraft(topic: Topic, host: string, dataDir?: string, inspiration?: string): Promise<Content> {
  return saveContent({
    title: topic.title, body: "", platform: DRAFT_PLATFORM, topicId: topic.id, status: "drafting", tags: [],
    draftPath: { kind: "thin", startedAt: new Date().toISOString(), ...(inspiration ? { inspiration } : {}) }, _provenance: modelWrite(host),
  }, dataDir);
}

async function createFromInspiration(inspiration: string, host: string, dataDir?: string): Promise<Content> {
  const title = Array.from(inspiration.replace(/\s+/g, " ").trim()).slice(0, 40).join("");
  const topic = await saveTopic({ title, description: inspiration.trim(), tags: [], source: "autocrew_draft" }, dataDir);
  return newDraft(topic, host, dataDir, inspiration.trim());
}

async function resume(a: DraftArgs): Promise<Content | Record<string, unknown>> {
  let content = await getContent(a.contentId!, a.dataDir);
  if (!content) return { ok: false, code: "not_found", error: `稿件不存在：${a.contentId}` };
  const stage = stageRefusal(content);
  if (stage) return stage;
  if (!content.draftPath) content = await updateContent(content.id, { draftPath: { kind: "thin", startedAt: new Date().toISOString() } }, a.dataDir) ?? content;
  // 看板「开始写」交出去的稿：第一次有 agent 接手就记下，看板从「等它接手」改说「X 在写」（spec 2026-10-15 §B5）
  const h = content.writingHandoff;
  if (h && !h.pickedUpAt) content = await updateContent(content.id, { writingHandoff: { ...h, pickedUpAt: new Date().toISOString(), pickedUpBy: a.host } }, a.dataDir) ?? content;
  // 只存了选题的稿：接手即进「写作中」，否则之后推不到「等你认稿」
  if (content.status === "topic_saved") {
    const moved = await transitionStatus(content.id, "drafting", { host: a.host }, a.dataDir);
    if (!moved.ok) return { ok: false, code: "transition_failed", error: moved.error ?? "没能推到写作中" };
    content = moved.content ?? content;
  }
  return content;
}

/** 建稿：带 topic_id 就挂到已有选题（一手材料跟着选题走），否则从灵感新建选题 */
async function create(a: DraftArgs): Promise<Content | Record<string, unknown>> {
  if (a.topicId) {
    const topic = await getTopic(a.topicId, a.dataDir);
    if (!topic || topic.deletedAt) return { ok: false, code: "topic_not_found", error: `选题不存在或已删除：${a.topicId}。不带 topic_id 就从灵感新建选题` };
    return newDraft(topic, a.host, a.dataDir, a.inspiration);
  }
  if (!a.inspiration) return { ok: false, code: "bad_param", error: "start 要带 inspiration（创始人的一句灵感原话）、topic_id（复用已有选题）或 content_id（接手已有稿）" };
  return createFromInspiration(a.inspiration, a.host, a.dataDir);
}

export async function draftStart(a: DraftArgs): Promise<Record<string, unknown>> {
  const refused = notDouyin(a.platform);
  if (refused) return refused;
  const got = a.contentId ? await resume(a) : await create(a);
  if (!("id" in got)) return got;
  const content = got as Content;
  const topic = content.topicId ? await getTopic(content.topicId, a.dataDir) : null;
  const inspiration = a.inspiration ?? content.draftPath?.inspiration;
  const [profile, hits, series, own, progress, playbooks, founderEdits] = await Promise.all([
    profileContext(a.dataDir), hitsContext(a.dataDir), seriesContext(content, a.dataDir), a.compact ? founderInput(topic, a.dataDir, inspiration) : firsthandContext(topic, a.dataDir, inspiration), progressOf(content, a.dataDir, a.compact), playbooksContext(a.dataDir),
    // 读不出来不拦开写，但原始错误照实给出去
    a.compact ? null : contrastContext(a.dataDir).catch((e: unknown) => ({ pairs: [], error: `改稿对照读取失败：${e instanceof Error ? e.message : String(e)}` })),
  ]);
  const compactProfile = { ...profile };
  delete compactProfile.voice_samples;
  const compactHits = { ...hits };
  for (const k of ["by_views", "by_completion5s"]) if (Array.isArray(compactHits[k])) compactHits[k] = compactHits[k].slice(0, 3);
  return {
    ok: true, content_id: content.id, topic_id: content.topicId ?? null, resumed: Boolean(a.contentId),
    context: a.compact ? {
      profile: compactProfile, hits: compactHits, series, ...playbooks,
      firsthand: own.firsthand,
      omitted: "完整范文、转录、口吻和改稿对照按需 start{content_id,context_mode:full} 取。首稿用 writing_brief。",
    } : { profile, hits, series, firsthand: own.firsthand, voice_refs: "voice_refs" in own ? own.voice_refs : {}, founder_edits: founderEdits, ...playbooks }, progress,
    workbench_url: workbenchUrl(content.id),
    next_action: { note: draftNextNote({ id: content.id, status: content.status, needsAngle: progress.needs_angle as boolean, needsOpening: progress.needs_opening as boolean, opening: openingState(content.draftPath?.angle), hasBody: progress.has_body as boolean, reviewed: (progress.review_notes_for as number[]).length + (progress.test_reads_for as number[]).length > 0, checklistCurrent: Boolean((progress.final as { prepared_for_current?: boolean } | null)?.prepared_for_current) }) },
  };
}
