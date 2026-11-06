/**
 * 「新定位 · 12-03 验收」（数据页规格 §K.68 → §O.90）：不随平台标签切换；标题旁一个状态小标签，
 * 四格 = 图标 + 数值 / 目标 + 进度条（上限 100%）；没样本写「—」，原因在悬停。要你动手的（没标支柱、线索没记）露在外面。
 * 目标和日期在 data-position 的 POSITIONING 常量（出处 11-05 报告 §3.4）。
 */
import type { ReactNode } from "react";
import { Icon, type IconName } from "../components/Icon";
import { fmtCompact } from "../num-format";
import { Answer, QCard } from "./DataQCard";
import { Tip } from "./DataTip";
import { LeadsEditor } from "./DataManual";
import { POSITIONING, goalProgress, leadsProgress, positionAlerts, positionAnswer, positionBadge, positionStats, type Goal } from "./data-position";
import type { DataPageData } from "./data-lib";

function Track({ f }: { f: number }) {
  return <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f * 100)}><span style={{ width: `${f * 100}%` }} /></div>;
}

function Cell(props: { icon: IconName; k: string; value: string | null; target: string; tip: string; met: boolean | null; f: number; extra?: ReactNode }) {
  return (
    <div className="goal">
      <div className="k"><Icon name={props.icon} size={14} />{props.k}</div>
      <div className={"v" + (props.met === false ? " bad" : "")}>
        <Tip tip={props.tip}>{props.value ?? "—"}</Tip> <small>/ {props.target}</small>
      </div>
      <Track f={props.f} />
      {props.extra}
    </div>
  );
}

const pct = (v: number) => `${v.toFixed(1)}%`;
const fmtGoal = (g: Goal, f: (v: number) => string) => (g.value === null ? null : f(g.value));

export function PositionCard(props: { data: DataPageData; now: number; onChanged: () => void }) {
  const s = positionStats(props.data.rows, props.data.manual, props.now);
  const g = POSITIONING.goals;
  const l = s.leads;
  const alerts = positionAlerts(s);
  return (
    <QCard q={`新定位 · ${POSITIONING.review.slice(5)} 验收`} className="dp-card"
      aside={<span className="tier t-wait">{positionBadge(s)}</span>}
      info={<><Answer parts={positionAnswer(s)} />。只算 {POSITIONING.start.slice(5)} 及之后在抖音发布、标了支柱的作品：每条先在上面表格行尾 ⋯ 标 A / B / C 或「旧定位」才能分组；31 岁+ 和涨粉用自动回流的数，回流没有的在 ⋯ 里补后台数。线索格的进度取「讲公司 ÷ {g.leadsCompany}」和「问合作 ÷ {g.leadsCoop}」的较小值。</>}>
      {alerts.length > 0 && <p className="dp-alert"><Icon name="warn" size={14} />{alerts.join(" · ")}</p>}
      <div className="goals">
        <Cell icon="play" k="A 拆作业 · D+7 中位" value={fmtGoal(s.aD7, fmtCompact)} target={fmtCompact(g.aD7)} tip={s.aD7.sub} met={s.aD7.met} f={goalProgress(s.aD7, g.aD7)} />
        <Cell icon="boss" k="A 拆作业 · 31 岁+" value={fmtGoal(s.aAge, pct)} target={`${g.aAge31}%`} tip={s.aAge.sub} met={s.aAge.met} f={goalProgress(s.aAge, g.aAge31)} />
        <Cell icon="userPlus" k="B·C 线索题 · 涨粉/万" value={fmtGoal(s.bc, (v) => v.toFixed(1))} target={String(g.bcFollowsPer10k)} tip={s.bc.sub} met={s.bc.met} f={goalProgress(s.bc, g.bcFollowsPer10k)} />
        <Cell icon="chat" k="私信线索 · 讲公司 / 问合作" value={l.weeks ? `${l.company} · ${l.coop}` : null} target={`${g.leadsCompany} · ${g.leadsCoop}`}
          tip={`${l.weeks ? `已记 ${l.weeks} 周` : "还没开始记"} · ${l.thisWeek ? "本周已记" : "本周还没记"}`} met={l.met} f={leadsProgress(l)}
          extra={<LeadsEditor manual={props.data.manual} now={props.now} onChanged={props.onChanged} />} />
      </div>
    </QCard>
  );
}
