/**
 * 剪辑途中的请示（spec 2026-09-30-review-inbox §5）。
 *
 * - agent：`ask` 发起（2–4 个带 id 的选项、附件必须在本条项目内并记下 sha；分镜请示绑分镜快照）、
 *   `withdraw_ask` 撤回、`answer_ask` 转述创始人在聊天里的原话（包括花费和分镜）。
 * - 创始人：在「等你拍板」里答（决定 ask_answer，via=founder）、撤回 agent 的转述（24 小时内）。
 * - 同条同 kind 的未答旧请示被新请示取代；取代 / 撤回 / 关闭（稿重开、归档、删除）之后的回答一律拒。
 */
import { currentProvenance, provenanceFields } from "./decision-provenance.js";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getContent, getDataDir, type Content } from "../../storage/local-store.js";
import { contentRoot } from "../../storage/content-project.js";
import { isOntologyActive, newId, readProductionDocOrEmpty } from "../../storage/production-store.js";
import { ASK_KINDS, type Ask, type AskAnswer, type AskKind, type AskOption, type Decision, type ProductionDoc } from "../../storage/production-types.js";
import { isWithin } from "../../storage/storage-roots.js";
import { sha256File } from "../video/handoff/manifest.js";
import { cachedSha, loadHashCache, STILL_SETTLING, unsettled } from "./hash-cache.js";
import { resolveLocalFile } from "./files.js";
import { repairQuotes } from "../publish/review-gate/plan.js";
import { withFileOwnership } from "./mutex.js";
import { ensureProductionReady, mutateProduction } from "./service.js";
import { askTopic } from "./cover-title.js";
import { validateStoryboard } from "./storyboard.js";

type Result = Record<string, unknown>;
const fail = (code: string, error: string, extra: Result = {}): Result => ({ ok: false, code, error, ...extra });
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : "");

/** 转述的回答可撤回的时长 */
export const REPORTED_UNDO_MS = 24 * 3600_000;
/** 分镜请示里表示「通过」的选项 id：答它 = 同时写分镜决定 */
export const STORYBOARD_APPROVE = "approve";

// ---- 参数正规化（中转端点会把数组 / 对象序列化成字符串） ----

/** 字符串里的 JSON：先原样解析，再修中转端点留下的没转义内层引号（与发布检查同一个 repairQuotes） */
function maybeJson(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const t = v.trim();
  for (const attempt of [t, repairQuotes(t), t.replace(/'/g, '"')]) {
    try { return JSON.parse(attempt) as unknown; } catch { /* 换下一种修法 */ }
  }
  return v;
}

export function parseOptions(raw: unknown): { ok: true; value: AskOption[] } | { ok: false; error: string } {
  const v = maybeJson(raw);
  if (!Array.isArray(v)) return { ok: false, error: "options 要是 2–4 个 {id, label} 的数组" };
  const out: AskOption[] = [];
  for (const [i, o] of v.entries()) {
    const x = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
    const id = str(x.id), label = str(x.label);
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) return { ok: false, error: `options[${i}].id 要是 1–32 位字母数字 _ -` };
    if (!label || Array.from(label).length > 40) return { ok: false, error: `options[${i}].label 要有字、不超过 40 字` };
    if (out.some((y) => y.id === id)) return { ok: false, error: `options 里 id「${id}」重复了` };
    out.push({ id, label });
  }
  if (out.length < 2 || out.length > 4) return { ok: false, error: `options 要 2–4 个，收到 ${out.length} 个` };
  return { ok: true, value: out };
}

function parseAttachments(raw: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: [] };
  const v = maybeJson(raw);
  const list = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const [i, a] of list.entries()) {
    const p = typeof a === "string" ? a.trim() : str((a as Record<string, unknown> | null)?.path);
    if (!p) return { ok: false, error: `attachments[${i}] 要是 {path}` };
    out.push(p);
  }
  return out.length > 8 ? { ok: false, error: "附件最多 8 个" } : { ok: true, value: out };
}

// ---- 状态 ----

export type AskStatus = Ask["state"] | "closed";

/** 请示现在的状态：稿重开 / 归档 / 删除之后未答的一律「关了」（由读方推出，不靠谁记得去改） */
export function askStatus(ask: Ask, doc: ProductionDoc, content: Pick<Content, "status" | "deletedAt"> | null): { status: AskStatus; reason?: string } {
  if (ask.state !== "open") return { status: ask.state };
  if (!content || content.deletedAt) return { status: "closed", reason: "稿子删了" };
  if (content.status === "archived") return { status: "closed", reason: "稿子归档了" };
  if (ask.round !== doc.round) return { status: "closed", reason: "稿子重开了" };
  return { status: "open" };
}

