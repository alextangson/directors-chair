/**
 * 创始人活记忆 `我的说话/`（Harness v2 §2 资产 ①、§7；Codex #4、#7、#8）：
 * 隐私过滤、品味 15 条净上限、跨稿并发写、崩溃重试幂等、工作区隔离与 symlink 逃逸、Markdown 注入。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TASTE_ITEMS, parseJudgments, parseTaste, readFounderMemory, resolveMemoryRoot, firsthandJudgments } from "./founder-memory.js";
import { buildMemoryProposal } from "./memory-proposal.js";
import { applyMemoryProposal, readReceipt, RECEIPT_FILE } from "./memory-apply.js";
import { renderMemoryItem } from "./memory-render.js";
import { saveChecklist } from "./draft-final.js";
import { contentFile } from "../../storage/content-project.js";
import { LIBRARY_MARKER } from "../../storage/storage-roots.js";

let tmp: string;
let dir: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "founder-memory-"));
  dir = path.join(tmp, "data");
  await fs.mkdir(dir, { recursive: true });
});
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

const voiceDir = () => path.join(dir, "my-voice");
async function writeMemory(name: string, text: string, root = voiceDir()) {
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, name), text);
}
const taste = (n: number) => ["# 品味与避坑", ...Array.from({ length: n }, (_, i) => `- [t${i + 1}] 原则 ${i + 1}`)].join("\n") + "\n";

/** 给一篇假稿出提案并落进 draft-final.json（applyMemoryProposal 从那里读） */
async function propose(contentId: string, items: unknown[], title = `稿件 ${contentId}`): Promise<{ hash: string; ids: string[] }> {
  const p = await buildMemoryProposal(contentId, title, `hash-${contentId}`, items, dir);
  await saveChecklist(contentId, { draft_hash: `hash-${contentId}`, prepared_at: new Date().toISOString(), items: [], review: null, memory_proposal: p! }, dir);
  return { hash: p!.proposal_hash, ids: p!.items.map((i) => i.id) };
}

const JUDGMENTS = `# 判断库

### J01 公开亲历
- 判断：先拆作业再上 AI
- 原话：我们驻场第一周只拆作业
- 类型：亲历
- 能否公开：可公开
- 状态：已确认

### J08 缺状态亲历
- 判断：没标状态不能直接当已确认亲历
- 原话：NO-STATUS-FIRSTHAND
- 类型：亲历
- 能否公开：可公开

### J02 待定亲历
- 判断：待定的事
- 类型：亲历
- 能否公开：可公开
- 状态：待定

### J03 客户机密
- 判断：某客户的报价
- 原话：报价 80 万
- 类型：亲历
- 能否公开：不进稿

### J04 需确认
- 判断：敏感判断
- 原话：CONFIRM-SECRET
- 类型：观点
- 能否公开：需确认

### J05 已撤回
- 判断：撤回的
- 原话：RETRACTED-SECRET
- 类型：观点
- 能否公开：可公开
- 状态：已撤回

### J06 没写公开级别
- 判断：缺字段
- 原话：MISSING-SECRET
- 类型：亲历

### J07 公开级别冲突
- 判断：冲突
- 原话：CONFLICT-SECRET
- 类型：观点
- 能否公开：可公开
- 能否公开：不进稿
`;

describe("隐私过滤（严格枚举）", () => {
  it("只有精确 active + public + firsthand 进亲历；private / 撤回 / 缺失 / 冲突全排除；需确认不给原文", async () => {
    await writeMemory("判断库.md", JUDGMENTS);
    const m = await readFounderMemory(dir);
    const ids = m.judgments.map((j) => j.id);
    expect(ids).toEqual(["J01", "J08", "J02", "J04"]);
    expect(firsthandJudgments(m).map((j) => j.id)).toEqual(["J01"]);
    expect(m.judgments.find((j) => j.id === "J08")).toMatchObject({ status: "pending", can_use_as_firsthand: false });
    expect(m.judgments.find((j) => j.id === "J04")).toEqual({ id: "J04", title: "需确认", visibility: "confirm", needs_confirmation: true });
    const raw = JSON.stringify(m);
    for (const secret of ["80 万", "CONFIRM-SECRET", "RETRACTED-SECRET", "MISSING-SECRET", "CONFLICT-SECRET"]) expect(raw).not.toContain(secret);
  });

  it("缺文件、没档案都进 warnings，不静默", async () => {
    const m = await readFounderMemory(dir);
    expect(m.warnings.some((w) => w.includes("判断库.md"))).toBe(true);
    expect(m.warnings.some((w) => w.includes("创作者档案"))).toBe(true);
  });
});

