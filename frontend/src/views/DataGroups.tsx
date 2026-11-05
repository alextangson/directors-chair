/**
 * 「起来的和卡住的，差在哪」（数据页规格 §K.67）：按档位分组的信号中位数 + 一句结论 + 两个按钮。
 * 「让总编辑读一读这批」只把两张表拼成纯文本填进右侧输入框，创始人自己按发送。
 */
import { Button } from "../components/Button";
import { QCard } from "./DataQCard";
import { CHIEF_PREFILL_EVENT } from "./hand-off";
import { TIER_LABEL } from "./data-cohort";
import { fmtSignal, groupAnswer, type Groups } from "./data-groups";

export function GroupsCard(props: { groups: Groups; chiefText: () => string; openRetro: () => void }) {
  const g = props.groups;
  const { parts, key } = groupAnswer(g);
  const ask = () => window.dispatchEvent(new CustomEvent(CHIEF_PREFILL_EVENT, { detail: { text: props.chiefText() } }));
  const cols = g.groups.length;
  return (
    <QCard q="起来的和卡住的，差在哪" answer={parts}
      note={<>每组只有几条，只看方向。跳出和完播也是平台推给谁的结果，不全是原因。内容上的原因（标题、开头、选题）数据里没有，要靠复盘或问总编辑。</>}>
      {g.signals.length > 0 && (
        <div className="cmp" style={{ gridTemplateColumns: `1.3fr repeat(${cols}, 1fr)` }}>
          <div className="h">近 30 天 {g.total} 条，按档位分组的中位数</div>
          {g.groups.map((x) => <div key={x.kind} className="h">{TIER_LABEL[x.kind]} · {x.count} 条</div>)}
          {g.signals.map((s) => (
            <div key={s.id} className="cmp-row" style={{ display: "contents" }}>
              <div className={s.id === key ? "key" : ""}>{s.label}</div>
              {g.groups.map((x) => <div key={x.kind} className={s.id === key ? "key" : ""}>{x.med[s.id] === undefined ? <span className="dim">{x.count ? "没有读数" : "—"}</span> : fmtSignal(s, x.med[s.id]!)}</div>)}
            </div>
          ))}
        </div>
      )}
      {g.signals.length === 0 && <p className="muted">这个平台的数据里没有跳出、完播、收藏、转发这几项，分不了组比。</p>}
      <div className="row-actions">
        <Button variant="primary" onClick={ask}>让总编辑读一读这批</Button>
        <Button onClick={props.openRetro}>看最近的复盘</Button>
      </div>
    </QCard>
  );
}
