/**
 * 数据页 v2（数据页规格 §J–§M）：标题 + 平台标签 → 回流停了的一行 → 「最近发的哪几条起来了」→「差在哪」
 * →「新定位走得对不对」→ 底部折叠（写法实验、预测账本、全部作品）。
 * 数据同源 GET /api/data；同龄口径在 data-cohort、分组在 data-groups、定位验收在 data-position，都是纯算。
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly";
import { invoke, subscribeEvents } from "../transport";
import { toast } from "../ui";
import { platformLabel } from "../lib";
import { PageShell } from "../components/PageShell";
import { Card } from "../components/Card";
import { Button } from "../components/Button";
import { loadDataPage } from "./board-api";
import { DataTable } from "./DataTable";
import { METRICS, availability, loadMetric, metricThresholds, saveMetric, type MetricId } from "./data-metrics";
import { ExperimentsCard, useRetros } from "./DataAside";
import { LedgerCard } from "./Ledger";
import { Fold } from "./DataQCard";
import { RecentCard } from "./DataRecent";
import { GroupsCard } from "./DataGroups";
import { PositionCard } from "./DataPosition";
import { availableSignals, baseline, recentItems, shanghaiDate, stalePill, stalePlatforms, staleText, type Stale } from "./data-cohort";
import { Tip } from "./DataTip";
import { Icon } from "../components/Icon";
import { PGlyph } from "./pipeline-glyphs";
import { chiefText, tierGroups } from "./data-groups";
import {
  COVER_CAPTURE_PLATFORMS, audienceGaps, fmtViews, monthLabel, pickMonth, platformCards, pullLine, rowsInPeriod,
  type DataPageData, type Period,
} from "./data-lib";
import type { PullPlatformStatus } from "../pull-lib";
import "./data.css";

function usePullStatus() {
  const [rows, setRows] = useState<PullPlatformStatus[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    void invoke("flywheel:pull_status").then((r) => {
      if (!r.ok) { setErr(r.error ?? "读取失败"); setRows(null); return; }
      setErr(null);
      setRows((r as unknown as { data: { platforms: PullPlatformStatus[] } }).data.platforms);
    });
  }, []);
  useEffect(() => {
    load();
    return subscribeEvents((e) => {
      if (e.kind === "reconnect") return load();
      if (e.kind === "engine" && (e.data as { kind?: string }).kind === "metrics_pull") load();
    });
  }, [load]);
  return { rows, err };
}

/** §O.85 回流停了 / 回流有毛病：标题行右侧一个小标签（多平台合一句），原因和几天没更新在悬停；动作始终露在外面（§N.80） */
function PullAlert(props: { pull: ReturnType<typeof usePullStatus>; stale: Stale[]; openSettings: () => void }) {
  const { pull, stale } = props;
  // 别的平台停了也不能盖住观众年龄缺口（创始人的视频号回流常年关着，一盖就永远看不到）
  const gaps = audienceGaps(pull.rows);
  const problem = stale.length ? null : pullLine(pull.rows, pull.err).problem;
  if (!stale.length && !problem) return null;
  const login = stale.some((s) => s.reason?.includes("登录")) || Boolean(problem?.includes("登录"));
  const tip = stale.length ? `${staleText(stale)}${gaps ? `${gaps}。` : ""}` : problem;
  const label = stale.length ? stalePill(stale) : problem === gaps ? "观众年龄没抓全" : "回流出了问题";
  return (
    <p className="data-pill" role="alert">
      <Tip tip={tip} className="data-pill-t"><Icon name="warn" size={14} />{label}</Tip>
      <button className="data-link" onClick={props.openSettings}>{login ? "去登录 →" : "去设置 →"}</button>
    </p>
  );
}

