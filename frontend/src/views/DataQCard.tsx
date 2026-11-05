/**
 * 数据页的两个壳：问答卡（标题 + 右侧 ⓘ → 一句结论 → 证据，数据页规格 §H.53 + §N.79）和底部折叠项（§K.69、§O.91）。
 * 说明段落一律收进 ⓘ（info），不再在卡底铺一段。
 */
import { useState, type ReactNode } from "react";
import { Card } from "../components/Card";
import { Icon, type IconName } from "../components/Icon";
import { InfoTip } from "./DataTip";
import type { Part } from "./data-answers";

export function Answer({ parts }: { parts: Part[] }) {
  return <>{parts.map((p, i) => (p.hot ? <em key={i}>{p.text}</em> : <span key={i}>{p.text}</span>))}</>;
}

export function QCard(props: { q: ReactNode; answer?: Part[] | string; children?: ReactNode; info?: ReactNode; infoText?: string; aside?: ReactNode; className?: string }) {
  const parts = typeof props.answer === "string" ? [{ text: props.answer }] : props.answer;
  return (
    <Card className={"dq" + (props.className ? ` ${props.className}` : "")}>
      <div className="dq-h">
        <h2 className="dq-q">{props.q}</h2>
        {props.aside}
        {props.info && <InfoTip tip={props.info} text={props.infoText} />}
      </div>
      {parts && <div className="dq-a"><Answer parts={parts} /></div>}
      {props.children}
    </Card>
  );
}

/** 底部折叠：图标 + 一句摘要，点开才渲染内容 */
export function Fold(props: { summary: ReactNode; children: ReactNode; className?: string; icon?: IconName }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className={"data-all data-fold" + (props.className ? ` ${props.className}` : "")}>
      <button className="data-all-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="data-fold-s">{props.icon && <Icon name={props.icon} />}{props.summary}</span>
        <span className="muted">{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>
      {open && <div className="data-all-body">{props.children}</div>}
    </Card>
  );
}