describe("品味与避坑 15 条按整批净结果卡上限", () => {
  it("14 条 + 加 2 条 → 这批品味项 failed；加 1 删 1 → 照写", async () => {
    await writeMemory("品味与避坑.md", taste(14));
    const over = await propose("content-1790000000000-aaaaaa", [
      { target: "taste", op: "add", text: "新原则 A", source_quote: "他说 A" },
      { target: "taste", op: "add", text: "新原则 B", source_quote: "他说 B" },
    ]);
    const r1 = await applyMemoryProposal({ contentId: "content-1790000000000-aaaaaa", expectedProposalHash: over.hash, applyIds: over.ids, dataDir: dir });
    expect(r1).toMatchObject({ failed: over.ids, applied: [] });
    expect(parseTaste(await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8"))).toHaveLength(14);

    const net = await propose("content-1790000000001-aaaaab", [
      { target: "taste", op: "add", text: "新原则 C", source_quote: "他说 C" },
      { target: "taste", op: "add", text: "新原则 D", source_quote: "他说 D" },
      { target: "taste", op: "remove", replaces_id: "t1", source_quote: "这条不要了" },
    ]);
    const r2 = await applyMemoryProposal({ contentId: "content-1790000000001-aaaaab", expectedProposalHash: net.hash, applyIds: net.ids, dataDir: dir });
    expect(r2).toMatchObject({ applied: expect.arrayContaining(net.ids), failed: [] });
    expect(parseTaste(await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8"))).toHaveLength(MAX_TASTE_ITEMS);
  });
});

describe("跨稿并发与崩溃重试", () => {
  it("两篇稿同时写同一份文件：先写的落盘，后写的基线对不上记 conflict，不覆盖", async () => {
    await writeMemory("品味与避坑.md", taste(2));
    const a = await propose("content-1790000000002-aaaaac", [{ target: "taste", op: "add", text: "A 的原则", source_quote: "A 原话" }]);
    const b = await propose("content-1790000000003-aaaaad", [{ target: "taste", op: "add", text: "B 的原则", source_quote: "B 原话" }]);
    const [ra, rb] = await Promise.all([
      applyMemoryProposal({ contentId: "content-1790000000002-aaaaac", expectedProposalHash: a.hash, applyIds: a.ids, dataDir: dir }),
      applyMemoryProposal({ contentId: "content-1790000000003-aaaaad", expectedProposalHash: b.hash, applyIds: b.ids, dataDir: dir }),
    ]);
    const text = await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8");
    const aWon = ra.applied.length > 0;
    expect(aWon ? ra : rb).toMatchObject({ applied: aWon ? a.ids : b.ids });
    expect(aWon ? rb : ra).toMatchObject({ conflicts: aWon ? b.ids : a.ids });
    expect(text).toContain(aWon ? "A 的原则" : "B 的原则");
    expect(text).not.toContain(aWon ? "B 的原则" : "A 的原则");
    expect(parseTaste(text)).toHaveLength(3);
  });

  it("写进文件后、回执没来得及改就崩了：重试认 applied，不重复追加；换勾选被拒", async () => {
    await writeMemory("品味与避坑.md", taste(1));
    const p = await propose("content-1790000000004-aaaaae", [{ target: "taste", op: "add", text: "崩溃前写进去的", source_quote: "原话" }]);
    await applyMemoryProposal({ contentId: "content-1790000000004-aaaaae", expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir });
    // 模拟崩溃：回执退回 pending（intent_hash 还在）
    const receipt = (await readReceipt("content-1790000000004-aaaaae", dir))!;
    receipt.items[p.ids[0]] = { ...receipt.items[p.ids[0]], status: "pending" };
    await fs.writeFile(contentFile("content-1790000000004-aaaaae", dir, RECEIPT_FILE), JSON.stringify(receipt));
    const again = await applyMemoryProposal({ contentId: "content-1790000000004-aaaaae", expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir, resumeOnly: true });
    expect(again).toMatchObject({ applied: p.ids });
    const text = await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8");
    expect(text.match(/崩溃前写进去的/g)).toHaveLength(1);
    await expect(applyMemoryProposal({ contentId: "content-1790000000004-aaaaae", expectedProposalHash: p.hash, applyIds: [], dataDir: dir, resumeOnly: false })).resolves.toMatchObject({ skipped: true });
    await expect(applyMemoryProposal({ contentId: "content-1790000000004-aaaaae", expectedProposalHash: "other", applyIds: p.ids, dataDir: dir })).rejects.toMatchObject({ code: "proposal_mismatch" });
  });
});

describe("工作区隔离与 symlink 逃逸", () => {
  it("资料库 default 工作区绑库根 我的说话/；其他工作区落自己的 my-voice", async () => {
    const lib = path.join(tmp, "lib");
    await fs.mkdir(path.join(lib, "我的说话"), { recursive: true });
    await fs.writeFile(path.join(lib, LIBRARY_MARKER), "{}");
    const def = path.join(lib, "workspaces", "default");
    const other = path.join(lib, "workspaces", "client-x");
    await fs.mkdir(def, { recursive: true });
    await fs.mkdir(other, { recursive: true });
    expect(await resolveMemoryRoot(def)).toMatchObject({ ok: true, source: "library", root: await fs.realpath(path.join(lib, "我的说话")) });
    expect(await resolveMemoryRoot(other)).toMatchObject({ ok: true, source: "workspace", root: path.join(other, "my-voice") });
  });

  it("记忆目录本身或里面的文件指向外面：拒绝读写，提案也出不了", async () => {
    const outside = path.join(tmp, "outside");
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(path.join(outside, "判断库.md"), JUDGMENTS);
    await fs.symlink(outside, voiceDir());
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false, error: expect.stringContaining("符号链接逃逸") });
    expect((await readFounderMemory(dir)).warnings.some((w) => w.includes("符号链接逃逸"))).toBe(true);
    await fs.rm(voiceDir());
    await fs.mkdir(voiceDir());
    await fs.symlink(path.join(outside, "判断库.md"), path.join(voiceDir(), "判断库.md"));
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false });
    await expect(buildMemoryProposal("content-1790000000006-aaaaag", "t", "h", [{ target: "taste", op: "add", text: "x", source_quote: "y" }], dir)).rejects.toMatchObject({ code: "memory_root_invalid" });
  });

  it("B09：目录内跨文件符号链接（口吻语料→判断库）与库根指向其他工作区都被拒", async () => {
    await writeMemory("判断库.md", JUDGMENTS);
    await fs.symlink(path.join(voiceDir(), "判断库.md"), path.join(voiceDir(), "口吻语料.md"));
    const m = await readFounderMemory(dir);
    expect(m.voice).toBeNull();
    expect(m.warnings.some((w) => w.includes("符号链接"))).toBe(true);
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false });

    const lib = path.join(tmp, "lib2");
    const otherVoice = path.join(lib, "workspaces", "other", "my-voice");
    const def = path.join(lib, "workspaces", "default");
    await fs.mkdir(otherVoice, { recursive: true });
    await fs.mkdir(def, { recursive: true });
    await fs.writeFile(path.join(lib, LIBRARY_MARKER), "{}");
    await fs.symlink(otherVoice, path.join(lib, "我的说话"));
    expect(await resolveMemoryRoot(def)).toMatchObject({ ok: false });
  });

  it("B09-R2：硬链接别名（判断库→口吻语料 / 错题本 / 封面标题方法论）一律拒绝，绝不泄露不进稿原话", async () => {
    await writeMemory("判断库.md", JUDGMENTS);
    await fs.link(path.join(voiceDir(), "判断库.md"), path.join(voiceDir(), "口吻语料.md"));
    const m1 = await readFounderMemory(dir);
    expect(m1.voice).toBeNull();
    expect(JSON.stringify(m1)).not.toContain("80 万");
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false });

    await fs.unlink(path.join(voiceDir(), "口吻语料.md"));
    await fs.link(path.join(voiceDir(), "判断库.md"), path.join(voiceDir(), "错题本.md"));
    const m2 = await readFounderMemory(dir);
    expect(m2.mistakes).toBeNull();
    expect(JSON.stringify(m2)).not.toContain("80 万");
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false });

    await fs.unlink(path.join(voiceDir(), "错题本.md"));
    await fs.link(path.join(voiceDir(), "判断库.md"), path.join(voiceDir(), "封面与标题网感方法论.md"));
    const m3 = await readFounderMemory(dir);
    expect(m3.cover_title).toBeNull();
    expect(JSON.stringify(m3)).not.toContain("80 万");
    expect(await resolveMemoryRoot(dir)).toMatchObject({ ok: false });
  });
});