const ENDED: Record<Exclude<AskStatus, "open">, string> = { answered: "这件事已经答过了", superseded: "这件事已被新请示取代", withdrawn: "agent 已经撤回了这件事", closed: "这件事已经关了" };

/** 能不能答：不能就回原因 */
function answerable(ask: Ask | undefined, doc: ProductionDoc, content: Content | null): string | null {
  if (!ask) return "没有这件请示";
  const s = askStatus(ask, doc, content);
  return s.status === "open" ? null : `${ENDED[s.status]}${s.reason ? `（${s.reason}）` : ""}`;
}

/** 所有回答路径（创始人点、agent 转述）共用的一道检查：请示还开着、每个附件字节没变（Codex 审 2a-1 r4 P2） */
async function answerBlocked(ask: Ask | undefined, doc: ProductionDoc, content: Content | null, dataDir: string): Promise<Result | null> {
  const why = answerable(ask, doc, content);
  if (why) return fail("ask_closed", why);
  if (content && ask!.attachments.length && await attachmentsUnsettled(contentRoot(content.id, dataDir), ask!)) return fail("file_unsettled", STILL_SETTLING);
  if (content && await attachmentsChanged(content.id, ask!, dataDir, { fresh: true })) return fail("attachments_changed", "附件变过，请重新发请示（问你的那份已经不是现在盘上的这份了）");
  return null;
}

/** 回答是提交点：附件一分钟内还在变就先不收 */
async function attachmentsUnsettled(root: string, ask: Ask): Promise<boolean> {
  const stats = await Promise.all(ask.attachments.map((a) => fs.stat(path.join(root, a.path)).catch(() => null)));
  return stats.some((st) => st !== null && unsettled(st.mtimeMs));
}

/** 回答（提交点）现算；列表 / 状态读路径按元数据缓存认 */
async function attachmentShas(root: string, ask: Ask, fresh: boolean): Promise<Array<string | null>> {
  return Promise.all(ask.attachments.map((a) => fresh ? sha256File(path.join(root, a.path)).catch(() => null)
    : cachedSha(path.join(root, a.path)).then((h) => h.sha256, () => null)));
}

/** 附件在答之前变了（sha 不符 / 不见了）：条目提示「附件刚变过」 */
export async function attachmentsChanged(contentId: string, ask: Ask, dataDir: string, opts: { fresh?: boolean } = {}): Promise<boolean> {
  await loadHashCache(dataDir);
  const now = await attachmentShas(contentRoot(contentId, dataDir), ask, opts.fresh === true);
  return now.some((s, i) => s !== ask.attachments[i].sha256);
}

// ---- agent：发起 / 撤回 / 转述 ----

interface AgentCtx { content: Content; dataDir: string; host: string; session?: string }

async function agentCtx(params: Record<string, unknown>): Promise<AgentCtx | { err: Result }> {
  const contentId = str(params.content_id) || str(params.id);
  if (!contentId) return { err: fail("bad_param", "要带 content_id") };
  const dataDir = getDataDir(params._dataDir as string | undefined);
  const content = await getContent(contentId, dataDir);
  if (!content || content.deletedAt) return { err: fail("not_found", `找不到这篇稿（${contentId}）`) };
  if (!(await isOntologyActive(dataDir, contentId))) return { err: fail("ontology_not_enabled", "本体还没启用（或这条被排除），请示还不能记：先在聊天里问创始人") };
  await ensureProductionReady(dataDir);
  return { content, dataDir, host: str(params._host) || "local-user", ...(str(params._session) ? { session: str(params._session) } : {}) };
}

async function projectAttachment(root: string, input: string): Promise<{ ok: true; rel: string; sha256: string } | { ok: false; error: string }> {
  const at = await resolveLocalFile(input, "附件", [root]);
  if (!at.ok) return { ok: false, error: at.error };
  const realRoot = await fs.realpath(root);
  if (!isWithin(realRoot, at.value)) return { ok: false, error: `附件要在本条项目里（${input} 不在）：先放进项目再问` };
  return { ok: true, rel: path.relative(realRoot, at.value), sha256: await sha256File(at.value) };
}

