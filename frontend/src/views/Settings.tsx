/**
 * 设置中心（P2 spec §5.3 重排）：
 *
 *   「运营平台」= 勾哪些平台、开哪几条生产线；
 *   「模型」= 只放模型那把钥匙（端点表 / 主端点 / 备用 / 岗位）；
 *   「本机」= 更新、存储、A-roll 来源、剪映、语音转写、工作区、知识库、更多页面入口；
 *   「接入更多」= 全部可选接入，各自写明解锁什么、不配会怎样、现在什么状态；
 *   「数据回流」= 导入 CSV / 公众号拉取 / 自动回流开关（数据页规格 §G.42 从数据页挪来）。
 *
 * 不新增路由（spec §10 第 13 条）：标签是 `Route.tab`，「去设置」的深链能直接落到
 * 对应的页，浏览器前进后退不会掉进一个没有导航的孤岛。
 */
import { useEffect, useState, type ReactNode } from "react";
import { requestDockCollapsed } from "../chat/dock-prefs";
import { HostsCard } from "./onboarding/HostsCard";
import { invoke } from "../transport";
import { toast, openDialog } from "../ui";
import { Section } from "./settings-kit";
import { EngineSection } from "./SettingsEngine";
import { SettingsStorage } from "./SettingsStorage";
import { SettingsJianying } from "./SettingsJianying";
import { SettingsArollSources } from "./SettingsArollSources";
import { SettingsAsr } from "./SettingsAsr";
import { Integrations } from "./Integrations";
import { SettingsPublishGate } from "./SettingsPublishGate";
import { SettingsVoice } from "./SettingsVoice";
import { SettingsData } from "./SettingsData";
import { SettingsUpdate } from "./SettingsUpdate";
import { CreatorSettings } from "./CreatorSettings";
import { SettingsPlatforms } from "./SettingsPlatforms";
import type { Route } from "../routes";

export type SettingsTab = "platforms" | "models" | "local" | "integrations" | "data";

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: "platforms", label: "运营平台" },
  { id: "models", label: "模型" },
  { id: "local", label: "本机" },
  { id: "integrations", label: "接入更多" },
  { id: "data", label: "数据回流" },
];

/** 从主导航收进来的几页（看板规格 §27）：路由照旧，入口在这里 */
const MORE_PAGES: Array<{ view: "inbox" | "calibration" | "playbooks" | "logs" | "library"; label: string; note: string }> = [
  { view: "inbox", label: "灵感收件箱", note: "随手记、转发进来的碎片" },
  { view: "calibration", label: "品牌校准", note: "口吻、受众、写作规则" },
  { view: "playbooks", label: "写作手册", note: "体裁手册与团队技能：AI 照着什么干活" },
  { view: "logs", label: "任务日志", note: "AI 做过的每一件事" },
  { view: "library", label: "素材库", note: "图片、视频、参考文件" },
];

function MorePages(props: { nav: (route: Route) => void }) {
  return <Section title="更多" status="" on>
    {MORE_PAGES.map((p) => <div key={p.view} className="row">
      <span className="row-title">{p.label} <span className="muted">· {p.note}</span></span>
      <button onClick={() => props.nav({ view: p.view })}>打开</button>
    </div>)}
  </Section>;
}

