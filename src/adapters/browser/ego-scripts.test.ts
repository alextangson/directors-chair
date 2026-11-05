/**
 * ego-scripts.test.ts — 生成的旁听脚本真跑一遍（假 taskSpace / 假页面，不碰 ego lite）。
 * 锁：每页一行、碰登录/风控页立刻收手、翻页控件缺失/禁用、30 天截止、3 页上限、任何路径都 finish({ keep: [] })。
 */
import { describe, it, expect } from "vitest";
import { EGO_PAGE_MARKER, EGO_RESULT_MARKER, EGO_VISIT_MARKER, browseScript, finishScript, visitScript, type BrowseParams, type VisitParams } from "./ego-scripts.js";
import { WECHAT_VIDEO_PLATFORM as WV } from "./wechat-video-stats.js";
import { DOUYIN_PORTRAIT_TERMINAL_SRC } from "./douyin-audience.js";

type Fn = (...args: unknown[]) => unknown;

/** 在假 ego 运行时里执行脚本，收集结果行、页行与 finish 调用 */
async function execScript(script: string, page: Record<string, unknown>, opts: { connectThrows?: boolean } = {}) {
  const lines: string[] = [];
  const finishes: unknown[] = [];
  const task = { spaceId: 42, page: () => page, finish: async (arg: unknown) => (finishes.push(arg), {}) };
  const taskSpace = async () => {
    if (opts.connectThrows) throw new Error("connect ECONNREFUSED");
    return task;
  };
  const fakeConsole = { log: (s: string) => lines.push(String(s)) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...args: string[]) => Fn;
  await new AsyncFunction("taskSpace", "console", "Buffer", script)(taskSpace, fakeConsole, Buffer);
  const pick = (m: string) => lines.filter((l) => l.startsWith(m)).map((l) => JSON.parse(l.slice(m.length)));
  return { results: pick(EGO_RESULT_MARKER), pages: pick(EGO_PAGE_MARKER), visits: pick(EGO_VISIT_MARKER), finishes };
}

const DAY = 86_400_000;
const NOW = Date.now();
const LIST_URL = "https://channels.weixin.qq.com/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list?x=1";
const body = (daysAgo: number, more = true) =>
  JSON.stringify({ errCode: 0, data: { list: [{ createTime: Math.floor((NOW - daysAgo * DAY) / 1000) }], continueFlag: more } });

interface Sim {
  /** 每次「翻页动作」后页面会收到的响应（第 0 项是打开页面时） */
  bodies: Array<{ body: string; status?: number }>;
  href?: string;
  /** 整页可见文字（含作品标题） */
  text?: string;
  /** 真正的验证/登录界面（弹层、验证码容器、登录表单）里的文字 */
  challenge?: { kind: "risk" | "login"; text: string };
  /** 翻页控件：undefined = 找得到且可点 */
  next?: { found: boolean; disabled?: boolean };
  /** 页面菜单上看得见的文字（入口点击用） */
  menu?: string[];
  /** 什么动作会让页面收到下一条响应（默认点击） */
  serveOn?: "click" | "wheel";
}