/** mode：发请示时按 record 核（agent 刚生成），创始人回答时按 commit 核（现算、还在写的拒绝） */
async function storyboardSnapshot(root: string, doc: ProductionDoc, factId: string, mode: "record" | "commit"): Promise<{ ok: true; value: NonNullable<Ask["storyboard"]> } | { ok: false; error: string }> {
  const f = doc.facts.find((x) => x.id === factId && x.kind === "storyboard" && x.state === "accepted");
  if (!f?.path) return { ok: false, error: `分镜请示要指定本条的分镜事实（storyboard_fact_id）：${factId || "没带"}` };
  const v = await validateStoryboard(root, f.path, mode);
  if (!v.ok) return { ok: false, error: v.error };
  if (v.value.sha256 !== f.sha256) return { ok: false, error: "审阅页在报上之后被改过：重新生成并 record kind=storyboard 再问" };
  const receipt = await fs.readFile(path.join(await fs.realpath(root), f.path.replace(/\.html$/i, ".receipt.json")), "utf8");
  const media = (JSON.parse(receipt) as { media?: unknown }).media ?? [];
  return { ok: true, value: { fact_id: f.id, sha256: v.value.sha256, receipt_sha256: v.value.receipt_sha256, assets_fp: crypto.createHash("sha256").update(JSON.stringify(media)).digest("hex"), round: doc.round } };
}

const askArgs = (kind: string, question: string, options: AskOption[], sb: string, atts: Array<{ path: string; sha256: string }>) => JSON.stringify([kind, question, options, sb, atts.map((a) => [a.path, a.sha256])]);

export async function executeAsk(params: Record<string, unknown>): Promise<Result> {
  const ctx = await agentCtx(params);
  if ("err" in ctx) return ctx.err;
  const request_id = str(params.request_id);
  if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(request_id)) return fail("bad_param", "ask 要带 request_id（重试用同一个）");
  const rawQuestion = str(params.question);
  const { kind, question } = askTopic({ kind: str(params.kind) as AskKind, question: rawQuestion });
  if (!ASK_KINDS.includes(kind)) return fail("bad_param", `kind 只能是 ${ASK_KINDS.join(" / ")}`);
  if (!question || Array.from(rawQuestion).length > 300) return fail("bad_param", "question 要有字、不超过 300 字");
  const options = parseOptions(params.options);
  if (!options.ok) return fail("bad_param", options.error);
  const atts = parseAttachments(params.attachments);
  if (!atts.ok) return fail("bad_param", atts.error);
  const sbId = str(params.storyboard_fact_id) || (kind === "分镜" ? str(params.fact_id) : "");
  if (kind === "分镜" && !options.value.some((o) => o.id === STORYBOARD_APPROVE)) return fail("bad_param", `分镜请示要有一个 id="${STORYBOARD_APPROVE}" 的选项（答它 = 分镜通过）`);
  const { content, dataDir } = ctx;
  const root = contentRoot(content.id, dataDir);
  return withFileOwnership(async () => {
    // 锁内重读稿件状态（整分支审 13 P2）：「等你拍板」不列归档 / 删掉的稿，请示发进去没人看得见、也答不了
    const now = await getContent(content.id, dataDir);
    if (!now || now.deletedAt) return fail("not_found", `找不到这篇稿（${content.id}）`);
    if (now.status === "archived") return fail("archived", "这条稿已经归档了，请示发不出去");
    const doc = await readProductionDocOrEmpty(content.id, dataDir);
    // 先把附件归一成（项目内路径, sha），再比重放：同一 request_id 换了附件是另一件事（Codex 审 2a-1 r4 P2）
    const attachments: Ask["attachments"] = [];
    for (const input of atts.value) {
      const a = await projectAttachment(root, input);
      if (!a.ok) return fail("attachment_outside", a.error);
      attachments.push({ path: a.rel, sha256: a.sha256 });
    }
    const prior = (doc.asks ?? []).find((x) => x.request_id === request_id);
    if (prior) {
      const previous = askTopic(prior);
      const same = askArgs(previous.kind, previous.question, prior.options, prior.storyboard?.fact_id ?? "", prior.attachments) === askArgs(kind, question, options.value, sbId, attachments);
      return same ? { ok: true, ask_id: prior.id, state: prior.state, replayed: true } : fail("request_conflict", `request_id「${request_id}」已经用来问过另一件事（问题、选项或附件不同）：换一个新的 request_id`);
    }
    let storyboard: Ask["storyboard"];
    if (kind === "分镜") {
      const s = await storyboardSnapshot(root, doc, sbId, "record");
      if (!s.ok) return fail("storyboard_required", s.error);
      storyboard = s.value;
    }
    const r = await mutateProduction(content.id, dataDir, (d) => {
      const at = new Date().toISOString();
      const ask: Ask = { id: newId("ask"), request_id, round: d.round, kind, question, options: options.value, attachments, ...(storyboard ? { storyboard } : {}), at,
        by: { host: ctx.host, ...(ctx.session ? { session: ctx.session } : {}) }, state: "open" };
      // 同条同 kind 的未答旧请示被新请示取代（R6）
      const replaced = (d.asks ?? []).filter((x) => x.state === "open" && askTopic(x).kind === kind && x.round === d.round);
      for (const x of replaced) Object.assign(x, { state: "superseded", superseded_by: ask.id, ended_at: at });
      d.asks = [...(d.asks ?? []), ask];
      return { value: { ask, replaced: replaced.map((x) => x.id) }, events: [{ type: "ask_opened", detail: { ask_id: ask.id, kind, by: ctx.host, superseded: replaced.map((x) => x.id) } }] };
    });
    return { ok: true, ask_id: r.value.ask.id, state: "open", ...(r.value.replaced.length ? { superseded: r.value.replaced } : {}),
      next_action: kind === "封面标题"
        ? "现在就把保留的主张、证据和选项发到对话里请创始人选字。等答复时继续剪辑，先不出封面。answer_ask 记原话，自拟标题选 custom 并在 note 写标题原文。"
        : "已放进创始人的「等你拍板」。现在就在聊天里把问题、选项和附件给创始人看；他答了，用 answer_ask{ask_id, option_id, founder_quote:他的原话逐字}（或 autocrew_review_inbox decide answer_ask）记下，他的话对不上唯一一个选项就先问清。也可以用 autocrew_content summary 看 asks[] 里的答复（带 asks_offset 翻页）。" };
  });
}

