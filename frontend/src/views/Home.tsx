/**
 * 首页「今天」（管线重规划 §1、§5，第 3 期）：账号 → 刚发那条 + 要你做的 → 让 AI 看看 → 管线一览。
 * 视觉照 home-mock-v2/home.html：发丝线分隔不画框，焦点 = 刚发那条，强调色只给「要你做的」。
 * 账号格 = 回流健康 + 账号快照（粉丝、较昨天、昨天播放/阅读、7 天小折线）；数字都从现有接口来，不编。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, subscribeEvents } from "../transport";
import { confirmDialog, toast } from "../ui";
import { platformLabel } from "../lib";
import { requestDockCollapsed } from "../chat/dock-prefs";
import type { PullPlatformStatus } from "../pull-lib";
import { askAI, loadDataPage, loadPipeline, type AskKind } from "./board-api";
import { CHIEF_PREFILL_EVENT, SETTINGS_HREF, useWriters } from "./hand-off";
import { ReviewInbox } from "./review/ReviewInbox";
import { UpdateBanner } from "./update/UpdateBanner";
import { OntologyBanner } from "./OntologyBanner";
import { PersonaReminder } from "./PersonaReminder";
import { LegacyTwitterReminder } from "./LegacyTwitterReminder";
import { PullLoginReminder, retryMessage } from "./PullLoginReminder";
import { openInEgo } from "../ego-open";
import { PGlyph, StagePie } from "./pipeline-glyphs";
import { COLUMN_PROGRESS, type PipelineData } from "./pipeline-model";
import type { DataPageData } from "./data-lib";
import { fmtCompact, fmtExact } from "../num-format";
import { Icon } from "../components/Icon";
import {
  accountCells, accountNumbers, askBlocked, askOutcome, dateEyebrow, enabledPlatforms, glanceOf, latestOf, shortTime,
  type AccountCell, type AccountTileData, type AskOutcome, type Latest, type PerfLine,
} from "./home-model";
import "./pipeline.css";
import "./home.css";

type Load<T> = { data: T | null; error: string | null };
interface HomeData {
  platforms: Load<string[]>;
  pull: Load<{ dailyPullHour?: number; platforms: PullPlatformStatus[] }>;
  report: Load<DataPageData>;
  pipeline: Load<PipelineData>;
}
const EMPTY: HomeData = { platforms: { data: null, error: null }, pull: { data: null, error: null }, report: { data: null, error: null }, pipeline: { data: null, error: null } };

const fromInvoke = <T,>(r: { ok: boolean; error?: string } & Record<string, unknown>, pick: (r: Record<string, unknown>) => T): Load<T> =>
  r.ok ? { data: pick(r), error: null } : { data: null, error: r.error ?? "读取失败" };

/** 四路并行读；任何一路失败只影响它自己那一段，并且照实写出来 */
function useHome() {
  const [d, setD] = useState<HomeData>(EMPTY);
  // 事件 / 聚焦 / 轮询会叠着刷新：只认最后发出的那一次，慢回来的旧结果丢掉，不覆盖新状态
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    const [prof, pull, report, pipeline] = await Promise.all([invoke("onboarding:status"), invoke("flywheel:pull_status"), loadDataPage(), loadPipeline()]);
    if (mine !== seq.current) return;
    setD({
      platforms: fromInvoke(prof as never, (r) => ((r.platforms ?? (r.data as { platforms?: string[] } | undefined)?.platforms) as string[] | undefined) ?? []),
      pull: fromInvoke(pull as never, (r) => r.data as { dailyPullHour?: number; platforms: PullPlatformStatus[] }),
      report: report.ok ? { data: report.data, error: null } : { data: null, error: report.error },
      pipeline: pipeline.ok ? { data: pipeline.data, error: null } : { data: null, error: pipeline.error },
    });
  }, []);
  useEffect(() => {
    void reload();
    const off = subscribeEvents((e) => { if (e.kind === "reconnect" || e.kind === "engine") void reload(); });
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    const t = window.setInterval(() => { if (!document.hidden) void reload(); }, 30_000);
    return () => { off(); window.removeEventListener("focus", onFocus); window.clearInterval(t); };
  }, [reload]);
  return { d, reload };
}