function fakePage(sim: Sim) {
  let queue: unknown[] = [];
  let served = 0;
  const actions: string[] = [];
  const clicked: string[] = [];
  const serve = () => {
    const b = sim.bodies[served];
    if (!b) return;
    const id = `r${served}`;
    served += 1;
    queue.push({ method: "Network.responseReceived", params: { requestId: id, response: { url: LIST_URL, status: b.status ?? 201 } } });
    queue.push({ method: "Network.responseReceived", params: { requestId: `x${served}`, response: { url: "https://channels.weixin.qq.com/other", status: 200 } } });
  };
  const page = {
    cdp: async (method: string, params: { requestId?: string }) =>
      method === "Network.getResponseBody" ? { body: sim.bodies[Number(params.requestId!.slice(1))].body, base64Encoded: false } : {},
    events: async () => [queue, (queue = [])][0],
    goto: async () => (actions.push("goto"), serve(), {}),
    info: async () => ({ w: 1000, h: 800 }),
    evaluate: async (expr: string) => {
      if (expr === "location.href") return sim.href ?? WV.url;
      if (expr.startsWith("((cfg) =>")) {
        const cfg = JSON.parse(expr.slice(expr.lastIndexOf(")(") + 2, -1)) as { texts: string[] };
        if (cfg.texts.includes("下一页")) return sim.next ?? { found: true, disabled: false, x: 10, y: 20 };
        const t = cfg.texts.find((x) => (sim.menu ?? []).includes(x));
        if (t) clicked.push(t);
        return t ? { found: true, disabled: false, x: 5, y: 5 } : { found: false };
      }
      if (expr.includes("__GATE_SCOPE__")) {
        const c = sim.challenge;
        return { challenge: c?.kind === "risk" ? c.text : "", login: c?.kind === "login" ? c.text : "" };
      }
      return sim.text ?? "";
    },
    mouse: {
      move: async () => void actions.push("move"),
      wheel: async () => (actions.push("wheel"), sim.serveOn === "wheel" ? serve() : undefined),
      click: async () => (actions.push("click"), sim.serveOn === "wheel" ? undefined : serve()),
    },
  };
  return { page, actions, clicked };
}

const params = (over: Partial<BrowseParams> = {}): BrowseParams => ({
  space: "n", url: WV.url, patterns: WV.patterns, gates: WV.gates, next: WV.next, inspectSrc: WV.inspectSrc,
  cutoffMs: NOW - 30 * DAY, maxPages: 3, waitMs: 400, nextWaitMs: 400, settleMs: 0, navTimeoutMs: 100, pauseMinMs: 0, pauseMaxMs: 0,
  ...over,
});

const run = async (sim: Sim, over: Partial<BrowseParams> = {}) => {
  const { page, actions, clicked } = fakePage(sim);
  return { ...(await execScript(browseScript(params(over)), page)), actions, clicked };
};

