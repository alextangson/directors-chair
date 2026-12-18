/** prepare_final → 工作台「定了」→ 交接验收（会审 #1/#2/#3） */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as localStore from "../../storage/local-store.js";
import { executeDraft } from "../../tools/draft.js";
import { executeContentSave } from "../../tools/content-save.js";
import { bodyHash } from "../../storage/production-store.js";
import { setQuoteFetch } from "./verify-quote.js";
import { buildIpcHandlers } from "../../desktop/ipc.js";
import { getContent, transitionStatus } from "../../storage/local-store.js";
import { draftHash } from "../../storage/draft-hash.js";
import { contentFile } from "../../storage/content-project.js";
import { acceptanceBlock } from "../video/handoff/acceptance.js";
import { validateCoverage, type CitationCoverage } from "../video/handoff/project-evidence.js";
import { readProductionDoc, scriptApprovalFor } from "../../storage/production-store.js";

let dir: string;
const PAGE = "研究显示，参与调查的 1200 名职场人里，有 37% 每天用 AI 写周报。";
const SOURCED = "有份调查问了 1200 名职场人，37% 每天用 AI 写周报。";
const UNSOURCED = "而且会议时间平均多了 25%。";
const BODY = `你是不是也觉得用了 AI 以后反而更忙了？省下来的时间，被你自己又填满了。${SOURCED}可周报写得快了，会却变多了。所以真正要管的不是工具，是你的日程。今天就试一件事：把省下来的那段时间写进日历。`;
const ANGLE = { main_line: "AI 省下的时间会被你自己填满", for_whom: "职场人", opening: "你是不是也觉得更忙了？", why_viral: "同题材播放第一", chain: ["一", "二", "三", "四"], founder_words: "就这个", genre: "ganhuo" };
const run = (action: string, args: Record<string, unknown> = {}) => executeDraft({ action, ...args, _dataDir: dir, _host: "claude-code", _session: "s1" });
const finalize = (payload: Record<string, unknown>, authMethod?: "session" | "bearer") => buildIpcHandlers()["draft:finalize"]({ ...payload, _dataDir: dir }, authMethod ? { authMethod } : undefined);

const V = 2;
async function written(body = BODY): Promise<string> {
  const id = (await run("start", { inspiration: "AI 越用越忙" })).content_id as string;
  await run("angle", { content_id: id, base_version: 1, ...ANGLE });
  expect((await run("save", { content_id: id, base_version: 1, body })).ok).toBe(true);
  expect((await run("verify_quote", { content_id: id, url: "https://example.com/r", quote: "有 37% 每天用 AI 写周报" })).ok).toBe(true);
  expect((await run("verify_quote", { content_id: id, url: "https://example.com/r", quote: "参与调查的 1200 名职场人" })).ok).toBe(true);
  return id;
}
const MAPPING = [{ text: SOURCED, evidence_ids: ["ev-d1", "ev-d2"] }];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "draft-final-"));
  setQuoteFetch(async (url) => ({ finalUrl: url, text: PAGE }));
});
afterEach(async () => {
  setQuoteFetch(undefined); await fs.rm(dir, { recursive: true, force: true }); });

