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

const rowOf = (title: string) => [...el.querySelectorAll<HTMLTableRowElement>("tr.dv-row")].find((r) => r.textContent?.includes(title))!;
const dotsOf = (title: string) => rowOf(title).querySelector<HTMLButtonElement>("button.dv-dots")!;
async function menu(title: string, item: string) {
  await act(async () => { dotsOf(title).click(); });
  const b = [...el.querySelectorAll<HTMLButtonElement>("[role=menu] button")].find((x) => x.textContent?.includes(item));
  if (!b) throw new Error(`菜单里没有：${item}`);
  await act(async () => { b.click(); });
  await act(async () => { await Promise.resolve(); });
}
const tipOf = (node: Element) => document.getElementById(node.getAttribute("aria-describedby")!)!;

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
    expect(el.textContent).toContain("最近 4 条，起来了几条");
    expect([...el.querySelectorAll(".dv-chip")].map((c) => c.textContent)).toEqual(["放量 1", "卡池 1", "数据停了 2"]);
  });

  it("已有数据时刷新失败：保留旧数据 + 一行刷新失败（存支柱后重读）", async () => {
    replies = [{ ok: true, data: page() }, { ok: false, error: "HTTP 500" }];
    await mount();
    await menu(hang.title, "标支柱");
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
      await menu(hang.title, "补后台数");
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
      await menu(hang.title, "补后台数");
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

  it("回流停了：标题行一个小标签写停在哪天 + 动作，原因和几天没更新在悬停；表里写 ‖，悬停停在 D+N", async () => {
    pull = { ok: true, data: { platforms: [pullRow("douyin", "needs_login")] } };
    replies = [{ ok: true, data: page() }];
    await mount();
    await act(async () => { await Promise.resolve(); });
    const pill = el.querySelector(".data-bar .data-pill")!;
    expect(pill.querySelector(".data-pill-t")!.firstChild).toBeTruthy();
    expect(pill.textContent).toMatch(/^抖音停在 11-02/);
    expect(pill.querySelector("button")!.textContent).toBe("去登录 →");
    expect(tipOf(pill.querySelector(".data-pill-t")!).textContent).toMatch(/抖音数据停在 11-02，已经 4 天没更新/);
    expect(el.querySelector(".data-stale")).toBeNull();
    const bar = [...rowOf(jobs.title).querySelectorAll(".dtip")].find((t) => t.textContent?.startsWith("‖"))!;
    expect(tipOf(bar).textContent).toBe("停在 D+1");
    expect(el.textContent).not.toContain("NaN");
  });

  it("回流抓到的涨粉、31 岁+ 直接显示（最新快照不挂来源）；补后台数弹层说明手填只是兜底", async () => {
    const w = work("douyin@auto", "douyin", "2026-11-02T10:00:00.000Z", [snap("2026-11-03", 3000), snap("2026-11-06", 8347, { follows: 41, age31Plus: 59.39 })], "两个月100万播放");
    replies = [{ ok: true, data: page([row("ra", w.title, [w])]) }];
    await mount();
    const tr = rowOf("两个月100万播放");
    expect(tr.textContent).toContain("49.1");
    expect(tr.textContent).toContain("59.4%");
    expect(tr.querySelector(".dv-hand")).toBeNull();
    await menu("两个月100万播放", "补后台数");
    expect(el.querySelector("[role=dialog]")?.textContent).toContain("这条回流已经抓到涨粉和 31 岁+，页面优先用回流的数");
  });

  it("回流没有的用手填标「手」；较早一次回流的年龄标「旧」，悬停写日期", async () => {
    const old = work("douyin@old", "douyin", "2026-10-20T10:00:00.000Z", [snap("2026-10-30", 9000, { follows: 50, age31Plus: 61.2 }), snap("2026-11-06", 13437, { follows: 68 })], "旧年龄那条");
    const hand = work("douyin@hand", "douyin", "2026-11-02T10:00:00.000Z", [snap("2026-11-06", 8000)], "手填那条");
    const d = page([row("ro", old.title, [old]), row("rh", hand.title, [hand])]);
    d.manual = { works: { [hand.key]: { age31: 40, at: "2026-11-06" } }, leads: {} };
    replies = [{ ok: true, data: d }];
    await mount();
    const oldMark = rowOf("旧年龄那条").querySelector(".dv-hand")!;
    expect(oldMark.querySelector("sup")!.textContent).toBe("旧");
    expect(tipOf(oldMark).textContent).toContain("自动 10-30");
    const handMark = rowOf("手填那条").querySelector(".dv-hand")!;
    expect([handMark.querySelector("sup")!.textContent, tipOf(handMark).textContent]).toEqual(["手", "手填 11-06"]);
  });

  it("数据停了的提示不盖住观众年龄缺口：两句都在小标签的悬停里", async () => {
    pull = { ok: true, data: { platforms: [{ ...pullRow("douyin", "ok"), lastAudienceError: "age_missing:2:8:tab_missing" }] } };
    replies = [{ ok: true, data: page() }];
    await mount();
    await act(async () => { await Promise.resolve(); });
    const line = tipOf(el.querySelector(".data-pill .data-pill-t")!).textContent ?? "";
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

describe("数据页第四批：渐进式披露（§O.86–88、§N.82–83）", () => {
  const eight = () => Array.from({ length: 8 }, (_, i) => {
    const d = `2026-10-${String(20 + i).padStart(2, "0")}`;
    return row(`m${i}`, `第${i}条作品标题`, [work(`douyin@m${i}`, "douyin", `${d}T02:00:00Z`, [snap("2026-11-05", i < 3 ? 1000 : 5000)])]);
  });
  const shownTitles = () => [...el.querySelectorAll("tr.dv-row")].length;

  it("表格先 6 行，「还有 N 条 ▾」展开到全部，再点收起", async () => {
    replies = [{ ok: true, data: page(eight()) }];
    await mount();
    expect(shownTitles()).toBe(6);
    await click("还有 2 条 ▾");
    expect(shownTitles()).toBe(8);
    await click("收起 ▴");
    expect(shownTitles()).toBe(6);
  });

  it("档位小标签当过滤：点 = 只看这一档、标签上写着，再点 = 取消；刷新后这一档没了写「这一档没有作品」", async () => {
    replies = [{ ok: true, data: page() }, { ok: true, data: page([row("r1", hang.title, [hang])]) }];
    await mount();
    await click("卡池 1");
    expect(shownTitles()).toBe(1);
    expect(rowOf(meeting.title)).toBeTruthy();
    const chip = [...el.querySelectorAll<HTMLButtonElement>(".dv-chip")].find((c) => c.textContent?.includes("卡池"))!;
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(chip.textContent).toContain("只看这档");
    await click("卡池 1");
    expect(shownTitles()).toBe(4);
    await click("卡池 1");
    await menu(meeting.title, "标支柱");
    await click("A 拆作业");
    expect(el.textContent).toContain("这一档没有作品");
    await click("卡池 0");
    expect(shownTitles()).toBe(1);
  });

  it("「⋯」菜单：键盘可达、打开后焦点在第一项；Esc 关并回到按钮；点外面关；看各次快照展开行", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    const dots = dotsOf(hang.title);
    expect(dots.tagName).toBe("BUTTON");
    expect(dots.getAttribute("aria-haspopup")).toBe("menu");
    await act(async () => { dots.click(); });
    const first = el.querySelector<HTMLButtonElement>("[role=menu] button")!;
    expect(document.activeElement).toBe(first);
    expect([...el.querySelectorAll("[role=menu] [role=menuitem]")].map((b) => b.textContent)).toEqual(["补后台数（涨粉 / 31岁+）", "标支柱 ▸", "看各次快照"]);
    await act(async () => { first.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(el.querySelector("[role=menu]")).toBeNull();
    expect(document.activeElement).toBe(dots);
    await act(async () => { dots.click(); });
    await act(async () => { document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(el.querySelector("[role=menu]")).toBeNull();
    expect(el.querySelector("tr.dv-detail")).toBeNull();
    await menu(hang.title, "看各次快照");
    expect(el.querySelector("tr.dv-detail")).not.toBeNull();
  });

  it("标题下不再有「旧定位 ▾ / 补后台数」；11-05 后发布没标支柱的行有小点，悬停「还没标支柱」", async () => {
    const fresh = work("douyin@fresh", "douyin", "2026-11-05T02:00:00Z", [snap("2026-11-06", 800)]);
    replies = [{ ok: true, data: page([row("r1", hang.title, [hang]), row("r9", "新定位第一条", [fresh])]) }];
    await mount();
    expect([...el.querySelectorAll("button")].some((b) => b.textContent === "补后台数" || b.textContent?.includes("旧定位 ▾"))).toBe(false);
    const dot = rowOf("新定位第一条").querySelector(".dv-dot")!;
    expect(tipOf(dot).textContent).toBe("还没标支柱");
    expect(rowOf(hang.title).querySelector(".dv-dot")).toBeNull();
  });

  it("同龄播放 ≥1 万缩写、悬停看精确值；手填值标「手」，悬停看手填日期", async () => {
    const filled = { ...page([row("r1", hang.title, [hang])]), manual: { works: { [hang.key]: { follows: 149, views: 100000, age31: 62.4, at: "2026-11-06" } }, leads: {} } };
    replies = [{ ok: true, data: filled }];
    await mount();
    const curve = rowOf(hang.title).querySelector(".dv-curve")!;
    const nums = [...curve.querySelectorAll(".dv-num")];
    expect(nums.map((n) => n.firstChild!.textContent)).toEqual(["1.4万", "8.5万", "10.9万"]);
    expect(tipOf(nums[2]).textContent).toBe("108,535");
    const hands = [...rowOf(hang.title).querySelectorAll(".dv-hand")];
    expect(hands).toHaveLength(2);
    expect(hands[0].querySelector("sup")!.textContent).toBe("手");
    expect(tipOf(hands[0]).textContent).toBe("手填 11-06");
  });

  it("列头 = 图标 + 短名，算法在悬停层；键盘聚焦也显示，Esc 关", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    const head = [...el.querySelectorAll<HTMLElement>("th .dv-th")].find((h) => h.textContent?.startsWith("收藏‰"))!;
    expect(head.querySelector("svg")).not.toBeNull();
    expect(head.tabIndex).toBe(0);
    const tip = tipOf(head);
    expect(tip.hidden).toBe(true);
    expect(tip.textContent).toBe("收藏‰：D+3 收藏 ÷ 播放 × 1000");
    await act(async () => { head.focus(); });
    expect(tip.hidden).toBe(false);
    await act(async () => { head.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(tip.hidden).toBe(true);
  });

  it("差在哪：横条图每个信号一组、某档没作品少那根条；按钮问总编辑为什么 / 看复盘；新定位格带进度条", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    const rowsOfBars = [...el.querySelectorAll(".gb-row")];
    expect(rowsOfBars.map((r) => r.querySelector(".gb-n")!.textContent)).toEqual(["5秒完播", "2秒跳出", "收藏‰", "转发‰"]);
    expect(rowsOfBars[0].querySelectorAll(".gb-line")).toHaveLength(2); // 加推这档没有作品
    expect(el.textContent).toContain("问总编辑为什么");
    expect(el.textContent).toContain("看复盘");
    expect(el.querySelectorAll(".goal [role=progressbar]")).toHaveLength(4);
    expect(el.querySelector(".dp-card .tier")!.textContent).toBe("还早 · 发了 0 条");
    expect(el.querySelector(".dp-alert")!.textContent).toBe("线索还没开始记");
  });

  it("「⋯」菜单：焦点 Tab 出菜单就关；开另一行的菜单，上一行的先关", async () => {
    replies = [{ ok: true, data: page() }];
    await mount();
    await act(async () => { dotsOf(hang.title).click(); });
    const items = [...el.querySelectorAll<HTMLButtonElement>("[role=menu] button")];
    await act(async () => { items[1].focus(); }); // 菜单内移动不关
    expect(el.querySelector("[role=menu]")).not.toBeNull();
    const outside = dotsOf(meeting.title);
    await act(async () => { outside.focus(); });
    expect(el.querySelector("[role=menu]")).toBeNull();
    await act(async () => { dotsOf(hang.title).click(); });
    await act(async () => { dotsOf(meeting.title).click(); });
    expect(el.querySelectorAll("[role=menu]")).toHaveLength(1);
    expect(rowOf(meeting.title).querySelector("[role=menu]")).not.toBeNull();
  });

  it("下一条到点了还没确认公开：卡上露一行提醒；常规定时只在 ⓘ 里", async () => {
    const up = { contentId: "c1", title: "下一条稿子", time: "2026-11-06T02:00:00Z", platforms: ["douyin"] };
    replies = [{ ok: true, data: { ...page(), upcoming: { ...up, state: "overdue" } } }];
    await mount();
    expect(el.querySelector(".dv-card .dp-alert")!.textContent).toBe("《下一条稿子》到点了还没确认公开");
    act(() => root.unmount());
    root = createRoot(el);
    replies = [{ ok: true, data: { ...page(), upcoming: { ...up, state: "scheduled" } } }];
    await mount();
    expect(el.querySelector(".dv-card .dp-alert")).toBeNull();
    expect(tipOf(el.querySelector(".dv-card .dinfo")!).textContent).toContain("下一条：下一条稿子");
  });
});
