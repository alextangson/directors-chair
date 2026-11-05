import { describe, expect, it } from "vitest";
import {
  platformEntries, recentWorks, availableSignals, baseline, curveOf, judge, mainWork, readAt, recentAnswer, recentItems, SIGNALS, stalePill, stalePlatforms, staleText, tierCounts, tierOf,
} from "./data-cohort";
import { NOV6, hang, jobs, meeting, million, oldCsv, pullRow, row, snap, work } from "./data-fixtures";

const sig = (id: string) => SIGNALS.find((s) => s.id === id)!;
const rows = () => [row("r1", hang.title, [hang]), row("r2", meeting.title, [meeting]), row("r3", jobs.title, [jobs]), row("r4", million.title, [million]), row("r5", oldCsv.title, [oldCsv])];
const values = (c: ReturnType<typeof curveOf>) => c.map((p) => (p.kind === "value" ? p.value : p.kind === "stopped" ? `停在 D+${p.age}` : p.kind === "gap" ? "—" : "没到"));

describe("J.59 龄期与 D+N 读数", () => {
  it("夯到拉：D+1 13,543 → D+3 85,318 → D+7 108,535，都是正好那天", () => {
    expect([1, 3, 7].map((n) => readAt(hang, n)?.metrics.views)).toEqual([13543, 85318, 108535]);
    expect(readAt(hang, 7)!.approx).toBe(false);
  });
  it("同一天抓了两次取最后一次；发布当天的 0 播放占位不算读数", () => {
    expect(readAt(meeting, 3)!.metrics.views).toBe(1444);
    expect(readAt(million, 0)!.metrics.views).toBe(4658);
  });
  it("没有正好那天：先取 N−1，再取 N+1，并标 ≈", () => {
    const w = work("x", "douyin", "2026-10-01T02:00:00Z", [snap("2026-10-03", 100), snap("2026-10-09", 900)]);
    expect(readAt(w, 3)).toMatchObject({ age: 2, approx: true });
    expect(readAt(w, 7)).toMatchObject({ age: 8, approx: true });
    expect(readAt(w, 1)).toMatchObject({ age: 2, approx: true }); // 1、0 都没有 → D+1 实为 D+2
    expect(values(curveOf(w, false))).toEqual([100, 100, 900]);
    expect(curveOf(w, false)[1]).toMatchObject({ approx: "D+3 实为 D+2" });
  });
  it("数据还没走到第 N 天，不拿 N−1 顶", () => {
    expect(readAt(jobs, 3)).toBeNull();
  });
  it("发布时间按北京时间取日：UTC 晚上 = 北京第二天", () => {
    const w = work("y", "douyin", "2026-10-09T17:00:00Z", [snap("2026-10-11", 50)]);
    expect(readAt(w, 1)!.age).toBe(1);
  });
});

describe("J.60 主作品", () => {
  it("同一平台两条：取快照多的（自动回流的逐日快照），不是一次性的 CSV 行", () => {
    const csv = work("douyin@csv", "douyin", "2026-10-24T10:00:00Z", [snap("2026-10-26", 64000, {}, "csv")]);
    expect(mainWork(row("r", "x", [csv, hang]), "douyin")!.key).toBe(hang.key);
  });
  it("快照一样多时，自动回流的优先", () => {
    const csv = work("c", "douyin", "2026-10-24T10:00:00Z", [snap("2026-10-26", 1, {}, "csv")]);
    const auto = work("a", "douyin", "2026-10-24T10:00:00Z", [snap("2026-10-26", 1)]);
    expect(mainWork(row("r", "x", [csv, auto]), "douyin")!.key).toBe("a");
    expect(mainWork(row("r", "x", [csv]), "xiaohongshu")).toBeNull();
  });
});

