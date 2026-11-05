/**
 * 「最近发的，哪几条起来了」（数据页规格 §K.66）：该平台最近 10 条，同龄播放 D+1 → D+3 → D+7、档位、信号列、手填列。
 * 数字和句子都来自 data-cohort 的纯函数；这里只排版。点标题打开稿件，点行其余位置展开各次快照。
 */
import { Fragment, useState } from "react";
import { platformLabel } from "../lib";
import { DataCover } from "./DataCover";
import { Snapshots } from "./DataTable";
import { ManualEditor, PillarTag } from "./DataManual";
import { QCard } from "./DataQCard";
import { fmtSignal } from "./data-groups";
import { followsPer10k, POSITIONING } from "./data-position";
import { TIER_LABEL, recentAnswer, type Baseline, type CurvePart, type RecentItem, type Signal } from "./data-cohort";
import { dayLabel, fmtViews, type DataPageData, type ManualData, type Upcoming } from "./data-lib";

const TIER_CLASS: Record<string, string> = { boom: "t-boom", better: "t-boom", push: "t-push", same: "t-push", pool: "t-pool", worse: "t-pool" };

function Curve({ parts }: { parts: CurvePart[] }) {
  if (!parts.length) return <span className="dim">数据还没回来</span>;
  const lastValue = parts.map((p) => p.kind).lastIndexOf("value");
  return (
    <span className="dv-curve">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && " → "}
          {p.kind === "value" && (i === lastValue
            ? <b title={p.approx ?? p.label}>{p.approx ? "≈" : ""}{fmtViews(p.value)}</b>
            : <span title={p.approx ?? p.label}>{p.approx ? "≈" : ""}{fmtViews(p.value)}</span>)}
          {p.kind === "gap" && <span className="dim">—</span>}
          {p.kind === "stopped" && <span className="dim">停在 D+{p.age}</span>}
          {p.kind === "pending" && <span className="dim">没到</span>}
        </Fragment>
      ))}
    </span>
  );
}

function ManualCells({ item, manual }: { item: RecentItem; manual: ManualData }) {
  const m = item.work ? manual.works[item.work.key] : undefined;
  const fpk = item.work ? followsPer10k(item.work, manual) : null;
  const g = POSITIONING.goals;
  const tag = m?.at ? <span className="dv-prov">手填 {m.at.slice(5)}</span> : null;
  return (
    <>
      <td className={fpk !== null && fpk >= g.bcFollowsPer10k ? "good" : ""}>{fpk === null ? <span className="dim">—</span> : <>{fpk.toFixed(1)}{tag}</>}</td>
      <td className={m?.age31 !== undefined && m.age31 >= g.aAge31 ? "good" : ""}>{m?.age31 === undefined ? <span className="dim">—</span> : <>{m.age31.toFixed(1)}%{tag}</>}</td>
    </>
  );
}

type RowProps = { item: RecentItem; signals: Signal[]; data: DataPageData; onChanged: () => void; openEditor: (id: string) => void };

function ItemRow({ item, signals, data, onChanged, openEditor }: RowProps) {
  const [open, setOpen] = useState(false);
  const { row, work, tier } = item;
  const cid = row.contentId;
  return (
    <>
      <tr className={"dv-row" + (open ? " is-open" : "")} onClick={() => setOpen(!open)}>
        <td className="t">
          <div className="dv-title">
            <DataCover rowId={row.id} cover={data.covers[row.id] ?? null} onChanged={onChanged} />
            <div>
              {cid ? <button className="dv-open" onClick={(e) => { e.stopPropagation(); openEditor(cid); }}>{row.title}</button> : <div>{row.title}</div>}
              <small>{dayLabel(item.day)}</small>
              {work && <div className="dv-tools"><PillarTag key={`p:${work.key}`} work={work} manual={data.manual} onChanged={onChanged} /><ManualEditor key={`m:${work.key}`} work={work} manual={data.manual} onChanged={onChanged} /></div>}
            </div>
          </div>
        </td>
        <td><span className={"tier " + (TIER_CLASS[tier.kind] ?? "t-wait")}>{TIER_LABEL[tier.kind]}</span>{tier.provisional && <span className="dv-prov">按 D+3 暂定</span>}</td>
        <td className="curve"><Curve parts={item.curve} /></td>
        {signals.map((s) => {
          const v = item.signals[s.id];
          return <td key={s.id} className={v?.judge === "good" ? "good" : v?.judge === "bad" ? "bad" : ""}>{v ? fmtSignal(s, v.value) : <span className="dim">—</span>}</td>;
        })}
        <ManualCells item={item} manual={data.manual} />
      </tr>
      {open && <tr className="dv-detail"><td colSpan={5 + signals.length}><Snapshots row={row} /></td></tr>}
    </>
  );
}

