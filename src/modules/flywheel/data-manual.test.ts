import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readManual, saveLeads, saveWorkManual, shanghaiMonday, validateWorkPatch } from "./data-manual.js";
import { createBoardHandler } from "../../desktop/board-route.js";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "manual-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

const NOV5 = Date.parse("2026-11-05T02:00:00Z"); // 北京 11-05 周四

describe("手填存储（§L.71–74）", () => {
  it("没有文件 = 空；填了读得回，留空的框不改，日期记北京时间", async () => {
    expect(await readManual(dir)).toEqual({ works: {}, leads: {} });
    await saveWorkManual({ key: "k1", follows: 30, views: 6000, age31: 59.4 }, dir, NOV5);
    await saveWorkManual({ key: "k1", follows: 40 }, dir, NOV5 + 86_400_000);
    expect((await readManual(dir)).works.k1).toEqual({ follows: 40, views: 6000, age31: 59.4, at: "2026-11-06" });
  });

  it("支柱单独改，不动后台数；清除只删手填数不删支柱；全空就删掉这条", async () => {
    await saveWorkManual({ key: "k", follows: 1, views: 10 }, dir, NOV5);
    await saveWorkManual({ key: "k", pillar: "A" }, dir, NOV5);
    await saveWorkManual({ key: "k", clear: true }, dir, NOV5);
    expect((await readManual(dir)).works.k).toEqual({ pillar: "A" });
    await saveWorkManual({ key: "k", pillar: null }, dir, NOV5);
    expect((await readManual(dir)).works.k).toBeUndefined();
  });

  it("并发两次都记住", async () => {
    await Promise.all([saveWorkManual({ key: "a", pillar: "B" }, dir), saveWorkManual({ key: "b", pillar: "C" }, dir)]);
    expect(Object.keys((await readManual(dir)).works).sort()).toEqual(["a", "b"]);
  });

  it("线索按北京时间周一记；同一周再记 = 覆盖并告诉前端", async () => {
    expect(shanghaiMonday(NOV5)).toBe("2026-11-02");
    expect(shanghaiMonday(Date.parse("2026-11-08T17:00:00Z"))).toBe("2026-11-09"); // 北京 11-09 周一 01:00
    expect(await saveLeads({ company: 2, coop: 0 }, dir, NOV5)).toEqual({ week: "2026-11-02", overwritten: false });
    expect(await saveLeads({ company: 3, coop: 1 }, dir, NOV5)).toEqual({ week: "2026-11-02", overwritten: true });
    expect((await readManual(dir)).leads["2026-11-02"]).toMatchObject({ company: 3, coop: 1 });
  });

  it("文件坏了报错，不当成没填过；不碰 outcomes.jsonl", async () => {
    await fs.writeFile(path.join(dir, "outcomes.jsonl"), "x\n");
    await saveWorkManual({ key: "a", pillar: "A" }, dir);
    expect(await fs.readFile(path.join(dir, "outcomes.jsonl"), "utf-8")).toBe("x\n");
    await fs.writeFile(path.join(dir, "data-manual.json"), "{oops");
    await expect(readManual(dir)).rejects.toThrow();
    await fs.writeFile(path.join(dir, "data-manual.json"), "{}");
    await expect(readManual(dir)).rejects.toThrow(/格式不对/);
  });

  it("校验类型和范围", () => {
    expect(validateWorkPatch({ key: "k", follows: -1 })).toMatch(/涨粉/);
    expect(validateWorkPatch({ key: "k", follows: 1.5 })).toMatch(/涨粉/);
    expect(validateWorkPatch({ key: "k", views: 0 })).toMatch(/播放/);
    expect(validateWorkPatch({ key: "k", age31: 101 })).toMatch(/0–100/);
    expect(validateWorkPatch({ key: "k", age31: 55.55 })).toMatch(/一位小数/);
    expect(validateWorkPatch({ key: "k", age31: "55" })).toMatch(/0–100/);
    expect(validateWorkPatch({ key: "k", pillar: "D" })).toMatch(/支柱/);
    expect(validateWorkPatch({ key: "k" })).toMatch(/没填/);
    expect(validateWorkPatch({ follows: 1 })).toMatch(/哪条/);
    expect(validateWorkPatch({ key: "k", age31: 0, follows: 0, views: 1 })).toBeNull();
  });
});

describe("POST /api/data/manual、/api/data/leads", () => {
  async function post(url: string, body: unknown, opts: { auth?: "session" | "bearer"; origin?: boolean } = {}) {
    const handler = createBoardHandler({
      authorize: () => opts.auth ?? "session", originAllowed: () => opts.origin ?? true,
      resolveDataDir: async () => dir, readBody: async () => JSON.stringify(body),
    });
    let status = 0, out = "";
    const res = { writeHead: (s: number) => { status = s; return res; }, end: (s?: string) => { out = s ?? ""; return res; }, setHeader: () => res };
    await handler({ method: "POST", headers: {} } as http.IncomingMessage, res as unknown as http.ServerResponse, new URL(`http://x${url}`));
    return { status, body: out ? JSON.parse(out) as { ok: boolean; error?: string; data?: unknown } : null };
  }

  it("合法的写进去；不合法 400 + 中文原因，什么都不写", async () => {
    expect((await post("/api/data/manual", { key: "k", follows: 3, views: 100 })).status).toBe(200);
    const bad = await post("/api/data/manual", { key: "k2", views: -5 });
    expect(bad.status).toBe(400);
    expect(bad.body!.error).toMatch(/播放/);
    expect(Object.keys((await readManual(dir)).works)).toEqual(["k"]);
    const leads = await post("/api/data/leads", { company: 1, coop: 1000 });
    expect(leads.status).toBe(400);
    expect(leads.body!.error).toMatch(/问合作/);
    expect((await post("/api/data/leads", { company: 1, coop: 0 })).status).toBe(200);
  });

  it("不是浏览器会话或来源不对 = 403", async () => {
    expect((await post("/api/data/manual", { key: "k", pillar: "A" }, { auth: "bearer" })).status).toBe(403);
    expect((await post("/api/data/leads", { company: 1, coop: 0 }, { origin: false })).status).toBe(403);
    expect(await readManual(dir)).toEqual({ works: {}, leads: {} });
  });
});