export async function executeWithdrawAsk(params: Record<string, unknown>): Promise<Result> {
  const ctx = await agentCtx(params);
  if ("err" in ctx) return ctx.err;
  const askId = str(params.ask_id);
  return withFileOwnership(async () => {
    const doc = await readProductionDocOrEmpty(ctx.content.id, ctx.dataDir);
    const ask = (doc.asks ?? []).find((x) => x.id === askId);
    if (!ask) return fail("not_found", `没有这件请示：${askId}`);
    if (ask.state === "withdrawn") return { ok: true, ask_id: askId, state: "withdrawn", note: "之前已经撤回了" };
    const why = answerable(ask, doc, ctx.content);
    if (why) return fail("ask_closed", why);
    await mutateProduction(ctx.content.id, ctx.dataDir, (d) => {
      Object.assign(d.asks!.find((x) => x.id === askId)!, { state: "withdrawn", ended_at: new Date().toISOString() });
      return { value: null, events: [{ type: "ask_withdrawn", detail: { ask_id: askId, by: ctx.host } }] };
    });
    return { ok: true, ask_id: askId, state: "withdrawn" };
  });
}

/**
 * agent 转述创始人在聊天里的回答：创始人选了「对话原话就是决定」，所以这里是对话拍板的别名——
 * 走 autocrew_review_inbox decide answer_ask 同一条路（来源 chat、原话 = founder_quote、代次服务端按现在这件请示取），
 * 任何 kind 都收（分镜 / 花费也是）；分镜提交时照旧再核。旧的 agent_reported 记录与撤回窗只读不动。
 */
