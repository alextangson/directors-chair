/**
 * 「起来的和卡住的，差在哪」（数据页规格 §K.67 → §O.89）：每个信号一组三根横条（最高 / 中间 / 最低档，ink / line-2 / hot），
 * 条长 = 该信号三档里的最大值为满格；某档没有作品就少那根条，该平台没有的信号不出那一组。
 * 结论句按固定优先级挑信号（data-groups.groupAnswer）。「问总编辑为什么」只把两张表拼成纯文本填进右侧输入框。
 */
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { QCard } from "./DataQCard";
import { CHIEF_PREFILL_EVENT } from "./hand-off";
import { TIER_SHORT } from "./data-cohort";
import { HEADLINE_ORDER, fmtSignal, groupAnswer, type Group, type Groups } from "./data-groups";
import { SIGNAL_ICON, SIGNAL_SHORT } from "./data-icons";
import type { Signal } from "./data-cohort";

const BAR_TONE = ["b-hi", "b-mid", "b-lo"];

/** 三档里按位置定颜色：第一档 ink、最后一档 hot、中间 line-2 */
function tone(g: Groups, x: Group): string {
  const i = g.groups.indexOf(x);
  return BAR_TONE[i === 0 ? 0 : i === g.groups.length - 1 ? 2 : 1];
}

function SignalBars({ g, s, isKey }: { g: Groups; s: Signal; isKey: boolean }) {
  const present = g.groups.filter((x) => x.count > 0);
  const max = Math.max(...present.map((x) => Math.abs(x.med[s.id] ?? 0)), 0);
  return (
    <div className={"gb-row" + (isKey ? " is-key" : "")}>
      <span className="gb-n"><Icon name={SIGNAL_ICON[s.id]} size={14} />{SIGNAL_SHORT[s.id]}</span>
      <div className="gb-bars">
        {present.map((x) => {
          const v = x.med[s.id];
          const w = v === undefined || !max ? 0 : (Math.abs(v) / max) * 100;
          return (
            <div key={x.kind} className="gb-line" aria-label={`${TIER_SHORT[x.kind]} ${v === undefined ? "没有读数" : fmtSignal(s, v)}`}>
              <span className={"gb-b " + tone(g, x)} style={{ width: `${w}%` }} />
              <i>{v === undefined ? "—" : fmtSignal(s, v)}</i>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GroupsCard(props: { groups: Groups; chiefText: () => string; openRetro: () => void }) {
  const g = props.groups;
  const { parts, key } = groupAnswer(g);
  const ask = () => window.dispatchEvent(new CustomEvent(CHIEF_PREFILL_EVENT, { detail: { text: props.chiefText() } }));
  const sigs = HEADLINE_ORDER.flatMap((id) => g.signals.filter((s) => s.id === id));
  return (
    <QCard q="起来的和卡住的，差在哪" answer={parts} className="dg-card"
      info={<>近 30 天发布、档位已定的作品按档位分组，每根条是组内中位数（信号读 D+3）。每组只有几条，只看方向。跳出和完播也是平台推给谁的结果，不全是原因；内容上的原因（标题、开头、选题）数据里没有，要靠复盘或问总编辑。</>}>
      {sigs.length > 0 && g.total > 0 && (
        <>
          <div className="gb">{sigs.map((s) => <SignalBars key={s.id} g={g} s={s} isKey={s.id === key} />)}</div>
          <div className="gb-legend">
            {g.groups.filter((x) => x.count > 0).map((x) => <span key={x.kind}><i className={"gb-b " + tone(g, x)} />{TIER_SHORT[x.kind]} {x.count}</span>)}
            <span className="gb-total">近 30 天 {g.total} 条 · 只看方向</span>
          </div>
        </>
      )}
      {sigs.length === 0 && <p className="muted">这个平台的数据里没有跳出、完播、收藏、转发这几项，分不了组比。</p>}
      <div className="row-actions">
        <Button variant="primary" onClick={ask}><Icon name="spark" size={14} />问总编辑为什么</Button>
        <Button onClick={props.openRetro}><Icon name="book" size={14} />看复盘</Button>
      </div>
    </QCard>
  );
}
