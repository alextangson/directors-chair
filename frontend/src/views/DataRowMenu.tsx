/**
 * 行尾「⋯」菜单（数据页规格 §O.88、§N.82）：补后台数（打开原弹层）、标支柱（子菜单 A/B/C/旧定位）、看各次快照（展开行）。
 * 是按钮，键盘可达；打开后焦点落到第一项；Esc 或点外面关，Esc 关后焦点回到「⋯」。
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { PillarItems } from "./DataManual";
import type { ManualData, Work } from "./data-lib";

/** 同一时间只开一个菜单：开新的先关上一个 */
let closeOpen: (() => void) | null = null;

export function RowMenu(props: {
  title: string; work: Work | null; manual: ManualData; onChanged: () => void; snapsOpen: boolean;
  onManual: () => void; onSnaps: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  // Safari 点按钮不给焦点：按下菜单项那一下的失焦 relatedTarget 是 null，别当成「焦点出去了」把菜单关掉吞了这次点击
  const pressing = useRef(false);
  const close = (refocus = false) => { setOpen(false); setSub(false); if (refocus) btn.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const mine = () => { setOpen(false); setSub(false); };
    if (closeOpen && closeOpen !== mine) closeOpen();
    closeOpen = mine;
    wrap.current?.querySelector<HTMLButtonElement>("[role=menu] button")?.focus();
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) { setOpen(false); setSub(false); } };
    document.addEventListener("mousedown", away);
    return () => { document.removeEventListener("mousedown", away); if (closeOpen === mine) closeOpen = null; };
  }, [open]);
  const pickThen = (fn: () => void) => () => { close(); fn(); };
  const { work } = props;
  return (
    <span className="dm-anchor dv-menu" ref={wrap}
      onPointerDown={() => { pressing.current = true; }} onPointerUp={() => { pressing.current = false; }} onPointerCancel={() => { pressing.current = false; }}
      onBlur={(e) => { if (open && !pressing.current && !wrap.current?.contains(e.relatedTarget as Node | null)) { setOpen(false); setSub(false); } }}
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); close(true); } }}>
      <button ref={btn} className="dv-dots" aria-label={`更多操作：${props.title}`} aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Icon name="dots" />
      </button>
      {open && (
        <div className="dv-menu-pop" role="menu" aria-label="这条作品">
          {work && <button role="menuitem" className="dm-item" onClick={pickThen(props.onManual)}><Icon name="pen" size={14} />补后台数（涨粉 / 31岁+）</button>}
          {work && <button role="menuitem" className="dm-item" aria-expanded={sub} onClick={() => setSub(!sub)}><Icon name="tag" size={14} />标支柱 {sub ? "▾" : "▸"}</button>}
          {work && sub && <PillarItems work={work} manual={props.manual} onChanged={props.onChanged} onDone={() => close(true)} />}
          <button role="menuitem" className="dm-item" onClick={pickThen(props.onSnaps)}><Icon name="list" size={14} />{props.snapsOpen ? "收起各次快照" : "看各次快照"}</button>
        </div>
      )}
    </span>
  );
}
