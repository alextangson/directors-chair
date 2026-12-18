/**
 * 活爆款库 autocrew_benchmark（Harness v2 §2 资产 ④、§7；Codex #11）：入库校验、紧凑索引、按需取全文、只读兼容旧 exemplars/。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeBenchmark } from "./benchmark.js";
import { putExemplar, readExemplarManifest, exemplarsDir } from "../modules/exemplar/store.js";

let dir: string;
const run = (action: string, args: Record<string, unknown> = {}) => executeBenchmark({ action, ...args, _dataDir: dir });
const TRANSCRIPT = "全文第一句：老板们都在问 AI 能不能接客服。".repeat(20);
const ADD = { title: "AI 客服的真账", url: "https://example.com/v/1", transcript: TRANSCRIPT, hook_analysis: "开头直接给数字", takeaway: "先算账再上工具", track_tags: '["企业AI","客服"]', goal: "leads", metrics: '{"views":"120000","shares":3000}' };

beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "benchmark-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("add", () => {
  it("必填项缺了就拒：标题、原文、至少一条拆解；goal / metrics 不合法也拒", async () => {
    expect(await run("add", { ...ADD, title: "" })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("add", { ...ADD, transcript: " " })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("add", { ...ADD, hook_analysis: undefined, takeaway: undefined })).toMatchObject({ ok: false, code: "bad_param", error: expect.stringContaining("拆解") });
    expect(await run("add", { ...ADD, goal: "fame" })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("add", { ...ADD, metrics: { views: -1 } })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("add", { ...ADD, track_tags: "[坏" })).toMatchObject({ ok: false, code: "bad_param" });
  });

  it("中转序列化的 tags / metrics 能解析；同一来源重复入库是更新（同 id），内容不变就 unchanged", async () => {
    const a = await run("add", ADD);
    expect(a).toMatchObject({ ok: true, outcome: "created", id: expect.stringMatching(/^bm-[a-f0-9]{12}$/) });
    expect(await run("add", ADD)).toMatchObject({ ok: true, outcome: "unchanged", id: a.id });
    expect(await run("add", { ...ADD, takeaway: "换一句" })).toMatchObject({ ok: true, outcome: "updated", id: a.id });
    const list = await run("list");
    expect(list.items).toEqual([expect.objectContaining({ id: a.id, track_tags: ["企业AI", "客服"], metrics: { views: 120000, shares: 3000 }, goal: "leads" })]);
  });
});

describe("list / get", () => {
  it("list 只回紧凑索引（不含全文）；按 tag / goal / query 过滤；get 按需给全文", async () => {
    const a = await run("add", ADD);
    await run("add", { ...ADD, url: "https://example.com/v/2", title: "工具安利", track_tags: ["工具"], goal: "reach", takeaway: "演示要快" });
    const all = await run("list");
    expect(all.total).toBe(2);
    expect(JSON.stringify(all)).not.toContain("全文第一句");
    expect((await run("list", { tag: "客服" })).items).toHaveLength(1);
    expect((await run("list", { goal: "leads" })).items).toEqual([expect.objectContaining({ id: a.id })]);
    expect((await run("list", { query: "演示" })).items).toEqual([expect.objectContaining({ title: "工具安利" })]);
    const got = await run("get", { id: a.id });
    expect(got).toMatchObject({ ok: true, source: "benchmarks", title: "AI 客服的真账" });
    expect(got.text).toContain("全文第一句");
    expect(got.text).toContain("## 钩子拆解");
    expect(await run("get", { id: "bm-000000000000" })).toMatchObject({ ok: false, code: "not_found" });
    expect(await run("get", { id: "../x" })).toMatchObject({ ok: false, code: "bad_id" });
  });

  it("索引坏了是可见错误，不当成空库", async () => {
    await fs.mkdir(path.join(dir, "benchmarks"), { recursive: true });
    await fs.writeFile(path.join(dir, "benchmarks", "index.json"), "{坏");
    expect(await run("list")).toMatchObject({ ok: false, code: "index_corrupt" });
    expect(await run("add", ADD)).toMatchObject({ ok: false, code: "index_corrupt" });
  });
});

describe("只读兼容旧 exemplars/", () => {
  it("带上旧范文（只取当前版），严格排除口吻参考与已换下的", async () => {
    await putExemplar({ id: "bench-a", genre: "ganhuo", kind: "exemplar", title: "旧范文 A", text: "# A\n第一版" }, dir);
    await putExemplar({ id: "bench-a", genre: "ganhuo", kind: "exemplar", title: "旧范文 A", text: "# A\n第二版" }, dir);
    await putExemplar({ id: "voice-x", genre: "any", kind: "voice_ref", title: "口吻", text: "口吻原文" }, dir);
    await putExemplar({ id: "bench-old", genre: "ganhuo", kind: "exemplar", title: "换下的", text: "旧的" }, dir);
    const m = await readExemplarManifest(dir);
    m.exemplars.find((e) => e.id === "bench-old")!.retired = { at: "2026-12-01T00:00:00Z", replaced_by: "bench-a" };
    await fs.writeFile(path.join(exemplarsDir(dir), "manifest.json"), JSON.stringify(m));

    const list = await run("list");
    expect((list.items as Array<{ id: string; source: string }>).map((i) => [i.id, i.source])).toEqual([["ex:bench-a", "legacy_exemplar"]]);
    const got = await run("get", { id: "ex:bench-a" });
    expect(got).toMatchObject({ ok: true, version: 2, text: "# A\n第二版" });
    expect(await run("get", { id: "ex:voice-x" })).toMatchObject({ ok: false, code: "not_found" });
    expect(await run("get", { id: "ex:bench-old" })).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("B12 / B13 安全路径与版本化正文校验", () => {
  it("B12：benchmarks 目录符号链接逃逸工作区 → add/list/get 全拒", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "bm-outside-"));
    try {
      await fs.symlink(outside, path.join(dir, "benchmarks"));
      expect(await run("add", ADD)).toMatchObject({ ok: false, code: "path_escape" });
      expect(await run("list")).toMatchObject({ ok: false, code: "path_escape" });
      expect(await run("get", { id: "bm-000000000000" })).toMatchObject({ ok: false, code: "path_escape" });
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("B13：不可变版本文件 + 读/unchanged 哈希校验：正文损坏不静默返回错误内容，且重提同版可自愈", async () => {
    const a = await run("add", ADD);
    expect(a).toMatchObject({ ok: true, outcome: "created" });
    const entriesDir = path.join(dir, "benchmarks", "entries");
    const files = await fs.readdir(entriesDir);
    expect(files.length).toBe(1);
    const entryPath = path.join(entriesDir, files[0]);
    // 篡改已落盘正文，模拟部分提交/损坏
    await fs.writeFile(entryPath, "# 被篡改的正文\n");
    expect(await run("get", { id: a.id })).toMatchObject({ ok: false, code: "entry_corrupt" });
    // 再提交原始版本不应走 unchanged 快路径，必须重写恢复一致
    const healed = await run("add", ADD);
    expect(healed).toMatchObject({ ok: true, outcome: "updated", id: a.id });
    const got = await run("get", { id: a.id });
    expect(got).toMatchObject({ ok: true, title: ADD.title });
    expect(got.text).toContain("全文第一句");
  });
});
