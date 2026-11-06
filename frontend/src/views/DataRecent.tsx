/**
 * 「最近 10 条，起来了几条」（数据页规格 §K.66 → §O.86–88）：档位小标签（点 = 只看这一档）→ 表格先 6 行、「还有 N 条」展开到 10 行。
 * 列头 = 图标 + 短名，悬停 / 聚焦看算法；数字按 §N.83 缩写，悬停看精确值。涨粉、31 岁+ 回流优先、手填兜底：手填标「手」、导入标「导」、旧的回流读数标「旧」。
 * 行尾「⋯」菜单：补后台数 / 标支柱 / 看各次快照。数字和档位都来自 data-cohort 的纯函数；这里只排版。
 */
import { Fragment, useState, type ReactNode } from "react";
import { platformLabel } from "../lib";
import { Icon, type IconName } from "../components/Icon";
import { fmtCompact, fmtExact } from "../num-format";
import { DataCover } from "./DataCover";
import { Snapshots } from "./DataTable";
import { ManualEditor } from "./DataManual";
import { QCard } from "./DataQCard";
import { Tip } from "./DataTip";
import { RowMenu } from "./DataRowMenu";
import { fmtSignal } from "./data-groups";
import { SIGNAL_FORMULA, SIGNAL_ICON, SIGNAL_SHORT, TIER_ICON } from "./data-icons";
import { age31Reading, followsPer10kReading, pillarOf, POSITIONING, readingTag, showTag, type Reading } from "./data-position";
import { TIER_LABEL, TIER_SHORT, tierCounts, type Baseline, type CurvePart, type RecentItem, type Signal, type TierKind } from "./data-cohort";
import { dayLabel, type DataPageData, type ManualData, type Upcoming } from "./data-lib";

export const FIRST_ROWS = 6;
const TIER_CLASS: Record<string, string> = { boom: "t-boom", better: "t-boom", push: "t-push", same: "t-push", pool: "t-pool", worse: "t-pool" };

/** §N.83：缩写数字；缩写了或是 ≈ 才挂悬停（不然悬停和看到的一样） */
export function Num({ v, approx, bold }: { v: number; approx?: string | null; bold?: boolean }) {
  const text = <>{approx ? "≈" : ""}{fmtCompact(v)}</>;
  const shown = bold ? <b>{text}</b> : <span>{text}</span>;
  const tip = [Math.abs(v) >= 10_000 ? fmtExact(v) : "", approx ?? ""].filter(Boolean).join(" · ");
  return tip ? <Tip tip={tip} className="dv-num">{shown}</Tip> : shown;
}

function Curve({ parts }: { parts: CurvePart[] }) {
  if (!parts.length) return <span className="dim">—</span>;
  const lastValue = parts.map((p) => p.kind).lastIndexOf("value");
  return (
    <span className="dv-curve">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && " → "}
          {p.kind === "value" && <Num v={p.value} approx={p.approx} bold={i === lastValue} />}
          {p.kind === "gap" && <span className="dim">—</span>}
          {p.kind === "stopped" && <Tip tip={`停在 D+${p.age}`} className="dim">‖</Tip>}
          {p.kind === "pending" && <span className="dim">没到</span>}
        </Fragment>
      ))}
    </span>
  );
}

const PROV_MARK: Record<Reading["from"], string> = { manual: "手", import: "导", auto: "旧" };
/** 来源角标：手填 / 导入总挂；回流的只在不是最新快照时挂「旧」（发布超 14 天不再抓年龄，沿用最后一次） */
const Prov = ({ r }: { r: Reading }) => <Tip tip={r.from === "auto" ? `${readingTag(r)}（之后的回流没再抓到，沿用这次）` : readingTag(r)} className="dv-hand"><sup>{PROV_MARK[r.from]}</sup></Tip>;

/** 每万播涨粉、31 岁+：回流快照优先，没有才用手填 */
function FollowsAgeCells({ item, manual }: { item: RecentItem; manual: ManualData }) {
  const w = item.work;
  const fpk = w ? followsPer10kReading(w, manual) : null;
  const age = w ? age31Reading(w, manual) : null;
  const g = POSITIONING.goals;
  const tag = (r: Reading) => (w && showTag(w, r) ? <Prov r={r} /> : null);
  return (
    <>
      <td className={fpk && fpk.value >= g.bcFollowsPer10k ? "good" : ""}>{fpk ? <>{fpk.value.toFixed(1)}{tag(fpk)}</> : <span className="dim">—</span>}</td>
      <td className={age && age.value >= g.aAge31 ? "good" : ""}>{age ? <>{age.value.toFixed(1)}%{tag(age)}</> : <span className="dim">—</span>}</td>
    </>
  );
}