describe("J.61 档位", () => {
  const base = baseline(rows(), "douyin");
  it("抖音绝对档：D+7 > 3 万多轮放量；没 D+7 按 D+3 暂定；不满 3 天还在测；老 CSV 没有同龄读数", () => {
    expect(tierOf(hang, "douyin", base)).toEqual({ kind: "boom", provisional: false });
    expect(tierOf(meeting, "douyin", base)).toEqual({ kind: "pool", provisional: true });
    expect(tierOf(jobs, "douyin", base).kind).toBe("testing");
    expect(tierOf(million, "douyin", base).kind).toBe("testing");
    expect(tierOf(oldCsv, "douyin", base).kind).toBe("noread");
    expect(tierOf(null, "douyin", base).kind).toBe("nodata");
  });
  it("边界：2,500 和 30,000 都算加推一档", () => {
    const at = (v: number) => tierOf(work("b", "douyin", "2026-10-01T02:00:00Z", [snap("2026-10-08", v)]), "douyin", base).kind;
    expect([at(2499), at(2500), at(30000), at(30001)]).toEqual(["pool", "push", "push", "boom"]);
  });
  it("其他平台按相对档：≥1.5 好于平时、<0.67 低于平时；平时样本不足不判", () => {
    const xhs = (k: string, v: number) => work(k, "xiaohongshu", "2026-10-10T02:00:00Z", [snap("2026-10-17", v)]);
    const rs = [row("a", "a", [xhs("a", 1000)]), row("b", "b", [xhs("b", 1000)]), row("c", "c", [xhs("c", 1000)])];
    const b = baseline(rs, "xiaohongshu");
    expect(b.views).toEqual({ value: 1000, count: 3 });
    expect([1500, 1000, 670, 669].map((v) => tierOf(xhs("t", v), "xiaohongshu", b).kind)).toEqual(["better", "same", "same", "worse"]);
    expect(tierOf(xhs("t", 5000), "xiaohongshu", baseline(rs.slice(0, 2), "xiaohongshu")).kind).toBe("thin");
  });
});

describe("J.62 平时", () => {
  it("只算近 30 天发布（锚点 = 该平台最后一个数据日）；不足 3 条不给", () => {
    const b = baseline(rows(), "douyin");
    expect(b.anchor).toBe("2026-11-02");
    expect(b.views).toEqual({ value: null, count: 1 }); // 只有夯到拉有 D+7；9 月老作品在 30 天外
    expect(b.signals.bounce2s.count).toBe(2); // 夯到拉、开会有 D+3
  });
  it("够 3 条给中位数；30 天外的不算", () => {
    const d = (k: string, pub: string, v: number) => row(k, k, [work(k, "douyin", pub, [snap(new Date(Date.parse(pub) + 7 * 86_400_000 + 8 * 3600_000).toISOString().slice(0, 10), v)])]);
    const rs = [d("a", "2026-10-20T02:00:00Z", 3000), d("b", "2026-10-21T02:00:00Z", 5000), d("c", "2026-10-22T02:00:00Z", 9000), d("old", "2026-09-01T02:00:00Z", 1)];
    expect(baseline(rs, "douyin").views).toEqual({ value: 5000, count: 3 });
  });
});

describe("J.63 信号", () => {
  it("2 秒跳出越低越好，相对差 5% 以上才标", () => {
    expect(judge(sig("bounce2s"), 33, 39)).toBe("good");
    expect(judge(sig("bounce2s"), 45, 39)).toBe("bad");
    expect(judge(sig("completion5s"), 35, 34.4)).toBeNull();
    expect(judge(sig("completion5s"), 40, null)).toBeNull();
  });
  it("数据里没有的信号不出列", () => {
    const xhs = work("x", "xiaohongshu", "2026-10-10T02:00:00Z", [snap("2026-10-13", 10, { favorites: 1 })]);
    expect(availableSignals([row("a", "a", [xhs])], "xiaohongshu").map((s) => s.id)).toEqual(["favPerK"]);
    expect(availableSignals(rows(), "douyin").map((s) => s.id)).toEqual(["bounce2s", "completion5s", "favPerK", "sharePerK"]);
  });
  it("不满 D+3 的用最新读数；每千播 = 次数 ÷ 播放 × 1000", () => {
    const items = recentItems(rows(), "douyin", baseline(rows(), "douyin"), "2026-11-06");
    const m = items.find((i) => i.row.id === "r4")!;
    expect(m.signals.favPerK!.value).toBeCloseTo((65 / 4658) * 1000);
    expect(items.find((i) => i.row.id === "r5")!.signals).toEqual({}); // 老 CSV 没有 D+3 读数
  });
});

