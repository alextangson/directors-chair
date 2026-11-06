import { describe, expect, it } from "vitest";
import { accountNumbers, failWords, sparkPoints, type AccountTileData } from "./home-model";

describe("账号格的数（第 4 期账号快照）", () => {
  const NOW = Date.parse("2026-10-25T02:00:00.000Z"); // 北京 10-25 10:00
  const tile = (over: Partial<AccountTileData> = {}): AccountTileData => ({
    health: { lastStatus: "ok", lastSuccessAt: "2026-10-25T01:05:00.000Z" },
    latest: { metricDate: "2026-10-24", followers: 1721, newFollowers: 19, views: 12745, viewsKind: "plays", complete: true },
    followersDelta: 19, compare: "ok", series: [{ date: "2026-10-23", views: 2832 }, { date: "2026-10-24", views: 12745 }], ...over,
  });
  it("粉丝、较昨天、昨天播放、小折线", () => {
    expect(accountNumbers(tile(), NOW)).toEqual({ kind: "data", followers: 1721, deltaText: "+19 较昨天", deltaTone: "up", viewsText: "昨天播放 12,745", staleText: null, failText: null, series: [2832, 12745] });
    expect(sparkPoints([2832, 12745])).toBe("0.0,28.0 120.0,4.0");
  });
  it("只有一天：写「明天开始有对比」，不画折线", () => {
    const a = accountNumbers(tile({ followersDelta: null, compare: "no_prev", series: [{ date: "2026-10-24", views: 1 }] }), NOW);
    expect(a).toMatchObject({ deltaText: "明天开始有对比", deltaTone: "none", series: [] });
    expect(sparkPoints([1])).toBe("");
  });
  it("公众号写阅读；不是昨天的数写截至哪天，抓失败说出来", () => {
    const a = accountNumbers(tile({ latest: { metricDate: "2026-10-22", followers: 749, newFollowers: 0, views: 12, viewsKind: "reads", complete: true }, health: { lastStatus: "needs_login", lastSuccessAt: null } }), NOW);
    expect(a).toMatchObject({ viewsText: "10-22阅读 12", staleText: "数据截至 10-22", failText: "登录过期，账号数据没抓成" });
    expect(JSON.stringify(a)).not.toContain("needs_login");
  });
  it("没接 / 读不出 / 还没抓过：只说为什么没有，不编数", () => {
    expect(accountNumbers(null, NOW)).toEqual({ kind: "none", text: "还不能抓账号数据" });
    expect(accountNumbers({ error: "账号数据读不出：EACCES" }, NOW)).toEqual({ kind: "none", text: "账号数据读不出：EACCES" });
    expect(accountNumbers(tile({ latest: null, compare: "no_data", health: null }), NOW)).toEqual({ kind: "none", text: "还没有账号数据，下次回流后出现" });
  });
  it("只抓到一部分：数照给，说明缺口", () => {
    const a = accountNumbers(tile({ health: { lastStatus: "ok", lastSuccessAt: "x", lastErrorCode: "partial:http_500" }, latest: { metricDate: "2026-10-24", followers: 16302, newFollowers: null, views: null, viewsKind: "plays", complete: false } }), NOW);
    expect(a).toMatchObject({ followers: 16302, viewsText: "昨天播放没拿到", staleText: null, failText: "这次只抓到一部分，缺的数先空着" });
    expect(JSON.stringify(a)).not.toContain("http_500");
  });
  it("掉粉写负号", () => {
    expect(accountNumbers(tile({ followersDelta: -3 }), NOW)).toMatchObject({ deltaText: "−3 较昨天", deltaTone: "down" });
  });
});

describe("回流错误码不露给创始人（§N.79）", () => {
  it("认得的码说人话，认不出的只说没抓成", () => {
    expect(failWords("same_as_work_pull")).toBe("作品数据也没抓成，账号数跟着停了");
    expect(failWords("envelope:8")).toBe("登录过期，账号数据没抓成");
    expect(failWords("weird_code_42")).toBe("账号数据没抓成");
  });
});
