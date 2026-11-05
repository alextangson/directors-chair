// @vitest-environment happy-dom
/** 数据页 v2 的页面状态（数据页规格 §M.76–77、§J.64）：载入中、加载失败 + 重试、刷新失败保留旧数据、平台空、回流停了一行 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DataPageData } from "./data-lib";
import { hang, jobs, meeting, million, pullRow, row, snap, work } from "./data-fixtures";

type R = { ok: true; data: DataPageData } | { ok: false; error: string };
let replies: Array<R | Promise<R>> = [];
const loadDataPage = vi.fn(async () => replies.shift() ?? { ok: false as const, error: "没有更多回复" });
let pull: unknown = { ok: true, data: { platforms: [] } };
vi.mock("./board-api", () => ({ loadDataPage: () => loadDataPage(), saveWorkManual: async () => ({ ok: true, data: null }), saveLeads: async () => ({ ok: true, data: {} }) }));
vi.mock("../transport", () => ({
  invoke: async (name: string) => {
    if (name === "flywheel:pull_status") return pull;
    if (name === "retro:list") return { ok: true, data: { retros: [] } };
    if (name === "flywheel:hypotheses_list") return { ok: true, data: { open: [], judged: [] } };
    return { ok: false, error: "测试里不读" };
  },
  subscribeEvents: () => () => {},
  authedFetch: async () => new Response("{}"),
  SESSION_EXPIRED: "x",
}));
vi.mock("../ui", () => ({ toast: () => {}, confirmDialog: async () => true }));
vi.mock("./EngineBanner", () => ({ useEngineHealth: () => ({ health: null }) }));

const page = (rows = [row("r1", hang.title, [hang]), row("r2", meeting.title, [meeting]), row("r3", jobs.title, [jobs]), row("r4", million.title, [million])]): DataPageData => ({
  columns: ["douyin", "wechat_video", "xiaohongshu", "bilibili"], rows, contents: [], asOf: "2026-11-02", sources: ["auto"], covers: {}, upcoming: null,
  manual: { works: {}, leads: {} },
});

let root: Root, el: HTMLDivElement;
beforeEach(() => {
  replies = []; loadDataPage.mockClear(); pull = { ok: true, data: { platforms: [] } };
  // Node 自带的 localStorage 没配文件时是空的：换成 happy-dom 的
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k), clear: () => store.clear() });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function mount() {
  const { ReportView } = await import("./Report");
  await act(async () => { root.render(createElement(ReportView, { openEditor: () => {}, openSettings: () => {} })); });
  await act(async () => { await Promise.resolve(); });
}
const click = async (text: string) => {
  const b = [...el.querySelectorAll("button")].find((x) => x.textContent?.includes(text));
  if (!b) throw new Error(`没有按钮：${text}`);
  await act(async () => { b.click(); });
  await act(async () => { await Promise.resolve(); });
};

describe("数据页状态", () => {
  it("首次载入中", async () => {
    replies = [new Promise<R>(() => {})];
    await mount();
    expect(el.textContent).toContain("载入中…");
  });

  it("加载失败：写原因 + 重试；重试成功后出页面", async () => {
    replies = [{ ok: false, error: "连不上导演椅服务" }, { ok: true, data: page() }];
    await mount();
    expect(el.textContent).toContain("数据页加载失败：连不上导演椅服务");
    await click("重试");
    expect(loadDataPage).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain("最近发的，哪几条起来了");
    expect(el.textContent).toContain("最近 4 条：1 条多轮放量");
  });

  it("已有数据时刷新失败：保留旧数据 + 一行刷新失败（存支柱后重读）", async () => {
    replies = [{ ok: true, data: page() }, { ok: false, error: "HTTP 500" }];
    await mount();
    await click("旧定位 ▾");
    await click("A 拆作业");
    expect(el.textContent).toContain("刷新失败：HTTP 500");
    expect(el.textContent).toContain("最近 4 条");
  });

  it("该平台一条数据都没有：写去设置打开自动回流", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    await click("小红书");
    expect(el.textContent).toContain("小红书还没有数据");
    expect(el.textContent).toContain("去设置打开自动回流 →");
    expect(localStorage.getItem("autocrew.data.platform")).toBe("xiaohongshu");
  });

  it("同一条视频切到别的平台：补后台数的预填跟着那个平台走，不沿用上一个平台的播放", async () => {
    const xhs = work("xhs@hang", "xiaohongshu", hang.publishedAt!, [snap("2026-10-25", 777)]);
    replies = [{ ok: true, data: page([row("r1", hang.title, [hang, xhs], ["douyin", "xiaohongshu"])]) }];
    await mount();
    const viewsInput = async () => {
      const b = [...[...el.querySelectorAll("tr")].find((r) => r.textContent?.includes(hang.title))!.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent === "补后台数")!;
      await act(async () => { b.click(); });
      return [...el.querySelectorAll<HTMLInputElement>("[role=dialog] input")][1].value;
    };
    expect(await viewsInput()).toBe(String(hang.snapshots.at(-1)!.metrics.views));
    await click("小红书");
    expect(await viewsInput()).toBe("777");
  });

  it("清除手填成功后框清空：再打开不显示已删的涨粉，改一项也不会把它存回去", async () => {
    const filled = { ...page([row("r1", hang.title, [hang])]), manual: { works: { [hang.key]: { follows: 149, views: 100000, age31: 62.4, at: "2026-11-06" } }, leads: {} } };
    replies = [{ ok: true, data: filled }, { ok: true, data: page([row("r1", hang.title, [hang])]) }];
    await mount();
    const openEditor = async () => {
      const b = [...[...el.querySelectorAll("tr")].find((r) => r.textContent?.includes(hang.title))!.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent === "补后台数")!;
      await act(async () => { b.click(); });
      return [...el.querySelectorAll<HTMLInputElement>("[role=dialog] input")];
    };
    const [follows] = await openEditor();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(follows, "200");
      follows.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(follows.value).toBe("200");
    await click("清除");
    await act(async () => { await Promise.resolve(); });
    expect(el.querySelector("[role=dialog]")).toBeNull();
    const [again] = await openEditor();
    expect(again.value).toBe("");
  });

  it("回流停了：顶部一行写停在哪天、几天没更新；表里写停在 D+N", async () => {
    pull = { ok: true, data: { platforms: [pullRow("douyin", "needs_login")] } };
    replies = [{ ok: true, data: page() }];
    await mount();
    await act(async () => { await Promise.resolve(); });
    expect(el.querySelector(".data-stale")?.textContent).toMatch(/抖音数据停在 11-02，已经 4 天没更新/);
    expect(el.textContent).toContain("停在 D+1");
    expect(el.textContent).not.toContain("NaN");
  });

  it("回流抓到的涨粉、31 岁+ 直接显示（最新快照不挂来源）；补后台数弹层说明手填只是兜底", async () => {
    const w = work("douyin@auto", "douyin", "2026-11-02T10:00:00.000Z", [snap("2026-11-03", 3000), snap("2026-11-06", 8347, { follows: 41, age31Plus: 59.39 })], "两个月100万播放");
    replies = [{ ok: true, data: page([row("ra", w.title, [w])]) }];
    await mount();
    const tr = [...el.querySelectorAll("tr")].find((r) => r.textContent?.includes("两个月100万播放"))!;
    expect(tr.textContent).toContain("49.1");
    expect(tr.textContent).toContain("59.4%");
    expect(tr.textContent).not.toMatch(/手填 |自动 /);
    const b = [...tr.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent === "补后台数")!;
    await act(async () => { b.click(); });
    expect(el.querySelector("[role=dialog]")?.textContent).toContain("这条回流已经抓到涨粉和 31 岁+，页面优先用回流的数");
  });

  it("数据停了的提示不盖住观众年龄缺口：两句都在那一行红字里", async () => {
    pull = { ok: true, data: { platforms: [{ ...pullRow("douyin", "ok"), lastAudienceError: "age_missing:2:8:tab_missing" }] } };
    replies = [{ ok: true, data: page() }];
    await mount();
    await act(async () => { await Promise.resolve(); });
    const line = el.querySelector(".data-stale")?.textContent ?? "";
    expect(line).toMatch(/抖音数据停在 11-02/);
    expect(line).toContain("抖音观众年龄 2/8 条没抓到（详情页找不到「观众分析」），这几条的 31 岁+ 可以手填。");
  });

  it("新定位四格没样本写原因，不显示 0", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    expect(el.textContent).toContain("还早：新定位下发了 0 条");
    expect(el.textContent).toContain("还没有标 A 拆作业的作品，0 条到 D+7");
    expect(el.textContent).toContain("本周还没记");
  });
});