describe("J.64 回流停了", () => {
  it("最后数据日早于今天超过 1 天且状态坏 → 停了；写明停在哪天、几天、原因", () => {
    const s = stalePlatforms(rows(), [pullRow("douyin", "needs_login")], NOV6);
    expect(s).toMatchObject([{ platform: "douyin", lastDay: "2026-11-02", days: 4 }]);
    expect(staleText(s)).toMatch(/^抖音数据停在 11-02，已经 4 天没更新：/);
  });
  it("原因自带句号时不叠标点（真机 11-06 出过「回来。；」「回来。。」）", () => {
    const why = "登录态过期——在 ego lite 里登录抖音后台，之后数据继续自己回来。";
    const s = [
      { platform: "douyin", lastDay: "2026-11-02", days: 4, reason: why },
      { platform: "wechat_video", lastDay: "2026-10-29", days: 8, reason: why.replace("抖音", "视频号") },
    ];
    const t = staleText(s as Parameters<typeof staleText>[0]);
    expect(t).not.toMatch(/。；|。。/);
    expect(t).toBe("抖音数据停在 11-02，已经 4 天没更新：登录态过期——在 ego lite 里登录抖音后台，之后数据继续自己回来；视频号数据停在 10-29，已经 8 天没更新：登录态过期——在 ego lite 里登录视频号后台，之后数据继续自己回来。下面的数字都截至停的那天。");
  });
  it("不看回流状态：状态正常 / 读不出来也算停了；回流没开写「自动回流没开」；昨天还有数据不算", () => {
    expect(stalePlatforms(rows(), [pullRow("douyin", "ok")], NOV6)).toMatchObject([{ days: 4, reason: null }]);
    expect(staleText(stalePlatforms(rows(), null, NOV6))).toBe("抖音数据停在 11-02，已经 4 天没更新。下面的数字都截至停的那天。");
    expect(stalePlatforms(rows(), [{ ...pullRow("douyin", "ok"), enabled: false }], NOV6)[0].reason).toBe("自动回流没开");
    expect(stalePlatforms(rows(), [pullRow("douyin", "needs_login")], Date.parse("2026-11-03T04:00:00Z"))).toEqual([]);
  });
  it("只给抖音 / 视频号 / 小红书出停了的一行", () => {
    const bili = row("b", "b", [work("b", "bilibili", "2026-10-01T02:00:00Z", [snap("2026-10-02", 5)])]);
    expect(stalePlatforms([bili], null, NOV6)).toEqual([]);
  });
  it("档位：按今天已满 3 天却因为停了没有 D+3 = 数据停了；不满 3 天仍是还在测", () => {
    const base = baseline(rows(), "douyin");
    expect(tierOf(jobs, "douyin", base, "2026-11-06").kind).toBe("stopped");
    expect(tierOf(jobs, "douyin", base, "2026-11-03").kind).toBe("testing");
    expect(tierOf(jobs, "douyin", base, null).kind).toBe("testing");
  });
  it("停了的作品写「停在 D+N」，不写没到", () => {
    expect(values(curveOf(million, true))).toEqual([4658, "停在 D+0"]);
    expect(values(curveOf(jobs, true))).toEqual([1554, "停在 D+1"]);
    expect(values(curveOf(meeting, true))).toEqual([991, 1444, "停在 D+3"]);
    expect(values(curveOf(meeting, false))).toEqual([991, 1444, "没到"]);
    expect(values(curveOf(hang, true))).toEqual([13543, 85318, 108535]);
    expect(values(curveOf(oldCsv, false))).toEqual(["—", "—", "—"]);
  });
});

