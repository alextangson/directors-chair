import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HUMAN_WRITE } from "../../storage/first-body-guard.js";
import { readProductionDoc } from "../../storage/production-store.js";
import { contentSaveSchema, executeContentSave } from "../../tools/content-save.js";
import { executeReviewInbox } from "../../tools/review-inbox.js";
import { mutateProduction } from "./service.js";
import { readInbox } from "./inbox-read.js";
import { founderApprove, makeEnv, record, png, put, videoContent, type Env } from "./testkit.js";
import path from "node:path";

let env: Env;
let id: string;
const content = (p: Record<string, unknown>) => executeContentSave({
  _dataDir: env.dir, _host: "codex", _provenance: HUMAN_WRITE, content_id: id, ...p,
}) as Promise<Record<string, unknown>>;
const options = [{ id: "a", label: "价格查对了，报价却错了" }, { id: "b", label: "为什么不能照抄上次的折扣" }, { id: "custom", label: "我来改字" }];
const ask = (request_id: string, kind = "封面标题") => content({
  action: "ask", request_id, kind, question: "一次特批被当成常规折扣。封面上写哪句？", options: JSON.stringify(options),
});
const summary = () => content({ action: "summary" });

beforeEach(async () => {
  env = await makeEnv({ enabled: true });
  const c = await videoContent(env, "试剪口播样本");
  id = c.id;
  await founderApprove(env, id);
  expect(await record(env, { content_id: id, kind: "aroll", path: await put(path.join(env.inbox, "试剪口播样本-原片.mov"), "raw"), request_id: "src" })).toMatchObject({ ok: true, state: "accepted" });
});
afterEach(async () => { await env.cleanup(); });

