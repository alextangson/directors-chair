/** 体裁手册上线后（spec 2026-10-13 §6.1）：start 不再加载 craft/method.md，文件本身不动；审稿提示词的 {{CRAFT}} 填手册全文 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeDraft } from "../../tools/draft.js";
import { getDataDir } from "../../storage/local-store.js";

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), "craft-method-")); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe("start 不再带 craft_method", () => {
  it("有方法页也不进上下文，文件保留原样", async () => {
    const file = path.join(getDataDir(dir), "craft", "method.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "# 方法\nMETHOD-SECRET");
    const r = (await executeDraft({ action: "start", inspiration: "用了 AI 反而更忙", _dataDir: dir, _host: "claude-code", _session: "s1" })) as Record<string, unknown>;
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r)).not.toContain("METHOD-SECRET");
    expect(r).not.toHaveProperty("craft_method");
    // v2 取消体裁手册锁：start 不再返回 playbooks_index
    expect(r).not.toHaveProperty("playbooks_index");
    expect(await fs.readFile(file, "utf8")).toBe("# 方法\nMETHOD-SECRET");
  });
});

describe("write-script 技能（spec 2026-12-19 v2）", () => {
  it("瘦身后只留目的、底线、活资产、两个拍板点和三读者自检；旧的表单式步骤与体裁锁不回来", async () => {
    const dir = path.join(import.meta.dirname, "../../../skills/write-script");
    const skill = await fs.readFile(path.join(dir, "SKILL.md"), "utf8");
    expect(skill.split("\n").length).toBeLessThanOrEqual(75);
    for (const k of ["verify_quote", "feedback_stream", "dossier", "autocrew_benchmark", "memory_diff", "「定了」"]) expect(skill).toContain(k);
    for (const f of ["readers/logic-reader.md", "readers/audience-reader.md", "readers/voice-reader.md"]) {
      expect(skill).toContain(f);
      await expect(fs.access(path.join(dir, f))).resolves.toBeUndefined();
    }
    for (const k of ["craft_method", "codex-review-prompt", "<!-- method:start -->", "我编个例子", "autocrew_workflow", "opening"]) expect(skill).not.toContain(k === "opening" ? "`opening` 动作" : k);
  });
});
