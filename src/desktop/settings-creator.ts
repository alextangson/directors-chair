/** A workspace's preferred posting times. No grants, jobs or platform writes. */
import { createHash } from "node:crypto";
import fs, { constants } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { videoPlatformsFor } from "../modules/publish/platform-caps.js";
import { withFileLock } from "../modules/publish/activity-ledger-lock.js";
import { assertDataDirWritable, resolveDataDir } from "../storage/storage-roots.js";
import { writeJsonAtomic } from "../storage/json-atomic.js";

type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const platforms = new Set<string>(videoPlatformsFor("zh"));
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const errorResult = (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) });

function parseRules(input: unknown) {
  if (!Array.isArray(input)) throw new Error("请按账号设置时段");
  const seen = new Set<string>();
  return input.map((row: unknown) => {
    if (!object(row)) throw new Error("账号排期格式不正确");
    const platform = text(row.platform), account = text(row.account), time = text(row.time);
    const timezone = text(row.timezone), cadence = text(row.cadence);
    if (!platforms.has(platform)) throw new Error("请选择中文视频平台");
    if (!account || account.length > 100 || /[\r\n]/.test(account)) throw new Error("请填写账号昵称");
    const key = JSON.stringify([platform, account]);
    if (seen.has(key)) throw new Error("同一平台的同名账号只能有一条排期，请修改已有时段");
    seen.add(key);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("请选择发布时间");
    if (!/^(UTC|[A-Za-z_]+\/[A-Za-z0-9_+/-]+)$/.test(timezone)) throw new Error("请选择有效时区");
    try { new Intl.DateTimeFormat("zh-CN", { timeZone: timezone }); }
    catch { throw new Error("请选择有效时区"); }
    const base = { platform, account, time, timezone, cadence };
    if (cadence === "daily") return base;
    if (cadence === "alternate") {
      const start = text(row.start);
      if (!/^\d{4}-\d\d-\d\d$/.test(start) || !Number.isFinite(Date.parse(start)) || new Date(start).toISOString().slice(0, 10) !== start) {
        throw new Error("隔天发布需要先选一个起始日期");
      }
      return { ...base, start };
    }
    if (cadence !== "weekly" || !Array.isArray(row.days) || !row.days.length ||
        row.days.some((n) => !Number.isInteger(n) || n < 1 || n > 7)) {
      throw new Error("每周发布请至少选择一天");
    }
    return { ...base, days: [...new Set<number>(row.days)].sort() };
  });
}

async function scheduleFile(input: Obj) {
  const root = resolveDataDir(typeof input._dataDir === "string" ? input._dataDir : undefined);
  const folder = path.join(root, "production");
  const file = path.join(folder, "account-schedule.json");
  for (const name of [folder, file]) {
    try {
      if ((await fs.lstat(name)).isSymbolicLink()) throw new Error("排期目录或文件不能是符号链接");
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return { root, folder, file };
}

async function read(file: string) {
  let raw: string | null = null;
  try { raw = await fs.readFile(file, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const doc: unknown = raw === null ? { schema_version: 1, rules: [] } : JSON.parse(raw);
  if (!object(doc) || doc.schema_version !== 1) throw new Error("账号排期版本无法识别，已保留原文件");
  const revision = createHash("sha256").update(JSON.stringify([file, raw])).digest("hex");
  return { revision, rules: parseRules(doc.rules) };
}

// Check executable presence only. Never read a key, execute a subprocess or probe a paid service.
async function hasGeminiCLI(): Promise<boolean> {
  const dirs = [path.join(os.homedir(), ".local/bin"), ...(process.env.PATH ?? "").split(path.delimiter)];
  for (const dir of new Set(dirs.filter((d) => path.isAbsolute(d)))) {
    const file = path.join(dir, "gemini-api");
    try {
      await fs.access(file, constants.X_OK);
      if ((await fs.stat(file)).isFile()) return true;
    } catch { /* try the next installed location */ }
  }
  return false;
}

export async function getCreatorSettings(input: Obj) {
  try {
    const { file } = await scheduleFile(input);
    return { ok: true, data: { ...await read(file), geminiInstalled: await hasGeminiCLI() } };
  } catch (e) { return errorResult(e); }
}

export async function setAccountSchedule(input: Obj) {
  if (!object(input) || input._modelCall) return { ok: false, error: "请本人在设置页保存账号排期" };
  try {
    const { file, root, folder } = await scheduleFile(input);
    const rules = parseRules(input.rules);
    assertDataDirWritable(root);
    await fs.mkdir(folder, { recursive: true });
    return await withFileLock(file, async () => {
      const current = await read(file);
      if (current.revision !== input.revision) return { ok: false, error: "排期或工作区已变化，请刷新后再保存" };
      if (JSON.stringify(current.rules) !== JSON.stringify(rules)) {
        await writeJsonAtomic(file, { schema_version: 1, rules });
      }
      const saved = await read(file);
      if (JSON.stringify(saved.rules) !== JSON.stringify(rules)) throw new Error("排期回读不一致，请刷新核对");
      return { ok: true, data: saved };
    });
  } catch (e) { return errorResult(e); }
}