export function Home(props: { inbox?: string; inboxTypes?: string[]; openPipeline: () => void; openEditor: (id: string) => void; openData: () => void }) {
  const { d, reload } = useHome();
  // 同旧看板：首页默认收起总编辑（§28），离开回到偏好；交给总编辑时 App 会再展开
  useEffect(() => requestDockCollapsed(), []);
  const now = Date.now();
  const latest = latestOf(d.report.data, now, d.pull.data?.platforms ?? null);
  const shown = d.platforms.data ? enabledPlatforms(d.platforms.data) : null;
  const shownSet = new Set([...(shown?.main ?? []), ...(shown?.later ?? [])]);
  // 第 1 期的登录提醒：在账号格里就地说；没进账号格的平台（没勾运营但开着回流）仍用原来的提醒条
  // pullLogin 为 null = 回流状态读不了：原样交给提醒条，让它照实说，不当成没事
  const rawLogin = d.pipeline.data?.pullLogin;
  const strayLogin = rawLogin === null ? null : rawLogin?.filter((t) => !shownSet.has(t.platform));
  const noCells = Boolean(shown && !shown.main.length && !shown.later.length);
  const hour = d.pull.data?.dailyPullHour;
  return <div className="hm">
    <UpdateBanner />
    <PersonaReminder />
    <LegacyTwitterReminder />
    {d.pipeline.data && <OntologyBanner ontology={d.pipeline.data.ontology} reload={reload} />}
    {(strayLogin === null || (strayLogin && strayLogin.length > 0)) && <PullLoginReminder todos={strayLogin} reload={() => void reload()} />}
    {d.pull.error && noCells && <p className="hm-note hot" role="alert">数据回流状态读不出来：{d.pull.error} · <a href="#/settings?tab=data">去设置看回流</a></p>}
    <div className="hm-head">
      <div><div className="eyebrow">{dateEyebrow(new Date(now))}</div><h1>今天</h1></div>
      <div className="head-r">{hour !== undefined ? `数据回流每天 ${String(hour).padStart(2, "0")}:00 抓取` : ""}</div>
    </div>
    <Accounts shown={shown} d={d} reload={reload} />
    <div className="hm-row2">
      <LatestSection latest={latest} error={d.report.error} loading={!d.report.data && !d.report.error} upcoming={d.report.data?.upcoming ?? null} openData={props.openData} />
      <ReviewInbox variant="home" {...(props.inbox ? { focusContent: props.inbox } : {})} {...(props.inboxTypes ? { focusTypes: props.inboxTypes } : {})} />
    </div>
    <AskSection latest={latest} />
    <Glance data={d.pipeline.data} error={d.pipeline.error} open={props.openPipeline} />
  </div>;
}

// ── 账号 ───────────────────────────────────────────────────────────────────

function Accounts(p: { shown: { main: string[]; later: string[] } | null; d: HomeData; reload: () => Promise<void> }) {
  const head = <div className="sec-h"><h2>账号</h2><span className="sub">粉丝 · 较昨天</span></div>;
  if (p.d.platforms.error) return <section>{head}<p className="hm-note hot" role="alert">读不出你勾了哪些运营平台：{p.d.platforms.error} · <a href="#/settings?tab=platforms">去设置看</a></p></section>;
  if (!p.shown) return <section>{head}<p className="hm-note">读取中</p></section>;
  if (!p.shown.main.length && !p.shown.later.length) return <section>{head}<p className="hm-note">还没勾运营平台，勾了才有账号格 · <a href="#/settings?tab=platforms">去设置勾平台 →</a></p></section>;
  const pull = p.d.pull.data?.platforms ?? null;
  const cells = accountCells(p.shown.main, pull, p.d.pull.error, platformLabel);
  const later = accountCells(p.shown.later, pull, p.d.pull.error, platformLabel);
  return <section>
    {head}
    {cells.length > 0 && <div className="acct" style={{ gridTemplateColumns: `repeat(${Math.max(cells.length, 3)}, 1fr)` }}>
      {cells.map((c) => <AccountCellView key={c.platform} c={c} account={pull?.find((x) => x.platform === c.platform)?.account} reload={p.reload} />)}
    </div>}
    {later.length > 0 && <div className="later">
      {later.map((c) => <span key={c.platform}><PGlyph id={c.platform} />{c.label}</span>)}
      <span>{later.every((c) => c.state.kind === "unsupported") ? "还不能自动回流" : "回流状态见设置"}</span>
    </div>}
  </section>;
}

