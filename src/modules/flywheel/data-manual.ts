/**
 * 数据页手填（数据页规格 §L.71–74）：回流抓不到的数——涨粉、当时播放、31 岁+、支柱标签、每周私信线索。
 *
 * 单独记在 <工作区>/data-manual.json，不改 outcomes.jsonl。做法照 outcome-links：
 * 原子写、同进程串行、文件坏了报错（不当成「没填过」）。作品按 Work.key 记，线索按北京时间的周一记。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "../../storage/local-store.js";
import { writeJsonAtomic } from "../../storage/json-atomic.js";

export const PILLARS = ["A", "B", "C", "old"] as const;
export type Pillar = (typeof PILLARS)[number];

export interface WorkManual {
  follows?: number;
  views?: number;
  age31?: number;
  /** 最后一次补后台数的日期（北京时间） */
  at?: string;
  pillar?: Pillar;
}
export interface WeekLeads { company: number; coop: number; at: string }
export interface ManualData { works: Record<string, WorkManual>; leads: Record<string, WeekLeads> }

const FILE = "data-manual.json";
const filePath = (dataDir?: string) => path.join(getDataDir(dataDir), FILE);

/** 文件不在 = 还没填过；坏了要报出来 */
export async function readManual(dataDir?: string): Promise<ManualData> {
  let raw: string;
  try { raw = await fs.readFile(filePath(dataDir), "utf-8"); } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return { works: {}, leads: {} };
    throw e;
  }
  const json = JSON.parse(raw) as Partial<ManualData>;
  const isObj = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(json.works) || !isObj(json.leads)) throw new Error(`${FILE} 格式不对：缺 works 或 leads`);
  return { works: json.works!, leads: json.leads! };
}

let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

/** 北京时间的日期 */
export const shanghaiToday = (now: number): string => new Date(now + 8 * 3600_000).toISOString().slice(0, 10);

/** 北京时间这一周的周一 */
export function shanghaiMonday(now: number): string {
  const d = new Date(`${shanghaiToday(now)}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

export interface WorkPatch { key: string; follows?: number; views?: number; age31?: number; pillar?: Pillar | null; clear?: boolean }

const isInt = (v: unknown, min: number) => typeof v === "number" && Number.isInteger(v) && v >= min;

/** 边界校验：返回中文原因，null = 合法 */
export function validateWorkPatch(p: Record<string, unknown>): string | null {
  if (typeof p.key !== "string" || !p.key || p.key.length > 400) return "没有指明是哪条作品";
  if (p.follows !== undefined && !isInt(p.follows, 0)) return "涨粉要填 0 或正整数";
  if (p.views !== undefined && !isInt(p.views, 1)) return "当时播放要填大于 0 的整数";
  if (p.age31 !== undefined) {
    const a = p.age31;
    if (typeof a !== "number" || !Number.isFinite(a) || a < 0 || a > 100) return "31 岁+ 要填 0–100";
    if (Math.round(a * 10) !== a * 10) return "31 岁+ 最多一位小数";
  }
  if (p.pillar !== undefined && p.pillar !== null && !PILLARS.includes(p.pillar as Pillar)) return "支柱只能是 A / B / C / 旧定位";
  if (p.clear !== undefined && typeof p.clear !== "boolean") return "clear 只能是真或假";
  const any = ["follows", "views", "age31", "pillar"].some((k) => p[k] !== undefined) || p.clear === true;
  if (!any) return "什么都没填";
  return null;
}

function applyPatch(cur: WorkManual, p: WorkPatch, now: number): WorkManual | null {
  const next: WorkManual = { ...cur };
  if (p.clear) { delete next.follows; delete next.views; delete next.age31; delete next.at; }
  const nums = (["follows", "views", "age31"] as const).filter((k) => p[k] !== undefined);
  for (const k of nums) next[k] = p[k];
  if (nums.length) next.at = shanghaiToday(now);
  if (p.pillar === null) delete next.pillar;
  else if (p.pillar !== undefined) next.pillar = p.pillar;
  return Object.keys(next).length ? next : null;
}

export function saveWorkManual(p: WorkPatch, dataDir?: string, now = Date.now()): Promise<WorkManual | null> {
  const bad = validateWorkPatch(p as unknown as Record<string, unknown>);
  if (bad) return Promise.reject(new Error(bad));
  return serial(async () => {
    const all = await readManual(dataDir);
    const next = applyPatch(all.works[p.key] ?? {}, p, now);
    const works = { ...all.works };
    if (next) works[p.key] = next; else delete works[p.key];
    await writeJsonAtomic(filePath(dataDir), { version: 1, works, leads: all.leads });
    return next;
  });
}

export function validateLeads(p: Record<string, unknown>): string | null {
  const ok = (v: unknown) => isInt(v, 0) && (v as number) <= 999;
  if (!ok(p.company)) return "讲了自家公司情况要填 0–999 的整数";
  if (!ok(p.coop)) return "问合作要填 0–999 的整数";
  return null;
}

/** 记本周（北京时间的周一）；同一周再记 = 覆盖，overwritten 告诉前端 */
export function saveLeads(p: { company: number; coop: number }, dataDir?: string, now = Date.now()): Promise<{ week: string; overwritten: boolean }> {
  const bad = validateLeads(p as unknown as Record<string, unknown>);
  if (bad) return Promise.reject(new Error(bad));
  return serial(async () => {
    const all = await readManual(dataDir);
    const week = shanghaiMonday(now);
    const overwritten = Boolean(all.leads[week]);
    const leads = { ...all.leads, [week]: { company: p.company, coop: p.coop, at: shanghaiToday(now) } };
    await writeJsonAtomic(filePath(dataDir), { version: 1, works: all.works, leads });
    return { week, overwritten };
  });
}