function BaseRow({ base, signals }: { base: Baseline; signals: Signal[] }) {
  const v = base.views;
  return (
    <tr className="base">
      <td>账号平时（近 30 天发布、同龄读数的中位）</td><td />
      <td>{v.value === null ? `平时：样本太少（${v.count} 条）` : `D+7 ${fmtViews(v.value)}`}</td>
      {signals.map((s) => { const b = base.signals[s.id]; return <td key={s.id}>{b.value === null ? "样本太少" : fmtSignal(s, b.value)}</td>; })}
      <td>目标 ≥ {POSITIONING.goals.bcFollowsPer10k}</td><td>目标 ≥ {POSITIONING.goals.aAge31}%</td>
    </tr>
  );
}

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const UPCOMING_STATE: Record<string, string> = { scheduled: "定时", overdue: "到点了还没确认公开", reviewing: "审核中" };
function whenLabel(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} 周${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 下一条定时 / 待公开（沿用 §H.49 那一行） */
export function UpcomingNote({ up }: { up: Upcoming | null }) {
  if (!up) return <>下一条：还没有定时或待公开的视频</>;
  const when = up.time ? `${whenLabel(up.time)} ` : "";
  return <>下一条：{up.title} · {when}{UPCOMING_STATE[up.state] ?? up.state}，公开后第 1、3、7 天自动对比</>;
}

export function RecentCard(props: { platform: string; items: RecentItem[]; base: Baseline; signals: Signal[]; data: DataPageData; onChanged: () => void; openEditor: (id: string) => void; openSettings: () => void }) {
  const { items, signals } = props;
  const q = "最近发的，哪几条起来了";
  if (!items.length) {
    return <QCard q={q} answer={`${platformLabel(props.platform)}还没有数据`}><button className="data-link" onClick={props.openSettings}>去设置打开自动回流 →</button></QCard>;
  }
  const absolute = props.platform === "douyin";
  return (
    <QCard q={q} answer={recentAnswer(items)} className="dv-card"
      note={<>
        <b>都按发布后同一天比</b>：D+3 = 发布后第 3 天的累计播放，没有当天读数就用前后一天并标 ≈（指上去看实为哪天）。
        {absolute ? "档位看 D+7：测试池 < 2,500 · 加推一档 2,500–3 万 · 多轮放量 > 3 万；" : "档位看 D+7 ÷ 平时：≥1.5 倍明显好于平时，<0.67 明显低于平时；"}
        没到 D+7 先按 D+3 暂定，不满 D+3 写「还在测」。粗体 = 好于平时，红色 = 差于平时（2 秒跳出越低越好）。
        每万播涨粉、31 岁+：自动回流抓不到，是人工读的后台数（点「补后台数」填）。点标题打开稿件，点行看各次快照。
        <div className="dv-next"><UpcomingNote up={props.data.upcoming} /></div>
      </>}>
      <div className="dv-scroll">
        <table className="dv-table">
          <thead><tr>
            <th>作品</th><th>档位</th><th>同龄播放 D+1 → D+3 → D+7</th>
            {signals.map((s) => <th key={s.id}>{s.label}</th>)}
            <th>每万播涨粉*</th><th>31 岁+*</th>
          </tr></thead>
          <tbody>
            <BaseRow base={props.base} signals={signals} />
            {items.map((it) => <ItemRow key={it.row.id} item={it} signals={signals} data={props.data} onChanged={props.onChanged} openEditor={props.openEditor} />)}
          </tbody>
        </table>
      </div>
    </QCard>
  );
}
