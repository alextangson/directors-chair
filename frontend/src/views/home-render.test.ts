// @vitest-environment happy-dom
/** 首页「今天」：叠着刷新时慢回来的旧结果不覆盖新状态；回流读不了的提醒不被吞掉（Codex 审 P2×2） */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

type Pending = { channel: string; resolve: (v: unknown) => void };
let pending: Pending[] = [];
let platforms: string[] = [];
let pullReply: unknown = { ok: true, data: { platforms: [] } };
let pipelineReplies: unknown[] = [];
let calls: string[] = [];
vi.mock("../transport", () => ({
  invoke: (channel: string) => {
    calls.push(channel);
    if (channel === "onboarding:status") return new Promise((resolve) => pending.push({ channel, resolve }));
    if (channel === "flywheel:pull_status") return Promise.resolve(pullReply);
    return Promise.resolve({ ok: true, data: { configured: true } });
  },
  subscribeEvents: () => () => {}, authedFetch: async () => new Response("{}"), SESSION_EXPIRED: "x",
}));
vi.mock("./board-api", () => ({
  loadDataPage: async () => ({ ok: true, data: { columns: [], rows: [], contents: [], asOf: null, sources: [], covers: {}, upcoming: null } }),
  loadPipeline: async () => pipelineReplies.shift() ?? { ok: true, data: { items: [], topics: [], themes: [], planErrors: [], wordsPerMinute: null, pullLogin: [] } },
  askAI: async () => ({ ok: false, error: "x" }),
}));
vi.mock("./hand-off", () => ({ useWriters: () => ({ writers: ["claude"], defaultHost: "claude", chief: false }), CHIEF_PREFILL_EVENT: "x", SETTINGS_HREF: "#/settings" }));
vi.mock("./review/ReviewInbox", () => ({ ReviewInbox: () => null }));
vi.mock("./update/UpdateBanner", () => ({ UpdateBanner: () => null }));
vi.mock("./PersonaReminder", () => ({ PersonaReminder: () => null }));
vi.mock("./LegacyTwitterReminder", () => ({ LegacyTwitterReminder: () => null }));
vi.mock("./OntologyBanner", () => ({ OntologyBanner: () => null }));

let el: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  pending = []; calls = []; platforms = []; pullReply = { ok: true, data: { platforms: [] } }; pipelineReplies = [];
  el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el);
});
afterEach(async () => { await act(async () => { root.unmount(); }); el.remove(); });
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
const answer = async (i: number, p: string[]) => { await act(async () => { pending[i].resolve({ ok: true, platforms: p }); }); await tick(); };

async function mount() {
  const { Home } = await import("./Home");
  await act(async () => { root.render(createElement(Home, { openPipeline: () => {}, openEditor: () => {}, openData: () => {} })); });
  await tick();
}

describe("首页刷新与回流提醒", () => {
  it("叠着刷新：新的先回、旧的后回，旧结果不覆盖", async () => {
    await mount();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await tick();
    expect(pending).toHaveLength(2);
    await answer(1, ["douyin"]);           // 新的先回
    expect(el.querySelectorAll(".acct > div")).toHaveLength(1);
    await answer(0, []);                   // 旧的后回：丢掉
    expect(el.querySelectorAll(".acct > div")).toHaveLength(1);
    expect(el.textContent).not.toContain("还没勾运营平台");
  });

  it("pullLogin 为 null：照样出「回流状态读不了」，不被可选链吞成没事", async () => {
    pipelineReplies = [{ ok: true, data: { items: [], topics: [], themes: [], planErrors: [], wordsPerMinute: null, pullLogin: null } }];
    await mount();
    await answer(0, ["douyin"]);
    expect(el.textContent).toContain("数据回流状态读不了");
  });

  it("一个平台都没勾、回流读失败：仍单独写出回流错误", async () => {
    pullReply = { ok: false, error: "metrics-pull.json 坏了" };
    await mount();
    await answer(0, platforms);
    expect(el.textContent).toContain("还没勾运营平台");
    expect(el.textContent).toContain("数据回流状态读不出来：metrics-pull.json 坏了");
  });

  it("掉线的平台：灰数字 + 要重新登录；点去登录后按钮变「登好了，重抓」，再点走重抓（§P.92）", async () => {
    const account = { health: null, latest: { metricDate: "2026-11-01", followers: 16293, newFollowers: null, views: null, viewsKind: "plays", complete: true }, followersDelta: null, compare: "no_prev", series: [] };
    pullReply = { ok: true, data: { platforms: [{ platform: "douyin", label: "抖音", consoleUrl: "", inFlight: false, enabled: true, lastSuccessAt: "2026-11-03T01:06:00.000Z", lastAttemptAt: null, nextEligibleAt: null, failureCount: 1, lastStatus: "needs_login", account }] } };
    await mount();
    await answer(0, ["douyin"]);
    const cell = el.querySelector(".login-cell")!;
    expect(cell.querySelector(".big.ph")?.textContent).toContain("1.6万");
    expect(cell.textContent).toContain("要重新登录");
    expect(cell.textContent).not.toContain("上次成功");
    expect(cell.querySelector(".hm-tip")?.getAttribute("data-tip")).toContain("上次成功");
    expect(cell.querySelector(".hm-tip")?.getAttribute("tabindex")).toBe("0");
    const btn = () => cell.querySelector("button.go") as HTMLButtonElement;
    expect(btn().textContent).toBe("去登录");
    await act(async () => { btn().click(); });
    await tick();
    expect(calls).toContain("ego:open_console");
    expect(btn().textContent).toBe("登好了，重抓");
    await act(async () => { btn().click(); });
    await tick();
    expect(calls).toContain("flywheel:pull_now");
  });

  it("掉线且没有上次的粉丝数：写「—」，不编", async () => {
    pullReply = { ok: true, data: { platforms: [{ platform: "douyin", label: "抖音", consoleUrl: "", inFlight: false, enabled: true, lastSuccessAt: null, lastAttemptAt: null, nextEligibleAt: null, failureCount: 1, lastStatus: "needs_login" }] } };
    await mount();
    await answer(0, ["douyin"]);
    expect(el.querySelector(".login-cell .big")?.textContent).toBe("—粉丝");
  });

  it("作品回流正常、账号数据没抓成：昨天的数照给，外面露一句没抓成，原因在悬停、不露错误码（§N.80）", async () => {
    const yest = new Date(Date.now() + 8 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
    const account = { health: { lastStatus: "error", lastSuccessAt: null, lastErrorCode: "same_as_work_pull" }, latest: { metricDate: yest, followers: 1721, newFollowers: null, views: 10, viewsKind: "plays", complete: true }, followersDelta: 0, compare: "ok", series: [] };
    pullReply = { ok: true, data: { platforms: [{ platform: "douyin", label: "抖音", consoleUrl: "", inFlight: false, enabled: true, lastSuccessAt: "2026-11-05T01:00:00.000Z", lastAttemptAt: null, nextEligibleAt: null, failureCount: 0, lastStatus: "ok", account }] } };
    await mount();
    await answer(0, ["douyin"]);
    const fail = el.querySelector(".acct-fail")!;
    expect(fail.textContent).toBe("账号数据没抓成");
    expect(fail.querySelector(".hm-tip")?.getAttribute("data-tip")).toBe("作品数据也没抓成，账号数跟着停了");
    expect(el.textContent).not.toContain("same_as_work_pull");
    expect(el.querySelector(".acct .big")?.textContent).toContain("1,721");
  });
});
