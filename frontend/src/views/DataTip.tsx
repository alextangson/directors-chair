/**
 * 数据页的悬停层（数据页规格 §N.82）：鼠标悬停或键盘聚焦都显示，Esc 关。
 * 提示文字一直在 DOM 里（hidden），由 aria-describedby 指过去，读屏和测试都读得到。
 * 包住的东西自己能聚焦（按钮）时传 focusable={false}，免得多一个 Tab 停点。
 */
import { useId, useState, type ReactNode } from "react";
import { Icon } from "../components/Icon";

export function Tip(props: { tip: ReactNode; children: ReactNode; className?: string; focusable?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const focusable = props.focusable ?? true;
  return (
    <span className={"dtip" + (props.className ? ` ${props.className}` : "")} tabIndex={focusable ? 0 : undefined}
      aria-describedby={id} aria-label={props.label}
      onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
      onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      {props.children}
      <span role="tooltip" id={id} className="dtip-body" hidden={!open}>{props.tip}</span>
    </span>
  );
}

/** 卡片头右侧的「ⓘ 口径」 */
export function InfoTip(props: { tip: ReactNode; text?: string }) {
  return (
    <Tip tip={props.tip} className="dinfo" label={props.text ?? "说明"}>
      <Icon name="info" size={14} />{props.text}
    </Tip>
  );
}