function TierCell({ item, manual }: { item: RecentItem; manual: ManualData }) {
  const { tier, work } = item;
  const chip = <span className={"tier " + (TIER_CLASS[tier.kind] ?? "t-wait")}><Icon name={TIER_ICON[tier.kind]} size={14} />{TIER_SHORT[tier.kind]}{tier.provisional ? "·暂" : ""}</span>;
  const untagged = work !== null && pillarOf(work, manual) === null;
  return (
    <td className="dv-tier">
      {tier.provisional ? <Tip tip={`${TIER_LABEL[tier.kind]}：没到 D+7，按 D+3 暂定`}>{chip}</Tip> : chip}
      {untagged && <Tip tip="还没标支柱" className="dv-dot" label="还没标支柱"><i /></Tip>}
    </td>
  );
}

type RowProps = { item: RecentItem; signals: Signal[]; data: DataPageData; onChanged: () => void; openEditor: (id: string) => void };

function TitleCell({ item, data, onChanged, openEditor }: Omit<RowProps, "signals">) {
  const { row } = item;
  const cid = row.contentId;
  return (
    <td className="t">
      <div className="dv-title">
        <DataCover rowId={row.id} cover={data.covers[row.id] ?? null} onChanged={onChanged} />
        <Tip tip={row.title} focusable={!cid} className="dv-tt">
          {cid ? <button className="dv-open" onClick={() => openEditor(cid)}>{row.title}</button> : <span>{row.title}</span>}
        </Tip>
        <small>{dayLabel(item.day)}</small>
      </div>
    </td>
  );
}

function ItemRow(props: RowProps) {
  const { item, signals, data, onChanged } = props;
  const [snaps, setSnaps] = useState(false);
  const [editing, setEditing] = useState(false);
  const { row, work } = item;
  return (
    <>
      <tr className={"dv-row" + (snaps ? " is-open" : "")}>
        <TitleCell item={item} data={data} onChanged={onChanged} openEditor={props.openEditor} />
        <TierCell item={item} manual={data.manual} />
        <td className="curve"><Curve parts={item.curve} /></td>
        {signals.map((s) => {
          const v = item.signals[s.id];
          return <td key={s.id} className={v?.judge === "good" ? "good" : v?.judge === "bad" ? "bad" : ""}>{v ? fmtSignal(s, v.value) : <span className="dim">—</span>}</td>;
        })}
        <FollowsAgeCells item={item} manual={data.manual} />
        <td className="dv-more">
          <RowMenu title={row.title} work={work} manual={data.manual} onChanged={onChanged} snapsOpen={snaps}
            onManual={() => setEditing(true)} onSnaps={() => setSnaps(!snaps)} />
          {work && <ManualEditor key={`m:${work.key}`} work={work} manual={data.manual} onChanged={onChanged} open={editing} onClose={() => setEditing(false)} />}
        </td>
      </tr>
      {snaps && <tr className="dv-detail"><td colSpan={6 + signals.length}><Snapshots row={row} /></td></tr>}
    </>
  );
}

function BaseRow({ base, signals }: { base: Baseline; signals: Signal[] }) {
  const v = base.views;
  return (
    <tr className="base">
      <td><Tip tip="近 30 天发布、同龄读数的中位数；不到 3 条不给">账号平时</Tip></td><td />
      <td>{v.value === null ? `样本太少（${v.count} 条）` : <>D+7 <Num v={v.value} /></>}</td>
      {signals.map((s) => { const b = base.signals[s.id]; return <td key={s.id}>{b.value === null ? "样本太少" : fmtSignal(s, b.value)}</td>; })}
      <td>≥{POSITIONING.goals.bcFollowsPer10k}</td><td>≥{POSITIONING.goals.aAge31}%</td><td />
    </tr>
  );
}

const Head = ({ icon, name, tip }: { icon: IconName; name: string; tip: string }) => (
  <th><Tip tip={tip} className="dv-th"><Icon name={icon} size={14} />{name}</Tip></th>
);

function HeadRow({ signals }: { signals: Signal[] }) {
  return (
    <thead><tr>
      <th>作品</th><th>档位</th>
      <Head icon="play" name="D+1 → 3 → 7" tip="同龄播放：发布后第 1 / 3 / 7 天的累计播放；没有当天读数用前后一天并标 ≈；‖ = 回流停了" />
      {signals.map((s) => <Head key={s.id} icon={SIGNAL_ICON[s.id]} name={SIGNAL_SHORT[s.id]} tip={SIGNAL_FORMULA[s.id]} />)}
      <Head icon="userPlus" name="涨粉/万" tip="每万播涨粉 = 涨粉 ÷ 当时播放 × 10000。抖音自动回流；回流没有的点行尾 ⋯ 补后台数" />
      <Head icon="boss" name="31岁+" tip="后台观众画像里 31 岁以上的占比。抖音自动回流（只抓发布 14 天内的）；回流没有的点行尾 ⋯ 手填" />
      <th aria-label="操作" />
    </tr></thead>
  );
}