/** Load optional services on first expansion. Keep unsaved fields intact when collapsed. */
function OptionalSettings({ label, children }: { label: string; children: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  return <details className="cs-fold cs-area" onToggle={event => { if (event.currentTarget.open) setLoaded(true); }}>
    <summary>{label}</summary>
    {loaded && children}
  </details>;
}

export function Settings(props: { tab?: SettingsTab; onTab?: (tab: SettingsTab) => void; nav?: (route: Route) => void }) {
  useEffect(() => requestDockCollapsed(), []);
  const [local, setLocal] = useState<SettingsTab>();
  const tab = props.tab ?? (props.nav && props.onTab ? undefined : local);
  const setTab = (next: SettingsTab) => {
    setLocal(next);
    props.onTab?.(next);
  };
  const [kb, setKb] = useState<{ dir: string; count: number } | null>(null);
  const [ws, setWs] = useState<{ active: string; workspaces: Array<{ id: string; name: string }> } | null>(null);

  const load = async () => {
    const [kr, wr] = await Promise.all([invoke("knowledge:status"), invoke("workspace:list")]);
    if (kr.ok) setKb((kr as unknown as { data: typeof kb }).data);
    if (wr.ok) {
      const w = wr as unknown as { active?: string; workspaces?: Array<{ id: string; name: string }>; data?: { active: string; workspaces: Array<{ id: string; name: string }> } };
      setWs(w.data ?? { active: w.active ?? "default", workspaces: w.workspaces ?? [] });
    }
  };
  useEffect(() => {
    if (tab === "local") void load();
  }, [tab]);

  if (!tab) return <div className="settings">
    <h2 className="serif">设置</h2>
    <CreatorSettings open={setTab} nav={props.nav} />
  </div>;

  return (
    <div className="settings">
      <button className="btn-ghost cs-back" onClick={() => { setLocal(undefined); props.nav?.({ view: "settings" }); }}>← 常用设置</button>
      <nav className="set-tabs" aria-label="设置详情">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "nav-on" : ""} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "platforms" && <SettingsPlatforms />}
      {tab === "data" && <SettingsData />}
      {tab === "integrations" && <>
        <HostsCard />
        <OptionalSettings label="发布规则和封面比例"><SettingsPublishGate /></OptionalSettings>
        <OptionalSettings label="配音"><SettingsVoice /></OptionalSettings>
        <OptionalSettings label="订阅、公众号、后台生图和收件箱"><Integrations /></OptionalSettings>
      </>}
      {tab === "models" && <EngineSection />}
      {tab === "local" && (
        <>
          {props.nav && <MorePages nav={props.nav} />}
          <SettingsUpdate />
          <SettingsStorage />
          <SettingsArollSources />
          <SettingsJianying />
          <SettingsAsr />

          <Section title="工作区" status={ws ? `当前 ${ws.workspaces.find((w) => w.id === ws.active)?.name ?? ws.active}` : ""} on>
            <p className="muted">一人多 IP：每个工作区是独立编辑部（定位/灵感/稿件/画像全隔离）。</p>
            {ws?.workspaces.map((w) => (
              <div key={w.id} className="row">
                <span className="mono pri">{w.id === ws.active ? "当前" : ""}</span>
                <span className="row-title">{w.name}</span>
                {w.id !== ws.active && (
                  <button
                    onClick={async () => {
                      const r = await invoke("workspace:switch", { id: w.id });
                      if (!r.ok) return toast(r.error ?? "切换失败");
                      toast("已切换——刷新页面加载该编辑部");
                      window.location.reload();
                    }}
                  >
                    切换
                  </button>
                )}
              </div>
            ))}
            <div className="set-save">
              <button
                onClick={async () => {
                  const v = await openDialog({
                    title: "新建工作区",
                    body: "每个工作区是独立编辑部——定位、灵感、稿件、画像全部隔离。创建后自动切换过去。",
                    fields: [{ key: "name", label: "名称", placeholder: "如：Muse 公众号", required: true }],
                    confirmLabel: "创建并切换",
                  });
                  if (!v) return;
                  const r = await invoke("workspace:create", { name: v.name.trim() });
                  if (!r.ok) return toast(r.error ?? "创建失败");
                  toast("已创建并切换——刷新加载");
                  window.location.reload();
                }}
              >
                ＋新建工作区
              </button>
            </div>
          </Section>

          <Section title="知识库" status={kb ? `${kb.count} 个文件` : ""} on={(kb?.count ?? 0) > 0}>
            <p className="muted">把你的笔记/干货文档（.md/.txt）放进 {kb?.dir ?? "…"}，生成时自动检索注入。</p>
          </Section>
        </>
      )}
    </div>
  );
}