describe("browseScript — 只旁听页面自己的响应", () => {
  it("一页数据、平台说没有下一页 → 一行页数据（只含匹配的响应），end no_more，不翻页，finish 一次", async () => {
    const r = await run({ bodies: [{ body: body(1, false) }] });
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0].responses).toEqual([{ url: LIST_URL, status: 201, body: body(1, false) }]);
    expect(r.results).toEqual([{ ok: true, spaceId: 42, pages: 1, end: "no_more", gate: null }]);
    expect(r.actions).not.toContain("click");
    expect(r.finishes).toEqual([{ keep: [] }]);
  });

  it("翻满 3 页就停（点了 2 次「下一页」），每次点击前鼠标先移过去", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2) }, { body: body(3) }, { body: body(4) }] });
    expect(r.pages.map((p) => p.index)).toEqual([0, 1, 2]);
    expect(r.results[0]).toMatchObject({ end: "max_pages", pages: 3 });
    expect(r.actions.filter((a) => a === "click")).toHaveLength(2);
    expect(r.actions.indexOf("move")).toBeLessThan(r.actions.indexOf("click"));
  });

  it("本页已出现 30 天前的作品 → 不再翻", async () => {
    const r = await run({ bodies: [{ body: body(45) }, { body: body(50) }] });
    expect(r.results[0]).toMatchObject({ end: "cutoff", pages: 1 });
    expect(r.actions).not.toContain("click");
  });

  it("翻页控件找不到 → 保留第 1 页，end pagination_missing；控件禁用 → no_more", async () => {
    expect((await run({ bodies: [{ body: body(1) }], next: { found: false } })).results[0]).toMatchObject({ end: "pagination_missing", pages: 1 });
    expect((await run({ bodies: [{ body: body(1) }], next: { found: true, disabled: true } })).results[0]).toMatchObject({ end: "no_more" });
  });

  it("点了下一页却没新响应 → end no_new_response（不算失败）", async () => {
    const r = await run({ bodies: [{ body: body(1) }] });
    expect(r.results[0]).toMatchObject({ end: "no_new_response", pages: 1 });
  });

  it("滚动翻页：鼠标移到列表上再滚轮", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2, false) }] }, { next: { kind: "scroll" } });
    expect(r.actions).toContain("wheel");
    expect(r.results[0]).toMatchObject({ pages: 1 });
  });

  it("P2-2 滚动中新的一页一到就停手：一串滚轮不会吞下好几页，每页都单独过截止与停顿", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2) }, { body: body(3, false) }], serveOn: "wheel" }, { next: { kind: "scroll" } });
    expect(r.pages.map((p) => p.index)).toEqual([0, 1, 2]);
    expect(r.actions.filter((a) => a === "wheel")).toHaveLength(2);
    expect(r.results[0]).toMatchObject({ end: "no_more", pages: 3 });
  });

  it("P1-2 拿到数据响应时页面已在验证页 → 立刻收手，不再点翻页", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2) }], href: "https://channels.weixin.qq.com/verifycenter?captcha=1" });
    expect(r.pages).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "risk", pages: 1 });
    expect(r.actions).not.toContain("click");
  });

  it("P1-2 有数据但页面文字是滑块验证 → 同样收手", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2) }], text: "请拖动滑块完成验证", challenge: { kind: "risk", text: "请拖动滑块完成验证" } });
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "risk" });
    expect(r.actions).not.toContain("click");
  });

  it("P2-1 响应里是终止态信封（inspect 给 terminal）→ 浏览循环里当场停，不再翻", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2) }] }, { inspectSrc: "() => ({ oldestMs: null, hasMore: true, terminal: 'login' })" });
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "login", pages: 1 });
    expect(r.actions).not.toContain("click");
  });

  it("页面跳到登录页（URL 特征）→ gate login，零页，不做任何翻页动作，照样 finish", async () => {
    const r = await run({ bodies: [], href: "https://channels.weixin.qq.com/login.html" }, { waitMs: 1_500 });
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "login", pages: 0 });
    expect(r.pages).toHaveLength(0);
    expect(r.actions).toEqual(["goto"]);
    expect(r.finishes).toEqual([{ keep: [] }]);
  });

  it("等不到数据、页面是滑块验证 → gate risk，立刻收手", async () => {
    const r = await run({ bodies: [], text: "请拖动下方滑块完成拼图", challenge: { kind: "risk", text: "请拖动下方滑块完成拼图" } });
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "risk" });
    expect(r.actions).toEqual(["goto"]);
  });

  it("等不到数据、也不是登录/风控页 → no_response", async () => {
    expect((await run({ bodies: [], text: "视频号助手 内容管理" })).results[0]).toMatchObject({ end: "no_response", gate: null, pages: 0 });
  });

  it("数据响应 HTTP 非 2xx（如 461）→ 这页照样交回给解析器判定，不再翻", async () => {
    const r = await run({ bodies: [{ body: "{}", status: 461 }] });
    expect(r.pages).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ end: "http_status" });
  });

  it("P1-1 入口：「发表记录」直接可见就点它进数据页，只 goto 过入口页一次", async () => {
    const entry = { css: "a,span", target: ["发表记录"], openers: ["内容管理"] };
    const r = await run({ bodies: [{ body: body(1, false) }], menu: ["发表记录"] }, { entry });
    expect(r.clicked).toEqual(["发表记录"]);
    expect(r.actions.filter((a) => a === "goto")).toHaveLength(1);
  });

  it("P1-1 入口：先点「内容管理」展开菜单再点「发表记录」", async () => {
    const entry = { css: "a,span", target: ["发表记录"], openers: ["内容管理"] };
    const { page, clicked } = fakePage({ bodies: [{ body: body(1, false) }], menu: ["内容管理"] });
    const ev = page.evaluate;
    page.evaluate = async (expr: string) => {
      if (clicked.includes("内容管理") && expr.includes("发表记录")) clicked.push("发表记录");
      if (clicked.includes("内容管理") && expr.includes("发表记录")) return { found: true, disabled: false, x: 1, y: 1 };
      return ev(expr);
    };
    const r = await execScript(browseScript(params({ entry })), page);
    expect(clicked).toEqual(["内容管理", "发表记录"]);
    expect(r.results[0]).toMatchObject({ end: "no_more", pages: 1 });
  });

  it("P1-1 入口：公众号没登录（菜单不出来、页面是登录页）→ gate login；菜单一直找不到 → entry_missing", async () => {
    const entry = { css: "a,span", target: ["发表记录"], openers: [] };
    const login = await run({ bodies: [], href: "https://mp.weixin.qq.com/", text: "使用账号登录 扫码登录", challenge: { kind: "login", text: "使用账号登录 扫码登录" } }, { entry, gates: { loginText: "扫码登录" } });
    expect(login.results[0]).toMatchObject({ end: "gate", gate: "login", pages: 0 });
    const missing = await run({ bodies: [] }, { entry });
    expect(missing.results[0]).toMatchObject({ end: "entry_missing", pages: 0 });
  });

  it("中途抛错 → 报错且只 finish 一次；连不上 → stage connect", async () => {
    const { page } = fakePage({ bodies: [] });
    const broken = { ...page, cdp: async () => Promise.reject(new Error("Network.enable failed")) };
    const r = await execScript(browseScript(params()), broken);
    expect(r.results).toMatchObject([{ ok: false, stage: "op" }]);
    expect(r.finishes).toEqual([{ keep: [] }]);
    const c = await execScript(browseScript(params()), {}, { connectThrows: true });
    expect(c.results).toMatchObject([{ ok: false, stage: "connect" }]);
  });
});