/** 当前过滤的档位刷新后没了，也留着它的标签（0 条），不然没处点掉 */
function chipList(items: RecentItem[], filter: TierKind | null) {
  const list = tierCounts(items);
  return filter && !list.some((c) => c.kind === filter) ? [...list, { kind: filter, count: 0 }] : list;
}

/** §O.86 档位小标签：点 = 只看这一档，再点 = 取消 */
function TierChips(props: { items: RecentItem[]; filter: TierKind | null; onPick: (k: TierKind | null) => void }) {
  return (
    <div className="dv-chips" role="group" aria-label="按档位筛选">
      {chipList(props.items, props.filter).map(({ kind, count }) => {
        const on = props.filter === kind;
        return (
          <button key={kind} className={"dv-chip " + (TIER_CLASS[kind] ?? "t-wait") + (on ? " is-on" : "")} aria-pressed={on} onClick={() => props.onPick(on ? null : kind)}>
            <Icon name={TIER_ICON[kind]} size={14} />{TIER_SHORT[kind]} <b>{count}</b>{on && <span className="dv-chip-x">只看这档 ×</span>}
          </button>
        );
      })}
    </div>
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

function recentInfo(absolute: boolean, up: Upcoming | null): ReactNode {
  return <>
    同龄比：D+3 = 发布后第 3 天的累计播放，没有当天读数就用前后一天并标 ≈。
    {absolute ? "档位看 D+7：卡池 < 2,500 · 加推 2,500–3 万 · 放量 > 3 万；" : "档位看 D+7 ÷ 平时：≥1.5 倍明显好于平时，<0.67 明显低于平时；"}
    没到 D+7 先按 D+3 暂定（标「暂」），不满 D+3 写「还在测」。平时 = 近 30 天发布作品同龄读数的中位数。
    粗体 = 好于平时，红色 = 差于平时（2 秒跳出越低越好）。涨粉、31 岁+ 来自自动回流，回流没有的才用手填：「手」= 手填，「导」= 导入，「旧」= 沿用较早一次回流读数。点标题打开稿件，行尾 ⋯ 补后台数、标支柱、看各次快照。
    <span className="dv-next"><UpcomingNote up={up} /></span>
  </>;
}

export function RecentCard(props: { platform: string; items: RecentItem[]; base: Baseline; signals: Signal[]; data: DataPageData; onChanged: () => void; openEditor: (id: string) => void; openSettings: () => void }) {
  const { items, signals } = props;
  const [filter, setFilter] = useState<TierKind | null>(null);
  const [more, setMore] = useState(false);
  if (!items.length) {
    return <QCard q="最近发的，起来了几条" answer={`${platformLabel(props.platform)}还没有数据`}><button className="data-link" onClick={props.openSettings}>去设置打开自动回流 →</button></QCard>;
  }
  const shown = filter ? items.filter((i) => i.tier.kind === filter) : items;
  const rows = more ? shown : shown.slice(0, FIRST_ROWS);
  return (
    <QCard q={`最近 ${items.length} 条，起来了几条`} className="dv-card" infoText="口径" info={recentInfo(props.platform === "douyin", props.data.upcoming)}
      aside={<span className="dq-sub">同龄比：都按发布后第 1 / 3 / 7 天</span>}>
      {props.data.upcoming?.state === "overdue" && <p className="dp-alert" role="status"><Icon name="warn" size={14} />《{props.data.upcoming.title}》到点了还没确认公开</p>}
      <TierChips items={items} filter={filter} onPick={(k) => { setFilter(k); setMore(false); }} />
      <div className="dv-scroll">
        <table className="dv-table">
          <HeadRow signals={signals} />
          <tbody>
            <BaseRow base={props.base} signals={signals} />
            {rows.map((it) => <ItemRow key={it.row.id} item={it} signals={signals} data={props.data} onChanged={props.onChanged} openEditor={props.openEditor} />)}
          </tbody>
        </table>
      </div>
      {!shown.length && <p className="muted dv-empty">这一档没有作品</p>}
      {shown.length > FIRST_ROWS && (
        <button className="data-link dv-morebtn" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "收起 ▴" : `还有 ${shown.length - FIRST_ROWS} 条 ▾`}</button>
      )}
    </QCard>
  );
}