/** §N.82：悬停层也要能键盘聚焦看到；Esc 收起 */
export function Tip(p: { tip: string; className?: string; children: React.ReactNode }) {
  return <span className={"hm-tip" + (p.className ? ` ${p.className}` : "")} tabIndex={0} data-tip={p.tip} aria-label={p.tip}
    onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.blur(); }}>{p.children}</span>;
}

/** 粉丝数（§N.83 缩写，悬停看精确值）；没有就写「—」，不编 */
function Fans({ n, dim }: { n: number | null; dim?: boolean }) {
  return <div className={n === null || dim ? "big ph" : "big"}>{n === null ? "—" : <span title={fmtExact(n)}>{fmtCompact(n)}</span>}<small>粉丝</small></div>;
}

/** 账号快照：粉丝 + 一行较昨天；昨天播放 / 阅读收进悬停，数据不是昨天的照样露出来 */
function AccountNumbersView({ account }: { account: AccountTileData | { error: string } | null | undefined }) {
  const a = accountNumbers(account, Date.now());
  if (a.kind === "none") return <><Fans n={null} /><div className="delta">{a.text}</div></>;
  return <>
    <Fans n={a.followers} />
    <div className={`delta ${a.deltaTone}`}><Tip tip={a.viewsText}>{a.deltaText}</Tip></div>
    {a.staleText && <div className="y stale">{a.staleText}</div>}
    {/* §N.80：没抓成要露在外面（短句），原因在悬停 */}
    {a.failText && <div className="y acct-fail"><Tip tip={a.failText}><Icon name="warn" size={14} />{a.failText.startsWith("这次只抓到") ? "只抓到一部分" : "账号数据没抓成"}</Tip></div>}
  </>;
}

/** 掉线的一格：数字灰掉、「⚠ 要重新登录」+「去登录」；点过去登录后按钮变「登好了，重抓」（§P.92） */
export function LoginCell(p: { c: AccountCell; account: AccountTileData | { error: string } | null | undefined; reload: () => Promise<void> }) {
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const s = p.c.state;
  if (s.kind !== "login") return null;
  const a = accountNumbers(p.account, Date.now());
  const why = `${s.hint}${s.lastSuccessAt ? ` 上次成功 ${shortTime(s.lastSuccessAt)}，之后的数据没抓到。` : ""}`;
  const login = async () => { if (await openInEgo(p.c.platform)) setOpened(true); };
  const retry = async () => {
    setBusy(true);
    try { const r = await invoke("flywheel:pull_now", { platform: p.c.platform }); toast(retryMessage(p.c.label, r)); } finally { setBusy(false); await p.reload(); }
  };
  return <div className="login-cell">
    <div className="p-name"><PGlyph id={p.c.platform} />{p.c.label}</div>
    <Fans n={a.kind === "data" ? a.followers : null} dim />
    <div className="warn">
      <Tip tip={why}><Icon name="warn" size={14} />要重新登录</Tip>
      {opened
        ? <button className="go" disabled={busy} onClick={() => void retry()}>{busy ? "抓取中…" : "登好了，重抓"}</button>
        : <button className="go" onClick={() => void login()}>去登录</button>}
    </div>
  </div>;
}

function AccountCellView({ c, account, reload }: { c: AccountCell; account: AccountTileData | { error: string } | null | undefined; reload: () => Promise<void> }) {
  const name = <div className="p-name"><PGlyph id={c.platform} />{c.label}</div>;
  const s = c.state;
  if (s.kind === "login") return <LoginCell c={c} account={account} reload={reload} />;
  if (s.kind === "problem") return <div className="alert-cell">{name}<div className="big-msg"><i />回流没抓成</div><p>{s.text}</p><a className="go-2" href="#/settings?tab=data">去设置看回流 →</a></div>;
  if (s.kind === "unknown") return <div className="alert-cell">{name}<div className="big-msg muted">回流状态读不出来</div><p>{s.error}</p></div>;
  const foot: Record<string, React.ReactNode> = {
    off: <>自动回流没开 · <a href="#/settings?tab=data">去打开</a></>,
    never: <>回流已开，还没抓过</>,
    running: <>正在抓…</>,
    unsupported: <>还不能自动回流</>,
  };
  // 回流正常不占一行：上次抓取时间收进名字的悬停
  const okTip = s.kind === "ok" ? `回流正常${s.at ? ` · 上次 ${shortTime(s.at)}` : ""}` : null;
  return <div>{okTip ? <div className="p-name"><Tip tip={okTip}><PGlyph id={c.platform} />{c.label}</Tip></div> : name}
    <AccountNumbersView account={account} />{foot[s.kind] && <div className="y">{foot[s.kind]}</div>}</div>;
}

