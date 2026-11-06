import { describe, expect, it } from "vitest";
import { baseline, recentItems } from "./data-cohort";
import { chiefText, groupAnswer, tierGroups } from "./data-groups";
import { age31Reading, followsPer10kReading, goalProgress, leadsProgress, pillarOf, positionAlerts, positionAnswer, positionBadge, positionStats, readingTag, showTag } from "./data-position";
import { NOV6, emptyManual, hang, jobs, meeting, million, row, snap, work } from "./data-fixtures";
import type { DataRow } from "./data-lib";

/** 抖音作品：发布日 + D+3 / D+7 播放和 D+3 的信号 */
const dy = (k: string, pub: string, d7: number, c5: number, b2: number): DataRow => {
  const at = (n: number) => new Date(Date.parse(`${pub}T02:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  return row(k, k, [work(k, "douyin", `${pub}T02:00:00Z`, [
    snap(at(3), d7 / 2, { completion5s: c5, bounce2s: b2, favorites: d7 / 2 * 0.005, shares: d7 / 2 * 0.001 }), snap(at(7), d7),
  ])]);
};
const text = (ps: Array<{ text: string }>) => ps.map((p) => p.text).join("");

describe("K.67 起来的和卡住的", () => {
  const rs = [
    dy("b1", "2026-10-10", 40000, 46, 33), dy("b2", "2026-10-11", 50000, 45, 34),
    dy("p1", "2026-10-12", 5000, 37, 38), dy("p2", "2026-10-13", 6000, 36, 39),
    dy("s1", "2026-10-14", 1000, 28, 45), dy("s2", "2026-10-15", 1200, 27, 46),
    row("t", "还在测", [jobs]),
  ];
  it("按档位分组列中位数，还在测的不进组", () => {
    const g = tierGroups(rs, "douyin", baseline(rs, "douyin"));
    expect(g.total).toBe(6);
    expect(g.groups.map((x) => [x.kind, x.count])).toEqual([["boom", 2], ["push", 2], ["pool", 2]]);
    expect(g.groups[0].med.completion5s).toBe(45.5);
  });
  // §O.89（创始人 11-06 定）：结论句不再挑「相对差最大」的信号，改按固定优先级取第一个两头都 ≥2 条读数的信号
  it("结论按固定优先级 5 秒完播 → 2 秒跳出 → 收藏 → 转发，取第一个最高档和最低档都 ≥2 条读数的；卡池那段 hot", () => {
    const { parts, key } = groupAnswer(tierGroups(rs, "douyin", baseline(rs, "douyin")));
    expect(key).toBe("completion5s");
    expect(text(parts)).toBe("5 秒完播：放量 46%，卡池 28%");
    expect(parts.find((p) => p.hot)!.text).toBe("卡池 28%");
  });
  it("5 秒完播在一头只有 1 条读数：跳到 2 秒跳出（即使完播差得更开）", () => {
    const mixed = rs.map((r) => (r.id === "s2" ? dy("s2", "2026-10-15", 1200, undefined as unknown as number, 46) : r));
    const { parts, key } = groupAnswer(tierGroups(mixed, "douyin", baseline(mixed, "douyin")));
    expect(key).toBe("bounce2s");
    expect(text(parts)).toBe("2 秒跳出：放量 34%，卡池 46%");
  });
  it("跳出、完播两头都不够：落到每千播收藏；四项都不够写先不比", () => {
    const noRates = rs.map((r) => (r.id === "t" ? r : dy(r.id, r.works[0].publishedAt!.slice(0, 10), r.id.startsWith("b") ? 40000 : r.id.startsWith("p") ? 5000 : 1000, undefined as unknown as number, undefined as unknown as number)));
    const g = tierGroups(noRates, "douyin", baseline(noRates, "douyin"));
    expect(groupAnswer(g).key).toBe("favPerK");
    const bare = { ...g, groups: g.groups.map((x) => ({ ...x, n: {} })) };
    expect(text(groupAnswer(bare).parts)).toBe("这几项信号两头都不到 2 条读数，先不比");
  });
  it("每档记下每个信号有几条读数", () => {
    const g = tierGroups(rs, "douyin", baseline(rs, "douyin"));
    expect(g.groups.map((x) => x.n.completion5s)).toEqual([2, 2, 2]);
  });
  it("最高或最低一档少于 2 条：先不比；只有一档 / 没有定档的也写原因", () => {
    const thin = rs.filter((r) => r.id !== "s2");
    expect(text(groupAnswer(tierGroups(thin, "douyin", baseline(thin, "douyin"))).parts)).toBe("卡池的只有 1 条，先不比");
    const one = rs.slice(0, 2);
    expect(text(groupAnswer(tierGroups(one, "douyin", baseline(one, "douyin"))).parts)).toBe("近 30 天只有多轮放量一档（2 条），先不比");
    expect(text(groupAnswer(tierGroups([], "douyin", baseline([], "douyin"))).parts)).toBe("近 30 天还没有定了档的作品，先不比");
  });
  it("让总编辑读的纯文本带两张表，平时不足写样本太少", () => {
    const base = baseline(rs, "douyin");
    const t = chiefText("douyin", recentItems(rs, "douyin", base, null), base, tierGroups(rs, "douyin", base));
    expect(t).toMatch(/抖音最近这批/);
    expect(t).toMatch(/还在测：D\+1 1554 → 没到/);
    expect(t).toMatch(/多轮放量 2 条：2 秒跳出 33\.5%/);
    const thinBase = baseline([row("t", "t", [jobs])], "douyin");
    expect(chiefText("douyin", [], thinBase, tierGroups([], "douyin", thinBase))).toMatch(/D\+7 样本太少（0 条）/);
  });
  it("手填的支柱、每万播涨粉、31 岁+ 跟着那一行带给总编辑；没填的不写", () => {
    const base = baseline(rs, "douyin");
    const items = recentItems(rs, "douyin", base, null);
    const key = items.find((i) => i.row.id === "b1")!.work!.key;
    const manual = { ...emptyManual(), works: { [key]: { follows: 66, views: 13109, age31: 62.6, at: "2026-11-06", pillar: "A" as const } } };
    const t = chiefText("douyin", items, base, tierGroups(rs, "douyin", base), manual);
    const line = t.split("\n").find((l) => l.includes("「b1」"))!;
    expect(line).toMatch(/支柱 A 拆作业 \| 每万播涨粉 50\.3（手填 11-06） \| 31 岁\+ 62\.6%（手填 11-06）$/);
    expect(t.split("\n").find((l) => l.includes("「b2」"))).not.toMatch(/手填|支柱/);
  });
});

describe("K.68 / L 新定位验收", () => {
  const nov = (k: string, pub: string, snaps: ReturnType<typeof snap>[]) => row(k, k, [work(k, "douyin", `${pub}T02:00:00Z`, snaps)]);
  it("支柱：手标优先；11-05 之前默认旧定位，之后未标", () => {
    const m = emptyManual();
    expect(pillarOf(hang, m)).toBe("old");
    const w = work("n", "douyin", "2026-11-05T02:00:00Z", []);
    expect(pillarOf(w, m)).toBeNull();
    m.works.n = { pillar: "A" };
    expect(pillarOf(w, m)).toBe("A");
  });
  it("没有样本：写原因，不显示 0；结论还早、未标和线索 hot", () => {
    const rs = [row("h", hang.title, [hang]), nov("三星", "2026-11-05", [snap("2026-11-06", 900)])];
    const s = positionStats(rs, emptyManual(), NOV6);
    expect(s.aD7).toEqual({ value: null, sub: "还没有标 A 拆作业的作品，0 条到 D+7", met: null });
    expect(s.leads).toMatchObject({ weeks: 0, thisWeek: false, met: null });
    const parts = positionAnswer(s);
    expect(text(parts)).toBe("还早：新定位下发了 1 条（三星），1 条还没标支柱，线索还没开始记");
    expect(parts.filter((p) => p.hot)).toHaveLength(2);
  });
  it("标了支柱、补了后台数：算中位数；线索累计 11-05 那周起；到验收日数达标几项", () => {
    const a1 = nov("a1", "2026-11-05", [snap("2026-11-12", 9000)]), a2 = nov("a2", "2026-11-06", [snap("2026-11-13", 7000)]);
    const b1 = nov("b1", "2026-11-07", [snap("2026-11-08", 500)]);
    const m = emptyManual();
    m.works.a1 = { pillar: "A", age31: 60 }; m.works.a2 = { pillar: "A", age31: 50 };
    m.works.b1 = { pillar: "B", follows: 3, views: 1000, at: "2026-11-08" };
    m.leads = { "2026-10-26": { company: 9, coop: 9, at: "x" }, "2026-11-02": { company: 3, coop: 1, at: "x" }, "2026-11-30": { company: 2, coop: 1, at: "x" } };
    expect(followsPer10kReading(b1.works[0], m)).toEqual({ value: 30, from: "manual", at: "2026-11-08" });
    const s = positionStats([a1, a2, b1], m, Date.parse("2026-12-03T04:00:00Z"));
    expect(s.aD7).toMatchObject({ value: 8000, met: true, sub: "A 拆作业 2 条，2 条到 D+7" });
    expect(s.aAge).toMatchObject({ value: 55, met: true });
    expect(s.bc).toMatchObject({ value: 30, met: true });
    expect(s.leads).toEqual({ company: 5, coop: 2, weeks: 2, thisWeek: true, met: true });
    expect(text(positionAnswer(s))).toBe("到验收日了：4 项里达标 4 项");
    const s2 = positionStats([b1], { ...m, leads: {} }, Date.parse("2026-12-04T04:00:00Z"));
    expect(text(positionAnswer(s2))).toBe("到验收日了：4 项里达标 1 项（没样本：A 拆作业 D+7、A 拆作业 31 岁+、私信线索）");
  });
  it("按抖音的发布日算：B站 11-02 先发、抖音 11-05 发且数据还没回来的也算下发了", () => {
    const r = { ...row("s", "公司数据能不能给 AI？三星禁了三年", []), day: "2026-11-02", publishedOn: ["douyin", "bilibili"], platformDays: { douyin: "2026-11-05", bilibili: "2026-11-02" } };
    const s = positionStats([r], emptyManual(), NOV6);
    expect(s.newWorks).toHaveLength(1);
    expect(text(positionAnswer(s))).toBe("还早：新定位下发了 1 条（公司数据能不能给 AI？…，数据还没回来），线索还没开始记");
  });
  it("只算 11-05 及之后在抖音发布的", () => {
    const s = positionStats([row("m", "m", [meeting]), row("x", "x", [million])], emptyManual(), NOV6);
    expect(s.newWorks).toHaveLength(0);
  });
});

describe("L.71 / L.73 弹层输入", async () => {
  const { manualPayload, leadsPayload } = await import("./data-position");
  it("留空 = 不改；类型和范围不对给原因", () => {
    expect(manualPayload({ follows: "30", views: "", age31: "59.4%" })).toEqual({ ok: true, data: { follows: 30, age31: 59.4 } });
    expect(manualPayload({ follows: "", views: "", age31: "" })).toMatchObject({ ok: false });
    expect(manualPayload({ follows: "-1", views: "", age31: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/涨粉/) });
    expect(manualPayload({ follows: "", views: "0", age31: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/播放/) });
    expect(manualPayload({ follows: "", views: "", age31: "55.55" })).toMatchObject({ ok: false });
    expect(manualPayload({ follows: "", views: "", age31: "100.1" })).toMatchObject({ ok: false });
  });
  it("线索：空当 0，超 999 拒", () => {
    expect(leadsPayload("2", "")).toEqual({ ok: true, data: { company: 2, coop: 0 } });
    expect(leadsPayload("1000", "1")).toMatchObject({ ok: false });
  });
});

describe("涨粉、31 岁+：回流快照优先，手填兜底（2026-11-06 起抖音自动抓）", () => {
  const pub = "2026-11-02T10:00:00Z";
  it("快照里有就用快照：每万播涨粉取同一条快照的涨粉 ÷ 播放；手填被盖过", () => {
    const w = work("dy@1", "douyin", pub, [snap("2026-11-05", 8000, { follows: 40 }), snap("2026-11-06", 8347, { follows: 41, age31Plus: 59.39 })]);
    const m = { ...emptyManual(), works: { "dy@1": { follows: 10, views: 1000, age31: 30, at: "2026-11-04" } } };
    const f = followsPer10kReading(w, m)!;
    expect(f).toMatchObject({ from: "auto", at: "2026-11-06" });
    expect(f.value).toBeCloseTo((41 / 8347) * 10000, 6);
    expect(age31Reading(w, m)).toEqual({ value: 59.39, from: "auto", at: "2026-11-06" });
    expect(showTag(w, f)).toBe(false);
  });

  it("最新快照没有年龄（发布超 14 天不再抓）→ 用最近一条有年龄的旧快照，并挂「自动 10-30」", () => {
    const w = work("dy@2", "douyin", "2026-10-20T10:00:00Z", [snap("2026-10-30", 9000, { follows: 50, age31Plus: 61.2 }), snap("2026-11-06", 13437, { follows: 68 })]);
    const age = age31Reading(w, emptyManual())!;
    expect(age).toEqual({ value: 61.2, from: "auto", at: "2026-10-30" });
    expect(showTag(w, age)).toBe(true);
    expect(readingTag(age)).toBe("自动 10-30");
    expect(followsPer10kReading(w, emptyManual())).toMatchObject({ at: "2026-11-06" });
  });

  it("快照里没有才用手填；播放为 0 的快照不拿来算；什么都没有 → null", () => {
    const w = work("dy@3", "douyin", pub, [snap("2026-11-06", 0, { follows: 0 })]);
    const m = { ...emptyManual(), works: { "dy@3": { follows: 3, views: 1000, age31: 55, at: "2026-11-06" } } };
    expect(followsPer10kReading(w, m)).toEqual({ value: 30, from: "manual", at: "2026-11-06" });
    const age = age31Reading(w, m)!;
    expect(age).toEqual({ value: 55, from: "manual", at: "2026-11-06" });
    expect([readingTag(age), showTag(w, age)]).toEqual(["手填 11-06", true]);
    expect(followsPer10kReading(w, emptyManual())).toBeNull();
    expect(age31Reading(w, emptyManual())).toBeNull();
  });

  it("CSV 导入的快照标「导入」，总挂来源", () => {
    const w = work("dy@4", "douyin", pub, [snap("2026-11-06", 2000, { follows: 4 }, "csv")]);
    const f = followsPer10kReading(w, emptyManual())!;
    expect([f.from, readingTag(f), showTag(w, f)]).toEqual(["import", "导入 11-06", true]);
  });

  it("新定位验收：自动和手填混着取中位数，说明写清各几条；都没有写原因", () => {
    const nov = (k: string, snaps: ReturnType<typeof snap>[]) => row(k, k, [work(k, "douyin", "2026-11-05T02:00:00Z", snaps)]);
    const a1 = nov("a1", [snap("2026-11-06", 900, { age31Plus: 60 })]), a2 = nov("a2", [snap("2026-11-06", 800)]);
    const b1 = nov("b1", [snap("2026-11-06", 2000, { follows: 6 })]);
    const m = emptyManual();
    m.works.a1 = { pillar: "A" }; m.works.a2 = { pillar: "A", age31: 50, at: "2026-11-06" }; m.works.b1 = { pillar: "B" };
    const s = positionStats([a1, a2, b1], m, NOV6);
    expect(s.aAge).toEqual({ value: 55, met: true, sub: "A 拆作业 2 条，2 条有 31 岁+（自动 1、手填 1）" });
    expect(s.bc).toEqual({ value: 30, met: true, sub: "B、C 1 条，1 条有涨粉（自动 1）" });
    m.works.a2 = { pillar: "A" };
    expect(positionStats([a2], m, NOV6).aAge.sub).toBe("A 拆作业 1 条，都还没有 31 岁+（回流没抓到的可以手填）");
    expect(positionStats([], emptyManual(), NOV6).aAge.sub).toBe("还没有标 A 拆作业的作品，0 条");
  });

  it("给总编辑的文字：回流的数注明「自动」，手填的注明「手填」", () => {
    const w = work("dy@auto", "douyin", "2026-11-02T10:00:00Z", [snap("2026-11-03", 3000), snap("2026-11-06", 8347, { follows: 41, age31Plus: 59.39 })], "auto1");
    const rs = [row("auto1", "auto1", [w])];
    const base = baseline(rs, "douyin");
    const t = chiefText("douyin", recentItems(rs, "douyin", base, null), base, tierGroups(rs, "douyin", base), emptyManual());
    expect(t.split("\n").find((l) => l.includes("「auto1」"))).toMatch(/每万播涨粉 49\.1（自动 11-06） \| 31 岁\+ 59\.4%（自动 11-06）$/);
  });
});

describe("O.90 新定位小标签和进度条", () => {
  it("进度 = 数值 ÷ 目标，上限 100%，没样本 0；线索取两项比例的较小值", () => {
    expect(goalProgress({ value: 4000, sub: "", met: false }, 8000)).toBe(0.5);
    expect(goalProgress({ value: 12000, sub: "", met: true }, 8000)).toBe(1);
    expect(goalProgress({ value: null, sub: "", met: null }, 8000)).toBe(0);
    expect(leadsProgress({ company: 2, coop: 1, weeks: 1, thisWeek: true, met: false })).toBeCloseTo(0.4);
    expect(leadsProgress({ company: 9, coop: 1, weeks: 1, thisWeek: true, met: false })).toBe(0.5);
    expect(leadsProgress({ company: 0, coop: 0, weeks: 0, thisWeek: false, met: null })).toBe(0);
  });
  it("还早写发了几条 + 露在外面的提醒；到验收日写达标几项、不再催", () => {
    const s = positionStats([], emptyManual(), NOV6);
    expect(positionBadge(s)).toBe("还早 · 发了 0 条");
    expect(positionAlerts(s)).toEqual(["线索还没开始记"]);
    const due = positionStats([], emptyManual(), Date.parse("2026-12-04T04:00:00Z"));
    expect(positionBadge(due)).toBe("到验收日 · 达标 0 项");
    expect(positionAlerts(due)).toEqual([]);
  });
});
