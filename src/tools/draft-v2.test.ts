/**
 * 写稿 Harness v2 验收（docs/2026-12-19-writing-harness-v2-spec.md §7；Codex #1、#2、#3、#9、#12）：
 * 按稿件来源分派、取消 needs_opening、chain 1–16 行、多路自检汇总、同正文换提案的 proposal_hash、活认领、聊天批准薄路径稿被拒。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeDraft } from "./draft.js";
import { executeWechatArticle } from "./wechat-article.js";
import { executeReviewInbox } from "./review-inbox.js";
import { buildIpcHandlers } from "../desktop/ipc.js";
import { getContent, getTopic, saveContent, saveTopic, softDeleteContent } from "../storage/local-store.js";
import { decideItem } from "../modules/production/inbox-decide.js";
import { draftRef } from "../modules/production/inbox.js";
import { setQuoteFetch } from "../modules/draft/verify-quote.js";
import { recordDiff } from "../modules/learnings/diff-tracker.js";
import { HUMAN_WRITE } from "../storage/first-body-guard.js";
import { ensureClaim } from "../storage/claims.js";
import { setPullDeps } from "../modules/video/handoff/pull-deps.js";
import { makeEnv, setContent, videoContent, type Env } from "../modules/production/testkit.js";
import { initProfile, updateProfile } from "../modules/profile/creator-profile.js";
import { readArticlePackage } from "../modules/wechat-article/package.js";

let env: Env;
afterEach(async () => { setPullDeps(null); await env?.cleanup(); });

type R = Record<string, any>;
const BODY = "你是不是也觉得用了 AI 以后反而更忙了？省下来的时间，被你自己又填满了。可周报写得快了，会却变多了。所以真正要管的不是工具，是你的日程。今天就试一件事：把省下来的那段时间写进日历。";
const ANGLE = { main_line: "AI 省下的时间会被你自己填满", for_whom: "老板", opening: "你是不是也觉得更忙了？", why_viral: "同题材播放第一", chain: ["一句话讲完"], founder_words: "就这个" };
const run = (action: string, args: R = {}, host = "claude-code"): Promise<R> => executeDraft({ action, ...args, _dataDir: env.dir, _host: host, _session: "s1" });
const ipc = (ch: string, payload: R, authMethod: "session" | "bearer" = "session"): Promise<R> =>
  (buildIpcHandlers() as Record<string, (p: R, c: R) => Promise<R>>)[ch]({ ...payload, _dataDir: env.dir }, { authMethod });

async function started(inspiration = "用了 AI 反而更忙"): Promise<string> {
  const s = await run("start", { inspiration });
  expect(s.ok).toBe(true);
  return s.content_id as string;
}

describe("取消 needs_opening、chain 1–16 行", () => {
  it("观点卡记下即可存第一版；genre 只是自由标签；start 不再返回开头三选一", async () => {
    env = await makeEnv();
    const id = await started();
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, genre: "随便写的体裁", pillar: "A", benchmark_ids: '["bm-1"]' })).toMatchObject({ ok: true, angle_version: 1 });
    const saved = await run("save", { content_id: id, base_version: 1, body: BODY });
    expect(saved).toMatchObject({ ok: true, version: 2 });
    const s = await run("start", { content_id: id });
    expect(JSON.stringify(s.progress)).not.toContain("needs_opening");
    expect((await getContent(id, env.dir))!.draftPath!.angle).toMatchObject({ genre: "随便写的体裁", pillar: "A", benchmark_ids: ["bm-1"], chain: ["一句话讲完"] });
  });

  it("chain 1 行和 16 行都收，17 行 / 空 / 不是数组也不是字符串 → 拒；expected_angle_version 对不上 → 拒", async () => {
    env = await makeEnv();
    const id = await started();
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, chain: Array.from({ length: 16 }, (_, i) => `第${i + 1}拍`) })).toMatchObject({ ok: true });
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, chain: Array.from({ length: 17 }, (_, i) => `第${i + 1}拍`) })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, chain: 42 })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, expected_angle_version: 0 })).toMatchObject({ ok: false, code: "angle_version_conflict" });
    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE, expected_angle_version: 1 })).toMatchObject({ ok: true, angle_version: 2 });
  });

  it("同选题的第二篇稿：立意只记在稿上，不覆写选题上的 founderAngle", async () => {
    env = await makeEnv();
    const topic = await saveTopic({ title: "同一个题", description: "同一个题", tags: [] }, env.dir);
    const first = (await run("start", { topic_id: topic.id })).content_id as string;
    await run("angle", { content_id: first, base_version: 1, ...ANGLE });
    await run("save", { content_id: first, base_version: 1, body: BODY });
    const second = (await run("start", { topic_id: topic.id, platform: "wechat_mp" })).content_id as string;
    const r = await run("angle", { content_id: second, base_version: 1, ...ANGLE, main_line: "第二篇的不同主线" });
    expect(r).toMatchObject({ ok: true, topic_angle_updated: false });
    expect((await getTopic(topic.id, env.dir))!.founderAngle?.direction).toBe(ANGLE.main_line);
  });
});

describe("多路自检 summarizeTestReads", () => {
  it("数组附多路；只算读当前正文且 ok 的角色；正文一改旧自检不算", async () => {
    env = await makeEnv();
    const id = await started();
    await run("angle", { content_id: id, base_version: 1, ...ANGLE });
    await run("save", { content_id: id, base_version: 1, body: BODY });
    const reads = JSON.stringify([{ role: "logic", status: "ok", notes: "没断点", model: "gpt-x" }, { role: "audience", status: "failed", notes: "子代理超时" }]);
    const r = await run("save", { content_id: id, base_version: 2, body: BODY, test_read: reads });
    expect(r.test_reads).toMatchObject({ done: ["logic"], roles: { logic: { current: true, model: "gpt-x" }, audience: { status: "failed", done: false } } });
    expect(await run("save", { content_id: id, base_version: 2, body: BODY, test_read: { status: "ok", notes: "旧版单对象形状" } })).toMatchObject({ ok: true, test_reads: { done: ["logic", "viewer"] } });
    expect(await run("save", { content_id: id, base_version: 2, body: BODY, test_read: [{ role: "boss", status: "ok", notes: "x" }] })).toMatchObject({ ok: false, code: "bad_param" });
    await run("save", { content_id: id, base_version: 2, body: `${BODY}改了一句。` });
    const p = (await run("start", { content_id: id })).progress;
    expect(p.test_reads).toMatchObject({ done: [], roles: { logic: { current: false } } });
  });

  it("图文平台不查口播停顿；口播平台照查", async () => {
    env = await makeEnv();
    const marked = `${BODY}（停顿）`;
    for (const [platform, warned] of [["wechat_mp", false], ["douyin", true]] as const) {
      const id = (await run("start", { inspiration: `平台 ${platform}`, platform })).content_id as string;
      await run("angle", { content_id: id, base_version: 1, ...ANGLE });
      const r = await run("save", { content_id: id, base_version: 1, body: marked });
      expect((r.format_warnings as string[]).length > 0).toBe(warned);
    }
  });
});

describe("按来源分派", () => {
  it("英文版派生稿：start / save 都拒，指向 en_edition set_script", async () => {
    env = await makeEnv();
    const en = await saveContent({ _provenance: HUMAN_WRITE, title: "EN", body: "English body", platform: "youtube", status: "drafting", tags: [],
      derivedFrom: { contentId: "content-1790000000001-aaaaaa", kind: "en_edition", sourceCutHash: "x", at: new Date().toISOString() } }, env.dir);
    expect(await run("start", { content_id: en.id })).toMatchObject({ ok: false, code: "en_edition_not_supported", next_action: { params: { action: "en_edition" } } });
    expect(await run("save", { content_id: en.id, base_version: 1, body: BODY })).toMatchObject({ ok: false, code: "en_edition_not_supported" });
  });

  it("派生公众号稿：继承源视频底稿与台账、记下底稿说明；立意不改源选题；首稿凭源稿过卡口；定稿指向整包审阅", async () => {
    env = await makeEnv();
    await initProfile(env.dir);
    await updateProfile({ platforms: ["douyin", "wechat_mp"] }, env.dir);
    const topic = await saveTopic({ title: "源选题", description: "源选题", tags: [] }, env.dir);
    const src = await videoContent(env, "源视频", "draft_ready", "源视频的定稿正文。", { topicId: topic.id });
    await setContent(env, src.id, { videoDone: { renderedRevision: 1, at: new Date().toISOString() },
      evidenceLedger: { entries: [{ id: "ev-1", source: "verified_quote", claim: "调查", quote: "37% 的人每天用 AI", sourceUrl: "https://example.com" }], lookups: [], budget: { max: 10, used: 1 } } });
    const d = await executeWechatArticle({ _dataDir: env.dir, op: "derive", content_id: src.id });
    expect(d.next_action).toEqual({ tool: "autocrew_draft", params: { action: "start", content_id: d.content_id } });
    const id = d.content_id as string;

    const s = await run("start", { content_id: id });
    expect(s).toMatchObject({ ok: true, platform: "wechat_mp", article_source: { kind: "script", text: "源视频的定稿正文。", ledger: [expect.objectContaining({ id: `src:${src.id}:ev-1` })] } });
    expect((await getContent(id, env.dir))!.evidenceLedger!.entries.map((e) => e.id)).toContain(`src:${src.id}:ev-1`);
    expect((await readArticlePackage(id, env.dir)).sourceNote).toBe(s.article_source.note);
    await run("start", { content_id: id });
    expect((await getContent(id, env.dir))!.evidenceLedger!.entries.filter((e) => e.id === `src:${src.id}:ev-1`)).toHaveLength(1);

    expect(await run("angle", { content_id: id, base_version: 1, ...ANGLE })).toMatchObject({ ok: true, topic_angle_updated: false });
    expect((await getTopic(topic.id, env.dir))!.founderAngle).toBeUndefined();
    expect((await getContent(id, env.dir))!.topicId).toBe(topic.id);
    expect(await run("save", { content_id: id, base_version: 1, body: BODY })).toMatchObject({ ok: true, version: 2 });
    const prep = await run("prepare_final", { content_id: id, base_version: 2, citations: [] });
    expect(prep).toMatchObject({ ok: true, next_action: { tool: "autocrew_content", params: { action: "wechat_article", article: { op: "status" } } } });
  });
});

describe("记忆提案 proposal_hash 与工作台定稿", () => {
  async function ready(): Promise<string> {
    env = await makeEnv();
    const id = await started();
    await run("angle", { content_id: id, base_version: 1, ...ANGLE });
    await run("save", { content_id: id, base_version: 1, body: BODY });
    return id;
  }
  const TASTE_A = [{ target: "taste", op: "add", text: "开头先说老板的损失", source_quote: "先说他亏在哪" }];
  const TASTE_B = [{ target: "taste", op: "add", text: "结尾不喊口号", source_quote: "别喊口号" }];

  it("同正文换提案：旧页面的 hash 被拒、什么都不写；新 hash + 勾选 → 定稿并写回记忆；重复点幂等", async () => {
    const id = await ready();
    const a = await run("prepare_final", { content_id: id, base_version: 2, citations: [], memory_diff: TASTE_A });
    const b = await run("prepare_final", { content_id: id, base_version: 2, citations: [], memory_diff: JSON.stringify(TASTE_B) });
    expect(a.memory_proposal.proposal_hash).not.toBe(b.memory_proposal.proposal_hash);
    const panel = (await ipc("draft:final_get", { id })).data;
    expect(panel.memory_proposal).toMatchObject({ proposal_hash: b.memory_proposal.proposal_hash, current: true });
    const base = { id, draft_hash: panel.draft_hash, keep: [] };
    const stale = await ipc("draft:finalize", { ...base, expected_proposal_hash: a.memory_proposal.proposal_hash, apply_memory_ids: [a.memory_proposal.items[0].id] });
    expect(stale).toMatchObject({ ok: false, code: "proposal_mismatch" });
    expect((await getContent(id, env.dir))!.status).toBe("draft_ready");
    expect(await ipc("draft:finalize", { ...base, expected_proposal_hash: b.memory_proposal.proposal_hash, apply_memory_ids: "不是数组" })).toMatchObject({ ok: false, code: "bad_param" });
    expect(await ipc("draft:finalize", { ...base, expected_proposal_hash: b.memory_proposal.proposal_hash, apply_memory_ids: [b.memory_proposal.items[0].id] }, "bearer")).toMatchObject({ ok: false, code: "founder_only" });

    const ids = [b.memory_proposal.items[0].id];
    const ok = await ipc("draft:finalize", { ...base, expected_proposal_hash: b.memory_proposal.proposal_hash, apply_memory_ids: ids });
    expect(ok).toMatchObject({ ok: true, status: "approved", memory_result: { applied: ids } });
    const file = path.join(env.dir, "my-voice", "品味与避坑.md");
    expect(await fs.readFile(file, "utf8")).toContain("结尾不喊口号");
    expect(await ipc("draft:finalize", { ...base, expected_proposal_hash: b.memory_proposal.proposal_hash, apply_memory_ids: ids })).toMatchObject({ ok: true, already: true, memory_result: { applied: ids } });
    expect((await fs.readFile(file, "utf8")).match(/结尾不喊口号/g)).toHaveLength(1);
    expect(await ipc("draft:apply_memory", { id, expected_proposal_hash: b.memory_proposal.proposal_hash, apply_memory_ids: ["m-other"] })).toMatchObject({ ok: false, code: "authorized_set_mismatch" });
    expect(await ipc("draft:apply_memory", { id, expected_proposal_hash: b.memory_proposal.proposal_hash })).toMatchObject({ ok: true, memory_result: { applied: ids } });
    expect((await ipc("draft:final_get", { id })).data.memory_receipt).toMatchObject({ proposal_hash: b.memory_proposal.proposal_hash, authorized_ids: ids });
  });

  it("不勾记忆照样定稿（应用 0 条）；还没定稿时 apply_memory 拒", async () => {
    const id = await ready();
    const p = await run("prepare_final", { content_id: id, base_version: 2, citations: [], memory_diff: TASTE_A });
    expect(await ipc("draft:apply_memory", { id, expected_proposal_hash: p.memory_proposal.proposal_hash })).toMatchObject({ ok: false, code: "not_finalized" });
    const panel = (await ipc("draft:final_get", { id })).data;
    expect(await ipc("draft:finalize", { id, draft_hash: panel.draft_hash, keep: [] })).toMatchObject({ ok: true, status: "approved", memory_result: { skipped: true } });
    await expect(fs.access(path.join(env.dir, "my-voice", "品味与避坑.md"))).rejects.toThrow();
  });
});

describe("活认领与聊天批准", () => {
  it("别的 AI 宿主占着写手认领：不带令牌被拒，带上认领者的令牌才能写", async () => {
    env = await makeEnv();
    const id = await started();
    await run("angle", { content_id: id, base_version: 1, ...ANGLE });
    const claimed = await ensureClaim(id, { host: "codex", employee: "writer" }, env.dir);
    if (!claimed.ok) throw new Error(claimed.error);
    expect(await run("save", { content_id: id, base_version: 1, body: BODY })).toMatchObject({ ok: false, code: "claim_held" });
    expect(await run("save", { content_id: id, base_version: 1, body: BODY, claim_token: claimed.claim.token }, "codex")).toMatchObject({ ok: true });
  });

  it("普通薄路径稿：对话里 approve_script 被拒并给工作台链接；稿子状态不动", async () => {
    env = await makeEnv({ enabled: true });
    setPullDeps({ benchPort: 4317 });
    const c = await videoContent(env, "薄路径稿", "draft_ready");
    await setContent(env, c.id, { draftPath: { kind: "thin", startedAt: new Date().toISOString() } });
    const tool = (p: R): Promise<R> => executeReviewInbox({ _dataDir: env.dir, _host: "claude-code", _session: "sess-abcdef123", ...p });
    const item = ((await tool({ action: "list", content_id: c.id })).items as R[]).find((i) => i.type === "draft")!;
    const r = await tool({ action: "decide", item_id: item.item_id, gen: item.gen, decision: "approve_script", founder_words: "稿子没问题", request_id: "rq-thin-1" });
    expect(r).toMatchObject({ ok: false, code: "workbench_finalize_required", workbench_url: expect.stringContaining(`/#/editor/${c.id}`) });
    expect((await getContent(c.id, env.dir))!.status).toBe("draft_ready");
  });

  it("B01：看板直调 decideItem(approve_script) 同样拦截普通薄路径稿", async () => {
    env = await makeEnv({ enabled: true });
    setPullDeps({ benchPort: 4317 });
    const c = await videoContent(env, "看板薄路径稿", "draft_ready");
    await setContent(env, c.id, { draftPath: { kind: "thin", startedAt: new Date().toISOString() } });
    const updated = (await getContent(c.id, env.dir))!;
    const ref = draftRef(updated)!;
    const r = await decideItem({ content_id: c.id, item_id: ref.item_id, gen: ref.gen, action: "approve_script" }, env.dir);
    expect(r).toMatchObject({ ok: false, code: "workbench_finalize_required", workbench_url: expect.stringContaining(`/#/editor/${c.id}`) });
    expect((await getContent(c.id, env.dir))!.status).toBe("draft_ready");
  });

  it("B11：已删除与示例稿件的改稿对照不进入 feedback_stream.recent_contrast_pairs", async () => {
    env = await makeEnv();
    const doomed = await started("要删的稿");
    await run("angle", { content_id: doomed, base_version: 1, ...ANGLE });
    await run("save", { content_id: doomed, base_version: 1, body: BODY });
    await recordDiff(doomed, "founder", "body", "删掉前的这一整段空话必须重写一遍", "删掉后改成了直接算企业真实账本", env.dir, "手改", "douyin");
    await softDeleteContent(doomed, env.dir);

    const alive = await started("活着的稿");
    await run("angle", { content_id: alive, base_version: 1, ...ANGLE });
    await run("save", { content_id: alive, base_version: 1, body: BODY });
    await recordDiff(alive, "founder", "body", "活着稿件的旧版开场太像上课说教了", "活着稿件改成昨天大厂真实新闻切入", env.dir, "手改", "douyin");

    const s = await run("start", { content_id: alive });
    const pairs = (s.feedback_stream?.recent_contrast_pairs ?? []) as Array<{ before: string; after: string }>;
    expect(pairs.some((p) => p.before.includes("删掉前") || p.after.includes("删掉后"))).toBe(false);
    expect(pairs.some((p) => p.before.includes("活着稿件的旧版") && p.after.includes("活着稿件改成"))).toBe(true);
  });

  it("B14：派生公众号并发 start 与 set_titles 不覆盖候选标题", async () => {
    env = await makeEnv();
    await initProfile(env.dir);
    await updateProfile({ platforms: ["douyin", "wechat_mp"] }, env.dir);
    const src = await videoContent(env, "源视频并发", "draft_ready", "源视频正文。");
    await setContent(env, src.id, { videoDone: { renderedRevision: 1, at: new Date().toISOString() } });
    const d = await executeWechatArticle({ _dataDir: env.dir, op: "derive", content_id: src.id });
    const id = d.content_id as string;
    await Promise.all([
      run("start", { content_id: id }),
      executeWechatArticle({ _dataDir: env.dir, op: "set_titles", content_id: id, titles: ["标题一", "标题二", "标题三"] }),
    ]);
    const pkg = await readArticlePackage(id, env.dir);
    expect(pkg.titleOptions).toEqual(["标题一", "标题二", "标题三"]);
    expect(pkg.sourceNote).toBeTruthy();
  });

  it("B15：同选题两个空白稿先后定立意：B 不覆盖 A 的共享立意，且 A 和 B 都能顺利存第一版正文", async () => {
    env = await makeEnv();
    const topic = await saveTopic({ title: "双空白稿测试", description: "双空白稿", tags: [] }, env.dir);
    const a = (await run("start", { topic_id: topic.id, platform: "douyin" })).content_id as string;
    const b = (await run("start", { topic_id: topic.id, platform: "wechat_mp" })).content_id as string;
    const ra = await run("angle", { content_id: a, base_version: 1, ...ANGLE, main_line: "A 的主线" });
    const rb = await run("angle", { content_id: b, base_version: 1, ...ANGLE, main_line: "B 的主线" });
    expect(ra).toMatchObject({ ok: true, topic_angle_updated: true });
    expect(rb).toMatchObject({ ok: true, topic_angle_updated: false });
    expect((await getTopic(topic.id, env.dir))!.founderAngle?.direction).toBe("A 的主线");
    // R2-S01：原所有者 A 再次更新立意时，共享立意随之更新，A 仍能顺利保存第一版正文
    const ra2 = await run("angle", { content_id: a, base_version: 1, ...ANGLE, main_line: "A 更新后的主线" });
    expect(ra2).toMatchObject({ ok: true, topic_angle_updated: true });
    expect((await getTopic(topic.id, env.dir))!.founderAngle?.direction).toBe("A 更新后的主线");
    expect(await run("save", { content_id: a, base_version: 1, body: BODY })).toMatchObject({ ok: true });
    expect(await run("save", { content_id: b, base_version: 1, body: BODY })).toMatchObject({ ok: true });
  });

  it("B16：活认领保护覆盖 verify_quote 与派生公众号稿 start 的全部落盘副作用", async () => {
    env = await makeEnv();
    setQuoteFetch(async (url) => ({ finalUrl: url, text: "报告称 42% 企业已启动试点。" }));
    try {
      const id = await started("认领保护测试");
      const claimed = await ensureClaim(id, { host: "codex", employee: "writer" }, env.dir);
      if (!claimed.ok) throw new Error(claimed.error);
      expect(await run("verify_quote", { content_id: id, url: "https://example.com/q", quote: "42% 企业已启动试点" })).toMatchObject({ ok: false, code: "claim_held" });
      expect((await getContent(id, env.dir))!.evidenceLedger?.entries ?? []).toHaveLength(0);
      expect(await run("verify_quote", { content_id: id, url: "https://example.com/q", quote: "42% 企业已启动试点", claim_token: claimed.claim.token }, "codex")).toMatchObject({ ok: true });

      // 派生公众号稿被 codex 认领时，claude-code 调 start 不能写 draftPath / sourceNote / evidenceLedger
      await initProfile(env.dir);
      await updateProfile({ platforms: ["douyin", "wechat_mp"] }, env.dir);
      const src = await videoContent(env, "认领源视频", "draft_ready", "源视频正文。");
      await setContent(env, src.id, {
        videoDone: { renderedRevision: 1, at: new Date().toISOString() },
        evidenceLedger: { entries: [{ id: "ev-1", source: "verified_quote", claim: "c", quote: "q", sourceUrl: "https://example.com" }], lookups: [], budget: { max: 10, used: 1 } },
      });
      const derived = await executeWechatArticle({ _dataDir: env.dir, op: "derive", content_id: src.id });
      const wxId = derived.content_id as string;
      const wxClaim = await ensureClaim(wxId, { host: "codex", employee: "writer" }, env.dir);
      if (!wxClaim.ok) throw new Error(wxClaim.error);
      expect(await run("start", { content_id: wxId })).toMatchObject({ ok: false, code: "claim_held" });
      expect((await readArticlePackage(wxId, env.dir)).sourceNote).toBeUndefined();
      expect((await getContent(wxId, env.dir))!.evidenceLedger?.entries ?? []).toHaveLength(0);
      expect(await run("start", { content_id: wxId, claim_token: wxClaim.claim.token }, "codex")).toMatchObject({ ok: true });
    } finally {
      setQuoteFetch(undefined);
    }
  });

  it("S08：三路自检全部失败或正文修改后，next_action 仍催做独立自检而不是去 prepare_final", async () => {
    env = await makeEnv();
    const id = await started("自检状态引导");
    await run("angle", { content_id: id, base_version: 1, ...ANGLE });
    await run("save", { content_id: id, base_version: 1, body: BODY });
    const failedRead = await run("save", {
      content_id: id, base_version: 2, body: BODY,
      test_read: [{ role: "logic", status: "failed", notes: "超时" }, { role: "audience", status: "failed", notes: "超时" }],
    });
    expect(String(failedRead.next_action?.note)).toContain("独立对抗自检");
  });

  it("autocrew_draft start 自动带回可选活资产 封面与标题网感方法论.md，缺失时不报 warning", async () => {
    env = await makeEnv();
    const first = await run("start", { inspiration: "封面网感自动带入测试" });
    expect(first.ok).toBe(true);
    expect(first.memory.cover_title).toBeNull();
    expect((first.memory.warnings as string[]).some((w) => w.includes("封面与标题"))).toBe(false);

    await fs.mkdir(path.join(env.dir, "my-voice"), { recursive: true });
    await fs.writeFile(
      path.join(env.dir, "my-voice", "封面与标题网感方法论.md"),
      "# 封面与标题网感方法论\n- 禁用中性摘要句\n- 强制一级大字 + 二级副标\n",
      "utf-8",
    );
    const second = await run("start", { content_id: first.content_id });
    expect(second.ok).toBe(true);
    expect(second.memory.cover_title).toContain("禁用中性摘要句");
    expect(second.memory.cover_title).toContain("一级大字 + 二级副标");
  });
});
