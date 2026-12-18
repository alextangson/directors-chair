/**
 * 改稿意见怎么学（docs/2026-10-15-writing-exemplars-spec.md §6、§15.6–15.8）：
 * save 不再即时造规则 / 提案；意见原话照存（正文没改也记、开头阶段也记）；跨稿读意见；
 * 升级提案要两篇不同稿的出处、服务端核；手册走提案与版本，范文批注 / 写法进「等你拍板」，批了范文出新版本、写法出补丁等发布。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeDraft } from "./draft.js";
import { setQuoteFetch } from "../modules/draft/verify-quote.js";
import { getContent, updateContent } from "../storage/local-store.js";
import { loadProfile, updateProfile } from "../modules/profile/creator-profile.js";
import { loadManifest } from "../modules/playbook/store.js";
import { putExemplar, readExemplarText } from "../modules/exemplar/store.js";
import { readPromotions } from "../modules/exemplar/promotions.js";
import { listForChat } from "../modules/production/chat-approval/present.js";
import { chatDecide } from "../modules/production/chat-approval/decide.js";

let dir: string;
const BODY = "你是不是也觉得用了 AI 以后反而更忙了？我先说结论：省下来的时间，被你自己又填满了。可周报写得快了，会却变多了。所以真正要管的不是工具，是你的日程。今天就试一件事：把省下来的时间写进日历，标成不许约会。";
const BODY2 = BODY.replace("我先说结论：", "") + "就这一件事。";
const ANGLE = {
  main_line: "AI 省下的时间会被你自己填满", for_whom: "职场人", opening: "你是不是也觉得更忙了？", why_viral: "没有数字",
  chain: ["更忙", "时间没消失", "被填满", "先占住"], founder_words: "就第二个", genre: "ganhuo",
};
const run = (action: string, args: Record<string, unknown> = {}) => executeDraft({ action, ...args, _dataDir: dir, _host: "claude-code", _session: "s1" });

async function firstVersion(inspiration = "用了 AI 反而更忙"): Promise<{ id: string; version: number }> {
  const s = await run("start", { inspiration });
  const id = s.content_id as string;
  const v = (s.progress as { version: number }).version;
  expect((await run("angle", { content_id: id, base_version: v, ...ANGLE })).ok).toBe(true);
  const saved = await run("save", { content_id: id, base_version: v, body: BODY });
  expect(saved.ok).toBe(true);
  return { id, version: saved.version as number };
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "draft-feedback-"));
  await updateProfile({ industry: "AI 实操", platforms: ["douyin"] }, dir);
  setQuoteFetch(async (url) => ({ finalUrl: url, title: "", text: "" }));
});
afterEach(async () => { setQuoteFetch(undefined); await fs.rm(dir, { recursive: true, force: true }); });

describe("save feedback：只记原话，不即时造规则", () => {
  it("旧会话照传 lessons：不建档案规则、不挂手册提案；lessons 原样留着，回执带看得见的说明", async () => {
    const { id, version } = await firstVersion();
    const r = await run("save", { content_id: id, base_version: version, body: BODY2, feedback: { founder_words: "开头别先说结论", lessons: [{ rule: "开头不先抛结论", scope: "platform:douyin", relation: "new" }] } });
    expect(r).toMatchObject({ ok: true, lessons_note: expect.stringContaining("定稿时跨稿比对"), feedback_recorded: { version: version + 1 } });
    expect((await loadProfile(dir))!.writingRules).toEqual([]);
    expect((await loadManifest(dir)).playbooks.every((e) => e.proposals.length === 0)).toBe(true);
    const fb = (await getContent(id, dir))!.draftPath!.feedback!.filter((f) => f.stage === "body");
    expect(fb).toEqual([expect.objectContaining({ founder_words: "开头别先说结论", body_changed: true, deferred_lessons: [expect.objectContaining({ rule: "开头不先抛结论" })] })]);
  });

  it("正文没改也记意见（不出新版本）；同一版同一句重放不重复记", async () => {
    const { id, version } = await firstVersion();
    const r = await run("save", { content_id: id, base_version: version, body: BODY, feedback: { founder_words: "整体还行，先放着" } });
    expect(r).toMatchObject({ ok: true, version, body_changed: false });
    const again = await run("save", { content_id: id, base_version: version, body: BODY, feedback: { founder_words: "整体还行，先放着" } });
    expect(again).toMatchObject({ ok: true, feedback_replayed: true });
    const fb = (await getContent(id, dir))!.draftPath!.feedback!.filter((f) => f.stage === "body");
    expect(fb).toEqual([expect.objectContaining({ founder_words: "整体还行，先放着", body_changed: false, version })]);
    expect(r.lessons_note).toBeUndefined();
  });

  it("字符串化 JSON 能修就修；修不了或 lessons 不是数组才拒（不当空数组）", async () => {
    const { id, version } = await firstVersion();
    expect(await run("save", { content_id: id, base_version: version, body: BODY2, feedback: '{"founder_words":"他说"别这样"","lessons":[]}' })).toMatchObject({ ok: true });
    expect(await run("save", { content_id: id, base_version: version + 1, body: BODY, feedback: { founder_words: "x", lessons: "不是数组" } })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("save", { content_id: id, base_version: version + 1, body: BODY, feedback: "{坏" })).toMatchObject({ ok: false, code: "bad_param" });
  });

  it("第一版不收 feedback（选卡时的意见写进 angle 的 founder_words）", async () => {
    const s = await run("start", { inspiration: "用了 AI 反而更忙" });
    const id = s.content_id as string;
    const v = (s.progress as { version: number }).version;
    await run("angle", { content_id: id, base_version: v, ...ANGLE });
    expect(await run("save", { content_id: id, base_version: v, body: BODY, feedback: { founder_words: "x" } })).toMatchObject({ ok: false, code: "bad_param" });
  });
});

describe("示例稿与看板交接（main 合进来的行为）", () => {
  it("O20：示例稿的意见记在稿上，回执说明不进学习；跨稿意见里也不出现", async () => {
    const { id, version } = await firstVersion();
    await updateContent(id, { example: true }, dir);
    const r = await run("save", { content_id: id, base_version: version, body: BODY2, feedback: { founder_words: "开头别先说结论", lessons: [{ rule: "开头不先抛结论", scope: "platform:douyin", relation: "new" }] } });
    expect(r).toMatchObject({ ok: true, lessons_skipped: expect.stringContaining("示例稿") });
    expect((await getContent(id, dir))!.draftPath!.feedback!.filter((f) => f.stage === "body")).toEqual([expect.objectContaining({ founder_words: "开头别先说结论" })]);
  });

  it("看板交出去的稿：没再调 start、直接存了一版也算接手，记下是谁（spec 2026-10-15 §B5）", async () => {
    const s = await run("start", { inspiration: "x" });
    const id = s.content_id as string, v = (s.progress as { version: number }).version;
    await run("angle", { content_id: id, base_version: v, ...ANGLE });
    await updateContent(id, { writingHandoff: { host: "codex", at: new Date().toISOString() } }, dir);
    expect(await run("save", { content_id: id, base_version: v, body: BODY })).toMatchObject({ ok: true });
    expect((await getContent(id, dir))!.writingHandoff).toMatchObject({ host: "codex", pickedUpBy: "claude-code", pickedUpAt: expect.any(String) });
  });
});
