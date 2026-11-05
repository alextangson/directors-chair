/**
 * douyin-audience.test.ts — 抖音观众年龄:画像解析吃 2026-11-06 真实抓包 fixture;挑哪些作品进详情页;
 * 访问结果 → 行与状态(没抓到要看得见,登录/风控要停手)。访问脚本本身在 ego-scripts.test.ts 里锁。
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  AUDIENCE_MAX_WORKS,
  DOUYIN_PORTRAIT_TERMINAL_SRC,
  attachDouyinAudience,
  audienceTargets,
  douyinDetailUrl,
  judgeAudience,
  parseDouyinPortrait,
} from "./douyin-audience.js";
import type { CapturedVisit, VisitOutcome } from "./ego-session.js";
import { EgoChannelError } from "./ego-session.js";
import type { PullResult, TypedRow } from "./pull-types.js";

const PORTRAIT = readFileSync(new URL("./__fixtures__/douyin/fans-item-portrait.json", import.meta.url), "utf8");
const ID = "7702708574295739657";
const portraitUrl = (id = ID) => `https://creator.douyin.com/janus/douyin/creator/data/fans/item/portrait?aid=2906&device_platform=web&item_id=${id}`;
const resp = (body: string, id = ID, status = 200) => ({ url: portraitUrl(id), status, body });
const withAge = (ratio_list: unknown) => JSON.stringify({ status_code: 0, status_msg: "", age: { ratio_list } });

describe("parseDouyinPortrait(2026-11-06 真实画像响应)", () => {
  it("31 岁+ = 31-40 + 41-50 + 50- 三档之和 ×100,与页面柱状图一致(31-40 约 45%)", () => {
    expect(parseDouyinPortrait(resp(PORTRAIT), ID)).toEqual({ kind: "ok", age31Plus: 59.39 });
  });

  it("响应不是这一条作品的(item_id 对不上)→ 不认", () => {
    expect(parseDouyinPortrait(resp(PORTRAIT, "7703451072609701120"), ID)).toMatchObject({ kind: "stop", result: { status: "error", errorCode: "portrait_item_mismatch" } });
  });

  it("信封 status_code 8 → needs_login;其他非 0 → error", () => {
    expect(parseDouyinPortrait(resp(JSON.stringify({ status_code: 8, status_msg: "登录状态失效" })), ID)).toMatchObject({ kind: "stop", result: { status: "needs_login", errorCode: "envelope:8" } });
    expect(parseDouyinPortrait(resp(JSON.stringify({ status_code: 2190008 })), ID)).toMatchObject({ kind: "stop", result: { status: "error", errorCode: "envelope:2190008" } });
  });

  it("年龄档为空 = 平台还没出画像(刚发 / 播放太少),不算失败;比例全 0 同理", () => {
    expect(parseDouyinPortrait(resp(withAge([])), ID)).toEqual({ kind: "empty" });
    expect(parseDouyinPortrait(resp(withAge([{ key: "31-40", value: 0 }, { key: "18-23", value: 0 }])), ID)).toEqual({ kind: "empty" });
  });

  it("形状变了一律 schema_changed,不猜:缺 age / 档位改名 / 改成百分数 / 值不是数", () => {
    const code = (body: string) => {
      const p = parseDouyinPortrait(resp(body), ID);
      return p.kind === "stop" ? `${p.result.status}|${p.result.errorCode}` : p.kind;
    };
    expect(code(JSON.stringify({ status_code: 0, gender: {} }))).toBe("schema_changed|missing:age.ratio_list");
    expect(code(withAge([{ key: "31-35", value: 0.5 }]))).toBe("schema_changed|missing:age.ratio_list.key");
    expect(code(withAge([{ key: "31-40", value: 45.4 }]))).toBe("schema_changed|missing:age.ratio_list.value");
    expect(code(withAge([{ key: "31-40", value: "0.45" }]))).toBe("schema_changed|missing:age.ratio_list.entry");
    expect(code(withAge([{ key: "31-40", value: 0.8 }, { key: "24-30", value: 0.8 }]))).toBe("schema_changed|missing:age.ratio_list.sum");
    expect(code("<!doctype html><html>登录</html>")).toBe("schema_changed|html_response:portrait");
    expect(code("{not json")).toBe("schema_changed|json_parse:portrait");
  });

  it("HTTP 非 2xx 走通用归类(403 → needs_login)", () => {
    expect(parseDouyinPortrait(resp(PORTRAIT, ID, 403), ID)).toMatchObject({ kind: "stop", result: { status: "needs_login" } });
  });

  it("浮点误差不会冒出 100 以上", () => {
    expect(parseDouyinPortrait(resp(withAge([{ key: "31-40", value: 0.6 }, { key: "41-50", value: 0.30000000001 }, { key: "50-", value: 0.1 }])), ID)).toEqual({ kind: "ok", age31Plus: 100 });
  });
});

const NOW = Date.parse("2026-11-06T06:00:00Z");
const DAY = 86_400_000;
const row = (id: string | undefined, daysAgo: number | null, extra: Partial<TypedRow> = {}): TypedRow => ({
  title: `作品${id ?? "无id"}`,
  publishedAt: daysAgo === null ? null : new Date(NOW - daysAgo * DAY).toISOString(),
  ...(id ? { platformItemId: id } : {}),
  metrics: { views: 100 },
  ...extra,
});

describe("DOUYIN_PORTRAIT_TERMINAL_SRC(子进程里当场判终止态,与 httpFailure 同口径)", () => {
  const terminalOf = (0, eval)(`(${DOUYIN_PORTRAIT_TERMINAL_SRC})`) as (rs: Array<{ status: number; body: string }>) => string | null;
  it("401/403 或信封 8 → login;461/471 → risk;正常画像与坏 JSON → null", () => {
    expect(terminalOf([{ status: 403, body: "" }])).toBe("login");
    expect(terminalOf([{ status: 200, body: JSON.stringify({ status_code: 8 }) }])).toBe("login");
    expect(terminalOf([{ status: 461, body: "" }])).toBe("risk");
    expect(terminalOf([{ status: 200, body: PORTRAIT }])).toBeNull();
    expect(terminalOf([{ status: 200, body: "{oops" }])).toBeNull();
  });
});

describe("audienceTargets:只看最近 14 天已发布的,从新到旧最多 12 条", () => {
  it("超过 14 天 / 还没发(定时) / 没作品 id / 没发布时间 都不进详情页", () => {
    const got = audienceTargets([row("old", 15), row("a", 3), row("future", -1), row(undefined, 1), row("nodate", null), row("b", 1)], NOW);
    expect(got.map((r) => r.platformItemId)).toEqual(["b", "a"]);
  });

  it("超过上限只取最新的 12 条", () => {
    const many = Array.from({ length: 20 }, (_, i) => row(`w${i}`, i * 0.5));
    const got = audienceTargets(many, NOW);
    expect(got).toHaveLength(AUDIENCE_MAX_WORKS);
    expect(got[0].platformItemId).toBe("w0");
    expect(got[11].platformItemId).toBe("w11");
  });
});

describe("judgeAudience:访问结果 → 行与状态", () => {
  const list: PullResult = { status: "ok", rows: [row("a", 1), row("b", 2), row("c", 3), row("old", 20)], hasMore: false, pages: 1 };
  const targets = audienceTargets(list.rows, NOW);
  const ok = (key: string, value = 0.5): CapturedVisit => ({ key, miss: null, responses: [resp(withAge([{ key: "31-40", value }, { key: "24-30", value: 1 - value }]), key)] });
  const outcome = (visits: CapturedVisit[], extra: Partial<VisitOutcome> = {}): VisitOutcome => ({ visits, end: "done", gate: null, ...extra });
  const ageOf = (res: PullResult, id: string) => res.rows.find((r) => r.platformItemId === id)?.metrics.age31Plus;

  it("全部拿到:每行补上 age31Plus,状态与其他字段原样,不带 audienceError", () => {
    const res = judgeAudience(list, targets, outcome([ok("a", 0.6), ok("b", 0.4), ok("c", 0.5)]));
    expect(res).toMatchObject({ status: "ok", hasMore: false, pages: 1 });
    expect(res.audienceError).toBeUndefined();
    expect([ageOf(res, "a"), ageOf(res, "b"), ageOf(res, "c"), ageOf(res, "old")]).toEqual([60, 40, 50, undefined]);
    expect(res.rows).toHaveLength(4);
  });

  it("有一条标签找不到:那条不落键,audienceError 写明 1/3 与原因,状态仍是 ok", () => {
    const res = judgeAudience(list, targets, outcome([ok("a"), { key: "b", miss: "tab_missing", responses: [] }, ok("c")]));
    expect(res.status).toBe("ok");
    expect(ageOf(res, "b")).toBeUndefined();
    expect(res.audienceError).toBe("age_missing:1:3:tab_missing");
  });

  it("画像还没出(空年龄档)不算没抓到", () => {
    const res = judgeAudience(list, targets, outcome([ok("a"), { key: "b", miss: null, responses: [resp(withAge([]), "b")] }, ok("c")]));
    expect(res.audienceError).toBeUndefined();
    expect(ageOf(res, "b")).toBeUndefined();
  });

  it("画像接口变了:原因码是写死的字段名,不带响应原文", () => {
    const res = judgeAudience(list, targets, outcome([ok("a"), { key: "b", miss: null, responses: [resp(withAge([{ key: "31-35", value: 0.5 }]), "b")] }, ok("c")]));
    expect(res.audienceError).toBe("age_missing:1:3:missing:age.ratio_list.key");
  });

  it("访问到第 2 条碰到风控页:停手,状态升级 risk_control,列表行全带上、已拿到的年龄保留", () => {
    const res = judgeAudience(list, targets, outcome([ok("a", 0.7)], { end: "gate", gate: "risk" }));
    expect(res.status).toBe("risk_control");
    expect(res.errorCode).toBe("age:risk_page");
    expect(res.rows).toHaveLength(4);
    expect(ageOf(res, "a")).toBe(70);
    expect(res.audienceError).toBe("age_missing:2:3:risk_page");
  });

  it("详情页是登录墙 / 画像信封说没登录 → needs_login", () => {
    expect(judgeAudience(list, targets, outcome([], { end: "gate", gate: "login" }))).toMatchObject({ status: "needs_login", errorCode: "age:login_page" });
    const notLogged = { key: "a", miss: null, responses: [resp(JSON.stringify({ status_code: 8 }), "a")] };
    expect(judgeAudience(list, targets, outcome([notLogged, ok("b"), ok("c")]))).toMatchObject({ status: "needs_login", errorCode: "envelope:8", audienceError: "age_missing:1:3:envelope:8" });
  });

  it("通道超时:已拿到的条目照样用,其余记成通道原因,状态仍是 ok(列表数据不受牵连)", () => {
    const res = judgeAudience(list, targets, outcome([ok("a")], { end: "error", error: new EgoChannelError("timeout", "ego_timeout", "x") }));
    expect(res.status).toBe("ok");
    expect(ageOf(res, "a")).toBe(50);
    expect(res.audienceError).toBe("age_missing:2:3:ego_timeout");
  });
});

describe("attachDouyinAudience", () => {
  const list: PullResult = { status: "ok", rows: [row("7702708574295739657", 4)], pages: 1 };
  const now = () => new Date(NOW);

  it("列表没成功(登录/风控/失败)→ 原样返回,一个详情页都不开", async () => {
    let called = 0;
    const session = { visit: async () => (called++, { visits: [], end: "done" as const, gate: null }) };
    for (const status of ["needs_login", "risk_control", "error", "schema_changed"] as const) {
      const failed: PullResult = { status, rows: [], errorCode: "x" };
      expect(await attachDouyinAudience(failed, { now, session })).toBe(failed);
    }
    expect(called).toBe(0);
  });

  it("没有 14 天内的作品 → 不开详情页", async () => {
    let called = 0;
    const session = { visit: async () => (called++, { visits: [], end: "done" as const, gate: null }) };
    const stale: PullResult = { status: "ok", rows: [row("x", 20)] };
    expect(await attachDouyinAudience(stale, { now, session })).toBe(stale);
    expect(called).toBe(0);
  });

  it("访问参数:官方详情页地址、点「观众分析」、只旁听画像响应、按 item_id 认领", async () => {
    const seen: unknown[] = [];
    const session = { visit: async (p: unknown) => (seen.push(p), { visits: [{ key: ID, miss: null, responses: [resp(PORTRAIT)] }], end: "done" as const, gate: null }) };
    const res = await attachDouyinAudience(list, { now, session, pauseMs: [10, 20] });
    expect(seen[0]).toMatchObject({
      visits: [{ key: ID, url: douyinDetailUrl(ID), match: `item_id=${ID}` }],
      tab: { css: "[role=tab]", texts: ["观众分析"] },
      patterns: ["/janus/douyin/creator/data/fans/item/portrait"],
      terminalSrc: DOUYIN_PORTRAIT_TERMINAL_SRC,
      pauseMinMs: 10,
      pauseMaxMs: 20,
    });
    expect(douyinDetailUrl(ID)).toBe(`https://creator.douyin.com/creator-micro/work-management/work-detail/${ID}?enter_from=content`);
    expect(res.rows[0].metrics.age31Plus).toBe(59.39);
  });

  it("会话本身抛错(如总超时)→ 列表照常,年龄全记成没抓到", async () => {
    const session = { visit: async (): Promise<VisitOutcome> => { throw new EgoChannelError("timeout", "ego_timeout", "单次抓取总超时"); } };
    const res = await attachDouyinAudience(list, { now, session });
    expect(res).toMatchObject({ status: "ok", audienceError: "age_missing:1:1:ego_timeout" });
    expect(res.rows[0].metrics).not.toHaveProperty("age31Plus");
  });
});
