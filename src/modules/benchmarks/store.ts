/**
 * 活爆款库（Harness v2 §2 资产 ④；Codex #11、B12、B13）：
 * - 目录、索引与正文文件全部经真实路径隔离校验（拒绝 symlink 逃逸与跨工作区串读写）；
 * - 正文按不可变版本文件 entries/<id>-<hash>.md 落盘，最后原子切换 index.json，
 *   且 unchanged 快路径与 get 都复核正文 sha256 与索引登记哈希一致（消除分步失败导致永久错配）；
 * - 只读兼容旧 <dataDir>/exemplars/：严格排除 voice_ref、retired 与非当前版本。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { getDataDir } from "../../storage/local-store.js";
import { writeJsonAtomicMkdir, writeTextAtomicMkdir } from "../../storage/json-atomic.js";
import { readExemplarManifest, readExemplarText } from "../exemplar/store.js";

export const BENCHMARK_GOALS = ["reach", "leads", "both"] as const;
export type BenchmarkGoal = (typeof BENCHMARK_GOALS)[number];
export const METRIC_KEYS = ["views", "likes", "shares", "favorites", "comments", "duration"] as const;
export type BenchmarkMetrics = Partial<Record<(typeof METRIC_KEYS)[number], number>>;

export interface BenchmarkInput {
  title: string; url?: string; source_platform?: string; track_tags: string[]; goal: BenchmarkGoal; metrics: BenchmarkMetrics;
  hook_analysis?: string; structure_notes?: string; takeaway?: string; avoid?: string; transcript: string;
}
export interface BenchmarkIndexEntry {
  id: string; title: string; url?: string; source_platform?: string; track_tags: string[]; goal: BenchmarkGoal; metrics: BenchmarkMetrics;
  takeaway: string; hash: string; file?: string; added_at: string; updated_at: string;
}
interface BenchmarkIndex { schema: 1; items: BenchmarkIndexEntry[] }
export interface CompactBenchmark extends Omit<BenchmarkIndexEntry, "hash" | "file" | "added_at" | "updated_at"> { source: "benchmarks" | "legacy_exemplar" }

export class BenchmarkError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const ID = /^bm-[a-f0-9]{12}$/;
const HASH_RE = /^[a-f0-9]{16}$/;
const LEGACY_PREFIX = "ex:";
const within = (root: string, target: string) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
export const benchmarksDir = (dataDir?: string) => path.join(getDataDir(dataDir), "benchmarks");
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

/** B12：校验 benchmarks 目录及内部文件真实路径不逃出当前工作区 dataDir，拒绝 symlink */
async function safeBenchmarksDir(dataDir?: string): Promise<string> {
  const base = path.resolve(getDataDir(dataDir));
  const realBase = await fs.realpath(base).catch(() => base);
  const dir = path.join(realBase, "benchmarks");
  try {
    const st = await fs.lstat(dir);
    if (st.isSymbolicLink()) throw new BenchmarkError("path_escape", `爆款库目录 ${dir} 是符号链接，拒绝跨目录读写`);
    if (!st.isDirectory()) throw new BenchmarkError("path_escape", `爆款库路径 ${dir} 不是目录`);
    const realDir = await fs.realpath(dir);
    if (!within(realBase, realDir)) throw new BenchmarkError("path_escape", `爆款库目录 ${dir} 指向了工作区之外，拒绝读写`);
    return realDir;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return dir;
    if (e instanceof BenchmarkError) throw e;
    throw new BenchmarkError("dir_unreadable", `爆款库目录不可用：${(e as Error).message}`);
  }
}

async function safeFileInDir(dir: string, rel: string, mustExist: boolean): Promise<string> {
  const full = path.resolve(dir, rel);
  if (!within(dir, full)) throw new BenchmarkError("path_escape", `爆款文件路径越界：${rel}`);
  const parent = path.dirname(full);
  const pst = await fs.lstat(parent).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
  if (pst?.isSymbolicLink()) throw new BenchmarkError("path_escape", `爆款子目录是符号链接，拒绝读写`);
  const st = await fs.lstat(full).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
  if (st?.isSymbolicLink()) throw new BenchmarkError("path_escape", `爆款文件 ${rel} 是符号链接，拒绝读写`);
  if (st) {
    const real = await fs.realpath(full);
    if (!within(dir, real)) throw new BenchmarkError("path_escape", `爆款文件 ${rel} 指向工作区之外`);
    return real;
  }
  if (mustExist) throw new BenchmarkError("entry_unreadable", `爆款文件不存在：${rel}`);
  return full;
}