describe("Codex 第 2 轮", () => {
  const entry = { css: "a,span", target: ["发表记录"], openers: ["内容管理"] };
  const overlay = { kind: "risk" as const, text: "请完成安全验证" };

  it("R2-P1 入口：URL 没变的验证弹层盖着 → 不点菜单，gate risk", async () => {
    const r = await run({ bodies: [{ body: body(1, false) }], menu: ["发表记录"], text: overlay.text, challenge: overlay }, { entry });
    expect(r.clicked).toEqual([]);
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "risk", pages: 0 });
  });

  it("R2-P1 入口：点开「内容管理」后停顿期间弹出验证 → 不再点「发表记录」", async () => {
    const sim: Sim = { bodies: [{ body: body(1, false) }], menu: ["内容管理"] };
    const { page, clicked } = fakePage(sim);
    const ev = page.evaluate;
    page.evaluate = async (expr: string) => {
      if (clicked.includes("内容管理") && !sim.challenge) {
        sim.challenge = overlay;
        sim.text = overlay.text;
        sim.menu = ["内容管理", "发表记录"];
      }
      return ev(expr);
    };
    const r = await execScript(browseScript(params({ entry })), page);
    expect(clicked).toEqual(["内容管理"]);
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "risk" });
  });

  it("R2-P2 作品标题里有「安全验证」「扫码登录」不算风控/登录（只认真正的验证/登录界面）", async () => {
    const r = await run({ bodies: [{ body: body(1) }, { body: body(2, false) }], text: "如何用AI实现安全验证 扫码登录到底安不安全 请拖动滑块完成拼图教程" });
    expect(r.results[0]).toMatchObject({ end: "no_more", pages: 2, gate: null });
    expect(r.actions).toContain("click");
  });

  it("R2-P2 标题无关：真正的登录表单出现才判 login", async () => {
    const r = await run({ bodies: [], text: "教你扫码登录", challenge: { kind: "login", text: "扫码登录" } });
    expect(r.results[0]).toMatchObject({ end: "gate", gate: "login" });
    const none = await run({ bodies: [], text: "教你扫码登录" });
    expect(none.results[0]).toMatchObject({ end: "no_response", gate: null });
  });
});

describe("finishScript", () => {
  it("关掉 TaskSpace 且不保留任何 Agent 页", async () => {
    const r = await execScript(finishScript({ space: 9 }), {});
    expect(r.finishes).toEqual([{ keep: [] }]);
  });
});

