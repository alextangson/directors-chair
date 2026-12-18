/** autocrew_draft 的参数整理：模型传来的参数不保证类型对（中转会把数组变成字符串），这里统一归一 */
import { LOCAL_HOST } from "../storage/local-store.js";
import { maybeJson, UNPARSABLE } from "../modules/publish/review-gate/plan.js";
import { parseFeedback, type DraftFeedbackInput } from "../modules/draft/draft-feedback.js";
import { parseCandidates, parseCites, parsePins, parseRivalPick, parseTestRead, type Cite, type RivalPickInput, type TestReadInput } from "../modules/draft/draft-args-extra.js";
import type { ExemplarPin } from "../modules/exemplar/types.js";

export interface DraftArgs {
  action: string;
  host: string;
  session: string;
  dataDir?: string;
  contentId?: string;
  /** start：复用已有选题 */
  topicId?: string;
  inspiration?: string;
  platform?: string;
  url?: string;
  quote?: string;
  claim?: string;
  mainLine?: string;
  forWhom?: string;
  opening?: string;
  whyViral?: string;
  chain: unknown;
  founderWords?: string;
  chosenOption?: string;
  /** angle：体裁（5 本手册的 id 之一） */
  genre?: string;
  title?: string;
  body?: string;
  note?: string;
  citations: unknown;
  /** 读到的版本号；save / angle / prepare_final 必带 */
  baseVersion?: number;
  /** Codex 审稿意见（文字或结构）；INVALID = 传了但解析不了 */
  reviewNotes?: string | Record<string, unknown> | unknown[] | typeof INVALID;
  /** save：创始人这次的改稿意见；string = 解析不了的原因 */
  feedback?: DraftFeedbackInput | string;
  /** angle：立意卡上实际引用的范文；string = 解析不了的原因 */
  exemplars?: ExemplarPin[] | string;
  /** opening：这一轮的候选开头 */
  candidates?: string[] | string;
  /** save：观众试读结果 */
  testRead?: TestReadInput | string;
  /** propose_promotion：升级到哪（playbook / exemplar / method）、引的两篇稿的意见、改后的文字 */
  target?: string;
  cites?: Cite[] | string;
  text?: string;
  exemplarId?: string;
  /** rival：取哪次比稿的状态；save.rival_pick：创始人盲选的结果（string = 解析不了的原因） */
  compact?: boolean;
  briefId?: string;
  geminiModel?: string;
  rivalId?: string;
  rivalPick?: RivalPickInput | string;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** 版本号：数字或数字字符串（中转会把数字变字符串）；别的当没传 */
const intOf = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : undefined;
};
export const INVALID: unique symbol = Symbol("invalid-arg");
const NOTES_MAX = 20_000;
const VERDICT_KEYS = ["main_line", "payoff", "opening"] as const;
const isStructured = (v: object) => !Array.isArray(v) && [...VERDICT_KEYS, "advisories"].some((k) => k in v);

/** 一组字符串：数组（元素须是字符串）直接用；像 JSON 的字符串解析（修引号重试）；普通字符串当一条；缺省为空 */
function strings(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  const v = maybeJson(raw);
  if (typeof v === "string") return v.trim() ? [v] : [];
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v as string[] : null;
}

/** 按审稿提示词的结构交的意见：三项结论 + 建议，全形状校验并归一；有一处不对就整条拒 */
function structuredNotes(o: Record<string, unknown>): Record<string, unknown> | typeof INVALID {
  const out: Record<string, unknown> = {};
  for (const k of VERDICT_KEYS) {
    const x = maybeJson(o[k]) as Record<string, unknown> | null;
    const quotes = strings(x?.quotes);
    if (!x || typeof x !== "object" || (x.verdict !== "pass" && x.verdict !== "fail") || typeof x.reason !== "string" || !quotes) return INVALID;
    out[k] = { verdict: x.verdict, reason: x.reason, quotes };
  }
  const adv = maybeJson(o.advisories ?? []);
  if (!Array.isArray(adv)) return INVALID;
  const advisories = [];
  for (const a of adv) {
    const x = maybeJson(a) as Record<string, unknown> | null;
    if (!x || typeof x !== "object" || typeof x.text !== "string" || (x.quote !== undefined && typeof x.quote !== "string")) return INVALID;
    advisories.push({ text: x.text, ...(x.quote ? { quote: x.quote } : {}) });
  }
  return { ...out, advisories };
}

/** 审稿意见：对象 / 数组直接用；像 JSON 的字符串解析（修引号重试）；普通文字照存；别的类型或解析不了 → INVALID */
function notesOf(raw: unknown): DraftArgs["reviewNotes"] {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const v = maybeJson(raw);
  if (v === UNPARSABLE) return INVALID;
  if (typeof v === "string") return v.slice(0, NOTES_MAX);
  if (typeof v !== "object" || v === null || JSON.stringify(v).length > NOTES_MAX) return INVALID;
  return isStructured(v) ? structuredNotes(v as Record<string, unknown>) : v as Record<string, unknown> | unknown[];
}

export function draftArgs(p: Record<string, unknown>): DraftArgs {
  return {
    action: String(p.action ?? ""),
    host: str(p._host) ?? LOCAL_HOST,
    session: str(p._session) ?? "unknown",
    dataDir: str(p._dataDir),
    contentId: str(p.content_id),
    topicId: str(p.topic_id),
    inspiration: str(p.inspiration),
    platform: str(p.platform),
    url: str(p.url),
    quote: typeof p.quote === "string" ? p.quote : undefined,
    claim: str(p.claim),
    mainLine: str(p.main_line),
    forWhom: str(p.for_whom),
    opening: str(p.opening),
    whyViral: str(p.why_viral),
    chain: p.chain,
    founderWords: str(p.founder_words),
    chosenOption: str(p.chosen_option),
    genre: str(p.genre)?.toLowerCase(),
    title: str(p.title),
    body: typeof p.body === "string" ? p.body : undefined,
    note: str(p.note),
    citations: p.citations,
    baseVersion: intOf(p.base_version),
    reviewNotes: notesOf(p.review_notes),
    feedback: parseFeedback(p.feedback),
    exemplars: parsePins(p.exemplars),
    candidates: parseCandidates(p.candidates),
    testRead: parseTestRead(p.test_read),
    target: str(p.target)?.toLowerCase(),
    cites: parseCites(p.cites),
    text: typeof p.text === "string" && p.text.trim() ? p.text : undefined,
    exemplarId: str(p.exemplar_id),
    compact: p.context_mode === "compact",
    geminiModel: p.gemini_model === undefined ? undefined : str(p.gemini_model) ?? "",
    briefId: p.brief_id === undefined ? undefined : str(p.brief_id) ?? "",
    rivalId: str(p.rival_id),
    rivalPick: parseRivalPick(p.rival_pick),
  };
}

/** 论证链：数组直接用；像 JSON 的字符串解析（修引号重试），普通字符串按行切；别的类型报错（不悄悄当空） */
export function normalizeChain(raw: unknown): string[] | null {
  let v = maybeJson(raw);
  if (v === UNPARSABLE) return null;
  if (typeof v === "string") v = v.split(/\n+/).map((l) => l.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, ""));
  if (!Array.isArray(v)) return null;
  return v.map((x) => String(x ?? "").trim()).filter(Boolean);
}
