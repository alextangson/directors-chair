/**
 * 双区壳(frontend-v2 A/B/C 期):主区 + 总编辑常驻右栏。
 * 原生视图:工作台/看板/编辑器/校准中心/数据回流/设置;素材库回 vanilla(D 期前迁)。
 */
import { CHIEF_PREFILL_EVENT } from "./views/hand-off";
import { useEffect, useRef, useState } from "react";
import { Home } from "./views/Home";
import { Pipeline } from "./views/Pipeline";
import { TopicPage } from "./views/TopicMatrix";
import { Editor } from "./views/Editor";
import { TopicNavigator } from "./views/TopicNavigator";
import { Calibration } from "./views/Calibration";
import { Settings } from "./views/Settings";
import { ReportView } from "./views/Report";
import { Library } from "./views/Library";
import { Logs } from "./views/Logs";
import { Playbooks } from "./views/Playbooks";
import { Campaigns } from "./views/Campaigns";
import { Inbox } from "./views/Inbox";
import { OnboardingGate } from "./views/onboarding/OnboardingGate";
import { loadConnect, shouldOnboard } from "./views/onboarding/connect-api";
import { EngineDot } from "./views/EngineBanner";
import { PreferenceBanner } from "./views/PreferenceBanner";
import { ChatDock } from "./chat/ChatDock";
import {
  DOCK_PAGE_EVENT, DOCK_WIDTH_DEFAULT, clampDockWidth, readDockOpen, readDockWidth, requestDockCollapsed, writeDockOpen, writeDockWidth,
} from "./chat/dock-prefs";
import { ToastHost, DialogHost } from "./ui";
import { UpdateResultDialog } from "./views/update/UpdateResultDialog";
import { newIdea } from "./new-idea";
import { invoke } from "./transport";
import { useRevisionFocus } from "./revision";
import { useAppRoute } from "./use-route";
import { backLabel, detailNav, goBack } from "./back-nav";
import type { Route } from "./routes";

export type { Route, EditorPanel } from "./routes";

/**
 * 主导航（管线重规划第 3 期）：首页「今天」/ 内容管线 / 设置；「数据」先放在设置后面，第 6 期首页接住它的动作后再去掉。
 * 旧看板已由内容管线取代（拖动、回收站、新想法、再找选题都在那边）；首页仍沿用 board 这个路由名，旧书签照常进首页。
 * 灵感收件箱、品牌校准、任务日志、素材库收进设置页，增长不露出但路由保留。
 */
const PRIMARY_NAV: Array<{ view: Route["view"]; label: string }> = [
  { view: "board", label: "首页" },
  { view: "pipeline", label: "内容管线" },
  { view: "settings", label: "设置" },
  { view: "report", label: "数据" },
];

