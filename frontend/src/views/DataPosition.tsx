/**
 * 「新定位走得对不对」（数据页规格 §K.68）：不随平台标签切换；四格目标 + 一句结论。
 * 目标和日期在 data-position 的 POSITIONING 常量（出处 11-05 报告 §3.4）。
 */
import { QCard } from "./DataQCard";
import { LeadsEditor } from "./DataManual";
import { POSITIONING, positionAnswer, positionStats, type Goal } from "./data-position";
import { fmtViews, type DataPageData } from "./data-lib";

function Cell(props: { k: string; goal: Goal; fmt: (v: number) => string; target: string }) {
  const { goal } = props;
  return (
    <div className="goal">
      <div className="k">{props.k}</div>
      <div className={"v" + (goal.met === false ? " bad" : "")}>{goal.value === null ? "—" : props.fmt(goal.value)} <small>/ 目标 ≥ {props.target}</small></div>
      <div className="s">{goal.sub}</div>
    </div>
  );
}

export function PositionCard(props: { data: DataPageData; now: number; onChanged: () => void }) {
  const s = positionStats(props.data.rows, props.data.manual, props.now);
  const g = POSITIONING.goals;
  const l = s.leads;
  return (
    <QCard q={`新定位走得对不对（${POSITIONING.start.slice(5)} 定，${POSITIONING.review.slice(5)} 验收）`} answer={positionAnswer(s)}
      note="只算 11-05 及之后在抖音发布、标了支柱的作品。每条作品先在上面的表里标 A / B / C 或「旧定位」才能分组；31 岁+ 和涨粉用自动回流的数，回流没有的点「补后台数」手填。">
      <div className="goals">
        <Cell k="A 拆作业 · D+7 中位" goal={s.aD7} fmt={fmtViews} target={fmtViews(g.aD7)} />
        <Cell k="A 拆作业 · 31 岁+ 中位" goal={s.aAge} fmt={(v) => `${v.toFixed(1)}%`} target={`${g.aAge31}%`} />
        <Cell k="B、C 线索题 · 每万播涨粉中位" goal={s.bc} fmt={(v) => v.toFixed(1)} target={String(g.bcFollowsPer10k)} />
        <div className="goal">
          <div className="k">私信线索（11-05 起累计）</div>
          <div className={"v" + (l.met === false ? " bad" : "")}>{l.weeks ? `${l.company} · ${l.coop}` : "—"} <small>/ 讲了公司 ≥{g.leadsCompany} · 问合作 ≥{g.leadsCoop}</small></div>
          <div className="s">{l.weeks ? `已记 ${l.weeks} 周` : "还没开始记"} · {l.thisWeek ? "本周已记" : "本周还没记"} · <LeadsEditor manual={props.data.manual} now={props.now} onChanged={props.onChanged} /></div>
        </div>
      </div>
    </QCard>
  );
}
