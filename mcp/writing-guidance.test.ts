import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { registerAutocrewCapabilities } from "../index.js";
import { createContext } from "../src/runtime/context.js";
import { EventBus } from "../src/runtime/events.js";
import { ToolRunner } from "../src/runtime/tool-runner.js";
import { editorialSchema } from "../src/tools/editorial.js";
import { draftSchema } from "../src/tools/draft.js";
import { listGuiSkills } from "../src/desktop/skills-reader.js";
import { WRITING_INSTRUCTIONS } from "./writing-instructions.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// 写稿 Harness v2（2026-12-19）后仍在的技能：旧写稿链技能（spawn-writer、research、topic-meeting 等）已删
const SKILLS = [
  "style-calibration", "topic-scout", "write-script", "pre-publish", "manage-pipeline", "onboarding", "video-session",
];
const skill = (name: string) => readFileSync(path.join(ROOT, "skills", name, "SKILL.md"), "utf8");
const harness = (name: string) => skill(name).split("\n## GUI")[0].split("\n## Changelog")[0];
// draft exposes JSON Schema enums with Type.Unsafe; project them to equivalent unions for Value.Errors.
const draftExampleSchema = Type.Object({
  ...draftSchema.properties,
  action: Type.Union((draftSchema.properties.action.enum as string[]).map(value => Type.Literal(value))),
}, { additionalProperties: false });

describe("writing guidance matches callable product capabilities", () => {
  it("all writing skills name registered MCP tools and keep GUI-only calls on the GUI surface", async () => {
    const runner = new ToolRunner({ ctx: createContext({}), eventBus: new EventBus() });
    registerAutocrewCapabilities(runner);
    const names = new Set(runner.getTools().map(tool => tool.name));
    for (const name of SKILLS) {
      const mentioned = harness(name).match(/autocrew_[a-z_]+/g) ?? [];
      expect(mentioned.filter(tool => !names.has(tool)), name).toEqual([]);
      expect(harness(name), name).not.toMatch(/`(?:generate_persona|save_persona|add_style_rule|revise_focus|review_scan)`/);
    }
    for (const gui of await listGuiSkills(path.join(ROOT, "skills"))) {
      expect(gui.guiContent, gui.id).not.toMatch(/autocrew_[a-z_]+/);
    }
  });

  it("写稿技能只走 autocrew_draft 的五步，不回头用直接存稿或退役的写稿链", () => {
    const text = harness("write-script");
    for (const action of draftSchema.properties.action.enum as string[]) expect(text, action).toContain(action);
    expect(text).toContain("autocrew_draft");
    expect(text).not.toMatch(/autocrew_(?:workflow|writer|scout|review_desk|playbook)\b/);
    expect(text).not.toMatch(/autocrew_content[^\n]{0,20}save|save_as_draft\s*[:=]\s*true/);
  });

  it("does not revive quality scores, mandatory CTA checks or mechanical semantic rewrites", () => {
    const text = SKILLS.map(skill).join("\n");
    expect(text).not.toMatch(/review_scan|AI\s*味评分|CTA\s*清晰度|quality\s*≥|不要暗示哪张更好/);
    expect(harness("pre-publish")).toContain("不是作者批准");
  });

  it("存盘失败就停下报告，不许写库外文件兜底（§13.4-A）", () => {
    for (const text of [harness("write-script"), harness("video-session"), WRITING_INSTRUCTIONS]) {
      expect(text).toContain("storage_unavailable");
      expect(text).toMatch(/不[得要]把稿子.{0,8}写成库外文件/);
    }
  });

  it("published editorial JSON examples satisfy the actual schema", () => {
    for (const name of ["style-calibration"]) {
      const blocks = [...harness(name).matchAll(/```json\s*\n([\s\S]*?)\n```/g)];
      expect(blocks.length, name).toBeGreaterThan(0);
      for (const block of blocks) {
        const example = JSON.parse(block[1]);
        expect([...Value.Errors(editorialSchema, example)], name).toEqual([]);
        expect(example.user_confirmed).toBe(true);
        if (example.action === "feedback") expect(example.scope).toBe("draft");
        if (example.action === "update_profile") expect(Object.keys(example.profile).length).toBeGreaterThan(0);
      }
    }
  });

  it("写稿与选题技能里的 JSON 示例都符合 autocrew_draft 的真实 schema", () => {
    for (const name of ["write-script", "topic-scout"]) {
      for (const block of harness(name).matchAll(/```json\s*\n([\s\S]*?)\n```/g)) {
        const example = JSON.parse(block[1]);
        if (typeof example.action === "string" && (draftSchema.properties.action.enum as string[]).includes(example.action)) {
          expect([...Value.Errors(draftExampleSchema, example)], name).toEqual([]);
        }
      }
    }
  });

  it("all shipped host entry points route research and review to the current host", () => {
    const entryPoints = [
      WRITING_INSTRUCTIONS,
      ...["README.md", "adapters/codex/README.md", "adapters/codex/AGENTS.editor-writer.md",
        "adapters/dsh/README.md", "adapters/dsh/agent-presets/autocrew/agent.cordis.yml",
        "docs/2026-09-22-host-driven-mcp.md"]
        .map(file => readFileSync(path.join(ROOT, file), "utf8")),
    ];
    for (const text of entryPoints) {
      expect(text).not.toMatch(/审稿转后台|调研与把关归产品|调研\/审稿由产品执行|起调研（分钟级、后台|整稿最多 3 次、单次最多 45 秒/);
    }
    // 调研由宿主用自己的搜索做，导演椅只抓页逐字核引文
    expect(WRITING_INSTRUCTIONS).toContain("你自己的搜索");
    expect(WRITING_INSTRUCTIONS).toContain("verify_quote");
    expect(WRITING_INSTRUCTIONS).not.toContain("scout search");
    expect(WRITING_INSTRUCTIONS).not.toMatch(/execution=engine|review=engine/);
    // 风格分析归当前宿主：autocrew_style 对宿主不列（host-policy），技能不能指望它，也不能把分析转给后台模型
    expect(harness("style-calibration")).toContain("样本由你自己读、自己分析");
    expect(harness("style-calibration")).toContain("无需后台模型");
    expect(harness("style-calibration")).not.toMatch(/autocrew_style|execution=engine/);
  });

  it("MCP hosts receive the feedback and finalize contract without loading local skills", () => {
    expect(WRITING_INSTRUCTIONS).toContain("feedback{founder_words}");
    expect(WRITING_INSTRUCTIONS).toContain("base_version");
    expect(WRITING_INSTRUCTIONS).toContain("claim_held");
    expect(WRITING_INSTRUCTIONS).toMatch(/「定了」.*只能由创始人点/);
    expect(WRITING_INSTRUCTIONS).toContain("不编造亲历");
    for (const name of ["style-calibration"]) {
      expect(harness(name), name).not.toContain("autocrew_init");
      expect(harness(name), name).not.toMatch(/(?:读取|更新|写入|追加)\s*`~\/\.autocrew\//);
    }
  });
});