describe("prepare_final", () => {
  it("全部有出处：清单全 sourced，推到等你认稿，并附审稿状态（失败也能定稿）", async () => {
    const id = await written();
    const r = await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    expect(r).toMatchObject({ ok: true, status: "draft_ready", unsourced: 0, workbench_url: expect.stringContaining(id) });
    expect((r.items as Array<{ status: string }>).every((i) => i.status === "sourced")).toBe(true);
    expect((await getContent(id, dir))!.status).toBe("draft_ready");
    const again = await run("prepare_final", { content_id: id, base_version: V, citations: JSON.stringify(MAPPING) });
    expect((again.items as Array<{ id: string }>).map((i) => i.id)).toEqual((r.items as Array<{ id: string }>).map((i) => i.id));
  });

  it("有没出处的数字：列进清单、不拦；没映射的事实句也标未核验", async () => {
    const id = await written(BODY.replace("可周报写得快了", `${UNSOURCED}可周报写得快了`));
    const r = await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    expect(r).toMatchObject({ ok: true, unsourced: 1 });
    const bad = (r.items as Array<{ status: string; text: string; reason?: string }>).find((i) => i.status === "unsourced")!;
    expect(bad.text).toContain("25%");
  });

  it("中转把 citations 序列化成带未转义内部引号的字符串：修引号后照常用", async () => {
    const id = await written();
    const raw = `[{"text":"${SOURCED}","evidence_ids":["ev-d1","ev-d2"],"note":"他说"省时间""}]`;
    expect(await run("prepare_final", { content_id: id, base_version: V, citations: raw })).toMatchObject({ ok: true, unsourced: 0 });
  });

  it("映射引用了不存在的证据或找不到的句子 → 整批退回", async () => {
    const id = await written();
    const r = await run("prepare_final", { content_id: id, base_version: V, citations: [{ text: "稿里没有的句子", evidence_ids: [] }, { text: SOURCED, evidence_ids: ["ev-d9"] }] });
    expect(r).toMatchObject({ ok: false, code: "bad_citations" });
    expect((r.errors as string[]).length).toBe(2);
  });

  it("所引证据里找不到同值数字 → 该句标未核验", async () => {
    const id = await written();
    const r = await run("prepare_final", { content_id: id, base_version: V, citations: [{ text: SOURCED, evidence_ids: ["ev-d2"] }] });
    expect((r.items as Array<{ status: string; reason?: string }>)[0]).toMatchObject({ status: "unsourced", reason: expect.stringContaining("37%") });
  });
});

