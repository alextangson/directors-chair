import { useEffect, useState } from "react";
import { invoke } from "../transport";
import type { Route } from "../routes";
import { PlatformLogo } from "../components/PlatformLogo";
import { SEAT_CHOICES } from "../lib";
import type { SettingsTab } from "./Settings";
import { AccountSchedule, type CreatorSettings as SettingsData } from "./AccountSchedule";
import { loadConnect } from "./onboarding/connect-api";
import "./creator-settings.css";

export function CreatorSettings({ open, nav }: { open: (tab: SettingsTab) => void; nav?: (r: Route) => void }) {
  const [platforms, setPlatforms] = useState<string[]>();
  const [settings, setSettings] = useState<SettingsData>();
  const [hosts, setHosts] = useState("正在检查连接…");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    void loadConnect().then(reply => {
      if (!current) return;
      if (!reply.ok || !Array.isArray(reply.data.hosts)) return setHosts("暂时无法检查连接");
      const connected = reply.data.hosts.filter(h => h.connected);
      const chosen = reply.data.writingHost ?? reply.data.writers?.[0];
      const lead = connected.find(h => h.host === chosen);
      if (chosen && !lead) return setHosts("默认助手未连接，请检查连接");
      if (lead) return setHosts(lead.label + " 已连接 · 默认接收创作任务");
      setHosts(connected.length ? connected.map(h => h.label).join("、") + " 已连接" : "还没有连接桌面助手");
    });
    void Promise.all([invoke("onboarding:status"), invoke("settings:creator_get")]).then(([profile, creator]) => {
      if (!current) return;
      const list = ((profile.data ?? profile) as { platforms?: string[] }).platforms;
      if (profile.ok && Array.isArray(list)) setPlatforms(list);
      const data = creator.ok ? creator.data as SettingsData | undefined : undefined;
      if (data && Array.isArray(data.rules)) setSettings(data);
      if (!profile.ok || !Array.isArray(list)) setError(profile.error ?? "暂时读不到已选平台");
      else if (!data || !Array.isArray(data.rules)) setError(creator.error ?? "暂时读不到账号排期");
    });
    return () => { current = false; };
  }, [attempt]);

  return <div className="creator-settings">
    <section aria-labelledby="cs-publish">
      <h3 className="serif" id="cs-publish">发布安排</h3>
      <div className="cs-sheet">
        <div className="cs-line">
          <div>
            <h4>默认平台</h4>
            {platforms?.length ? <div className="cs-logos">
              {platforms.map(id => {
                const label = SEAT_CHOICES.find(c => c.id === id)?.label ?? id;
                return <span key={id}><PlatformLogo id={id} label={label} size={22} />{label}</span>;
              })}
            </div> : <p>{platforms ? "选择新内容要发的平台" : error ? "未能读取" : "正在读取…"}</p>}
          </div>
          <button onClick={() => open("platforms")}>选择平台</button>
        </div>
        {error ? <div className="cs-line"><p role="alert">{error}</p><button onClick={() => setAttempt(v => v+1)}>重试</button></div>
          : settings && platforms && <AccountSchedule settings={settings} platforms={platforms} onSaved={setSettings} />}
      </div>
    </section>
    <section aria-labelledby="cs-work">
      <h3 className="serif" id="cs-work">创作偏好</h3>
      <div className="cs-sheet">
        <div className="cs-line">
          <div><h4>创作工具</h4>
            <p>{hosts}</p>
            <p>{settings ? (settings.geminiInstalled ? "本机已安装 Gemini，可用于写稿、配乐和深度调研。" : "本机未找到 Gemini 工具。") : ""}</p>
          </div><button onClick={() => open("integrations")}>管理连接</button>
        </div>
        {nav && <div className="cs-line"><div><h4>写给谁，怎么说</h4>
          <p>受众、个人口吻和写作禁忌</p></div>
          <button onClick={() => nav({ view: "calibration" })}>调整风格</button></div>}
        <details className="cs-flow">
          <summary>写稿和剪辑时，哪些事由我确认？</summary>
          <ol>
            <li>你选立意和开头，Gemini 写初稿。复杂问题再做深度调研，需要第二意见时请 Claude 看。定稿由你确认。</li>
            <li>转录后先给你看保留的主旨和封面文字。你选字时继续剪片。</li>
            <li>你分别确认横竖封面和成片。登记完成后，按账号核对空档，已有授权覆盖的内容不再重复问。</li>
          </ol>
        </details>
      </div>
    </section>
    <details className="cs-more"><summary>更多设置</summary>
      <div className="cs-sheet">
        <button onClick={() => open("local")}>本机和资料库<span>原片目录、转写、更新、切换工作区</span></button>
        <button onClick={() => open("data")}>数据回流<span>导入作品表现，管理数据同步</span></button>
        <button onClick={() => open("models")}>后台模型<span>仅在使用后台写稿或审稿时配置</span></button>
        {nav && <button onClick={() => nav({ view: "logs" })}>任务日志<span>查看运行详情与异常</span></button>}
      </div>
    </details>
  </div>;
}