function versionedRel(id: string, hash: string): string {
  return path.join("entries", `${id}-${hash}.md`);
}

function entryRelOf(entry: BenchmarkIndexEntry): string {
  if (entry.file && /^entries\/bm-[a-f0-9]{12}-[a-f0-9]{16}\.md$/.test(entry.file)) return entry.file;
  if (HASH_RE.test(entry.hash)) return versionedRel(entry.id, entry.hash);
  return `${entry.id}.md`;
}

async function readIndexInDir(dir: string): Promise<BenchmarkIndex> {
  let file: string;
  try { file = await safeFileInDir(dir, "index.json", true); }
  catch (e) {
    if (e instanceof BenchmarkError && e.code === "entry_unreadable") return { schema: 1, items: [] };
    throw e;
  }
  let raw: string;
  try { raw = await fs.readFile(file, "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, items: [] };
    throw new BenchmarkError("index_unreadable", `爆款库索引读不了：${(e as Error).message}`);
  }
  try {
    const idx = JSON.parse(raw) as BenchmarkIndex;
    if (idx?.schema !== 1 || !Array.isArray(idx.items) || !idx.items.every((x) => typeof x?.id === "string" && ID.test(x.id))) throw new Error("结构不对");
    return idx;
  } catch (e) {
    throw new BenchmarkError("index_corrupt", `爆款库索引 ${file} 解析失败（${(e as Error).message}）：没有覆盖它，请修复或从备份恢复`);
  }
}

export async function readBenchmarkIndex(dataDir?: string): Promise<BenchmarkIndex> {
  return readIndexInDir(await safeBenchmarksDir(dataDir));
}

const chains = new Map<string, Promise<unknown>>();
async function serial<T>(dataDir: string | undefined, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await safeBenchmarksDir(dataDir);
  const key = path.resolve(dir);
  const next = (chains.get(key) ?? Promise.resolve()).then(() => fn(dir), () => fn(dir));
  chains.set(key, next.catch(() => undefined));
  return next;
}

/** 同一来源（有 url 认 url，没有认标题 + 原文）得到同一个 id：重复入库是更新，不是新增 */
export function benchmarkId(x: Pick<BenchmarkInput, "url" | "title" | "transcript">): string {
  const key = x.url?.trim() ? `url:${x.url.trim()}` : `text:${x.title.trim()}\n${x.transcript.trim()}`;
  return `bm-${sha(key).slice(0, 12)}`;
}

function renderMarkdown(id: string, x: BenchmarkInput, at: string): string {
  const meta = [
    `id: ${id}`, `title: ${x.title}`, ...(x.url ? [`url: ${x.url}`] : []), ...(x.source_platform ? [`source_platform: ${x.source_platform}`] : []),
    `goal: ${x.goal}`, `track_tags: ${x.track_tags.join(", ")}`, `metrics: ${JSON.stringify(x.metrics)}`, `added_at: ${at}`,
  ];
  const sec = (h: string, t?: string) => (t?.trim() ? [`## ${h}`, t.trim(), ""] : []);
  return [`<!--`, ...meta, `-->`, `# ${x.title}`, "", ...sec("钩子拆解", x.hook_analysis), ...sec("结构", x.structure_notes), ...sec("可借鉴", x.takeaway), ...sec("别学", x.avoid), "## 原文 / 转写", x.transcript.trim(), ""].join("\n");
}

async function readVerifiedEntryText(dir: string, entry: BenchmarkIndexEntry): Promise<string | null> {
  const candidates = [entryRelOf(entry), `${entry.id}.md`];
  for (const rel of [...new Set(candidates)]) {
    let full: string;
    try { full = await safeFileInDir(dir, rel, true); } catch (e) {
      if (e instanceof BenchmarkError && e.code === "entry_unreadable") continue;
      throw e;
    }
    const text = await fs.readFile(full, "utf8");
    if (sha(text).slice(0, 16) === entry.hash) return text;
  }
  return null;
}

export function addBenchmark(x: BenchmarkInput, dataDir?: string): Promise<{ id: string; outcome: "created" | "updated" | "unchanged" }> {
  return serial(dataDir, async (dir) => {
    const idx = await readIndexInDir(dir);
    const id = benchmarkId(x);
    const at = new Date().toISOString();
    const prev = idx.items.find((i) => i.id === id);
    const text = renderMarkdown(id, x, prev?.added_at ?? at);
    const hash = sha(text).slice(0, 16);
    // B13：unchanged 快路径必须确认盘上正文哈希与索引一致，防止上次半途失败后永久错配
    if (prev?.hash === hash && await readVerifiedEntryText(dir, prev) !== null) {
      return { id, outcome: "unchanged" as const };
    }
    const rel = versionedRel(id, hash);
    const dest = await safeFileInDir(dir, rel, false);
    await writeTextAtomicMkdir(dest, text);
    const entry: BenchmarkIndexEntry = {
      id, title: x.title, ...(x.url ? { url: x.url } : {}), ...(x.source_platform ? { source_platform: x.source_platform } : {}),
      track_tags: x.track_tags, goal: x.goal, metrics: x.metrics,
      takeaway: (x.takeaway ?? x.hook_analysis ?? x.structure_notes ?? "").slice(0, 120),
      hash, file: rel, added_at: prev?.added_at ?? at, updated_at: at,
    };
    const idxFile = await safeFileInDir(dir, "index.json", false);
    await writeJsonAtomicMkdir(idxFile, { schema: 1, items: [...idx.items.filter((i) => i.id !== id), entry] });
    return { id, outcome: prev ? "updated" as const : "created" as const };
  });
}

/** 旧范文库里能当爆款参考的：只要对标范文 / 结构卡 / 手法卡，排除口吻参考与已换下的，只取当前版本 */
async function legacyEntries(warnings: string[], dataDir?: string): Promise<CompactBenchmark[]> {
  try {
    const m = await readExemplarManifest(dataDir);
    return m.exemplars.filter((e) => e.kind !== "voice_ref" && !e.retired).map((e) => ({
      id: `${LEGACY_PREFIX}${e.id}`, title: e.versions.find((v) => v.version === e.current)?.title ?? e.title, track_tags: [e.genre, e.kind], goal: "reach" as const, metrics: {},
      takeaway: "旧范文库（只读）：按需 get 读全文", source: "legacy_exemplar" as const,
    }));
  } catch (e) {
    warnings.push(`旧范文库读不了：${(e as Error).message}`);
    return [];
  }
}

export interface ListQuery { tag?: string; goal?: string; query?: string; limit?: number }

export async function listBenchmarks(q: ListQuery, dataDir?: string): Promise<{ items: CompactBenchmark[]; total: number; warnings: string[] }> {
  const warnings: string[] = [];
  const dir = await safeBenchmarksDir(dataDir);
  const own = (await readIndexInDir(dir)).items.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map(({ hash: _h, file: _f, added_at: _a, updated_at: _u, ...rest }) => ({ ...rest, source: "benchmarks" as const }));
  const all = [...own, ...await legacyEntries(warnings, dataDir)];
  const needle = q.query?.trim().toLowerCase();
  const hit = all.filter((x) => (!q.tag || x.track_tags.includes(q.tag)) && (!q.goal || x.goal === q.goal || x.goal === "both")
    && (!needle || `${x.title}\n${x.takeaway}\n${x.track_tags.join(" ")}`.toLowerCase().includes(needle)));
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 50);
  return { items: hit.slice(0, limit), total: hit.length, warnings };
}

