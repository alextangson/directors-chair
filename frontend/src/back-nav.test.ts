// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { backLabel, detailNav, goBack, originRoute, resetBackGuard } from "./back-nav";

const fakeHistory = (state: unknown) => ({ state, back: vi.fn() }) as unknown as History & { back: ReturnType<typeof vi.fn> };

afterEach(() => resetBackGuard());

describe("返回按钮的来处", () => {
  it.each([
    [{ ac: 1, from: "#/pipeline" }, "← 内容管线", "pipeline"],
    [{ ac: 1, from: "#/board" }, "← 首页", "board"],
    [{ ac: 1, from: "#/" }, "← 首页", "board"],
    [{ ac: 1, from: "#/report" }, "← 数据", "pipeline"],
    [{ ac: 1, from: "#/editor/a" }, "← 返回", "pipeline"],
    [{ ac: 1, from: "#/topic/t-1" }, "← 返回", "pipeline"],
    [null, "← 内容管线", "pipeline"],
    [{ from: "#/board" }, "← 内容管线", "pipeline"],
  ])("state %j → %s，顶栏亮 %s", (state, label, nav) => {
    expect(backLabel(state)).toBe(label);
    expect(detailNav(state)).toBe(nav);
  });

  it("旧深链照旧解析", () => {
    expect(originRoute({ ac: 1, from: "#/board?card=c1" })).toEqual({ view: "editor", id: "c1" });
    expect(originRoute({ ac: 1, from: "#/dashboard" })).toEqual({ view: "board" });
  });
});

describe("goBack", () => {
  it("工作台里进来的：退一格历史，不另推新页", () => {
    const h = fakeHistory({ ac: 1, from: "#/pipeline" });
    const nav = vi.fn();
    goBack(nav, { view: "pipeline" }, h);
    expect(h.back).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
  });

  it("直接打开链接进来的：去兜底页", () => {
    const h = fakeHistory(null);
    const nav = vi.fn();
    goBack(nav, { view: "pipeline" }, h);
    expect(h.back).not.toHaveBeenCalled();
    expect(nav).toHaveBeenCalledWith({ view: "pipeline" });
  });

  it("连点两下只退一格；popstate 到了才放开", () => {
    const h = fakeHistory({ ac: 1, from: "#/pipeline" });
    goBack(vi.fn(), { view: "pipeline" }, h);
    goBack(vi.fn(), { view: "pipeline" }, h);
    expect(h.back).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new PopStateEvent("popstate"));
    goBack(vi.fn(), { view: "pipeline" }, h);
    expect(h.back).toHaveBeenCalledTimes(2);
  });
});