export async function executeAnswerAsk(params: Record<string, unknown>): Promise<Result> {
  const ctx = await agentCtx(params);
  if ("err" in ctx) return ctx.err;
  const askId = str(params.ask_id), optionId = str(params.option_id), quote = str(params.founder_quote);
  if (!quote) return fail("bad_param", "answer_ask 要带 founder_quote：创始人在聊天里的原话，逐字");
  const [{ readInbox }, { scopedId }, { chatDecide }, { readRequest, isRequestId }, { requesterOf }] = await Promise.all([import("./inbox-read.js"), import("./inbox.js"),
    import("./chat-approval/decide.js"), import("./chat-approval/requests.js"), import("./chat-approval/view.js")]);
  const itemId = scopedId(ctx.content.id, `ask:${askId}`);
  const note = str(params.note);
  // 自动请求号按完整请求算（请示、选项、原话、补充的话、发起方）：换了会话或多了一句话不会撞上旧的失败记录
  const auto = JSON.stringify([askId, optionId, quote, note, requesterOf(ctx.host, ctx.session)]);
  const requestId = str(params.request_id) || `ans-${crypto.createHash("sha256").update(auto).digest("hex").slice(0, 32)}`;
  if (!isRequestId(requestId)) return fail("invalid_params", "回答的 request_id 只能用 1–100 位字母、数字、-、_");
  const item = (await readInbox(ctx.dataDir, { contentId: ctx.content.id })).items.find((x) => x.item_id === itemId && x.type === "ask");
  let gen = item?.gen;
  if (!item) {
    // 恢复原代次，让 chatDecide 按完整请求比对原话、选项和自拟标题。
    const prior = await readRequest(ctx.dataDir, requestId);
    if (prior?.binding && prior.binding.item_id !== itemId) return fail("request_conflict", "这个请求号已用于另一件请示");
    gen = prior?.binding?.gen;
  }
  if (!gen) return closedOrReplayed(ctx, askId, optionId, quote, note);
  if (item?.detail.attachments_changed === true) return fail("attachments_changed", "附件变过，请重新发请示（问你的那份已经不是现在盘上的这份了）");
  const r = await chatDecide({ item_id: itemId, gen, decision: "answer_ask", option_id: optionId || undefined, note: note || undefined,
    founder_words: quote, request_id: requestId, host: ctx.host, session: ctx.session }, ctx.dataDir);
  return withAsk(r, askId);
}

const withAsk = (r: Result, askId: string): Result => (r.ok === true ? { ...r, ask_id: askId, state: "answered", via: "chat" } : { ...r, ask_id: askId });

/** 条目不在了：同一个回答已经记过（旧的 agent 转述 / 对话里记的）→ 回放；答的不一样 / 关了 → ask_closed；没这件 → not_found */
async function closedOrReplayed(ctx: AgentCtx, askId: string, optionId: string, quote: string, note: string): Promise<Result> {
  const doc = await readProductionDocOrEmpty(ctx.content.id, ctx.dataDir);
  const ask = (doc.asks ?? []).find((x) => x.id === askId);
  if (!ask) return fail("not_found", `没有这件请示：${askId}`);
  const a = ask.answer;
  const said = a?.via === "agent_reported" ? a.quote : doc.decisions.find((d) => d.id === a?.decision_id)?.founder_words;
  if (ask.state === "answered" && a?.option_id === optionId && said === quote && (a.note ?? "") === note) return { ok: true, ask_id: askId, state: "answered", via: a.via === "agent_reported" ? "agent_reported" : "chat", replayed: true };
  return fail("ask_closed", answerable(ask, doc, ctx.content) ?? "这件请示已经答过了（答的不是这个）");
}

// ---- 创始人：答 / 撤回转述（调用方持有文件归属锁，经「等你拍板」单一入口） ----

