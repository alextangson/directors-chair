/**
 * 数据页的两个壳：问答卡（灰色问题 → 一句结论 → 证据 → 说明，数据页规格 §H.53）和底部折叠项（§K.69）。
 */
import { useState, type ReactNode } from "react";
import { Card } from "../components/Card";
import type { Part } from "./data-answers";

export function Answer({ parts }: { parts: Part[] }) {
  return <>{parts.map((p, i) => (p.hot ? <em key={i}>{p.text}</em> : <span key={i}>{p.text}</span>))}</>;
}

export function QCard(props: { q: ReactNode; answer: Part[] | string; children?: ReactNode; note?: ReactNode; className?: string }) {
  const parts = typeof props.answer === "string" ? [{ text: props.answer }] : props.answer;
  return (
    <Card className={"dq" + (props.className ? ` ${props.className}` : "")}>
      <div className="dq-q">{props.q}</div>
      <div className="dq-a"><Answer parts={parts} /></div>
      {props.children}
      {props.note && <div className="dq-note">{props.note}</div>}
    </Card>
  );
}

/** 底部折叠：摘要一行，点开才渲染内容 */
export function Fold(props: { summary: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className={"data-all data-fold" + (props.className ? ` ${props.className}` : "")}>
      <button className="data-all-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{props.summary}</span>
        <span className="muted">{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>
      {open && <div className="data-all-body">{props.children}</div>}
    </Card>
  );
}