function RetroView({ file, onClose }: { file: string; onClose: () => void }) {
  const [md, setMd] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setMd(null);
    void invoke("retro:get", { file }).then((r) => {
      if (!r.ok) return setErr(r.error ?? "读不出来");
      setMd((r as unknown as { data: { markdown: string } }).data.markdown);
    });
  }, [file]);
  return (
    <Card className="data-retro">
      <div className="data-retro-head"><span className="muted">复盘 · {file}</span><Button size="sm" variant="ghost" onClick={onClose}>收起</Button></div>
      {err && <p className="data-err">复盘读不出来：{err}</p>}
      {!err && md === null && <p className="muted">载入中…</p>}
      {md !== null && <div className="md-preview md-preview-inline"><ReactMarkdown remarkPlugins={[remarkGfm, remarkCjkFriendly]}>{md}</ReactMarkdown></div>}
    </Card>
  );
}

function Cards({ data, rows }: { data: DataPageData; rows: DataPageData["rows"] }) {
  const cards = platformCards(rows, data.columns);
  if (!cards.length) return null;
  return (
    <div className="data-cards">
      {cards.map((c) => (
        <Card key={c.platform} className="data-card">
          <div className="muted">{platformLabel(c.platform)} · 播放中位数</div>
          <div className={"data-card-n" + (c.median === null ? " is-thin" : "")}>{c.median === null ? "样本太少" : fmtViews(c.median)}</div>
          <div className="muted">{c.count} 条</div>
        </Card>
      ))}
    </div>
  );
}

function AllWorks(props: { data: DataPageData; onChanged: () => void; openEditor: (id: string) => void }) {
  const { data } = props;
  const [period, setPeriod] = useState<Period>("month");
  const [metric, setMetricState] = useState<MetricId>(loadMetric);
  const setMetric = (m: MetricId) => { setMetricState(m); saveMetric(m); };
  const { month, fallback } = pickMonth(data.rows, Date.now());
  const rows = rowsInPeriod(data.rows, period, month);
  return (
    <Fold icon="list" summary={`全部作品 · ${data.rows.length} 条`}>
        <>
          <div className="data-seg" role="tablist">
            {(["month", "all"] as const).map((p) => (
              <button key={p} role="tab" aria-selected={period === p} className={period === p ? "is-on" : ""} onClick={() => setPeriod(p)}>{p === "month" ? "本月" : "全部"}</button>
            ))}
          </div>
          <div className="data-seg data-metric-seg" role="tablist" aria-label="表格显示哪个指标">
            {METRICS.map((m) => (
              <button key={m.id} role="tab" aria-selected={metric === m.id} className={metric === m.id ? "is-on" : ""} onClick={() => setMetric(m.id)}>{m.label}</button>
            ))}
          </div>
          {period === "month" && fallback && month && <p className="data-note">本月还没有数据，下面是最近有数据的 {monthLabel(month)}。</p>}
          <Cards data={data} rows={rows} />
          {rows.length === 0
            ? <p className="muted data-empty">还没有任何平台数据。去设置页导入 CSV 或打开自动回流。</p>
            : <DataTable rows={rows} columns={data.columns} metric={metric} thresholds={metricThresholds(data.rows, metric)} avail={availability(data.rows)} contents={data.contents} covers={data.covers} onChanged={props.onChanged} openEditor={props.openEditor} />}
          <p className="muted data-foot">粗体 = 高于这个平台全部历史在这个指标上的中位数。「—」= 这个平台没发；「未回流」= 发了，数据还没回来；「没有这项」= 这个平台目前收到的数据里没有这项。点击率：抖音用后台给的封面点击率（开自动回流后才有），小红书用 播放 ÷ 曝光。点一行看各次快照。
            封面：自动回流会顺手抓{COVER_CAPTURE_PLATFORMS.map(platformLabel).join("、")}的封面；{data.columns.filter((p) => !COVER_CAPTURE_PLATFORMS.includes(p)).map(platformLabel).join("、")}该平台暂未抓封面，可点封面位或拖图进去手动补。</p>
        </>
    </Fold>
  );
}

const TABS = ["douyin", "wechat_video", "xiaohongshu"];
const TAB_KEY = "autocrew.data.platform";
function loadTab(): string {
  try { const v = localStorage.getItem(TAB_KEY); return v && TABS.includes(v) ? v : "douyin"; } catch { return "douyin"; }
}

