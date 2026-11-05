/**
 * 「等你拍板」（review-inbox §2、§3、§4）：看板最上方。没事时收成一行「没有等你拍板的事」，有事自动展开。
 * 一行一件事（缩略图、说人话的标题、稿名 + 谁在等、多久以前；有 agent 在等的行首小蓝点）。点开 = 右侧面板。
 * 同一条稿的同种候选合成一行、稿子合成一行（只是显示；每件照旧按自己的 item_id + gen 决定）。
 * 做完：底部深色小提示「结果 · 撤回 · 还有 N 件」（10 秒），自动打开下一件；↓ / ↑ 切换，回车 = 主按钮。
 * 列表 5 秒轮询；面板开着的那件在别处处理掉了就提示「已在别处处理」。
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { groupByTheme } from "../pipeline-model";
import { Button } from "../../components/Button";
import { relativeLabel } from "../../time-format";
import { focusPick } from "./inbox-focus";
import { decideItem, INBOX_OPEN_EVENT, loadInbox, mediaUrl, undoDecision, type InboxOpenDetail } from "./review-api";
import { invoke, SESSION_EXPIRED } from "../../transport";
import { LessonPanel } from "./LessonGroup";
import { DONE_TEXT, isLessonRow, rowVerb, quickAction, staleLine, groupRows, nextRowAfter, previewFact, sortItems, stepRow, thumbKind, undoFor, type InboxAction, type InboxItem, type Row } from "./review-model";
import { PrimaryContext, ReviewPanel } from "./ReviewPanel";
import { GroupPanel } from "./ReviewGroup";
import { useInboxNotify } from "./review-notify";
import "./review.css";

export const POLL_MS = 5000;
const INTERACTIVE = "button, a, input, textarea, select, [role=button], [role=tab], [contenteditable=''], [contenteditable=true]";
export const UNDO_MS = 10_000;

interface Toast { text: string; undo: (() => Promise<void>) | null; left: number }

/** 行首缩略图：封面 / 候选封面是图，成片 / 候选成片是视频帧；只有稿子类是「稿」 */
export function Thumb(p: { item: InboxItem }) {
  const k = thumbKind(p.item), cid = p.item.content_id, fid = previewFact(p.item);
  if (k === "cover" && cid && fid) return <span className="ri-thumb"><img alt="" src={mediaUrl(cid, fid)} /></span>;
  if (k === "video" && cid && fid) return <span className="ri-thumb"><video muted preload="metadata" src={`${mediaUrl(cid, fid)}#t=0.5`} /></span>;
  return <span className="ri-thumb">{k === "cover" ? "图" : k === "video" ? "片" : k === "srt" ? "字" : "稿"}</span>;
}

/** 封面行：两张都放大到能判断（3:4 + 4:3） */
function CoverPair(p: { item: InboxItem }) {
  const cid = p.item.content_id;
  const want = p.item.actions.find((a) => a.action === "pick_cover")?.params?.group_id;
  const groups = (p.item.detail.groups as Array<{ group_id: string; "3:4": { fact_id: string } | null; "4:3": { fact_id: string } | null }> | undefined) ?? [];
  const g = groups.find((x) => x.group_id === want) ?? groups[0];
  if (!cid || !g) return <Thumb item={p.item} />;
  return <span className="ri-cover-pair">{g["3:4"] && <img alt="竖版 3:4" src={mediaUrl(cid, g["3:4"].fact_id)} />}{g["4:3"] && <img alt="横版 4:3" src={mediaUrl(cid, g["4:3"].fact_id)} />}</span>;
}

