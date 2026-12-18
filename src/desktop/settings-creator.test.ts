import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, describe, it, expect } from "vitest";
import { buildIpcHandlers } from "./ipc.js";
import { validatePayload } from "./channel-contracts.js";

const handlers = buildIpcHandlers();
let dir: string;
const get = async (data = dir) => {
  const r = await handlers["settings:creator_get"]({ _dataDir: data });
  expect(r.ok).toBe(true);
  return r.data as { revision: string; rules: unknown[]; geminiInstalled: boolean };
};
const save = (revision: string, rules: unknown, extra = {}) =>
  handlers["settings:schedule_set"]({ revision, rules, _dataDir: dir, ...extra });
const rule = { platform: "douyin", account: "测试账号", time: "16:10", timezone: "Asia/Shanghai", cadence: "weekly", days: [1, 3] };

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "creator-settings-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("creator settings", () => {
  it("starts empty, checks a local executable without creating files, round-trips a preference only", async () => {
    const first = await get();
    expect(first.rules).toEqual([]);
    expect(typeof first.geminiInstalled).toBe("boolean");
    expect(await fs.readdir(dir)).toEqual([]);
    expect(validatePayload("settings:schedule_set", { rules: [] })).toMatch(/revision/);
    expect((await save(first.revision, [{ ...rule, authorization: true, days: [3, 1, 3] }])).ok).toBe(true);
    const saved = await get();
    expect(saved.rules).toEqual([rule]);
    expect(saved.revision).not.toBe(first.revision);
    expect(await fs.readdir(path.join(dir, "production"))).toEqual(["account-schedule.json"]);
    expect((await save(saved.revision, [])).ok).toBe(true);
    expect((await get()).rules).toEqual([]);
  });
  it("refuses conflicting browser writes, bearer updates and cross-workspace versions", async () => {
    const { revision } = await get();
    expect((await save(revision, [rule], { _modelCall: true })).ok).toBe(false);
    const other = await get(path.join(dir, "other"));
    expect((await save(other.revision, [rule])).ok).toBe(false);
    const results = await Promise.all(["11:20","14:10"].map(time => save(revision, [{ ...rule, time }])));
    expect(results.filter(r => r.ok)).toHaveLength(1);
    expect(results.find(r => !r.ok)?.error).toMatch(/变化/);
  });
  it("rejects malformed preferences and preserves existing data", async () => {
    const { revision } = await get();
    for (const invalid of [null, "[]", [rule, rule], ...[{ days: [] }, { days: ["2"] }, { account: " " },
      { cadence: "alternate", start: "2026-02-30" }, { time: "24:00" }, { timezone: "Wrong/Zone" },
      { platform: "other" }].map(change => [{ ...rule, ...change }])]) {
      expect((await save(revision, invalid)).ok).toBe(false);
    }
    expect((await save(revision, [{ ...rule, cadence: "alternate", start: "2026-12-20" }])).ok).toBe(true);
    const file = path.join(dir, "production/account-schedule.json");
    await fs.writeFile(file, "broken");
    expect((await handlers["settings:creator_get"]({ _dataDir: dir })).ok).toBe(false);
    expect((await save(revision, [])).ok).toBe(false);
    expect(await fs.readFile(file, "utf8")).toBe("broken");
  });
});