// ── 刚发那条 ───────────────────────────────────────────────────────────────

function LatestSection(p: { latest: Latest | null; error: string | null; loading: boolean; upcoming: DataPageData["upcoming"]; openData: () => void }) {
  const head = <div className="sec-h"><h2>刚发那条</h2><span className="sub">抖音 / 视频号 / 小红书，跟平时同一天比</span>
    <Tip className="r" tip="平时 = 同平台此前 30 天内发布的别的作品，在同一个 D+N 的播放中位数（不够 3 条不比）。N = 已发布天数，最多 7。"><Icon name="info" size={14} /></Tip></div>;
  if (p.error) return <section>{head}<p className="hm-note hot" role="alert">数据读不出来：{p.error}</p></section>;
  if (p.loading) return <section>{head}<p className="hm-note">读取中</p></section>;
  const next = p.upcoming ? `下一条：${p.upcoming.title}${p.upcoming.time ? ` · ${shortTime(p.upcoming.time)}` : ""}` : "";
  if (!p.latest) return <section>{head}<div className="lede-empty"><p>还没有发到抖音 / 视频号 / 小红书的作品。</p>{next && <p className="muted">{next}，公开后第 1、3、7 天自动对比。</p>}</div></section>;
  const l = p.latest;
  return <section>
    {head}
    <div className="lede-meta">{l.day ? `${l.day.slice(5)} 发出` : "发出日期不明"}{l.age !== null ? ` · 第 ${l.age} 天` : ""}</div>
    <div className="lede-title">{l.title}</div>
    {l.lines.map((x) => <PerfRow key={x.platform} line={x} />)}
    {!l.lines.length && <p className="hm-note">这条还没有抖音 / 视频号 / 小红书的作品。</p>}
    <div className="foot"><span /><button className="lnk" onClick={p.openData}>全部作品 →</button></div>
  </section>;
}

function PerfRow({ line }: { line: PerfLine }) {
  const name = <div className="p-name"><PGlyph id={line.platform} />{platformLabel(line.platform)}</div>;
  if (line.kind === "pending") return <div className="perf thin">{name}<div className="perf-top"><Icon name="cloudOff" size={14} /><span className="ratio-flat">数据还没回来</span></div></div>;
  if (line.kind === "stopped") return <div className="perf thin">{name}<div className="perf-top">
    {line.views !== null && <><span className="perf-n" title={fmtExact(line.views)}>{fmtCompact(line.views)}</span><span className="perf-unit">播放</span></>}
    <Icon name="pause" size={14} /><span className="ratio-low">停在 D+{line.age}</span></div></div>;
  const v = line.verdict;
  return <div className="perf">
    {name}
    <div>
      <div className="perf-top"><span className="perf-n" title={fmtExact(line.views)}>{fmtCompact(line.views)}</span><span className="perf-unit">播放 · D+{line.age}</span>
        <span className={v.tone === "up" ? "ratio up" : v.tone === "down" ? "ratio-low" : "ratio-flat"}>{v.text}</span></div>
      <div className="bar"><i style={{ width: `${line.barPct}%` }} />{line.basePct != null && <b style={{ left: `${line.basePct}%` }}><em>平时</em></b>}</div>
      <div className="y"><span>{line.baseline ? `平时 D+${line.age} 约 ${fmtCompact(line.baseline)}` : "平时样本不够 3 条"}</span></div>
    </div>
  </div>;
}

// ── 让 AI 看看 ─────────────────────────────────────────────────────────────

