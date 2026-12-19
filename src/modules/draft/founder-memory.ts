/**
 * 创始人活记忆 `我的说话/`（Harness v2 §2 资产 ①；Codex #7、#8）。
 *
 * 目录：只有 dataDir 恰好是资料库 default 工作区（<libraryRoot>/workspaces/default，且库根有 autocrew-library.json）、
 * <libraryRoot>/我的说话 存在、realpath 不逃出库根、里面的文件也不逃出记忆根时，才绑库根这份；
 * 其余工作区 / 沙箱 / 测试一律用 <dataDir>/my-voice（同样拒 symlink 逃逸）。
 *
 * 四份纯 Markdown：判断库 / 口吻语料 / 品味与避坑 / 受众与获客（中英文件名都认）；
 * 另有两份可选：错题本（72 小时回流）、封面与标题网感方法论（封面字 / 标题出词的公式与硬检验），缺了不报 warning。
 * 判断库按严格枚举解析：未知 / 缺失 / 冲突的公开级别一律当 private；private 与已撤回的条目根本不出这个模块；
 * 「需确认」只给 {id, title, visibility, needs_confirmation}，不给原话；只有 active + public + firsthand 能当亲历（Codex #7 精确匹配）。
 * 读失败、缺文件、坏格式全部进 warnings，绝不静默当成空记忆。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getDataDir } from "../../storage/local-store.js";
import { LIBRARY_MARKER } from "../../storage/storage-roots.js";
import { loadProfile, personaSummary } from "../profile/creator-profile.js";

export const MAX_TASTE_ITEMS = 15;
export const LIBRARY_MEMORY_DIR = "我的说话";
export const WORKSPACE_MEMORY_DIR = "my-voice";

export type MemoryTarget = "judgment" | "voice" | "taste" | "audience";
/** 每份文件的候选名：第一个是新建时用的名字 */
export const MEMORY_FILES: Record<MemoryTarget, readonly string[]> = {
  judgment: ["判断库.md", "judgments.md"],
  voice: ["口吻语料.md", "voice.md"],
  taste: ["品味与避坑.md", "taste.md"],
  audience: ["受众与获客.md", "audience.md"],
};

export type JudgmentKind = "opinion" | "firsthand" | "hearsay" | "hypothesis" | "unknown";
export type JudgmentVisibility = "public" | "confirm" | "private";
export type JudgmentStatus = "active" | "pending" | "retracted";

export interface Judgment {
  id: string; title: string; judgment: string; quote: string; kind: JudgmentKind; visibility: JudgmentVisibility;
  status: JudgmentStatus; applies_to: string; source: string;
}

export type JudgmentView =
  | ({ visibility: "public"; can_use_as_firsthand: boolean } & Omit<Judgment, "visibility">)
  | { id: string; title: string; visibility: "confirm"; needs_confirmation: true };

export interface TasteItem { id: string; text: string }

export interface MemoryRoot { ok: true; root: string; source: "library" | "workspace" }
export type RootResult = MemoryRoot | { ok: false; error: string };