describe("B05 / B07 / B08 / B10 / 错题本回归", () => {
  it("B10：否定/复合类型一律降 private 阻断原话；真实单行｜分隔与粗体括号正常解析", async () => {
    await writeMemory("判断库.md", [
      "# 判断库",
      "### J10 否定亲历",
      "- 判断：这是转述",
      "- 原话：NEGATED-SECRET",
      "- 类型：非亲历",
      "- 能否公开：可公开",
      "- 状态：已确认",
      "### J11 复合类型",
      "- 判断：混合",
      "- 原话：COMPOUND-SECRET",
      "- 类型：观点 + 亲历",
      "- 能否公开：可公开",
      "- 状态：已确认",
      "### J12 真实库格式",
      "- 判断：大厂都在卡部署鸿沟",
      "- 原话：卡在组织里",
      "- 类型：观点",
      "- 能否公开：可公开（脱敏）｜状态：**待确认**（实拍后再核）",
      "### J13 真实需确认",
      "- 判断：客户细节",
      "- 原话：REAL-CONFIRM-SECRET",
      "- 类型：亲历",
      "- 能否公开：**需确认**（脱敏前勿用）｜状态：已确认",
    ].join("\n"));
    const m = await readFounderMemory(dir);
    expect(m.judgments.map((j) => j.id)).toEqual(["J12", "J13"]);
    expect(m.judgments[0]).toMatchObject({ id: "J12", visibility: "public", status: "pending", can_use_as_firsthand: false });
    expect(m.judgments[1]).toEqual({ id: "J13", title: "真实需确认", visibility: "confirm", needs_confirmation: true });
    const raw = JSON.stringify(m);
    for (const s of ["NEGATED-SECRET", "COMPOUND-SECRET", "REAL-CONFIRM-SECRET"]) expect(raw).not.toContain(s);
  });

  it("B10-R2：原型链属性名（constructor / toString）作类型或公开级别一律过滤，不泄原话", async () => {
    await writeMemory("判断库.md", [
      "# 判断库",
      "### J14 原型链注入",
      "- 判断：坏枚举",
      "- 原话：PROTO-SECRET",
      "- 类型：constructor",
      "- 能否公开：可公开",
      "- 状态：生效",
      "### J15 公开级别原型链",
      "- 判断：坏公开级别",
      "- 原话：PROTO-VIS-SECRET",
      "- 类型：观点",
      "- 能否公开：toString",
      "- 状态：生效",
    ].join("\n"));
    const m = await readFounderMemory(dir);
    expect(m.judgments).toEqual([]);
    const raw = JSON.stringify(m);
    expect(raw).not.toContain("PROTO-SECRET");
    expect(raw).not.toContain("PROTO-VIS-SECRET");
  });

  it("B05-R2：把 replace 篡改成 'replace '（尾随空格）→ 完整性校验拒且渲染器显式抛错不误删", async () => {
    await writeMemory("品味与避坑.md", taste(2));
    const cid = "content-1790000000013-aaaaam";
    const p = await propose(cid, [{ target: "taste", op: "replace", replaces_id: "t1", text: "替换后的原则", source_quote: "原话" }]);
    const file = contentFile(cid, dir, "draft-final.json");
    const doc = JSON.parse(await fs.readFile(file, "utf8"));
    doc.memory_proposal.items[0].op = "replace ";
    await fs.writeFile(file, JSON.stringify(doc));
    await expect(applyMemoryProposal({ contentId: cid, expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir })).rejects.toMatchObject({ code: "proposal_corrupt" });
    expect(() => renderMemoryItem(taste(2), { ...doc.memory_proposal.items[0], op: "replace " }, { contentId: cid, contentTitle: "t", date: "2026-12-19" })).toThrow(/不支持的操作类型/);
    expect(await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8")).toContain("原则 1");
  });

  it("R2-S03：仅有一条 t1 时同批删 t1 加新条，新条编号为 t2 绝不复用 t1", async () => {
    await writeMemory("品味与避坑.md", taste(1));
    const cid = "content-1790000000014-aaaaan";
    const p = await propose(cid, [
      { target: "taste", op: "remove", replaces_id: "t1", source_quote: "删掉唯一一条" },
      { target: "taste", op: "add", text: "新原则", source_quote: "加一条" },
    ]);
    const r = await applyMemoryProposal({ contentId: cid, expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir });
    expect(r).toMatchObject({ applied: expect.arrayContaining(p.ids), failed: [] });
    const items = parseTaste(await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8"));
    expect(items.map((x) => x.id)).toEqual(["t2"]);
  });

  it("B07-R2：回执写入后、rename 前外部人工保存新记录 → 记 conflict 且保留人工记录不覆盖", async () => {
    const tasteFile = path.join(voiceDir(), "品味与避坑.md");
    await writeMemory("品味与避坑.md", taste(1));
    const cid = "content-1790000000015-aaaaao";
    const p = await propose(cid, [{ target: "taste", op: "add", text: "AI 提案原则", source_quote: "原话" }]);
    const realWrite = fs.writeFile.bind(fs);
    let injected = false;
    const spy = vi.spyOn(fs, "writeFile").mockImplementation(async (target, data, opts) => {
      const res = await realWrite(target, data as Parameters<typeof fs.writeFile>[1], opts as Parameters<typeof fs.writeFile>[2]);
      if (!injected && String(target).includes("品味与避坑.md.tmp-")) {
        injected = true;
        await realWrite(tasteFile, `${taste(1)}- [t99] 人工刚刚保存的宝贵记录\n`, "utf8");
      }
      return res;
    });
    try {
      const r = await applyMemoryProposal({ contentId: cid, expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir });
      expect(r).toMatchObject({ applied: [], conflicts: p.ids });
      const finalBody = await fs.readFile(tasteFile, "utf8");
      expect(finalBody).toContain("人工刚刚保存的宝贵记录");
      expect(finalBody).not.toContain("AI 提案原则");
    } finally {
      spy.mockRestore();
    }
  });

  it("B05：篡改 draft-final.json 里的提案内容但保留旧 proposal_hash → 拒绝写入", async () => {
    await writeMemory("品味与避坑.md", taste(1));
    const cid = "content-1790000000010-aaaaaj";
    const p = await propose(cid, [{ target: "taste", op: "add", text: "原始原则", source_quote: "原话" }]);
    const file = contentFile(cid, dir, "draft-final.json");
    const doc = JSON.parse(await fs.readFile(file, "utf8"));
    doc.memory_proposal.items[0].text = "被篡改的原则";
    await fs.writeFile(file, JSON.stringify(doc));
    await expect(applyMemoryProposal({ contentId: cid, expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir })).rejects.toMatchObject({ code: "proposal_corrupt" });
  });

  it("B08：同批重复替换同一 ID 拒；同批删 t1 加新条绝不复用 t1", async () => {
    await writeMemory("品味与避坑.md", taste(3));
    await expect(buildMemoryProposal("content-1790000000011-aaaaak", "t", "h", [
      { target: "taste", op: "replace", replaces_id: "t1", text: "改1", source_quote: "原1" },
      { target: "taste", op: "replace", replaces_id: "t1", text: "改2", source_quote: "原2" },
    ], dir)).rejects.toMatchObject({ code: "bad_memory_diff" });

    const cid = "content-1790000000012-aaaaal";
    const p = await propose(cid, [
      { target: "taste", op: "remove", replaces_id: "t1", source_quote: "删掉 t1" },
      { target: "taste", op: "add", text: "全新的原则", source_quote: "加一条" },
    ]);
    const r = await applyMemoryProposal({ contentId: cid, expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir });
    expect(r).toMatchObject({ applied: expect.arrayContaining(p.ids), failed: [] });
    const items = parseTaste(await fs.readFile(path.join(voiceDir(), "品味与避坑.md"), "utf8"));
    expect(items.some((x) => x.id === "t1")).toBe(false);
    expect(items.find((x) => x.text.includes("全新的原则"))?.id).toBe("t4");
  });

  it("Eval 第三层：可选 错题本.md 存在即读、缺失不报 warning、符号链接拒绝", async () => {
    const empty = await readFounderMemory(dir);
    expect(empty.mistakes).toBeNull();
    expect(empty.warnings.some((w) => w.includes("错题本"))).toBe(false);

    await writeMemory("错题本.md", "# 错题本\n- 假阳性：开头讲概念 3 秒划走\n");
    const loaded = await readFounderMemory(dir);
    expect(loaded.mistakes).toContain("假阳性：开头讲概念 3 秒划走");

    await fs.rm(path.join(voiceDir(), "错题本.md"));
    const outside = path.join(tmp, "outside-mistakes.md");
    await fs.writeFile(outside, "泄露内容");
    await fs.symlink(outside, path.join(voiceDir(), "错题本.md"));
    const linked = await readFounderMemory(dir);
    expect(linked.mistakes).toBeNull();
    expect(linked.warnings.some((w) => w.includes("符号链接"))).toBe(true);
  });

  it("可选 封面与标题网感方法论.md 存在即随 start 带回、缺失不报 warning、符号链接拒绝", async () => {
    const empty = await readFounderMemory(dir);
    expect(empty.cover_title).toBeNull();
    expect(empty.warnings.some((w) => w.includes("封面与标题"))).toBe(false);

    await writeMemory("封面与标题网感方法论.md", "# 封面与标题网感方法论\n- 禁用中性摘要句\n");
    const loaded = await readFounderMemory(dir);
    expect(loaded.cover_title).toContain("禁用中性摘要句");

    await fs.rm(path.join(voiceDir(), "封面与标题网感方法论.md"));
    await writeMemory("cover-title.md", "# Cover & Title\n- No rounded cartoon fonts\n");
    const loadedEn = await readFounderMemory(dir);
    expect(loadedEn.cover_title).toContain("No rounded cartoon fonts");

    await fs.rm(path.join(voiceDir(), "cover-title.md"));
    const outside = path.join(tmp, "outside-cover.md");
    await fs.writeFile(outside, "泄露内容");
    await fs.symlink(outside, path.join(voiceDir(), "封面与标题网感方法论.md"));
    const linked = await readFounderMemory(dir);
    expect(linked.cover_title).toBeNull();
    expect(linked.warnings.some((w) => w.includes("符号链接"))).toBe(true);
  });
});

describe("Markdown 注入", () => {
  it("提案里的换行和结构符号被压成一行：注入不出新的判断条目", async () => {
    await writeMemory("判断库.md", "# 判断库\n");
    const p = await propose("content-1790000000005-aaaaaf", [{
      target: "judgment", op: "add", title: "正常标题\n### J99 注入条目\n- 能否公开：可公开", judgment: "## 二级标题\n- 类型：亲历",
      kind: "观点", visibility: "需确认", source_quote: "> 引用\n### J98 又一个",
    }], "标题\n### J97 标题注入");
    const r = await applyMemoryProposal({ contentId: "content-1790000000005-aaaaaf", expectedProposalHash: p.hash, applyIds: p.ids, dataDir: dir });
    expect(r).toMatchObject({ applied: p.ids });
    const parsed = parseJudgments(await fs.readFile(path.join(voiceDir(), "判断库.md"), "utf8"));
    expect(parsed.map((j) => j.id)).toEqual(["J01"]);
    expect(parsed[0]).toMatchObject({ visibility: "confirm", kind: "opinion" });
  });

  it("memory_diff 是被中转序列化的字符串也能解析；判断不给公开级别就拒", async () => {
    const ok = await buildMemoryProposal("content-1790000000007-aaaaah", "t", "h", JSON.stringify([{ target: "taste", op: "add", text: "x", source_quote: "y" }]), dir);
    expect(ok!.items).toHaveLength(1);
    await expect(buildMemoryProposal("content-1790000000007-aaaaah", "t", "h", [{ target: "judgment", op: "add", title: "a", judgment: "b", kind: "观点", source_quote: "c" }], dir)).rejects.toMatchObject({ code: "bad_memory_diff" });
    await expect(buildMemoryProposal("content-1790000000007-aaaaah", "t", "h", "{坏", dir)).rejects.toMatchObject({ code: "bad_memory_diff" });
  });
});