export function App() {
  const [route, setRoute] = useAppRoute();
  const [gate, setGate] = useState<"checking" | "onboarding" | "ready">("checking");
  // 总编辑默认展开(设计 §Phase 3):对话是控制面,藏起来的控制面等于没有。
  // 只翻转「没表态」那一支——手动收起过的老用户(存了 "0")照旧收起。
  const [dockOpen, setDockOpen] = useState(readDockOpen);
  const [dockWidth, setDockWidth] = useState(readDockWidth);
  // 增长面板选中的活动:随本轮 chat:turn 上报,总编辑才知道「这个活动」指谁
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const focus = useRevisionFocus();
  const IN_SETTINGS = new Set(["inbox", "calibration", "playbooks", "logs", "library", "campaigns"]);
  const detail = route.view === "editor" || route.view === "topic";
  const active = detail ? detailNav(window.history.state) : IN_SETTINGS.has(route.view) ? "settings" : route.view;
  const boardRoute = route.view === "topic" || route.view === "pipeline";
  // 内容管线第一次打开后常驻（隐藏而不卸载），回来时筛选、展开、滚动都还在
  const [pipelineSeen, setPipelineSeen] = useState(route.view === "pipeline");
  if (route.view === "pipeline" && !pipelineSeen) setPipelineSeen(true);
  const back = () => goBack(setRoute, { view: "pipeline" });
  const label = detail ? backLabel(window.history.state) : "";

  useEffect(() => {
    if (focus) setDockOpen(true);
  }, [focus]);

  // 「交给总编辑写」：打开右侧总编辑（输入框由 ChatDock 自己填）
  useEffect(() => {
    const on = () => setDockOpen(true);
    window.addEventListener(CHIEF_PREFILL_EVENT, on);
    return () => window.removeEventListener(CHIEF_PREFILL_EVENT, on);
  }, []);

  // 剪辑看板默认收起总编辑（不改存下的偏好）；离开看板回到偏好
  useEffect(() => {
    const onPage = (e: Event) => setDockOpen((e as CustomEvent<{ collapsed: boolean }>).detail.collapsed ? false : readDockOpen());
    window.addEventListener(DOCK_PAGE_EVENT, onPage);
    return () => window.removeEventListener(DOCK_PAGE_EVENT, onPage);
  }, []);

  // 数据页默认收起总编辑（§28）；看板自己发同一个信号。必须排在监听之后：
  // 直接刷新在数据页时，先发信号后挂监听，信号就丢了
  useEffect(() => (route.view === "report" ? requestDockCollapsed() : undefined), [route.view]);

  /** 拖拽收尾：松手/被打断都走这里——释放捕获 + 把当前宽度记下来 */
  const endDrag = (el: HTMLElement, pointerId: number) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    writeDockWidth(dockWidth);
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      // 引导出现的条件（onboarding-connect §2.1）：没配引擎、没接任何宿主、没点过「先不配」
      const [r, connect] = await Promise.all([invoke("settings:get"), loadConnect()]);
      if (!alive) return;
      const data = r.ok ? (r.data as { configured?: boolean } | undefined) : undefined;
      setGate(data?.configured === false && shouldOnboard(false, connect) ? "onboarding" : "ready");
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (gate === "checking") {
    return (
      <div className="onboard">
        <span className="mono muted">正在准备…</span>
      </div>
    );
  }
  if (gate === "onboarding") {
    return <OnboardingGate onDone={() => setGate("ready")} onOpenSettings={() => { setGate("ready"); setRoute({ view: "settings", tab: "models" }); }} />;
  }

  return (
    <div className={boardRoute ? "shell shell-board" : route.view === "editor" ? "shell shell-editor" : "shell"}>
      <header className="topbar">
        <span
          className="brand serif"
          role="button"
          tabIndex={0}
          title="回到首页"
          onClick={() => setRoute({ view: "board" })}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.nativeEvent.isComposing) setRoute({ view: "board" });
          }}
        >
          导演椅
        </span>
        <nav className="topnav">
          {PRIMARY_NAV.map((n) => (
            <button key={n.view} className={active === n.view ? "nav-on" : ""} onClick={() => setRoute({ view: n.view } as Route)}>
              {n.label}
            </button>
          ))}
          <span className="topnav-spacer" />
          <EngineDot onSettings={() => setRoute({ view: "settings", tab: "models" })} />
          <button className="nav-cta" onClick={() => void newIdea()}>＋新想法</button>
        </nav>
      </header>
      <PreferenceBanner />
      <div className="body">
        <main className={boardRoute ? "main main-board" : "main"}>
          {route.view === "board" && (
            <Home
              {...(route.inbox ? { inbox: route.inbox } : {})}
              {...(route.inboxTypes ? { inboxTypes: route.inboxTypes } : {})}
              openPipeline={() => setRoute({ view: "pipeline" })}
              openEditor={(id) => setRoute({ view: "editor", id })}
              openData={() => setRoute({ view: "report" })}
            />
          )}
          {pipelineSeen && (
            <div style={{ display: route.view === "pipeline" ? "contents" : "none" }}>
              <Pipeline active={route.view === "pipeline"} openEditor={(id) => setRoute({ view: "editor", id })} openTopic={(key) => setRoute({ view: "topic", key })} />
            </div>
          )}
          {route.view === "topic" && (
            <TopicPage atomKey={route.key} back={back} backLabel={label} openEditor={(id) => setRoute({ view: "editor", id })} />
          )}
          {route.view === "editor" && (
            <Editor
              key={route.id}
              id={route.id}
              {...(route.panel ? { panel: route.panel } : {})}
              back={back}
              backLabel={label}
              context={<TopicNavigator
                contentId={route.id}
                openTopic={(key) => setRoute({ view: "topic", key })}
                openEditor={(id) => setRoute({ view: "editor", id })}
              />}
            />
          )}
          {route.view === "calibration" && <Calibration />}
          {route.view === "report" && (
            <ReportView openEditor={(id) => setRoute({ view: "editor", id })} openSettings={() => setRoute({ view: "settings", tab: "data" })} />
          )}
          {route.view === "library" && <Library />}
          {route.view === "logs" && <Logs />}
          {route.view === "playbooks" && <Playbooks />}
          {route.view === "campaigns" && <Campaigns onSelect={setCampaignId} />}
          {route.view === "inbox" && <Inbox nav={setRoute} />}
          {route.view === "settings" && (
            <Settings {...(route.tab ? { tab: route.tab } : {})} onTab={(tab) => setRoute({ view: "settings", tab })} nav={setRoute} />
          )}
        </main>
        {/* 收起时用 CSS 隐藏而不是卸载——卸载会丢掉正在进行的对话 */}
        <aside
          className={dockOpen ? "dock" : "dock dock-collapsed"}
          style={{ "--dock-w": `${dockWidth}px` } as React.CSSProperties}
        >
          {/* 左缘拖拽改宽(320–560,记忆);双击回默认。指针事件 + setPointerCapture,不引依赖 */}
          <div
            className="dock-resizer"
            role="separator"
            aria-label="拖动调整总编辑栏宽度（双击恢复默认）"
            title="拖动调整宽度 · 双击恢复默认"
            onPointerDown={(e) => {
              e.preventDefault(); // 不让拖拽顺手把正文选中一片
              dragRef.current = { startX: e.clientX, startWidth: dockWidth };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const drag = dragRef.current;
              if (!drag) return;
              // 栏在右侧:往左拖 = 变宽
              setDockWidth(clampDockWidth(drag.startWidth + (drag.startX - e.clientX)));
            }}
            // pointercancel 也要收尾——否则被系统打断的一次拖拽会让「没按住也跟着鼠标动」
            onPointerUp={(e) => endDrag(e.currentTarget, e.pointerId)}
            onPointerCancel={(e) => endDrag(e.currentTarget, e.pointerId)}
            onDoubleClick={() => {
              setDockWidth(DOCK_WIDTH_DEFAULT);
              writeDockWidth(DOCK_WIDTH_DEFAULT);
            }}
          />
          <ChatDock
            contentContext={route.view === "editor" ? { contentId: route.id } : undefined}
            view={{ route: route.view === "topic" ? "board" : route.view, ...(route.view === "campaigns" && campaignId ? { campaignId } : {}) }}
            nav={setRoute}
            open={dockOpen}
          />
        </aside>
        <button
          className={dockOpen ? "dock-rail on" : "dock-rail"}
          title={dockOpen ? "收起总编辑" : "展开总编辑"}
          onClick={() => {
            setDockOpen((open) => {
              writeDockOpen(!open);
              return !open;
            });
          }}
        >
          {dockOpen ? "›" : "总编辑"}
        </button>
      </div>
      <ToastHost />
      <DialogHost />
      <UpdateResultDialog />
    </div>
  );
}
