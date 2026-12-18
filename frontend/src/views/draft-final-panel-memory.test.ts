// @vitest-environment happy-dom
/** Harness v2 §6 / Codex #3 #4 #6 #12：多路自检、记忆勾选（默认 / 隔离）、独立稿定稿入参、定稿后重试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const calls: Array<{ ch: string; payload: Record<string, unknown> }> = [];
let panel: Record<string, unknown> = {};
let replies: Record<string, unknown> = {};
vi.mock("../transport", () => ({
  invoke: async (ch: string, payload: Record<string, unknown>) => {
    calls.push({ ch, payload });
    if (ch === "draft:final_get") return { ok: true, data: panel[payload.id as string] ?? null };
    return replies[ch] ?? { ok: true };
  },
  subscribeEvents: () => () => {},
}));
vi.mock("../ui", () => ({ toast: () => {} }));

const item = (id: string, opt: boolean) => ({ id, target: "judgment", op: opt ? "replace" : "add", replaces_id: opt ? "j-old" : undefined, title: `标题${id}`, judgment: `判断${id}`, source_quote: `原话${id}`, requires_explicit_opt_in: opt });
const data = (over: Record<string, unknown> = {}) => ({
  status: "draft_ready", draft_hash: "h1", version: 3, review_notes: [],
  checklist: { draft_hash: "h1", current: true, items: [{ id: "u1", status: "unsourced", text: "有 52 人", evidence_ids: [], reason: "没证据" }] },
  memory_proposal: { proposal_hash: "p1", current: true, warnings: [], items: [item("a", false), item("b", true)] },
  memory_receipt: null, finalized: null, ...over,
});

let el: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el);
  calls.length = 0; replies = {}; panel = {};
});
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const boxes = () => [...el.querySelectorAll<HTMLInputElement>('.draft-memory input[type="checkbox"]')];
const button = (t: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === t);

async function mount(contentId: string, refreshKey = "k", standalone = false) {
  const { DraftFinalPanel } = await import("./DraftFinalPanel");
  const { useDraftFinalState } = await import("./useDraftFinalState");
  const Harness = (h: { contentId: string; refreshKey: string }) => createElement(DraftFinalPanel, { contentId: h.contentId, standalone, state: useDraftFinalState(h.contentId, h.refreshKey) });
  await act(async () => root.render(createElement(Harness, { contentId, refreshKey })));
  await tick();
}

describe("多路自检", () => {
  it("每路摆状态、自报模型、是否当前版", async () => {
    panel.c1 = data({ test_reads_summary: { done: ["logic"], versions: [3], roles: {
      logic: { status: "ok", version: 3, current: true, done: true, at: "t", model: "gpt-x", notes: "过" },
      audience: { status: "failed", version: 3, current: true, done: false, at: "t", notes: "超时" },
    } } });
    await mount("c1");
    const t = el.textContent ?? "";
    expect(t).toContain("逻辑读者");
    expect(t).toContain("自报模型 gpt-x");
    expect(t).toContain("老板观众读者 · 没跑成（不算已审）");
    expect(t).toContain("当前版读完 1 / 2 路");
  });
});

describe("顺手记进『我的说话』", () => {
  it("替换类默认不勾并标风险、给改前改后；普通新增默认勾", async () => {
    panel.c1 = data();
    await mount("c1");
    expect(el.textContent).toContain("顺手记进『我的说话』");
    const [a, b] = boxes();
    expect(a.checked).toBe(true);
    expect(b.checked).toBe(false);
    expect(el.querySelectorAll("[data-risk]").length).toBe(1);
    expect(el.textContent).toContain("改前：原条目已不存在（j-old）");
    expect(el.textContent).toContain("原话b");
  });
  it("提案过期 / 已定稿：不出勾选", async () => {
    panel.c1 = data({ memory_proposal: { ...data().memory_proposal, current: false } });
    await mount("c1");
    expect(boxes().length).toBe(0);
  });
  it("换稿、换提案：旧勾选清零回默认", async () => {
    panel.c1 = data(); panel.c2 = data();
    await mount("c1");
    await act(async () => { boxes()[1].click(); });
    expect(boxes()[1].checked).toBe(true);
    await mount("c2");
    expect(boxes()[1].checked).toBe(false);
    await act(async () => { boxes()[1].click(); });
    panel.c2 = data({ memory_proposal: { ...data().memory_proposal, proposal_hash: "p2" } });
    await mount("c2", "k2");
    expect(boxes()[1].checked).toBe(false);
  });
  it("读失败：勾选随数据清掉，显示错误", async () => {
    panel.c1 = data();
    await mount("c1");
    const mod = await import("../transport");
    const spy = vi.spyOn(mod, "invoke").mockResolvedValueOnce({ ok: false, error: "网络断了" });
    await mount("c1", "k3");
    spy.mockRestore();
    expect(el.textContent).toContain("定稿清单没读出来：网络断了");
    expect(boxes().length).toBe(0);
  });
});

describe("独立非视频稿在面板定稿", () => {
  it("draft:finalize 带上 draft_hash、keep、提案哈希和勾选", async () => {
    panel.c1 = data();
    await mount("c1", "k", true);
    await act(async () => { button("定稿")!.click(); });
    await tick();
    const f = calls.find((c) => c.ch === "draft:finalize")!;
    expect(f.payload).toEqual({ id: "c1", draft_hash: "h1", keep: ["u1"], expected_proposal_hash: "p1", apply_memory_ids: ["a"] });
  });
  it("没出提案的独立稿也能定（应用 0 条）；不是 draft_ready 不出按钮", async () => {
    panel.c1 = data({ memory_proposal: null });
    await mount("c1", "k", true);
    await act(async () => { button("定稿")!.click(); });
    await tick();
    expect(calls.find((c) => c.ch === "draft:finalize")!.payload).toMatchObject({ apply_memory_ids: [] });
    expect(calls.find((c) => c.ch === "draft:finalize")!.payload).not.toHaveProperty("expected_proposal_hash");
    panel.c2 = data({ status: "drafting" });
    await mount("c2", "k", true);
    expect(button("定稿")).toBeUndefined();
  });
});

describe("定稿后记忆没写完", () => {
  it("常驻失败项和原因，「重试写入记忆」只带提案哈希；重试失败看得见", async () => {
    panel.c1 = data({ finalized: { at: "t", current: true }, memory_receipt: { proposal_hash: "p1", authorized_ids: ["a"], items: { a: { status: "failed", at: "t", error: "磁盘满" } } } });
    replies["draft:apply_memory"] = { ok: true, memory_result: { failed: ["a"], conflicts: [], applied: [] } };
    await mount("c1");
    expect(el.textContent).toContain("写入失败");
    expect(el.textContent).toContain("磁盘满");
    expect(boxes().length).toBe(0);
    await act(async () => { button("重试写入记忆")!.click(); });
    await tick();
    expect(calls.find((c) => c.ch === "draft:apply_memory")!.payload).toEqual({ id: "c1", expected_proposal_hash: "p1" });
    expect(el.textContent).toContain("没写成：1 条记忆没写成");
  });

  it("S03：只有 conflict 项时隐藏「重试写入记忆」按钮并提示人工检查", async () => {
    panel.c1 = data({ finalized: { at: "t", current: true }, memory_receipt: { proposal_hash: "p1", authorized_ids: ["a"], items: { a: { status: "conflict", at: "t", error: "文件被外部修改" } } } });
    await mount("c1");
    expect(el.textContent).toContain("目标文件被外部修改未覆盖");
    expect(button("重试写入记忆")).toBeUndefined();
  });

  it("S02：提案过期/读失败后同 proposal_hash 恢复，之前手勾的高风险项不复活", async () => {
    panel.c1 = data();
    await mount("c1");
    await act(async () => { boxes()[1].click(); });
    expect(boxes()[1].checked).toBe(true);
    panel.c1 = data({ memory_proposal: { ...data().memory_proposal, current: false } });
    await mount("c1", "k-expired");
    expect(boxes().length).toBe(0);
    panel.c1 = data();
    await mount("c1", "k-back");
    expect(boxes()[1].checked).toBe(false);
  });
});

describe("改前 / 改后", () => {
  it("服务端附了原条目就显示原文", async () => {
    panel.c1 = data({ memory_proposal: { proposal_hash: "p1", current: true, items: [{ ...item("b", true), before: "J01 旧判断：先做获客" }] } });
    await mount("c1");
    expect(el.textContent).toContain("改前：J01 旧判断：先做获客");
    expect(el.textContent).toContain("改后：标题b：判断b");
    expect(el.textContent).not.toContain("原条目已不存在");
  });
});

describe("顶栏定稿带记忆入参", () => {
  it("script:finalize 带 expected_proposal_hash + apply_memory_ids；记忆部分失败时提示并让面板重读", async () => {
    replies["script:final_get"] = { ok: true, data: { status: "draft_ready", approved_at: null, writing: true, gaps: null } };
    replies["script:finalize"] = { ok: true, status: "approved", memory_result: { failed: [], conflicts: ["a"], applied: [] } };
    const ui = await import("../ui");
    const toast = vi.spyOn(ui, "toast");
    const onFinalized = vi.fn(async () => {});
    const { FinalizeButton } = await import("./FinalizeButton");
    await act(async () => root.render(createElement(FinalizeButton, { contentId: "c1", savedBody: "正文", refreshKey: "k", dirty: false, reload: async () => {}, expectedProposalHash: "p1", applyMemoryIds: ["a"], onFinalized })));
    await tick();
    await act(async () => { button("定稿")!.click(); });
    await tick();
    expect(calls.find((c) => c.ch === "script:finalize")!.payload).toMatchObject({ id: "c1", expected_proposal_hash: "p1", apply_memory_ids: ["a"] });
    expect(toast).toHaveBeenCalledWith("定稿成功，部分记忆待重试");
    expect(onFinalized).toHaveBeenCalled();
  });

  it("B06：首次定稿失败后取消高风险勾选，重试发送最新勾选而非旧闭包", async () => {
    replies["script:final_get"] = { ok: true, data: { status: "draft_ready", approved_at: null, writing: true, gaps: null } };
    let attempt = 0;
    const mod = await import("../transport");
    const spy = vi.spyOn(mod, "invoke").mockImplementation(async (ch: string, payload?: unknown) => {
      const p = (payload ?? {}) as Record<string, unknown>;
      calls.push({ ch, payload: p });
      if (ch === "script:final_get") return { ok: true, data: { status: "draft_ready", approved_at: null, writing: true, gaps: null } } as never;
      if (ch === "script:finalize") {
        attempt++;
        return (attempt === 1 ? { ok: false, error: "临时网络错误" } : { ok: true, status: "approved" }) as never;
      }
      return { ok: true } as never;
    });
    try {
      const { FinalizeButton } = await import("./FinalizeButton");
      await act(async () => root.render(createElement(FinalizeButton, {
        contentId: "c1", savedBody: "正文", refreshKey: "k", dirty: false, reload: async () => {},
        expectedProposalHash: "p1", applyMemoryIds: ["a", "b"],
      })));
      await tick();
      await act(async () => { button("定稿")!.click(); });
      await tick();
      expect(el.textContent).toContain("临时网络错误");

      // 取消高风险项 b：旧错误清掉，再点定稿应发最新 apply_memory_ids: ["a"]
      await act(async () => root.render(createElement(FinalizeButton, {
        contentId: "c1", savedBody: "正文", refreshKey: "k", dirty: false, reload: async () => {},
        expectedProposalHash: "p1", applyMemoryIds: ["a"],
      })));
      await tick();
      expect(el.textContent).not.toContain("临时网络错误");
      await act(async () => { button("定稿")!.click(); });
      await tick();
      const finCalls = calls.filter((c) => c.ch === "script:finalize");
      expect(finCalls).toHaveLength(2);
      expect(finCalls[0].payload.apply_memory_ids).toEqual(["a", "b"]);
      expect(finCalls[1].payload.apply_memory_ids).toEqual(["a"]);
    } finally {
      spy.mockRestore();
    }
  });
});
