/**
 * 设置 · 接入更多 ·「宿主」（onboarding-connect §3）：每个宿主一行——接上 / 断开 / 状态。
 * 与引导页、`autocrew connect` 同一套实现；令牌值不进这个组件。
 * 下面另列全部命名令牌（含三家宿主自己的和 dsh），每把都能单独撤销。
 */
import { useEffect, useState } from "react";
import { invoke } from "../../transport";
import { confirmDialog, toast } from "../../ui";
import { relativeTime } from "../engine-lib";
import { hostLabel } from "../host-badge";
import { asResult, connectHost, disconnectHost, loadConnect, setWritingHost, type ConnectResult, type HostId, type HostStatus } from "./connect-api";

interface TokenView { host: string; createdAt: string; lastUsedAt?: string }

function HostRow(props: { h: HostStatus; reload: () => void; isDefault: boolean; canDefault: boolean }) {
  const { h } = props;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConnectResult | null>(null);
  const act = async (verb: "connect" | "disconnect") => {
    if (busy) return;
    if (verb === "disconnect") {
      const ok = await confirmDialog({
        title: `断开 ${h.label}？`,
        body: `会从 ${h.label} 的配置里删掉导演椅（先留备份），并撤销它的令牌：它正在做的事会当场断掉，之后再调用会被拒绝。想再接回来点「接上」就行。`,
        confirmLabel: "断开",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    const r = asResult(h.host, verb === "connect" ? await connectHost(h.host) : await disconnectHost(h.host));
    setBusy(false);
    setResult(r);
    props.reload();
  };
  /** 「开始写」默认交给它（spec 2026-10-15 §B1）：只给接上了、能写稿的 */
  const makeDefault = async () => {
    setBusy(true);
    const r = await setWritingHost(h.host);
    setBusy(false);
    toast(r.ok ? `以后「开始写」默认交给 ${h.label}` : `没设成：${r.error}`);
    props.reload();
  };
  const now = Date.now();
  const state = h.connected
    ? (h.lastUsedAt ? `已接上 · ${relativeTime(h.lastUsedAt, now)}用过` : "已接上 · 还没用过")
    : h.unverified ? `写进去了但没连上：${h.unverified}` : h.detail;
  return (
    <div className="row" data-host={h.host}>
      <span className="row-title">{h.label}</span>
      <span className="muted">{state}</span>
      {!h.connected && h.found && <button disabled={busy || h.loggedIn === false} onClick={() => void act("connect")}>{busy ? "正在接…" : h.unverified ? "再试一次" : "接上"}</button>}
      {/* 有条目或有令牌就能断开，不看核对结果（Codex 评审第 2 轮 P2-b） */}
      {(h.connected || h.hasEntry || h.hasToken) && <button className="btn-ghost" disabled={busy} onClick={() => void act("disconnect")}>{busy ? "正在断开…" : "断开"}</button>}
      {props.isDefault && <span className="chip">默认写稿</span>}
      {!props.isDefault && props.canDefault && <button className="btn-ghost" disabled={busy} onClick={() => void makeDefault()}>设成默认写稿</button>}
      {result && <p className={result.ok && (result.verified || !result.registered) ? "set-test-ok" : "set-test-fail"}>{result.ok ? result.message : result.error ?? result.message}</p>}
    </div>
  );
}

export function HostsCard() {
  const [hosts, setHosts] = useState<HostStatus[] | null>(null);
  const [writers, setWriters] = useState<HostId[]>([]);
  const [writingHost, setWritingHostState] = useState<HostId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [others, setOthers] = useState<TokenView[]>([]);
  const load = async () => {
    const [c, t] = await Promise.all([loadConnect(), invoke("hosts:list")]);
    if (c.ok) {
      setHosts(c.data.hosts); setError(null);
      const ws = c.data.writers ?? [];
      setWriters(ws);
      // 存下的默认和「没存时顺位取的」分开：存下的那个断开了，别把别的标成默认、藏掉它的「设成默认写稿」（Codex 审 P2）
      setWritingHostState(c.data.writingHost ?? ws[0] ?? null);
    } else setError(c.error);
    // 所有令牌都列出来、都能撤销（包括三家宿主自己的），和原来的设置页一样
    if (t.ok) setOthers((t as unknown as { data?: { hosts?: TokenView[] } }).data?.hosts ?? []);
  };
  useEffect(() => { void load(); }, []);
  const revoke = async (host: string) => {
    if (!(await confirmDialog({ title: `撤销 ${hostLabel(host)} 的令牌？`, body: `${host} 之后的每一次调用都会被拒绝，正在做的事会当场断掉。`, confirmLabel: "撤销", danger: true }))) return;
    const r = await invoke("hosts:revoke", { host });
    toast(r.ok ? String((r as { message?: string }).message ?? "已撤销") : (r.error ?? "撤销失败"));
    void load();
  };
  const connected = hosts?.filter((h) => h.connected).length ?? 0;
  return (
    <section className="set-zone" data-zone="hosts">
      <div className="set-head">
        <h3 className="serif set-title">桌面助手</h3>
        <span className="chip">{hosts ? (connected ? `${connected} 个已接上` : "还没接") : "…"}</span>
      </div>
      <p className="muted int-line">默认助手接收「开始写」的指令。Codex 负责组织创作，Gemini 写初稿。你可以在对话或工作台选封面、审成片。</p>
      {error && <p className="set-test-fail">没查到连接状态：{error}</p>}
      {hosts?.map((h) => <HostRow key={h.host} h={h} reload={() => void load()} isDefault={h.host === writingHost && writers.includes(h.host)} canDefault={writers.includes(h.host)} />)}
      <details className="cs-fold"><summary>管理访问令牌和命令行连接</summary>
      {others.map((t) => (
        <div key={t.host} className="row">
          <span className="row-title">{hostLabel(t.host)}</span>
          <span className="muted">{t.lastUsedAt ? `${relativeTime(t.lastUsedAt, Date.now())}用过` : "还没用过"}</span>
          <button className="btn-ghost" onClick={() => void revoke(t.host)}>撤销</button>
        </div>
      ))}
      <p className="muted int-line">命令行也行：<code>npx autocrew connect claude</code>（或 codex / workbuddy），<code>npx autocrew connect --list</code> 看谁接上了。</p>
      </details>
    </section>
  );
}
