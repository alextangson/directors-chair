// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CreatorSettings } from "./CreatorSettings";

const { invoke, loadConnect } = vi.hoisted(() => ({ invoke: vi.fn(), loadConnect: vi.fn() }));
vi.mock("../transport", () => ({ invoke }));
vi.mock("./onboarding/connect-api", () => ({ loadConnect }));

let root: Root, el: HTMLDivElement;
const open = vi.fn(), nav = vi.fn();
const ready = { revision: "r1", rules: [], geminiInstalled: true };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  loadConnect.mockResolvedValue({ ok: true, data: { hosts: [{ host: "claude", label: "Claude", connected: true }, { host: "codex", label: "Codex", connected: true }], writers: ["codex", "claude"] } });
  invoke.mockImplementation(async (name, args) => {
    if (name === "onboarding:status") return { ok: true, data: { platforms: ["douyin", "wechat_video", "youtube"] } };
    if (name === "settings:creator_get") return { ok: true, data: ready };
    if (name === "settings:schedule_set") return { ok: true, data: { rules: args.rules, revision: "r2" } };
    throw new Error("Unexpected call " + name);
  });
  el = document.createElement("div"); document.body.appendChild(el); root = createRoot(el);
});
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
const render = async () => { await act(async () => root.render(createElement(CreatorSettings, { open, nav }))); };
const click = async (s: string) => {
  const button = [...el.querySelectorAll("button")].find(b => b.textContent?.startsWith(s));
  expect(button, s).toBeDefined();
  await act(async () => button!.click());
};
const type = async (value: string) => {
  const input = el.querySelector("input[placeholder]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("常用设置", () => {
  it("首页只读创作所需信息，进阶设置收起，平台、连接和口吻能直接打开", async () => {
    await render();
    expect(invoke.mock.calls.map(c => c[0])).toEqual(["onboarding:status", "settings:creator_get"]);
    expect(el.textContent).toContain("Codex 已连接 · 默认接收「开始写」");
    expect(el.textContent).toContain("在工作台点「定了」");
    expect(el.textContent).not.toMatch(/Gemini 写初稿|旧版比稿/);
    expect(el.textContent).toContain("本机已安装 Gemini");
    expect(el.querySelector("details.cs-more")?.hasAttribute("open")).toBe(false);
    await click("选择平台"); await click("管理连接"); await click("调整风格");
    expect(open.mock.calls).toEqual([["platforms"], ["integrations"]]);
    expect(nav).toHaveBeenCalledWith({ view: "calibration" });
  });

  it("按服务返回的写稿助手顺序显示，剪辑不指定写稿人", async () => {
    loadConnect.mockResolvedValueOnce({ ok: true, data: {
      hosts: [{ host: "codex", label: "Codex", connected: true }, { host: "claude", label: "Claude", connected: true }],
      writers: ["claude", "codex"],
    } });
    await render();
    expect(el.textContent).toContain("Claude 已连接 · 默认接收「开始写」");
    expect(el.textContent).toContain("你选字时继续剪片");
  });

  it("读取原生日期与时间，跨平台保存后回读，再单独移除一个时段", async () => {
    await render(); await click("设置时段");
    const boxes = el.querySelectorAll<HTMLInputElement>(".cs-choices input");
    expect(boxes).toHaveLength(2);
    await act(async () => boxes[1].click());
    await type("  测试  ");
    const cadence = el.querySelector("select")!;
    await act(async () => { cadence.value = "alternate"; cadence.dispatchEvent(new Event("change", { bubbles: true })); });
    el.querySelector<HTMLInputElement>('input[name="time"]')!.value = "18:05";
    el.querySelector<HTMLInputElement>('input[name="start"]')!.value = "2026-12-20";
    await click("保存时段");
    const rows = invoke.mock.calls.at(-1)![1].rules;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ time: "18:05", account: "测试", cadence: "alternate", start: "2026-12-20", timezone: "Asia/Shanghai" });
    expect(el.querySelectorAll(".cs-time")).toHaveLength(2);
    await click("修改"); await click("移除时段");
    expect(el.textContent).toContain("已在平台定时的作品不受影响");
    await click("确认移除");
    expect(invoke.mock.calls.at(-1)).toEqual(["settings:schedule_set", { rules: [rows[1]], revision: "r2" }]);
    expect(el.querySelectorAll(".cs-time")).toHaveLength(1);
  });

  it("连接和排期读失败给出重试，写入失败保留表单", async () => {
    loadConnect.mockResolvedValueOnce({ ok: false });
    invoke.mockResolvedValueOnce({ ok: true, data: { platforms: ["douyin"] } }).mockResolvedValueOnce({ ok: false, error: "读取失败" });
    await render();
    expect(el.textContent).toContain("暂时无法检查连接");
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("读取失败");
    await click("重试"); await click("设置时段");
    await type("测试");
    el.querySelector<HTMLInputElement>('input[name="time"]')!.value = "12:45";
    invoke.mockResolvedValueOnce({ ok: false, error: "排期或工作区已变化" });
    await click("保存时段");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("排期或工作区已变化");
    expect(el.querySelector<HTMLInputElement>('input[name="time"]')?.value).toBe("12:45");
    expect(el.querySelector(".cs-time")).toBeNull();
  });
});