describe("cover wording before the cut", () => {
  it("routes the public MCP title format to its own card and leaves other questions open", async () => {
    const misc = await ask("misc", "其他");
    const input = { action: "ask", content_id: id, request_id: "cover.1", kind: "其他", question: "【封面标题】 选哪句？", options };
    expect(contentSaveSchema.properties.kind.enum).toContain(input.kind);
    const title = await content(input);
    expect(title).toMatchObject({ ok: true, state: "open" });
    expect(await content({ ...input, options: JSON.stringify(options) })).toMatchObject({ replayed: true, ask_id: title.ask_id });
    const items = (await readInbox(env.dir, { contentId: id })).items;
    const card = items.find(i => i.detail.ask_id === title.ask_id)!;
    expect(card.detail).toMatchObject({ kind: "封面标题", question: "选哪句？" });
    expect(card.actions.find(a => a.params?.option_id === "custom")?.note).toBe("required");
    expect(items.find(i => i.detail.ask_id === misc.ask_id)?.detail.kind).toBe("其他");
    expect(await summary()).toMatchObject({ cover_title: { ask_id: title.ask_id, state: "open" } });
    for (const question of ["【封面标题】 ", "【封面标题】" + "字".repeat(295)]) {
      expect(await content({ ...input, request_id: "invalid", question })).toMatchObject({ ok: false, code: "bad_param" });
    }
    const custom = { action: "answer_ask", ask_id: title.ask_id, option_id: "custom", founder_quote: "写成「报价谁说了算」" };
    expect(await content(custom)).toMatchObject({ ok: false });
    expect(await content({ ...custom, note: "报价谁说了算" })).toMatchObject({ ok: true });
    expect(await summary()).toMatchObject({ cover_title: { state: "answered", text: "报价谁说了算" } });
    const doc = (await readProductionDoc(id, env.dir))!;
    expect(doc.asks!.find(a => a.id === misc.ask_id)?.state).toBe("open");
    expect(doc.decisions.map(d => d.type)).toEqual(["script_approval", "ask_answer"]);
  });

  it("resumes an older prefixed question without changing its identity or superseding it with a generic ask", async () => {
    const first = await ask("legacy");
    await mutateProduction(id, env.dir, d => {
      const a = d.asks!.find(q => q.id === first.ask_id)!;
      a.kind = "其他";
      a.question = "【封面标题】" + a.question;
      return { value: null, events: [] };
    });
    expect(await ask("legacy")).toMatchObject({ replayed: true, ask_id: first.ask_id });
    const misc = await ask("misc", "其他");
    expect(await summary()).toMatchObject({ cover_title: { ask_id: first.ask_id, state: "open" } });
    expect((await readInbox(env.dir, { contentId: id })).items.find(i => i.detail.ask_id === first.ask_id)?.detail.kind).toBe("封面标题");
    expect(await ask("replacement")).toMatchObject({ superseded: [first.ask_id] });
    expect((await readProductionDoc(id, env.dir))!.asks!.find(a => a.id === misc.ask_id)?.state).toBe("open");
  });

  it("asks for missing words instead of treating an older empty custom answer as a chosen title", async () => {
    const title = await ask("old");
    await mutateProduction(id, env.dir, d => {
      const a = d.asks!.find(q => q.id === title.ask_id)!;
      a.kind = "其他";
      a.question = "【封面标题】" + a.question;
      a.state = "answered";
      a.answer = { option_id: "custom", via: "founder", at: new Date().toISOString() };
      return { value: null, events: [] };
    });
    const result = await summary();
    expect(result.cover_title).toEqual({ ask_id: title.ask_id, state: "answered" });
    expect(result.next).toContain("补充封面原文");
    expect(result.next).not.toContain("沿用已定标题");
  });

  it("records one early question, coexists with other questions, resumes without approving a cut or cover", async () => {
    const other = await ask("misc", "其他");
    const title = await ask("title");
    expect(title).toMatchObject({ ok: true, state: "open" });
    expect(await ask("title")).toMatchObject({ ask_id: title.ask_id, replayed: true });
    expect((await readInbox(env.dir, { contentId: id })).items.filter(i => i.type === "ask")).toHaveLength(2);
    expect(await summary()).toMatchObject({ stage: "剪辑中", cover_title: { state: "open", ask_id: title.ask_id } });
    const answer = { action: "answer_ask", ask_id: title.ask_id, option_id: "a", founder_quote: "选第一句" };
    expect(await content(answer)).toMatchObject({ ok: true, state: "answered" });
    expect(await content(answer)).toMatchObject({ ok: true, replayed: true });
    expect(await summary()).toMatchObject({ stage: "剪辑中", cover_title: { state: "answered", text: options[0].label } });
    const doc = (await readProductionDoc(id, env.dir))!;
    expect(doc.asks!.find(a => a.id === other.ask_id)?.state).toBe("open");
    expect(doc.decisions.map(d => d.type)).toEqual(["script_approval", "ask_answer"]);
    expect(doc.registrations).toHaveLength(0);
  });

  it("will not replay another answer when a client reuses its explicit request id", async () => {
    const title = await ask("title");
    const answer = { action: "answer_ask", ask_id: title.ask_id, option_id: "custom", founder_quote: "用「别直连 ERP」",
      request_id: "title-answer-1", note: "别直连 ERP" };
    expect(await content(answer)).toMatchObject({ ok: true });
    expect(await content(answer)).toMatchObject({ ok: true, replayed: true });
    for (const patch of [{ note: "ERP" }, { option_id: "a" }, { founder_quote: "另一句" }]) {
      expect(await content({ ...answer, ...patch })).toMatchObject({ ok: false, code: "request_conflict" });
    }
    expect(await content({ ...answer, request_id: "bad.id" })).toMatchObject({ ok: false, code: "invalid_params" });
    expect(await summary()).toMatchObject({ cover_title: { state: "answered", text: "别直连 ERP" } });
  });

  it("carries the chosen words into a new pair without rewriting a previous group or approving any cut", async () => {
    const pair = async (key: string, cover_text?: string) => record(env, {
      content_id: id, kind: "cover", request_id: key, cover_text,
      paths: [await put(path.join(env.chatcut, key + "v.png"), png(900, 1200, key + "v")),
        await put(path.join(env.chatcut, key + "h.png"), png(1200, 900, key + "h"))],
    });
    const old = await pair("old");
    const title = await ask("title");
    expect(await content({ action: "answer_ask", ask_id: title.ask_id, option_id: "b", founder_quote: options[1].label })).toMatchObject({ ok: true });
    const captioned = await pair("captioned", "图上已有的字");
    const fresh = await pair("fresh");
    expect(fresh.next_action).toContain("对话");
    const item = (await readInbox(env.dir, { contentId: id })).items.find(i => i.type === "cover_pick")!;
    expect(item.detail.groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ group_id: old.group_id, text: "" }),
      expect.objectContaining({ group_id: captioned.group_id, text: "图上已有的字" }),
      expect.objectContaining({ group_id: fresh.group_id, text: options[1].label }),
    ]));
    expect(await executeReviewInbox({ _dataDir: env.dir, _host: "codex", action: "decide", item_id: item.item_id,
      gen: item.gen, decision: "pick_cover", group_id: fresh.group_id, founder_words: "就用最新这组横竖图", request_id: "pick-new" })).toMatchObject({ ok: true });
    const doc = (await readProductionDoc(id, env.dir))!;
    expect(doc.decisions.map(d => d.type)).toEqual(["script_approval", "ask_answer", "cover_approval"]);
    expect(doc.decisions.at(-1)).toMatchObject({ group_id: fresh.group_id, cover_text: options[1].label });
    expect(doc.registrations).toHaveLength(0);
  });

  it("supersedes only wording, refuses a stale reply and keeps custom wording separate from the quote", async () => {
    const first = await ask("one");
    const replacement = await ask("two");
    expect(replacement).toMatchObject({ superseded: [first.ask_id] });
    expect(await content({ action: "answer_ask", ask_id: first.ask_id, option_id: "a", founder_quote: "A" })).toMatchObject({ ok: false });
    const answer = { action: "answer_ask", ask_id: replacement.ask_id, option_id: "custom", founder_quote: "改成「AI 落地，先别直连 ERP」" };
    expect(await content(answer)).toMatchObject({ ok: false });
    expect(await content({ ...answer, note: "替创始人改成另一句" })).toMatchObject({ ok: false });
    expect(await content({ ...answer, note: "AI 落地，先别直连 ERP" })).toMatchObject({ ok: true });
    expect(await content({ ...answer, note: "AI 落地，先别直连 ERP" })).toMatchObject({ ok: true, replayed: true });
    expect(await content({ ...answer, note: "AI 落地" })).toMatchObject({ ok: false });
    expect(await summary()).toMatchObject({ cover_title: { text: "AI 落地，先别直连 ERP" } });
    const newer = await ask("three");
    expect(await content({ action: "withdraw_ask", ask_id: newer.ask_id })).toMatchObject({ ok: true });
    expect((await summary()).cover_title).toBeUndefined();
  });
});