/** §K.65 平台标签：只切换「最近 10 条」和「差在哪」两块；记在 localStorage */
function usePlatformTab() {
  const [tab, setTabState] = useState(loadTab);
  const setTab = (p: string) => { setTabState(p); try { localStorage.setItem(TAB_KEY, p); } catch { /* 存不住只是下次回默认 */ } };
  return [tab, setTab] as const;
}

/** §M.76：首次载入中 / 加载失败 + 重试 / 已有数据时刷新失败保留旧数据 */
function useDataPage() {
  const [data, setData] = useState<DataPageData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    void loadDataPage().then((r) => { setBusy(false); if (r.ok) { setData(r.data); setErr(null); } else setErr(r.error); });
  }, []);
  useEffect(load, [load]);
  return { data, err, busy, load };
}

function PlatformPanels(props: { data: DataPageData; platform: string; staleToday: string | null; onChanged: () => void; openEditor: (id: string) => void; openSettings: () => void; openRetro: () => void; position: ReactNode }) {
  const { data, platform } = props;
  const base = baseline(data.rows, platform);
  const items = recentItems(data.rows, platform, base, props.staleToday);
  const signals = availableSignals(data.rows, platform);
  const groups = tierGroups(data.rows, platform, base);
  return (
    <>
      <RecentCard key={platform} platform={platform} items={items} base={base} signals={signals} data={data} onChanged={props.onChanged} openEditor={props.openEditor} openSettings={props.openSettings} />
      <div className="data-grid2">
        {items.length > 0 && <GroupsCard groups={groups} chiefText={() => chiefText(platform, items, base, groups, data.manual)} openRetro={props.openRetro} />}
        {props.position}
      </div>
    </>
  );
}

export function ReportView(props: { openEditor: (id: string) => void; openSettings: () => void }) {
  const { data, err, busy, load } = useDataPage();
  const [tab, setTab] = usePlatformTab();
  const [retro, setRetro] = useState<string | null>(null);
  const retros = useRetros();
  const pull = usePullStatus();

  if (err && !data) {
    return (
      <PageShell kind="data">
        <p className="data-err" role="alert">数据页加载失败：{err}</p>
        <Button disabled={busy} onClick={load}>{busy ? "重试中…" : "重试"}</Button>
      </PageShell>
    );
  }
  if (!data) return <PageShell kind="data"><p className="muted">载入中…</p></PageShell>;

  const now = Date.now();
  const stale = stalePlatforms(data.rows, pull.rows, now);
  const openLatestRetro = () => {
    const first = retros.retros?.[0]?.file;
    if (first) setRetro(first);
    else toast("还没有复盘：先在「写法实验」里生成本月复盘");
  };
  return (
    <PageShell kind="data" className="data-page">
      <div className="data-bar">
        <h1 className="page-title">数据</h1>
        <div className="data-tabs" role="tablist" aria-label="看哪个平台">
          {TABS.map((p) => <button key={p} role="tab" aria-selected={tab === p} className={tab === p ? "is-on" : ""} onClick={() => setTab(p)}><PGlyph id={p} />{platformLabel(p)}</button>)}
        </div>
        <PullAlert pull={pull} stale={stale} openSettings={props.openSettings} />
      </div>
      {err && <p className="data-err" role="alert">刷新失败：{err}（下面是上次读到的数据）</p>}
      <PlatformPanels data={data} platform={tab} staleToday={stale.some((s) => s.platform === tab) ? shanghaiDate(now) : null} onChanged={load} openEditor={props.openEditor} openSettings={props.openSettings} openRetro={openLatestRetro}
        position={<PositionCard data={data} now={now} onChanged={load} />} />
      {retro && <RetroView file={retro} onClose={() => setRetro(null)} />}
      <ExperimentsCard retro={retro} onOpenRetro={setRetro} retros={retros} />
      <LedgerCard />
      <AllWorks data={data} onChanged={load} openEditor={props.openEditor} />
    </PageShell>
  );
}