describe("visitScript — 逐条进详情页点「观众分析」，只认属于这一条的响应", () => {
  const PORTRAIT = "https://creator.douyin.com/janus/douyin/creator/data/fans/item/portrait";
  const detail = (id: string) => `https://creator.douyin.com/creator-micro/work-management/work-detail/${id}?enter_from=content`;
  interface VSim {
    /** 这些作品的详情页找不到「观众分析」标签 */
    noTab?: string[];
    /** 这些作品点了标签页面也不发画像请求 */
    silent?: string[];
    /** 点完第 n 次标签后弹出验证 */
    riskAfterClicks?: number;
    /** 第一次点击被页面重渲染吞掉（标签没切过去、也不发请求）——2026-11-06 真机现象 */
    swallowFirstClick?: boolean;
    /** 一进页就有验证弹层盖着（URL 没变，标签在弹层下面仍「可见」） */
    overlayFromStart?: boolean;
    /** 画像响应本身说没登录（信封 status_code 8），页面上没有弹层 */
    expired?: boolean;
  }
  function visitPage(sim: VSim) {
    let queue: unknown[] = [];
    let current = "";
    let clicks = 0;
    let challenge = sim.overlayFromStart ? "请完成安全验证" : "";
    let active = false;
    const bodies = new Map<string, string>();
    const actions: string[] = [];
    const page = {
      cdp: async (method: string, params: { requestId?: string }) => (method === "Network.getResponseBody" ? { body: bodies.get(params.requestId!), base64Encoded: false } : {}),
      events: async () => [queue, (queue = [])][0],
      goto: async (url: string) => {
        actions.push(`goto:${url}`);
        current = url.split("/work-detail/")[1]?.split("?")[0] ?? "";
        active = false;
        return {};
      },
      info: async () => ({ w: 1000, h: 800 }),
      evaluate: async (expr: string) => {
        if (expr === "location.href") return detail(current);
        if (expr.startsWith("((cfg) =>")) return (sim.noTab ?? []).includes(current) ? { found: false } : { found: true, disabled: false, active, x: 3, y: 4 };
        if (expr.includes("__GATE_SCOPE__")) return { challenge, login: "" };
        return "";
      },
      mouse: {
        move: async () => void actions.push("move"),
        wheel: async () => void actions.push("wheel"),
        click: async () => {
          actions.push(`click:${current}`);
          clicks += 1;
          if (sim.swallowFirstClick && clicks === 1) return;
          active = true;
          if (sim.riskAfterClicks !== undefined && clicks >= sim.riskAfterClicks) challenge = "请完成安全验证";
          // 上一页迟到的别的作品的画像：不能被安到这一条上
          bodies.set(`stale${clicks}`, "{\"stale\":true}");
          queue.push({ method: "Network.responseReceived", params: { requestId: `stale${clicks}`, response: { url: `${PORTRAIT}?item_id=9999999999999999999`, status: 200 } } });
          if ((sim.silent ?? []).includes(current)) return;
          bodies.set(`p:${current}`, sim.expired ? `{"status_code":8}` : `{"status_code":0,"for":"${current}"}`);
          queue.push({ method: "Network.responseReceived", params: { requestId: `p:${current}`, response: { url: `${PORTRAIT}?aid=2906&item_id=${current}`, status: 200 } } });
        },
      },
    };
    return { page, actions };
  }
  const vparams = (ids: string[], over: Partial<VisitParams> = {}): VisitParams => ({
    space: "v",
    visits: ids.map((id) => ({ key: id, url: detail(id), match: `item_id=${id}` })),
    tab: { css: "[role=tab]", texts: ["观众分析"] },
    patterns: ["/janus/douyin/creator/data/fans/item/portrait"],
    gates: { riskText: "安全验证|滑块" },
    terminalSrc: DOUYIN_PORTRAIT_TERMINAL_SRC,
    waitMs: 300, settleMs: 0, navTimeoutMs: 100, pauseMinMs: 0, pauseMaxMs: 0,
    ...over,
  });
  const runVisit = async (ids: string[], sim: VSim = {}, over: Partial<VisitParams> = {}) => {
    const { page, actions } = visitPage(sim);
    return { ...(await execScript(visitScript(vparams(ids, over)), page)), actions };
  };

  it("两条都拿到：每条一行（只含这一条的画像），先 goto 再走鼠标点标签，end done，finish 一次", async () => {
    const r = await runVisit(["111", "222"]);
    expect(r.visits).toEqual([
      { key: "111", miss: null, responses: [{ url: `${PORTRAIT}?aid=2906&item_id=111`, status: 200, body: '{"status_code":0,"for":"111"}' }] },
      { key: "222", miss: null, responses: [{ url: `${PORTRAIT}?aid=2906&item_id=222`, status: 200, body: '{"status_code":0,"for":"222"}' }] },
    ]);
    expect(r.actions.filter((a) => a.startsWith("goto") || a.startsWith("click"))).toEqual([`goto:${detail("111")}`, "click:111", `goto:${detail("222")}`, "click:222"]);
    expect(r.actions.indexOf("move")).toBeLessThan(r.actions.indexOf("click:111"));
    expect(r.results).toEqual([{ ok: true, spaceId: 42, end: "done", gate: null }]);
    expect(r.finishes).toEqual([{ keep: [] }]);
  });

  it("第一次点击被页面重渲染吞掉（标签没切过去）→ 3 秒后再点一次，拿到画像", async () => {
    const r = await runVisit(["111"], { swallowFirstClick: true }, { waitMs: 4_500 });
    expect(r.actions.filter((a) => a === "click:111")).toHaveLength(2);
    expect(r.visits).toMatchObject([{ key: "111", miss: null, responses: [{ body: '{"status_code":0,"for":"111"}' }] }]);
  });

  it("标签已经切过去、只是页面还没回数据 → 不重复点", async () => {
    const r = await runVisit(["111"], { silent: ["111"] }, { waitMs: 3_600 });
    expect(r.actions.filter((a) => a === "click:111")).toHaveLength(1);
    expect(r.visits).toEqual([{ key: "111", miss: "no_response", responses: [] }]);
  });

  it("验证弹层盖着（URL 没变、标签仍可见）→ 不隔着弹层点，gate risk", async () => {
    const r = await runVisit(["111", "222"], { overlayFromStart: true });
    expect(r.actions.filter((a) => a.startsWith("click"))).toEqual([]);
    expect(r.visits).toEqual([]);
    expect(r.results[0]).toMatchObject({ ok: true, end: "gate", gate: "risk" });
  });

  it("画像响应本身说没登录（无弹层）→ 这一条交回，后面的不再开，gate login", async () => {
    const r = await runVisit(["111", "222"], { expired: true });
    expect(r.visits).toEqual([{ key: "111", miss: null, responses: [{ url: `${PORTRAIT}?aid=2906&item_id=111`, status: 200, body: '{"status_code":8}' }] }]);
    expect(r.actions).not.toContain(`goto:${detail("222")}`);
    expect(r.results[0]).toMatchObject({ ok: true, end: "gate", gate: "login" });
  });

  it("标签找不到 → 这条记 tab_missing，接着访问下一条；不点任何东西", async () => {
    const r = await runVisit(["111", "222"], { noTab: ["111"] });
    expect(r.visits.map((v) => [v.key, v.miss])).toEqual([["111", "tab_missing"], ["222", null]]);
    expect(r.actions).not.toContain("click:111");
  });

  it("点了标签页面没发这一条的画像（只有别的作品迟到的）→ no_response，不拿别人的数据充数", async () => {
    const r = await runVisit(["111"], { silent: ["111"] });
    expect(r.visits).toEqual([{ key: "111", miss: "no_response", responses: [] }]);
  });

  it("访问完第 1 条后弹出验证 → 停手 gate risk，不再打开第 2 条", async () => {
    const r = await runVisit(["111", "222"], { riskAfterClicks: 1 });
    expect(r.visits.map((v) => v.key)).toEqual(["111"]);
    expect(r.results[0]).toMatchObject({ ok: true, end: "gate", gate: "risk" });
    expect(r.actions).not.toContain(`goto:${detail("222")}`);
    expect(r.finishes).toEqual([{ keep: [] }]);
  });

  it("中途抛错 → 报错且只 finish 一次", async () => {
    const { page } = visitPage({});
    const broken = { ...page, cdp: async () => Promise.reject(new Error("Network.enable failed")) };
    const r = await execScript(visitScript(vparams(["111"])), broken);
    expect(r.results).toMatchObject([{ ok: false, stage: "op" }]);
    expect(r.finishes).toEqual([{ keep: [] }]);
  });
});