/** 行上直接点的主按钮：在途时禁用，失败就地写原因；成功后走原来的刷新让这行消失 */
function QuickButton(p: { row: Row; a: InboxAction; run: (item: InboxItem, a: InboxAction) => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const text = p.a.action === "pick_cover" ? String(p.a.params?.cover_text ?? "") : "";
  return <span className="ri-quick" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
    {text && <span className="ri-quick-text">封面字：{text}</span>}
    <Button variant="primary" disabled={busy} onClick={async () => {
      setBusy(true); setErr(null);
      try { setErr(await p.run(p.row.items[0], p.a)); } finally { setBusy(false); }
    }}>{busy ? "在记…" : p.a.label}</Button>
    {err && <span className="ri-reason" role="alert">{err}</span>}
  </span>;
}

/** 标签页在后台时轮询放慢到 30 秒（不停）：后台标签页也要能弹提醒、更新标题件数（整分支审 5 P2） */
export const HIDDEN_POLL_MS = 30_000;

/** variant="home"：首页「要你做的」的紧凑列表（动词 · 标题 · 一行说明 · →），点开仍是同一个面板、同一套动作 */
/** variant="panel"：不画列表，只给面板和提示（内容管线页用：卡上的「认英文稿 →」用 openInboxItem 打开同一个面板）；onItems 把读到的列表交出去 */
export function ReviewInbox(props: { focusContent?: string; focusTypes?: string[]; hiddenPollMs?: number; variant?: "home" | "panel"; paused?: boolean; onItems?: (items: InboxItem[]) => void }) {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 上一次读成功的时间：读失败时列表停在那一刻，列表头写明（整分支审 3 P2） */
  const [lastOkAt, setLastOkAt] = useState<number | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [held, setHeld] = useState<Row | null>(null);
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const busy = useRef(false);
  const primaryRef = useRef<(() => void) | null>(null);
  const setPrimary = useCallback((fn: (() => void) | null) => { primaryRef.current = fn; }, []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onItems = useRef(props.onItems);
  onItems.current = props.onItems;
  const request = useRef(0), live = useRef(true);
  const latestItems = useRef<InboxItem[] | null>(null);
  const includeDrafts = useRef(Boolean(props.focusContent));
  const previousFocus = useRef(props.focusContent);

  const reload = useCallback(async (): Promise<InboxItem[] | null> => {
    const mine = ++request.current;
    const r = await loadInbox({ includeDrafts: includeDrafts.current });
    if (!live.current) return null;
    if (mine !== request.current) return latestItems.current;
    if (!r.ok) { setError(r.error); return null; }
    const sorted = sortItems(r.data.items);
    latestItems.current = sorted;
    setItems(sorted); setError(null); setLastOkAt(Date.now());
    onItems.current?.(sorted);
    return sorted;
  }, []);
  useEffect(() => {
    live.current = true;
    if (props.paused) return () => { live.current = false; ++request.current; };
    void reload();
    let last = Date.now();
    const hiddenMs = props.hiddenPollMs ?? HIDDEN_POLL_MS;
    const t = setInterval(() => {
      if (document.hidden && Date.now() - last < hiddenMs) return;
      last = Date.now();
      void reload();
    }, Math.min(POLL_MS, hiddenMs));
    return () => { clearInterval(t); live.current = false; ++request.current; };
  }, [reload, props.hiddenPollMs, props.paused]);
  useEffect(() => {
    if (previousFocus.current === props.focusContent) return;
    previousFocus.current = props.focusContent;
    includeDrafts.current = Boolean(props.focusContent);
    void reload();
  }, [props.focusContent, reload]);

  const list = items ?? [];
  // 「要你做的」按主题分组显示（管线重规划 §8-5）：同一主题的行挨在一起，键盘上下切也按这个顺序
  const themed = groupByTheme(groupRows(list));
  const rows = themed.flatMap((g) => g.rows);
  const themeHead = new Map(themed.filter((g) => g.theme && themed.length > 1).map((g) => [g.rows[0].key, g.theme!.title]));
  const rowOfItem = (id: string) => rows.find((r) => r.items.some((i) => i.item_id === id)) ?? null;
  const open = useCallback((row: Row | null) => { setOpenKey(row?.key ?? null); setHeld(row); }, []);
  // 件数 = 创始人看到的行数（合成的行算一件），列表头和标签页标题用同一个数
  const stale = Boolean(error && items);
  const staleText = stale ? staleLine(error!, lastOkAt, error === SESSION_EXPIRED) : null;
  const notify = useInboxNotify(items, (id) => { setCollapsed(false); open(rowOfItem(id)); }, rows.length, stale);
  // 卡片 / 工作台的「去『等你拍板』处理」：打开这条稿的那件事
  useEffect(() => {
    if (props.paused) return; // 藏起来的管线不抢首页的「去处理」
    const on = (e: Event) => {
      const d = (e as CustomEvent<InboxOpenDetail>).detail;
      includeDrafts.current = true;
      const pick = (xs: InboxItem[]) => focusPick(xs, d.content_id, d.types);
      const hit = pick(list);
      if (hit) { setCollapsed(false); open(rowOfItem(hit.item_id)); return; }
      // 刚做的决定刚生出这件事（「我现在就要审」）：先读一遍再打开（verifier 2a P3）
      void reload().then((fresh) => {
        const h = fresh ? pick(fresh) : undefined;
        if (h) { setCollapsed(false); open(groupRows(fresh!).find((r) => r.items.some((i) => i.item_id === h.item_id)) ?? null); }
      });
    };
    window.addEventListener(INBOX_OPEN_EVENT, on);
    return () => window.removeEventListener(INBOX_OPEN_EVENT, on);
  });
  const focusRequest = useRef<string | null>(null), focused = useRef<string | null>(null);
  useEffect(() => {
    const key = props.focusContent ? JSON.stringify([props.focusContent, props.focusTypes ?? []]) : null;
    if (focusRequest.current !== key) {
      focusRequest.current = key;
      focused.current = null;
      if (key) open(null);
    }
    if (!key || focused.current === key || !props.focusContent || !items) return;
    const hit = focusPick(items, props.focusContent, props.focusTypes);
    if (hit) { focused.current = key; setCollapsed(false); open(rowOfItem(hit.item_id)); }
  });
  const current = rows.find((r) => r.key === openKey) ?? null;
  const shown = current ?? held;

  const showToast = (t: Toast) => {
    setToast(t);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), UNDO_MS);
  };

  /** 行上直接点：不开面板；失败回原因（就地显示），成功照常提示 + 刷新 */
  const quick = async (item: InboxItem, a: InboxAction): Promise<string | null> => {
    if (busy.current) return "上一件还在处理，稍等再点";
    if (stale) return `${staleText ?? "连不上导演椅"}：这次没记上`;
    busy.current = true;
    try {
      const r = await decideItem({ content_id: item.content_id ?? undefined, item_id: item.item_id, gen: item.gen, action: a.action, ...(a.params ?? {}) });
      const fresh = (await reload()) ?? list;
      if (!r.ok) return r.error;
      const u = item.content_id ? undoFor(item, a.action, r.data) : null;
      const cid = item.content_id!;
      showToast({ text: DONE_TEXT[a.action] ?? "记下了", left: groupRows(fresh).length,
        undo: u ? async () => {
          const x = await undoDecision(cid, u.action, u.params);
          setToast(null);
          showToast({ text: x.ok ? "撤回了" : x.error, undo: null, left: groupRows((await reload()) ?? []).length });
        } : null });
      return null;
    } finally { busy.current = false; }
  };

  const act = async (item: InboxItem, a: InboxAction, extra: Record<string, unknown> = {}, quiet = false) => {
    if (busy.current) return false;
    // 列表停住了（连不上 / 登录过期）：不在旧列表上悄悄点，明说为什么没记上
    if (stale) { showToast({ text: `${staleText ?? "连不上导演椅"}：这次没记上，等连上再点`, undo: null, left: rows.length }); return false; }
    busy.current = true;
    try {
      const r = await decideItem({ content_id: item.content_id ?? undefined, item_id: item.item_id, gen: item.gen, action: a.action, ...(a.params ?? {}), ...extra });
      const before = rows;
      const fresh = (await reload()) ?? list;
      // 「还有 N 件」数的是看到的行（verifier 2a P3），和列表头一致
      const leftRows = groupRows(fresh).length;
      if (!r.ok) { showToast({ text: r.error, undo: null, left: leftRows }); return false; }
      if (quiet) return true;
      const u = item.content_id ? undoFor(item, a.action, r.data) : null;
      const cid = item.content_id!;
      const doneKey = before.find((row) => row.items.some((i) => i.item_id === item.item_id))?.key ?? item.item_id;
      const next = nextRowAfter(groupRows(fresh), doneKey, before);
      showToast({ text: DONE_TEXT[a.action] ?? "记下了", left: leftRows,
        undo: u ? async () => {
          const x = u.transition ? await invoke("content:transition", { id: cid, ...u.params }).then((y) => (y.ok ? { ok: true as const } : { ok: false as const, error: y.error ?? "没撤回成" }))
            : await undoDecision(cid, u.action, u.params);
          setToast(null);
          showToast({ text: x.ok ? "撤回了" : x.error, undo: null, left: groupRows((await reload()) ?? []).length });
        } : null });
      open(next);
      return true;
    } finally { busy.current = false; }
  };

  /** 合成行里的「都不是」：逐件按各自的代次否掉 */
  const rejectAll = async (group: InboxItem[]) => {
    let n = 0;
    for (const i of group) {
      const a = i.actions.find((x) => x.action === "reject_candidate");
      if (a && await act(i, a, {}, true)) n++;
    }
    const fresh = (await reload()) ?? list;
    showToast({ text: `记下了，${n} 件都不是`, undo: null, left: groupRows(fresh).length });
    open(nextRowAfter(groupRows(fresh), shown?.key ?? "", rows));
  };

  // ↓ / ↑ 切换；回车 = 主按钮（只对单件的行）；Esc 关面板。输入框里不接管
  // 藏起来的管线（paused）完全不接键盘：否则在别的页面按回车会替创始人拍板一件看不见的事
  useEffect(() => {
    if (props.paused) return;
    const onKey = (e: KeyboardEvent) => {
      // 焦点在任何可操作的控件上（按钮、链接、输入框、选项、版本切换…）时不接管：回车应该按那个控件自己（整分支审 P1）
      const t = e.target as HTMLElement | null;
      if (t && typeof t.closest === "function" && t.closest(INTERACTIVE)) return;
      if (!rows.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); open(stepRow(rows, openKey, e.key === "ArrowDown" ? 1 : -1)); }
      else if (e.key === "Enter" && current && primaryRef.current) { e.preventDefault(); primaryRef.current(); }
      else if (e.key === "Escape" && openKey) open(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const expanded = collapsed === null ? list.length > 0 : !collapsed;
  const panels = <>
    <PrimaryContext.Provider value={setPrimary}>
    {shown && isLessonRow(shown) ? <LessonPanel key={shown.key} row={current ?? shown} gone={!current} onClose={() => open(null)} reload={reload} />
      : shown && (shown.items.length === 1
      ? <ReviewPanel item={shown.items[0]} gone={!current} onClose={() => open(null)} act={async (a, extra) => { await act(shown.items[0], a, extra); }} />
      : <GroupPanel row={current ?? shown} gone={!current} onClose={() => open(null)} act={async (i, a, extra) => { await act(i, a, extra); }} rejectAll={rejectAll} />)}
    </PrimaryContext.Provider>
    {toast && <div className="ri-toast" role="status"><span>{toast.text}</span>
      {toast.undo && <button onClick={() => void toast.undo!()}>撤回</button>}
      <span className="ri-left">{toast.left > 0 ? `还有 ${toast.left} 件` : "都处理完了"}</span></div>}
  </>;
  // 管线页：列表读不出来 / 停住时照实说一行，否则卡上的「认英文稿 →」会悄悄消失或过期
  if (props.variant === "panel") return <div className="ri-panel-only">
    {(staleText || (error && !items)) && <p className="ri-home-warn" role="alert">{staleText ?? `「等你拍板」读不出来：${error}`}，卡上的认稿按钮可能不全</p>}
    {panels}</div>;
  if (props.variant === "home") return <section className="ri-home" aria-label="要你做的">
    <div className="ri-home-h"><h2>要你做的</h2>
      {rows.length > 0 && <span className="ri-home-count">{rows.length} 件</span>}
      {notify.canAsk && rows.length > 0 && <button className="ri-home-link" onClick={notify.ask}>打开提醒</button>}</div>
    {staleText && <p className="ri-home-warn" role="alert">{staleText}</p>}
    <div className="ri-home-list">
      {rows.length === 0 && <p className="ri-home-empty">{error && !items ? `「要你做的」读不出来：${error}` : items === null ? "读取中" : "没有要你定的"}</p>}
      {rows.map((r) => {
        // 首页按稿名排（mock）：主行 = 稿名，说明行 = 这件事；组头只在一个主题下有两件以上时出，免得和稿名重复
        const head = themed.find((g) => g.rows[0].key === r.key && g.rows.length > 1)?.theme?.title;
        const name = r.items[0]?.title || r.title;
        return <Fragment key={r.key}>{head !== undefined && <div className="ri-home-theme" aria-hidden="true">{head || "（无标题）"}</div>}
          <button className={"ri-home-row" + (r.key === openKey ? " on" : "")} aria-label={r.title} onClick={() => open(r)}>
            <span className="verb">{rowVerb(r)}</span>
            <span className="tx"><span className="t">{name}</span><span className="m">{name === r.title ? "" : `${r.title} · `}{relativeLabel(r.since)}</span></span>
            <span className="arr">→</span>
          </button></Fragment>; })}
    </div>
    {rows.length > 0 && <p className="ri-home-foot">按主题分组；每件仍按原稿关闭。</p>}
    {panels}
  </section>;
  return <section className="ri" aria-label="等你拍板">
    <div className="ri-head">
      {list.length === 0 ? <span className="ri-empty">{error ? `「等你拍板」读不出来：${error}` : items === null ? "等你拍板 · 读取中" : "没有等你拍板的事"}</span>
        : <><strong>等你拍板</strong><span className="ri-count">{rows.length} 件</span>
          {staleText && <span className="ri-warn" role="alert">{staleText}</span>}
          <span className="ri-toggle">{notify.canAsk && <Button variant="quiet" onClick={notify.ask}>打开提醒</Button>}
            <Button variant="quiet" onClick={() => setCollapsed(expanded)}>{expanded ? "收起" : "展开"}</Button></span></>}
    </div>
    {expanded && rows.length > 0 && <ul className="ri-list">{rows.map((r) => {
      const qa = quickAction(r);
      const head = themeHead.get(r.key);
      return <Fragment key={r.key}>{head !== undefined && <li className="ri-theme" aria-hidden="true">{head || "（无标题）"}</li>}<li tabIndex={0} className={"ri-row" + (qa ? " ri-row-quick" : "") + (r.key === openKey ? " ri-on" : "")}
        aria-label={r.title} onClick={() => open(r)}>
        {r.agent_waiting ? <span className="ri-dot" aria-label="有 agent 在等" /> : <span />}
        {r.items[0].type === "cover_pick" ? <CoverPair item={r.items[0]} /> : <Thumb item={r.items[0]} />}
        <span className="ri-text"><div className="ri-title">{r.title}</div><div className="ri-sub">{r.sub}</div></span>
        {qa && <QuickButton row={r} a={qa} run={quick} />}
        <span className="ri-time">{relativeLabel(r.since)}</span>
      </li></Fragment>;
    })}</ul>}
    {panels}
  </section>;
}