const ASK: Array<{ kind: AskKind; title: string; desc: string; icon: React.ReactNode }> = [
  { kind: "insights", title: "账号洞察", desc: "近 30 天：哪类题在涨，哪类在掉", icon: <path d="M2 13.5h12M4 11V7M8 11V3.5M12 11V6" /> },
  { kind: "meeting", title: "开排期会", desc: "从选题和在写的稿里，排下周的片单", icon: <><rect x="2" y="3" width="12" height="11" rx="1.5" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" /></> },
  { kind: "retro", title: "复盘刚发那条", desc: "各平台跟平时比，好在哪、差在哪", icon: <><path d="M13.5 8A5.5 5.5 0 1 1 8 2.5c1.7 0 3.2.8 4.2 2" /><path d="M12.5 1.5v3h-3" /></> },
];

function AskSection({ latest }: { latest: Latest | null }) {
  const w = useWriters();
  const blocked = askBlocked(w);
  const [busy, setBusy] = useState<AskKind | null>(null);
  const [out, setOut] = useState<Partial<Record<AskKind, AskOutcome>>>({});
  const who = w?.defaultHost === "claude" ? "本机 Claude" : w?.defaultHost === "codex" ? "Codex" : w?.defaultHost === "workbuddy" ? "WorkBuddy" : w?.chief ? "右边的总编辑" : "本机 AI";
  const run = async (kind: AskKind) => {
    if (busy) return;
    if (blocked) { window.location.hash = SETTINGS_HREF; return; }
    setBusy(kind);
    try {
      const r = await askAI(kind, kind === "retro" ? latest?.contentId : null);
      if (!r.ok) {
        const go = r.body?.code === "no_writer";
        setOut((o) => ({ ...o, [kind]: { tone: "fail", text: go ? "没接本机 AI，也没配模型钥匙：先去设置接一个" : r.error } }));
        return;
      }
      const d = r.data;
      if (d.host === "chief") window.dispatchEvent(new CustomEvent(CHIEF_PREFILL_EVENT, { detail: { text: d.prompt } }));
      let copied = !d.paste;
      if (d.paste) { try { await navigator.clipboard.writeText(d.prompt); copied = true; } catch { copied = false; } }
      const o = askOutcome(d, copied);
      setOut((x) => ({ ...x, [kind]: o }));
      if (!copied) await confirmDialog({ title: "没能写进剪贴板", body: `请手动复制下面这段，发给 ${d.label}：\n\n${d.prompt}`, confirmLabel: "知道了" });
    } finally { setBusy(null); }
  };
  return <section className="ai">
    <div className="sec-h"><h2>让 AI 看看</h2><span className="sub">在{/[a-zA-Z]$/.test(who) ? `${who} ` : who}里开一个填好指令的新会话，分析不在网页里跑</span></div>
    {blocked && <p className="hm-note hot" role="status">{blocked} · <a href={SETTINGS_HREF}>去设置 →</a></p>}
    <div className="ai-grid">
      {ASK.map((a) => {
        const noLatest = a.kind === "retro" && !latest?.contentId;
        const o = out[a.kind];
        return <button key={a.kind} className="ai-card" disabled={busy !== null || noLatest} onClick={() => void run(a.kind)}>
          <span className="ic"><svg viewBox="0 0 16 16">{a.icon}</svg></span>
          <span className="t">{a.title}<span>{busy === a.kind ? "…" : "↗"}</span></span>
          <span className={"d" + (o ? ` out-${o.tone}` : "")} role={o ? "status" : undefined}>
            {noLatest ? (latest ? "刚发那条还没关联到稿件，复盘不了" : "还没有发出去的作品可复盘") : o ? o.text : a.desc}
          </span>
        </button>;
      })}
    </div>
  </section>;
}

// ── 管线一览 ───────────────────────────────────────────────────────────────

function Glance(p: { data: PipelineData | null; error: string | null; open: () => void }) {
  const head = <div className="sec-h"><h2>管线一览</h2><span className="sub">一个主题一张卡</span><button className="r hm-btn" onClick={p.open}>打开内容管线 →</button></div>;
  if (p.error) return <section className="pipe">{head}<p className="hm-note hot" role="alert">内容管线读不出来：{p.error}</p></section>;
  if (!p.data) return <section className="pipe">{head}<p className="hm-note">读取中</p></section>;
  return <section className="pipe">
    {head}
    <div className="stages">
      {glanceOf(p.data).map((g) => <button key={g.col} onClick={p.open}>
        <span className="st-l"><StagePie f={COLUMN_PROGRESS[g.col]} />{g.col}</span>
        <span className={"st-n" + (g.n ? "" : " zero")}>{g.n}</span>
        <span className={"st-w" + (g.hot ? "" : " q")}>{g.hint}</span>
      </button>)}
    </div>
  </section>;
}
