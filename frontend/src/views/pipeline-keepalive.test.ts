// @vitest-environment happy-dom
/** 内容管线藏起来常驻：状态留着、不轮询、露出时静默刷新一次不闪「读取中」、失败给「刷新失败」行 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const loadPipeline = vi.fn();
const inboxProps: Array<{ paused?: boolean }> = [];
vi.mock("../transport", () => ({ invoke: async () => ({ ok: true }), subscribeEvents: () => () => {}, authedFetch: async () => new Response("{}"), SESSION_EXPIRED: "x" }));
vi.mock("../ui", () => ({ toast: () => {}, confirmDialog: async () => true, openDialog: async () => null }));
vi.mock("./board-api", () => ({ loadPipeline: () => loadPipeline() }));
vi.mock("./hand-off", () => ({ useWriters: () => null }));
vi.mock("./review/ReviewInbox", () => ({ ReviewInbox: (p: { paused?: boolean }) => { inboxProps.push(p); return null; } }));

const data = () => ({ ok: true, data: { items: [], topics: [], wordsPerMinute: null, themes: [], planErrors: [] } });
let root: Root, host: HTMLElement;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

async function render(active: boolean) {
  const { Pipeline } = await import("./Pipeline");
  await act(async () => root.render(createElement(Pipeline, { active, openEditor: () => {}, openTopic: () => {} })));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  loadPipeline.mockReset().mockImplementation(async () => data());
  inboxProps.length = 0;
  host = document.createElement("main");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("内容管线常驻", () => {
  it("藏起来不轮询、筛选还在；露出时读一次且不闪「读取中」", async () => {
    await render(true);
    expect(loadPipeline).toHaveBeenCalledTimes(1);
    const mine = host.querySelector<HTMLButtonElement>("button[aria-pressed]")!;
    await act(async () => mine.click());
    expect(mine.getAttribute("aria-pressed")).toBe("true");

    await render(false);
    expect(inboxProps.at(-1)?.paused).toBe(true);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(loadPipeline).toHaveBeenCalledTimes(1);

    let resolve!: (v: unknown) => void;
    loadPipeline.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    await render(true);
    expect(loadPipeline).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("读取中");
    expect(host.querySelector("button[aria-pressed]")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { resolve(data()); });
    expect(inboxProps.at(-1)?.paused).toBe(false);
  });

  it("露出时刷新失败：旧数据留着，给「刷新失败…重试」", async () => {
    await render(true);
    await render(false);
    loadPipeline.mockImplementationOnce(async () => ({ ok: false, error: "断了" }));
    await render(true);
    expect(host.textContent).toContain("刷新失败：断了");
    expect(host.querySelector(".pl-board")).not.toBeNull();
  });

  it("露出时恢复滚动位置", async () => {
    await render(true);
    host.scrollTop = 420;
    await act(async () => { host.dispatchEvent(new Event("scroll")); });
    await render(false);
    host.scrollTop = 0;
    await render(true);
    expect(host.scrollTop).toBe(420);
  });
});