describe("J.60 跨行去重", () => {
  // 10-09「AI最亏的用法」：自动回流那条挂在稿件行，CSV 那条标题后面拼了视频描述、单独一行
  const auto = work("douyin@7558", "douyin", "2026-10-09T10:00:00Z", Array.from({ length: 22 }, (_, i) => snap(`2026-10-${String(10 + i).padStart(2, "0")}`, 1000 + i)), "AI最亏的用法：只干你会的活");
  const csv = work("douyin@ai最亏的用法只干你会的活同一个ai可以是让你", "douyin", "2026-10-09T18:30:00+08:00", [snap("2026-10-20", 4000, {}, "csv")], "AI最亏的用法：只干你会的活 同一个AI，可以是让你…");
  const rs = [row("c:content-17911212", auto.title, [auto]), row("w:csv", csv.title, [csv])];
  it("同一天、标题互相包含：留快照多的那条，最近列表 / 平时 / 分组都只算一次", () => {
    expect(platformEntries(rs, "douyin").map((e) => e.work!.key)).toEqual(["douyin@7558"]);
    expect(recentItems(rs, "douyin", baseline(rs, "douyin"), null)).toHaveLength(1);
    expect(recentWorks(rs, "douyin").works).toHaveLength(1);
  });
  it("不同天或标题不相包含的不并", () => {
    const other = work("x", "douyin", "2026-10-10T10:00:00Z", [snap("2026-10-20", 1)], "AI最亏的用法：只干你会的活");
    expect(platformEntries([...rs.slice(0, 1), row("o", "o", [other])], "douyin")).toHaveLength(2);
  });
  it("发布日：作品自己的 → 该平台发布记录 → 行的日期", () => {
    const r = { ...row("s", "三星禁了三年", []), day: "2026-11-02", publishedOn: ["douyin", "bilibili"], platformDays: { douyin: "2026-11-05", bilibili: "2026-11-02" } };
    expect(platformEntries([r], "douyin")[0].day).toBe("2026-11-05");
  });
  it("作品自己没有发布日、靠发布记录兜底时，兜底日带进作品：读数、平时、分组都算得到", () => {
    const bare = { ...work("douyin@nodate", "douyin", "2026-10-20T02:00:00Z", [snap("2026-10-23", 3000), snap("2026-10-27", 6000)]), publishedAt: null, day: null };
    const r = { ...row("c:x", "没有发布时间的作品", [bare]), day: null, publishedOn: ["douyin"], platformDays: { douyin: "2026-10-20" } };
    const e = platformEntries([r], "douyin")[0];
    expect(e.day).toBe("2026-10-20");
    expect(readAt(e.work!, 7)?.metrics.views).toBe(6000);
    expect(recentWorks([r], "douyin").works).toHaveLength(1);
  });
});

describe("K.66 最近 10 条", () => {
  it("新→旧，含发了但数据没回来的；结论只列出现的档位，卡池标 hot", () => {
    const pending = { ...row("r6", "刚发还没回来", []), day: "2026-11-05", publishedOn: ["douyin"] };
    const items = recentItems([...rows(), pending], "douyin", baseline(rows(), "douyin"), "2026-11-06");
    expect(items.map((i) => i.row.id)).toEqual(["r6", "r4", "r3", "r2", "r1", "r5"]);
    expect(items[0].tier.kind).toBe("nodata");
    const parts = recentAnswer(items);
    expect(parts.map((p) => p.text).join("")).toBe("最近 6 条：1 条多轮放量（2026主流Agent从…），1 条卡在测试池（AI 用得最狠的公司，员…），2 条数据停了，1 条没有同龄读数，1 条数据还没回来");
    expect(parts.find((p) => p.hot)!.text).toMatch(/卡在测试池/);
  });
  it("最多 10 条；该平台一条都没有 = 空", () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`m${i}`, `t${i}`, [work(`k${i}`, "douyin", `2026-10-${String(10 + i).padStart(2, "0")}T02:00:00Z`, [snap("2026-11-02", 100)])]));
    expect(recentItems(many, "douyin", baseline(many, "douyin"), null)).toHaveLength(10);
    expect(recentItems(rows(), "xiaohongshu", baseline(rows(), "xiaohongshu"), null)).toEqual([]);
    expect(recentAnswer([])[0].text).toBe("还没有作品");
  });
});

describe("O.85–86 第四批小标签", () => {
  it("档位小标签只列出现的档位，按从高到低带条数", () => {
    const pending = { ...row("r6", "刚发还没回来", []), day: "2026-11-05", publishedOn: ["douyin"] };
    const items = recentItems([...rows(), pending], "douyin", baseline(rows(), "douyin"), "2026-11-06");
    expect(tierCounts(items)).toEqual([
      { kind: "boom", count: 1 }, { kind: "pool", count: 1 }, { kind: "stopped", count: 2 }, { kind: "noread", count: 1 }, { kind: "nodata", count: 1 },
    ]);
    expect(tierCounts([])).toEqual([]);
  });
  it("回流停了的小标签：多平台合一句，只写停在哪天（原因进悬停）", () => {
    const s = [
      { platform: "douyin", lastDay: "2026-11-02", days: 4, reason: "登录态过期" },
      { platform: "wechat_video", lastDay: "2026-10-29", days: 8, reason: null },
    ];
    expect(stalePill(s)).toBe("抖音停在 11-02 · 视频号停在 10-29");
  });
});