export async function getBenchmark(id: string, dataDir?: string): Promise<{ id: string; source: CompactBenchmark["source"]; title: string; text: string; version?: number }> {
  if (id.startsWith(LEGACY_PREFIX)) {
    const raw = id.slice(LEGACY_PREFIX.length);
    const m = await readExemplarManifest(dataDir);
    const e = m.exemplars.find((x) => x.id === raw);
    if (!e || e.kind === "voice_ref" || e.retired) throw new BenchmarkError("not_found", `爆款库里没有 ${id}（口吻参考与已换下的旧范文不在这里）`);
    return { id, source: "legacy_exemplar", title: e.title, text: await readExemplarText(e.id, e.current, dataDir, m), version: e.current };
  }
  if (!ID.test(id)) throw new BenchmarkError("bad_id", `爆款 id 不合法：${id}`);
  const dir = await safeBenchmarksDir(dataDir);
  const idx = await readIndexInDir(dir);
  const entry = idx.items.find((i) => i.id === id);
  if (!entry) throw new BenchmarkError("not_found", `爆款库里没有 ${id}`);
  const text = await readVerifiedEntryText(dir, entry);
  if (text === null) throw new BenchmarkError("entry_corrupt", `爆款 ${id} 的正文缺失或与索引哈希对不上，请重新入库`);
  return { id, source: "benchmarks", title: entry.title, text };
}