export async function founderAnswer(content: Content, dataDir: string, askId: string, optionId: string, note: string): Promise<Result> {
  const doc = await readProductionDocOrEmpty(content.id, dataDir);
  const ask = (doc.asks ?? []).find((x) => x.id === askId);
  // 每个显式附件都核 sha（任何 kind，分镜也一样），和 agent 转述同一道检查；分镜快照再另核
  const blocked = await answerBlocked(ask, doc, content, dataDir);
  if (blocked) return blocked;
  if (!ask!.options.some((o) => o.id === optionId)) return fail("bad_request", "这个选项不在这件请示里，刷新再看");
  const customTitle = askTopic(ask!).kind === "封面标题" && optionId === "custom";
  if (customTitle && (!note.trim() || Array.from(note.trim()).length > 80)) {
    return fail("bad_request", "请在补充说明里填入你要放上封面的原文，最多 80 字");
  }
  const quote = currentProvenance()?.founder_words;
  if (customTitle && quote && !quote.includes(note.trim())) {
    return fail("bad_request", "自写的封面标题必须逐字来自创始人原话");
  }
  const root = contentRoot(content.id, dataDir);
  let storyboardApproval: Omit<Decision, "id" | "round" | "at" | "source"> | null = null;
  if (ask!.storyboard) {
    const now = await storyboardSnapshot(root, doc, ask!.storyboard.fact_id, "commit");
    if (!now.ok && now.error.includes(STILL_SETTLING)) return fail("file_unsettled", STILL_SETTLING);
    const same = now.ok && now.value.sha256 === ask!.storyboard.sha256 && now.value.receipt_sha256 === ask!.storyboard.receipt_sha256 && now.value.assets_fp === ask!.storyboard.assets_fp && ask!.storyboard.round === doc.round;
    if (!same) return fail("storyboard_changed", "分镜在请示之后变过（页面、回执或素材）：请 agent 重新生成分镜再问");
    if (optionId === STORYBOARD_APPROVE) storyboardApproval = { type: "storyboard_approval", fact_id: ask!.storyboard.fact_id, sha256: ask!.storyboard.sha256, receipt_sha256: ask!.storyboard.receipt_sha256, ask_id: askId };
  }
  const r = await mutateProduction(content.id, dataDir, (d) => {
    const at = new Date().toISOString();
    // 对话里答的：来源经调用链挂上（source chat + 原话 + 发起方）；网页照旧 founder
    const dec: Decision = { id: newId("dec"), type: "ask_answer", round: d.round, at, ...provenanceFields(), ask_id: askId, option_id: optionId, ...(note ? { note } : {}) };
    d.decisions.push(dec);
    if (storyboardApproval) d.decisions.push({ id: newId("dec"), round: d.round, at, ...provenanceFields(), ...storyboardApproval });
    const answer: AskAnswer = { option_id: optionId, ...(note ? { note } : {}), via: "founder", at, decision_id: dec.id };
    Object.assign(d.asks!.find((x) => x.id === askId)!, { state: "answered", answer, ended_at: at });
    return { value: dec, events: [{ type: "ask_answered", detail: { ask_id: askId, option_id: optionId, via: "founder", decision_id: dec.id, ...(storyboardApproval ? { storyboard_approved: storyboardApproval.fact_id } : {}) } }] };
  });
  return { ok: true, decision: r.value, ...(storyboardApproval ? { storyboard_approved: true } : {}) };
}

export async function undoReportedAnswer(content: Content, dataDir: string, askId: string, now = Date.now()): Promise<Result> {
  const doc = await readProductionDocOrEmpty(content.id, dataDir);
  const ask = (doc.asks ?? []).find((x) => x.id === askId);
  if (!ask || ask.state !== "answered" || ask.answer?.via !== "agent_reported") return fail("stale", "这件请示没有 agent 转述的回答可撤，刷新再看");
  if (now - Date.parse(ask.answer.at) > REPORTED_UNDO_MS) return fail("too_late", "转述的回答超过 24 小时了，不能再撤回");
  if (ask.round !== doc.round || content.status === "archived") return fail("ask_closed", "这件事已经关了");
  const r = await mutateProduction(content.id, dataDir, (d) => {
    const dec: Decision = { id: newId("dec"), type: "ask_answer_undo", round: d.round, at: new Date().toISOString(), source: "founder", ask_id: askId, option_id: ask.answer!.option_id };
    d.decisions.push(dec);
    const x = d.asks!.find((y) => y.id === askId)!;
    x.history = [...(x.history ?? []), x.answer!];
    delete x.answer;
    // 这期间已有新的同类请示：旧的不重开，标取代（Codex 审 2a-1 r5 P2）
    const newer = (d.asks ?? []).filter((y) => y.id !== x.id && askTopic(y).kind === askTopic(x).kind && y.round === x.round && y.at > x.at).sort((a, b) => b.at.localeCompare(a.at))[0];
    if (newer) { x.state = "superseded"; x.superseded_by = newer.id; x.ended_at = new Date().toISOString(); }
    else { delete x.ended_at; x.state = "open"; }
    return { value: dec, events: [{ type: "ask_answer_undone", detail: { ask_id: askId, decision_id: dec.id } }] };
  });
  return { ok: true, decision: r.value };
}

// ---- summary 的 asks[]（独立游标 asks_offset，不与 since_seq 混用） ----

/** reported = agent 转述的回答（24 小时内创始人可撤回） */
export interface AskRow { ask_id: string; kind: AskKind; state: AskStatus | "reported"; option_id?: string; note?: string; via?: AskAnswer["via"]; reason?: string }

export function askRows(doc: ProductionDoc, content: Content): AskRow[] {
  return [...(doc.asks ?? [])].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)).map((a) => {
    const s = askStatus(a, doc, content);
    return { ask_id: a.id, kind: askTopic(a).kind, state: s.status === "answered" && a.answer?.via === "agent_reported" ? "reported" : s.status, ...(a.answer ? { option_id: a.answer.option_id, via: a.answer.via, ...(a.answer.note ? { note: a.answer.note } : {}) } : {}), ...(s.reason ? { reason: s.reason } : {}) };
  });
}
