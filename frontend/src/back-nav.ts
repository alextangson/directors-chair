/**
 * 稿件页 / 主题页的「← 返回」：从工作台内部进来的就退一格浏览器历史（管线的筛选、展开、滚动都还在），
 * 直接打开链接进来的才跳到兜底页（内容管线）。来处记在 history.state 里，刷新也不丢。
 */
import { parseRouteHash, type Route } from "./routes";

export type NavState = { ac: 1; from: string };

/** 只认我们自己推进去的 state；别的东西（null、旧版本推的 null、第三方）一律当「不知道从哪来」 */
export function readOrigin(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const s = state as Partial<NavState>;
  return s.ac === 1 && typeof s.from === "string" ? s.from : null;
}

/** 来处的路由；不知道就是 null（调用方用兜底页） */
export function originRoute(state: unknown): Route | null {
  const from = readOrigin(state);
  return from === null ? null : parseRouteHash(from);
}

export function backLabel(state: unknown): string {
  const from = originRoute(state);
  if (!from || from.view === "pipeline") return "← 内容管线";
  if (from.view === "board") return "← 首页";
  if (from.view === "report") return "← 数据";
  return "← 返回";
}

/** 稿件 / 主题页顶栏高亮：只有从首页进来才亮「首页」，其余都亮「内容管线」 */
export function detailNav(state: unknown): "board" | "pipeline" {
  return originRoute(state)?.view === "board" ? "board" : "pipeline";
}

let backing = false;
if (typeof window !== "undefined") window.addEventListener("popstate", () => { backing = false; });

/** 连点两下不能退两格：一次退格在路上时后面的点击都吞掉，popstate 到了才放开 */
export function goBack(navigate: (r: Route) => void, fallback: Route, h: History = window.history): void {
  if (backing) return;
  if (readOrigin(h.state) !== null) {
    backing = true;
    // 兜底：万一 popstate 没来（极少见），一会儿后放开，别让按钮永久失灵
    setTimeout(() => { backing = false; }, 1500);
    h.back();
    return;
  }
  navigate(fallback);
}

/** 测试用：重置「退格在路上」 */
export function resetBackGuard(): void {
  backing = false;
}