describe("工作台「定了」", () => {
  it("非浏览器会话（令牌 / 未知）→ 拒绝", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const hash = draftHash((await getContent(id, dir))!);
    expect(await finalize({ id, draft_hash: hash }, "bearer")).toMatchObject({ ok: false, code: "founder_only" });
    expect(await finalize({ id, draft_hash: hash })).toMatchObject({ ok: false, code: "founder_only" });
    expect((await getContent(id, dir))!.status).toBe("draft_ready");
  });

  it("定了：写认稿决定、进等 A-roll、citations.json 覆盖当前稿；交接认这份定稿", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const before = (await getContent(id, dir))!;
    expect(acceptanceBlock(before)).toMatchObject({ ok: false, code: "not_accepted" });
    const r = await finalize({ id, draft_hash: draftHash(before) }, "session");
    expect(r).toMatchObject({ ok: true, status: "approved" });
    const after = (await getContent(id, dir))!;
    // v2 取消体裁手册锁（Harness v2 §1）：立意不再记手册版本，draftFinal 也就不带 playbook；genre 只是自由标签
    expect(after.draftFinal).toMatchObject({ draftHash: draftHash(before), source: "founder-workbench" });
    expect(after.draftFinal?.playbook).toBeUndefined();
    expect(after.draftPath?.angle).toMatchObject({ genre: "ganhuo" });
    expect(r).toMatchObject({ memory_result: { skipped: true } });
    const approval = await readProductionDoc(id, dir);
    expect(acceptanceBlock(after, undefined, undefined, Boolean(approval && scriptApprovalFor(approval, after.body)))).toBeNull();
    const coverage = JSON.parse(await fs.readFile(contentFile(id, dir, "citations.json"), "utf8")) as CitationCoverage;
    expect(validateCoverage(after, coverage)).toEqual([]);
    const doc = await readProductionDoc(id, dir);
    expect(doc?.decisions.some((d) => d.type === "script_approval" && d.source === "founder")).toBe(true);
  });

  it("定了的同时别的会话换了体裁：draftFinal 记锁里那份立意的手册版本，不是读早了的旧版本", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const before = (await getContent(id, dir))!;
    const real = localStore.transitionStatus;
    const spy = vi.spyOn(localStore, "transitionStatus").mockImplementation(async (...args) => {
      const cur = (await getContent(id, dir))!;
      await localStore.updateContent(id, { draftPath: { ...cur.draftPath!, angle: { ...cur.draftPath!.angle!, playbook: { id: "shiyan", version: 1 } } } }, dir);
      spy.mockRestore();
      return real(...args);
    });
    expect(await finalize({ id, draft_hash: draftHash(before) }, "session")).toMatchObject({ ok: true });
    expect((await getContent(id, dir))!.draftFinal?.playbook).toEqual({ id: "shiyan", version: 1 });
  });

  it("没出处的项必须由创始人逐条保留；保留后写成显式的未核验引用", async () => {
    const id = await written(BODY.replace("可周报写得快了", `${UNSOURCED}可周报写得快了`));
    const prep = await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const hash = draftHash((await getContent(id, dir))!);
    expect(await finalize({ id, draft_hash: hash }, "session")).toMatchObject({ ok: false, code: "unsourced_open" });
    const keep = (prep.items as Array<{ id: string; status: string }>).filter((i) => i.status === "unsourced").map((i) => i.id);
    expect(await finalize({ id, draft_hash: hash, keep }, "session")).toMatchObject({ ok: true, kept: 1 });
    const after = (await getContent(id, dir))!;
    const coverage = JSON.parse(await fs.readFile(contentFile(id, dir, "citations.json"), "utf8")) as CitationCoverage;
    const unverified = coverage.citations.find((c) => c.excerpt.includes("25%"))!;
    expect(unverified).toMatchObject({ sourceType: "user_claim", verification: expect.stringContaining("未核验") });
    expect(validateCoverage(after, coverage)).toEqual([]);
  });

  it("清单生成之后正文又改过 → 「定了」作废，要重新 prepare_final", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const stale = draftHash((await getContent(id, dir))!);
    expect((await run("save", { content_id: id, base_version: V, body: `${BODY}再加一句。` })).ok).toBe(true);
    expect((await getContent(id, dir))!.status).toBe("drafting");
    const r = await finalize({ id, draft_hash: stale }, "session");
    expect(r.ok).toBe(false);
    await run("prepare_final", { content_id: id, base_version: 3, citations: MAPPING });
    const fresh = (await getContent(id, dir))!;
    expect(await finalize({ id, draft_hash: stale }, "session")).toMatchObject({ ok: false, code: "stale_checklist" });
    expect(await finalize({ id, draft_hash: draftHash(fresh) }, "session")).toMatchObject({ ok: true });
  });

  it("撤回之后交接不再认：拉回写稿段清掉 draftFinal；残留的旧记录也因认稿决定已撤回而被拒", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    expect(await finalize({ id, draft_hash: draftHash((await getContent(id, dir))!) }, "session")).toMatchObject({ ok: true });
    expect((await transitionStatus(id, "draft_ready", { decidedBy: "founder", force: true }, dir)).ok).toBe(true);
    const c = (await getContent(id, dir))!;
    expect(c.draftFinal).toBeUndefined();
    const approval = await readProductionDoc(id, dir);
    const approved = Boolean(approval && scriptApprovalFor(approval, c.body));
    expect(approved).toBe(false);
    const stale = { ...c, status: "approved" as const, draftFinal: { draftHash: draftHash(c), finalizedAt: "x", source: "founder-workbench" as const, kept: [] } };
    expect(acceptanceBlock(stale, undefined, undefined, approved)).toMatchObject({ ok: false, code: "not_accepted" });
  });

  it("交接：定稿之后正文再变 → 不再认", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    await finalize({ id, draft_hash: draftHash((await getContent(id, dir))!) }, "session");
    const c = (await getContent(id, dir))!;
    expect(acceptanceBlock({ ...c, body: `${c.body}改了` }, undefined, undefined, true)).toMatchObject({ ok: false, code: "not_accepted" });
  });

  it("B02：派生公众号稿拒绝走普通 draft:finalize，提示走整包审批", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const cur = (await getContent(id, dir))!;
    await localStore.updateContent(id, {
      platform: "wechat_mp",
      derivedFrom: { contentId: "content-1790000000001-aaaaaa", kind: "wechat_article", sourceCutHash: "x", at: new Date().toISOString() },
    }, dir);
    const r = await finalize({ id, draft_hash: draftHash(cur) }, "session");
    expect(r).toMatchObject({ ok: false, code: "derived_use_package_approval" });
    expect((await getContent(id, dir))!.status).toBe("draft_ready");
  });

  it("B04：空勾选定稿后冻结 authorized_ids=[]；后续重放带新 ID 被拒，不写盘", async () => {
    const id = await written();
    const prep = await run("prepare_final", {
      content_id: id, base_version: V, citations: MAPPING,
      memory_diff: [{ target: "taste", op: "add", text: "不要空喊口号", source_quote: "别喊口号" }],
    });
    const hash = draftHash((await getContent(id, dir))!);
    const prop = prep.memory_proposal as { proposal_hash: string; items: Array<{ id: string }> };
    const first = await finalize({ id, draft_hash: hash, expected_proposal_hash: prop.proposal_hash, apply_memory_ids: [] }, "session");
    expect(first).toMatchObject({ ok: true, status: "approved", memory_result: { skipped: true } });

    // 空勾选定稿后，再用同一 proposal_hash 传非空 ID 重放定稿或 apply_memory，一律拒绝
    const replay = await finalize({ id, draft_hash: hash, expected_proposal_hash: prop.proposal_hash, apply_memory_ids: [prop.items[0].id] }, "session");
    expect(replay).toMatchObject({ ok: false, code: "authorized_set_mismatch" });
    const apply = await buildIpcHandlers()["draft:apply_memory"](
      { id, expected_proposal_hash: prop.proposal_hash, apply_memory_ids: [prop.items[0].id], _dataDir: dir },
      { authMethod: "session" },
    );
    expect(apply).toMatchObject({ ok: false, code: "authorized_set_mismatch" });
    await expect(fs.access(path.join(dir, "my-voice", "品味与避坑.md"))).rejects.toThrow();
  });

  it("B03：并发定稿遇到中途正文改版时，锁内复核拦截且不覆盖新版 citations.json", async () => {
    const id = await written();
    await run("prepare_final", { content_id: id, base_version: V, citations: MAPPING });
    const oldHash = draftHash((await getContent(id, dir))!);
    // 抢先落盘一个新标记的 citations.json，再把正文改掉，模拟旧定稿请求延迟进入锁内
    await fs.writeFile(contentFile(id, dir, "citations.json"), JSON.stringify({ sentinel: "newer-coverage" }));
    await run("save", { content_id: id, base_version: V, body: `${BODY}中途改版。` });
    const r = await finalize({ id, draft_hash: oldHash }, "session");
    expect(r).toMatchObject({ ok: false });
    const kept = JSON.parse(await fs.readFile(contentFile(id, dir, "citations.json"), "utf8"));
    expect(kept).toEqual({ sentinel: "newer-coverage" });
  });

  it("B01/B02-R2：通用 content:transition（draft_ready→reviewing→approved）与 content:update(status) 不能绕过薄路径定稿与派生整包审批", async () => {
    const thinId = await written();
    await run("prepare_final", { content_id: thinId, base_version: V, citations: MAPPING });
    expect(await executeContentSave({ action: "transition", id: thinId, target_status: "reviewing", _dataDir: dir })).toMatchObject({ ok: true });
    expect(await executeContentSave({ action: "transition", id: thinId, target_status: "approved", _dataDir: dir })).toMatchObject({ ok: false, code: "workbench_finalize_required" });
    expect(await executeContentSave({ action: "update", id: thinId, status: "approved", _dataDir: dir })).toMatchObject({ ok: false, code: "workbench_finalize_required" });
    expect((await getContent(thinId, dir))!.status).toBe("reviewing");

    const derivedId = await written();
    await run("prepare_final", { content_id: derivedId, base_version: V, citations: MAPPING });
    await localStore.updateContent(derivedId, {
      platform: "wechat_mp",
      derivedFrom: { contentId: "content-1790000000001-aaaaaa", kind: "wechat_article", sourceCutHash: "x", at: new Date().toISOString() },
    }, dir);
    expect(await executeContentSave({ action: "transition", id: derivedId, target_status: "reviewing", _dataDir: dir })).toMatchObject({ ok: true });
    expect(await executeContentSave({ action: "transition", id: derivedId, target_status: "approved", _dataDir: dir })).toMatchObject({ ok: false, code: "derived_use_package_approval" });
    expect(await executeContentSave({ action: "update", id: derivedId, status: "approved", _dataDir: dir })).toMatchObject({ ok: false, code: "derived_use_package_approval" });
    expect((await getContent(derivedId, dir))!.status).toBe("reviewing");
  });

  it("B04-R2：第一版勾选删 t1 写失败后撤回改稿、无清单直接 script:finalize，旧删除授权被彻底隔离且不可重放", async () => {
    const tasteFile = path.join(dir, "my-voice", "品味与避坑.md");
    await fs.mkdir(path.dirname(tasteFile), { recursive: true });
    await fs.writeFile(tasteFile, "# 品味与避坑\n- [t1] 必须保留的原则\n");

    const id = await written();
    const prep = await run("prepare_final", {
      content_id: id, base_version: V, citations: MAPPING,
      memory_diff: [{ target: "taste", op: "remove", replaces_id: "t1", source_quote: "第一版时想删" }],
    });
    const prop = prep.memory_proposal as { proposal_hash: string; items: Array<{ id: string }> };
    const hash1 = draftHash((await getContent(id, dir))!);
    // 改一下磁盘让第一版写入记 conflict（t1 仍在）
    await fs.writeFile(tasteFile, "# 品味与避坑\n- [t1] 必须保留的原则\n- [t2] 外部新增\n");
    const f1 = await finalize({ id, draft_hash: hash1, expected_proposal_hash: prop.proposal_hash, apply_memory_ids: [prop.items[0].id] }, "session");
    expect(f1).toMatchObject({ ok: true, memory_result: { conflicts: [prop.items[0].id] } });
    // 恢复基线，模拟随后 t1 可被删的环境
    await fs.writeFile(tasteFile, "# 品味与避坑\n- [t1] 必须保留的原则\n");

    // 撤回定稿、修改正文成 v2，不重出清单直接走顶栏 script:finalize（不传记忆参数）
    expect((await transitionStatus(id, "draft_ready", { decidedBy: "founder", force: true }, dir)).ok).toBe(true);
    const v2Body = `${BODY}第二版改动。`;
    expect((await run("save", { content_id: id, base_version: V, body: v2Body })).ok).toBe(true);
    const f2 = await buildIpcHandlers()["script:finalize"](
      { id, expected_body_hash: bodyHash(v2Body), _dataDir: dir },
      { authMethod: "session" },
    );
    expect(f2).toMatchObject({ ok: true, status: "approved", memory_result: { skipped: true } });
    expect(await fs.readFile(tasteFile, "utf8")).toContain("必须保留的原则");

    // 之后拿第一版的 proposal_hash 调 draft:apply_memory 也必须被拒，绝不能删掉 t1
    const retryOld = await buildIpcHandlers()["draft:apply_memory"](
      { id, expected_proposal_hash: prop.proposal_hash, _dataDir: dir },
      { authMethod: "session" },
    );
    expect(retryOld).toMatchObject({ ok: false });
    expect(await fs.readFile(tasteFile, "utf8")).toContain("必须保留的原则");
  });
});