export interface FounderMemory {
  root: string | null;
  source: "library" | "workspace" | null;
  files: Record<MemoryTarget, { name: string | null; exists: boolean }>;
  judgments: JudgmentView[];
  voice: string | null;
  taste: TasteItem[];
  audience: { text: string; from: "file" } | { from: "profile"; industry: string | null; audience_persona: string | null } | null;
  /** 可选：发布后 72 小时回流错题本（假阳性 / 假阴性）；文件不存在时为 null 且不报 warning */
  mistakes: string | null;
  /** 可选：封面与标题网感方法论（封面大字 / 副标 / 标题候选怎么出词）；文件不存在时为 null 且不报 warning */
  cover_title: string | null;
  never: string[];
  warnings: string[];
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const within = (root: string, target: string) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

async function exists(p: string): Promise<boolean> {
  try { await fs.lstat(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
}

/** 记忆根里每个现有文件（含子目录里的）realpath 都要在根内；禁止符号链接、硬链接（nlink > 1）与跨文件共享 inode（B09） */
async function escapingEntry(realRoot: string, dir: string, seenInodes: Map<string, string>): Promise<string | null> {
  for (const name of await fs.readdir(dir)) {
    const p = path.join(dir, name);
    const st = await fs.lstat(p).catch(() => null);
    if (!st) return p;
    if (st.isSymbolicLink()) return p;
    const real = await fs.realpath(p).catch(() => null);
    if (!real || !within(realRoot, real)) return p;
    if (st.isFile()) {
      if (st.nlink > 1) return p;
      const inoKey = `${st.dev}:${st.ino}`;
      const prev = seenInodes.get(inoKey);
      if (prev && prev !== real) return p;
      seenInodes.set(inoKey, real);
    } else if (st.isDirectory()) {
      const inner = await escapingEntry(realRoot, p, seenInodes);
      if (inner) return inner;
    }
  }
  return null;
}

async function checkedRoot(root: string, fence: string, source: MemoryRoot["source"], forbiddenSubtree?: string): Promise<RootResult> {
  const realFence = await fs.realpath(fence);
  const real = await fs.realpath(root);
  if (!within(realFence, real)) return { ok: false, error: `记忆目录 ${root} 指向了 ${fence} 之外（符号链接逃逸），拒绝读写` };
  if (forbiddenSubtree) {
    const realForbidden = await fs.realpath(forbiddenSubtree).catch(() => path.resolve(forbiddenSubtree));
    if (within(realForbidden, real)) return { ok: false, error: `共享记忆目录 ${root} 指向了工作区目录 ${forbiddenSubtree} 内（跨工作区隔离拒绝），拒绝读写` };
  }
  if (!(await fs.stat(real)).isDirectory()) return { ok: false, error: `记忆目录 ${root} 不是文件夹` };
  const bad = await escapingEntry(real, real, new Map());
  if (bad) return { ok: false, error: `记忆目录里的 ${bad} 是符号链接、硬链接或指向了目录之外（安全隔离拒绝），拒绝读写` };
  // 所有记忆文件（含可选错题本与封面标题网感方法论）之间不允许共享真实路径或底层 inode（防跨类型别名绕过隐私过滤）
  const seenPath = new Map<string, string>();
  const seenIno = new Map<string, string>();
  const buckets: Array<[string, readonly string[]]> = [
    ...(Object.keys(MEMORY_FILES) as MemoryTarget[]).map((t) => [t, MEMORY_FILES[t]] as [string, readonly string[]]),
    ["mistakes", MISTAKES_FILES],
    ["cover_title", COVER_TITLE_FILES],
  ];
  for (const [bucket, names] of buckets) {
    for (const name of names) {
      const p = path.join(real, name);
      if (!(await exists(p))) continue;
      const lst = await fs.lstat(p);
      if (lst.isSymbolicLink() || lst.nlink > 1) return { ok: false, error: `记忆文件 ${name} 存在链接别名（硬链接/符号链接），拒绝读取` };
      const r = await fs.realpath(p);
      const prevPath = seenPath.get(r);
      if (prevPath && prevPath !== bucket) return { ok: false, error: `记忆文件 ${name} 与 ${prevPath} 指向同一文件，拒绝读取` };
      seenPath.set(r, bucket);
      const inoKey = `${lst.dev}:${lst.ino}`;
      const prevIno = seenIno.get(inoKey);
      if (prevIno && prevIno !== bucket) return { ok: false, error: `记忆文件 ${name} 与 ${prevIno} 共享同一文件节点，拒绝读取` };
      seenIno.set(inoKey, bucket);
    }
  }
  return { ok: true, root: real, source };
}

/** 只有资料库 default 工作区绑库根的 我的说话/；其余落 <dataDir>/my-voice（不存在也返回它，写时再建） */
export async function resolveMemoryRoot(dataDir?: string): Promise<RootResult> {
  const dd = path.resolve(getDataDir(dataDir));
  try {
    const ws = path.dirname(dd);
    const libRoot = path.dirname(ws);
    const isDefault = path.basename(dd) === "default" && path.basename(ws) === "workspaces";
    const libMemory = path.join(libRoot, LIBRARY_MEMORY_DIR);
    if (isDefault && await exists(path.join(libRoot, LIBRARY_MARKER)) && await exists(libMemory)) {
      return await checkedRoot(libMemory, libRoot, "library", ws);
    }
    const own = path.join(dd, WORKSPACE_MEMORY_DIR);
    if (!(await exists(own))) return { ok: true, root: own, source: "workspace" };
    return await checkedRoot(own, dd, "workspace");
  } catch (e) {
    return { ok: false, error: `记忆目录读不了：${errText(e)}` };
  }
}

/** 这个目标现有的文件（按候选名找）；都没有 = 新建时用第一个名字 */
export async function targetFile(root: string, target: MemoryTarget): Promise<{ path: string; exists: boolean }> {
  for (const name of MEMORY_FILES[target]) {
    const p = path.join(root, name);
    if (await exists(p)) return { path: p, exists: true };
  }
  return { path: path.join(root, MEMORY_FILES[target][0]), exists: false };
}

/** 读文件全文；不存在 = null；读不了抛 */
export async function readIfExists(p: string): Promise<string | null> {
  try { return await fs.readFile(p, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}

// ── 判断库 ──────────────────────────────────────────────────────────────

const KIND_MAP = new Map<string, JudgmentKind>([
  ["观点", "opinion"], ["opinion", "opinion"],
  ["亲历", "firsthand"], ["firsthand", "firsthand"],
  ["转述", "hearsay"], ["hearsay", "hearsay"],
  ["假设", "hypothesis"], ["hypothesis", "hypothesis"],
]);
const VIS_MAP = new Map<string, JudgmentVisibility>([
  ["可公开", "public"], ["public", "public"],
  ["需确认", "confirm"], ["confirm", "confirm"],
  ["不进稿", "private"], ["不公开", "private"], ["private", "private"],
]);
const STATUS_MAP = new Map<string, JudgmentStatus>([
  ["生效", "active"], ["已确认", "active"], ["active", "active"],
  ["待定", "pending"], ["待确认", "pending"], ["pending", "pending"],
  ["已撤回", "retracted"], ["撤回", "retracted"], ["retracted", "retracted"],
]);
const FIELD_KEYS = new Map<string, string>([
  ["判断", "judgment"], ["judgment", "judgment"],
  ["原话", "quote"], ["quote", "quote"],
  ["类型", "kind"], ["kind", "kind"], ["type", "kind"],
  ["适用", "applies_to"], ["applies_to", "applies_to"],
  ["出处", "source"], ["source", "source"],
  ["能否公开", "visibility"], ["公开", "visibility"], ["visibility", "visibility"],
  ["状态", "status"], ["status", "status"],
]);
const VALID_PUBLIC_KINDS: ReadonlySet<JudgmentKind> = new Set(["opinion", "firsthand", "hearsay", "hypothesis"]);
const VALID_VISIBLE_STATUSES: ReadonlySet<JudgmentStatus> = new Set(["active", "pending"]);
export const JUDGMENT_HEAD = /^###\s+([A-Za-z]+\d+)\s*(.*)$/;
const FIELD_LINE = /^\s*(?:[-*]\s*)?([^:：\s]+)\s*[:：]\s*(.*)$/;

/**
 * 提取单个严格枚举词（兼容真实判断库里 `**需确认**（说明）` / `可公开（客服外包不得具名）` 的括号备注）：
 * 只认「可选 **包裹** 的完整词 + 可选括号备注」，绝不做子串匹配（`非亲历`、`观点 + 亲历` 均判 unknown）。
 */
function leadingEnumToken(raw: string): string {
  const s = raw.trim();
  const stripped = s.replace(/^\*\*([^*]+)\*\*/, "$1").trim();
  const m = /^([^\s（()）+＋,，;；/、]+)(?:\s*(?:（[^）]*）|\([^)]*\)))*$/.exec(stripped);
  return m ? m[1].trim() : s;
}

/** 枚举字段：使用 Map 精确匹配（免疫原型链属性如 constructor/toString）；同一字段多值不同 = 冲突（B10） */
function enumOf<T extends string>(values: string[], map: ReadonlyMap<string, T>): T | "unknown" | "conflict" | "missing" {
  if (!values.length) return "missing";
  const got = new Set(values.map((v) => {
    const tok = leadingEnumToken(v);
    return map.get(tok.toLowerCase()) ?? map.get(tok) ?? "unknown";
  }));
  if (got.size > 1) return "conflict";
  return [...got][0] as T | "unknown";
}

/** 支持同一行用 `｜` 或 `|` 并排写多个已知字段（如 `- 能否公开：可公开｜状态：待确认`），仅在后段是已知字段名时拆分 */
function splitFieldSegments(line: string): Array<[string, string]> {
  const m = FIELD_LINE.exec(line);
  if (!m) return [];
  const firstKey = FIELD_KEYS.get(m[1].trim().toLowerCase()) ?? FIELD_KEYS.get(m[1].trim());
  if (!firstKey) return [];
  const rawParts = m[2].split(/[｜|]/);
  const out: Array<[string, string]> = [[firstKey, rawParts[0].trim()]];
  for (let i = 1; i < rawParts.length; i++) {
    const part = rawParts[i].trim();
    const sub = /^([^:：\s]+)\s*[:：]\s*(.*)$/.exec(part);
    const subKey = sub ? (FIELD_KEYS.get(sub[1].trim().toLowerCase()) ?? FIELD_KEYS.get(sub[1].trim())) : undefined;
    if (sub && subKey) out.push([subKey, sub[2].trim()]);
    else out[out.length - 1][1] = `${out[out.length - 1][1]}｜${part}`;
  }
  return out;
}

function parseBlock(id: string, title: string, lines: string[]): Judgment {
  const fields: Record<string, string[]> = {};
  for (const line of lines) {
    for (const [key, val] of splitFieldSegments(line)) (fields[key] ??= []).push(val);
  }
  const kind = enumOf(fields.kind ?? [], KIND_MAP);
  const vis = enumOf(fields.visibility ?? [], VIS_MAP);
  const status = enumOf(fields.status ?? [], STATUS_MAP);
  const one = (k: string) => (fields[k] ?? []).join(" ").trim();
  // B10：任何未知或冲突枚举（包括 kind 未知/冲突）一律按私密/不可下发处理；缺失状态默认为 pending（不能当已确认亲历）
  const invalidKind = kind === "unknown" || kind === "conflict" || kind === "missing";
  return {
    id, title: title.trim(), judgment: one("judgment"), quote: one("quote"), applies_to: one("applies_to"), source: one("source"),
    kind: invalidKind ? "unknown" : kind,
    visibility: invalidKind || (vis !== "public" && vis !== "confirm" && vis !== "private") ? "private" : vis,
    status: status === "missing" ? "pending" : status === "unknown" || status === "conflict" ? "retracted" : status,
  };
}

/** 全部条目（含不公开 / 已撤回）：只给本模块与写回用，绝不直接交给写稿上下文 */
export function parseJudgments(text: string): Judgment[] {
  const out: Judgment[] = [];
  let cur: { id: string; title: string; lines: string[] } | null = null;
  const flush = () => { if (cur) out.push(parseBlock(cur.id, cur.title, cur.lines)); };
  for (const line of text.split(/\r?\n/)) {
    const head = JUDGMENT_HEAD.exec(line);
    if (head) { flush(); cur = { id: head[1].toUpperCase(), title: head[2], lines: [] }; continue; }
    if (/^#{1,3}\s/.test(line)) { flush(); cur = null; continue; }
    cur?.lines.push(line);
  }
  flush();
  return out;
}

/** 写稿上下文能看到的样子：private / 已撤回 / 非法类型一律不出；需确认只给标识；公开亲历必须显式 active */
export function judgmentViews(all: Judgment[]): JudgmentView[] {
  return all.flatMap((j): JudgmentView[] => {
    if (!VALID_VISIBLE_STATUSES.has(j.status) || !VALID_PUBLIC_KINDS.has(j.kind)) return [];
    if (j.visibility === "private") return [];
    if (j.visibility === "confirm") return [{ id: j.id, title: j.title, visibility: "confirm", needs_confirmation: true }];
    if (j.visibility !== "public") return [];
    const { visibility: _v, ...rest } = j;
    return [{ ...rest, visibility: "public", can_use_as_firsthand: j.kind === "firsthand" && j.status === "active" }];
  });
}

// ── 品味与避坑 ──────────────────────────────────────────────────────────

export const TASTE_LINE = /^\s*[-*]\s*\[([^\]\s]+)\]\s*(.+)$/;

export function parseTaste(text: string): TasteItem[] {
  return text.split(/\r?\n/).flatMap((l) => { const m = TASTE_LINE.exec(l); return m ? [{ id: m[1], text: m[2].trim() }] : []; });
}

// ── 读 ─────────────────────────────────────────────────────────────────

const VOICE_MAX = 12_000;
const AUDIENCE_MAX = 6_000;
const MISTAKES_MAX = 6_000;
const MISTAKES_FILES = ["错题本.md", "mistakes.md"] as const;
const COVER_TITLE_MAX = 8_000;
const COVER_TITLE_FILES = ["封面与标题网感方法论.md", "cover-title.md"] as const;

/** 可选记忆文件：存在即读（同样拒链接与逃逸），不存在 = null 且不报 warning */
async function readOptional(root: string, names: readonly string[], max: number, warnings: string[]): Promise<string | null> {
  try {
    for (const name of names) {
      const p = path.join(root, name);
      let lst: Awaited<ReturnType<typeof fs.lstat>>;
      try { lst = await fs.lstat(p); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
      if (lst.isSymbolicLink() || lst.nlink > 1) { warnings.push(`${p} 是符号链接或硬链接，已跳过（不允许跨文件/跨目录映射）`); return null; }
      if (!lst.isFile()) continue;
      const real = await fs.realpath(p);
      if (!within(root, real)) { warnings.push(`${p} 指向了记忆目录之外，没读`); return null; }
      const raw = (await fs.readFile(real, "utf8")).trim();
      return raw ? clip(raw, max) : null;
    }
    return null;
  } catch (e) {
    warnings.push(`${names[0]} 读不了：${errText(e)}`);
    return null;
  }
}

async function readTarget(root: string, target: MemoryTarget, warnings: string[]): Promise<{ name: string | null; text: string | null }> {
  try {
    const f = await targetFile(root, target);
    if (!f.exists) { warnings.push(`「我的说话」里还没有 ${MEMORY_FILES[target][0]}`); return { name: null, text: null }; }
    const lst = await fs.lstat(f.path);
    if (lst.isSymbolicLink() || lst.nlink > 1) { warnings.push(`${f.path} 是符号链接或硬链接，没读`); return { name: null, text: null }; }
    const real = await fs.realpath(f.path);
    if (!within(root, real)) { warnings.push(`${f.path} 指向了记忆目录之外，没读`); return { name: null, text: null }; }
    return { name: path.basename(f.path), text: await fs.readFile(real, "utf8") };
  } catch (e) {
    warnings.push(`${MEMORY_FILES[target][0]} 读不了：${errText(e)}`);
    return { name: null, text: null };
  }
}

async function profileFallback(warnings: string[], dataDir?: string): Promise<{ audience: FounderMemory["audience"]; never: string[] }> {
  const profile = await loadProfile(dataDir);
  if (!profile) { warnings.push("没有创作者档案（creator-profile.json 缺失或读不了）：受众与底线为空"); return { audience: null, never: [] }; }
  return {
    audience: { from: "profile", industry: profile.industry || null, audience_persona: personaSummary(profile.audiencePersona, { allTiers: true }) || null },
    never: profile.styleBoundaries?.never ?? [],
  };
}

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}\n…（超出 ${n} 字，后文省略）` : t);

/** 读四份记忆（加可选错题本与封面标题网感方法论），按隐私规则过滤后交给写稿上下文 */
export async function readFounderMemory(dataDir?: string): Promise<FounderMemory> {
  const warnings: string[] = [];
  const empty = { name: null, exists: false };
  const base: FounderMemory = { root: null, source: null, files: { judgment: empty, voice: empty, taste: empty, audience: empty }, judgments: [], voice: null, taste: [], audience: null, mistakes: null, cover_title: null, never: [], warnings };
  const profileWarnings: string[] = [];
  const fallback = await profileFallback(profileWarnings, dataDir);
  const r = await resolveMemoryRoot(dataDir);
  if (!r.ok) { warnings.push(r.error, ...profileWarnings); return { ...base, ...fallback }; }
  const [[j, v, t, a], mistakes, cover_title] = await Promise.all([
    Promise.all((["judgment", "voice", "taste", "audience"] as const).map((x) => readTarget(r.root, x, warnings))),
    readOptional(r.root, MISTAKES_FILES, MISTAKES_MAX, warnings),
    readOptional(r.root, COVER_TITLE_FILES, COVER_TITLE_MAX, warnings),
  ]);
  const taste = t.text ? parseTaste(t.text) : [];
  if (taste.length > MAX_TASTE_ITEMS) warnings.push(`品味与避坑有 ${taste.length} 条，超过上限 ${MAX_TASTE_ITEMS}：只给前 ${MAX_TASTE_ITEMS} 条，请创始人合并`);
  if (t.text && !taste.length) warnings.push("品味与避坑.md 里没有认得出的条目（格式：- [id] 原则）");
  const judgments = j.text ? parseJudgments(j.text) : [];
  if (j.text && !judgments.length) warnings.push("判断库.md 里没有认得出的条目（格式：### J01 标题）");
  let audience: FounderMemory["audience"] = a.text ? { text: clip(a.text, AUDIENCE_MAX), from: "file" } : null;
  if (!audience) { audience = fallback.audience; warnings.push(...profileWarnings); }
  const never = fallback.never;
  return {
    root: r.root, source: r.source,
    files: { judgment: { name: j.name, exists: Boolean(j.name) }, voice: { name: v.name, exists: Boolean(v.name) }, taste: { name: t.name, exists: Boolean(t.name) }, audience: { name: a.name, exists: Boolean(a.name) } },
    judgments: judgmentViews(judgments), voice: v.text ? clip(v.text, VOICE_MAX) : null, taste: taste.slice(0, MAX_TASTE_ITEMS), audience, mistakes, cover_title, never, warnings,
  };
}

/** 可当一手亲历的判断（精确 active + public + firsthand） */
export function firsthandJudgments(m: FounderMemory): JudgmentView[] {
  return m.judgments.filter((j) => j.visibility === "public" && j.can_use_as_firsthand);
}
