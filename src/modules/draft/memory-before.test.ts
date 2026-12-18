/** 定稿面板「改前」：替换 / 删除条目附原条目原文；原条目没了就不带；不改 proposal_hash */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMemoryProposal } from "./memory-proposal.js";
import { attachBefore } from "./memory-before.js";

let tmp: string, dir: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "memory-before-"));
  dir = path.join(tmp, "data");
  await fs.mkdir(path.join(dir, "my-voice"), { recursive: true });
  await fs.writeFile(path.join(dir, "my-voice", "品味与避坑.md"), "# 品味与避坑\n- [t1] 开头不要寒暄\n- [t2] 别用串场句\n");
});
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

describe("attachBefore", () => {
  it("替换条目带上原条目原文；新增不带；提案哈希不变", async () => {
    const p = (await buildMemoryProposal("c1", "t", "h1", [
      { target: "taste", op: "replace", replaces_id: "t1", text: "开头直接给结论", source_quote: "开头别绕" },
      { target: "taste", op: "add", text: "少用排比", source_quote: "别排比" },
    ], dir))!;
    const hash = p.proposal_hash;
    const out = await attachBefore(p.items, dir);
    expect(out[0].before).toBe("[t1] 开头不要寒暄");
    expect(out[1].before).toBeUndefined();
    expect(p.proposal_hash).toBe(hash);
  });
  it("原条目已被删掉：不带 before", async () => {
    const p = (await buildMemoryProposal("c1", "t", "h1", [{ target: "taste", op: "remove", replaces_id: "t2", source_quote: "删掉" }], dir))!;
    await fs.writeFile(path.join(dir, "my-voice", "品味与避坑.md"), "# 品味与避坑\n- [t1] 开头不要寒暄\n");
    const out = await attachBefore(p.items, dir);
    expect(out[0]).not.toHaveProperty("before");
  });
});
