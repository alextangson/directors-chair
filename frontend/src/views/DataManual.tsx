/**
 * 手填的三个入口（数据页规格 §L.71–73、§L.75）：补后台数、支柱标签、记本周线索。
 * 保存时按钮禁用防连点；失败把原始错误留在弹层里，填的值不清空；成功后让数据页重新读。
 */
import { useState, type ReactNode } from "react";
import { Button } from "../components/Button";
import { confirmDialog, toast } from "../ui";
import { saveLeads, saveWorkManual } from "./board-api";
import { latest, type ManualData, type Pillar, type Work } from "./data-lib";
import { PILLAR_LABEL, age31Reading, followsPer10kReading, leadsPayload, manualPayload, mondayOf, pillarOf, type ManualInput } from "./data-position";
import { shanghaiDate } from "./data-cohort";

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

function Pop(props: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="dm-pop" role="dialog" aria-label={props.title} onClick={stop} onKeyDown={(e) => { if (e.key === "Escape") props.onClose(); }}>
      <div className="dm-pop-head"><b>{props.title}</b><button className="data-link" onClick={props.onClose}>关闭</button></div>
      {props.children}
    </div>
  );
}

function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done?: () => void) => {
    setBusy(true); setErr(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    done?.();
    onSaved();
  };
  return { busy, err, setErr, run };
}

/** §L.71 补后台数：涨粉 / 当时播放（预填最新播放）/ 31 岁+；留空 = 不改；清除要确认 */
export function ManualEditor(props: { work: Work; manual: ManualData; onChanged: () => void }) {
  const cur = props.manual.works[props.work.key];
  const now = latest(props.work).metrics.views;
  const [open, setOpen] = useState(false);
  const blank = (): ManualInput => ({ follows: "", views: String(typeof now === "number" && now > 0 ? now : ""), age31: "" });
  const [input, setInput] = useState<ManualInput>(() => ({ ...blank(), views: String(cur?.views ?? blank().views) }));
  const s = useSave(props.onChanged);
  // 回流已经抓到的：页面优先用回流的数，这里填的只是兜底——要说清，免得填了却看不到变化
  const none: ManualData = { works: {}, leads: {} };
  const auto = [followsPer10kReading(props.work, none) && "涨粉", age31Reading(props.work, none) && "31 岁+"].filter(Boolean);
  const close = () => { setOpen(false); s.setErr(null); };
  const save = () => {
    const p = manualPayload(input);
    if (!p.ok) return s.setErr(p.error);
    void s.run(() => saveWorkManual({ key: props.work.key, ...p.data }), () => { setOpen(false); toast("已记下后台数"); });
  };
  const clear = async () => {
    if (!(await confirmDialog({ title: "清除这条的手填后台数？", body: "涨粉、当时播放、31 岁+ 都会删掉，支柱标签不动。", confirmLabel: "清除", danger: true }))) return;
    // 清除成功才把框清空（失败时保留，免得白填）；不清的话再打开会显示已删的数，改一项就把删掉的又存回去
    void s.run(() => saveWorkManual({ key: props.work.key, clear: true }), () => { setInput(blank()); setOpen(false); toast("已清除手填"); });
  };
  const field = (k: keyof ManualInput, label: string, hint: string) => (
    <label className="dm-field">{label}
      <input inputMode="decimal" value={input[k]} placeholder={hint} disabled={s.busy} onChange={(e) => setInput({ ...input, [k]: e.target.value })} />
    </label>
  );
  return (
    <span className="dm-anchor" onClick={stop}>
      <button className="data-link" onClick={() => setOpen(!open)}>补后台数</button>
      {open && (
        <Pop title="补后台数（回流抓不到的）" onClose={close}>
          {field("follows", "涨粉", cur?.follows !== undefined ? `现在 ${cur.follows}` : "整数，留空不改")}
          {field("views", "当时播放", "大于 0 的整数")}
          {field("age31", "31 岁+（%）", cur?.age31 !== undefined ? `现在 ${cur.age31}` : "0–100，留空不改")}
          <p className="muted dm-hint">日期自动记今天。每万播涨粉 = 涨粉 ÷ 当时播放 × 10000。</p>
          {auto.length > 0 && <p className="muted dm-hint">这条回流已经抓到{auto.join("和 ")}，页面优先用回流的数；这里填的只在回流没有时用。</p>}
          {s.err && <p className="data-err" role="alert">没存上：{s.err}</p>}
          <div className="dm-actions">
            <Button size="sm" variant="primary" disabled={s.busy} onClick={save}>{s.busy ? "保存中…" : "保存"}</Button>
            {cur?.at && <Button size="sm" variant="quiet" disabled={s.busy} onClick={() => void clear()}>清除</Button>}
          </div>
        </Pop>
      )}
    </span>
  );
}

const PILLARS: Pillar[] = ["A", "B", "C", "old"];

/** §L.72 支柱标签：点开切换；11-05 之后没标的用 hot 色提醒 */
export function PillarTag(props: { work: Work; manual: ManualData; onChanged: () => void }) {
  const p = pillarOf(props.work, props.manual);
  const [open, setOpen] = useState(false);
  const s = useSave(props.onChanged);
  const pick = (next: Pillar) => void s.run(() => saveWorkManual({ key: props.work.key, pillar: next }), () => setOpen(false));
  return (
    <span className="dm-anchor" onClick={stop}>
      <button className={"dm-pillar" + (p ? "" : " is-hot")} onClick={() => setOpen(!open)}>{p ? PILLAR_LABEL[p] : "未标"} ▾</button>
      {open && (
        <Pop title="这条属于哪个支柱" onClose={() => { setOpen(false); s.setErr(null); }}>
          <div className="dm-actions">
            {PILLARS.map((x) => <Button key={x} size="sm" variant={x === p ? "primary" : "secondary"} disabled={s.busy} onClick={() => pick(x)}>{PILLAR_LABEL[x]}</Button>)}
          </div>
          {s.err && <p className="data-err" role="alert">没存上：{s.err}</p>}
        </Pop>
      )}
    </span>
  );
}

/** §L.73 记本周线索：同一周再记 = 覆盖，先提示 */
export function LeadsEditor(props: { manual: ManualData; now: number; onChanged: () => void }) {
  const week = mondayOf(shanghaiDate(props.now));
  const prev = props.manual.leads[week];
  const [open, setOpen] = useState(false);
  const [company, setCompany] = useState(prev ? String(prev.company) : "");
  const [coop, setCoop] = useState(prev ? String(prev.coop) : "");
  const s = useSave(props.onChanged);
  const save = () => {
    const p = leadsPayload(company, coop);
    if (!p.ok) return s.setErr(p.error);
    void s.run(() => saveLeads(p.data.company, p.data.coop), () => { setOpen(false); toast(`已记 ${week.slice(5)} 那周的线索`); });
  };
  return (
    <span className="dm-anchor">
      <button className="data-link" onClick={() => setOpen(!open)}>记本周</button>
      {open && (
        <Pop title={`记本周线索（${week.slice(5)} 那周）`} onClose={() => { setOpen(false); s.setErr(null); }}>
          {prev && <p className="data-warn">本周已记过，会覆盖</p>}
          <label className="dm-field">讲了自家公司情况<input inputMode="numeric" value={company} disabled={s.busy} onChange={(e) => setCompany(e.target.value)} placeholder="条数" /></label>
          <label className="dm-field">问合作<input inputMode="numeric" value={coop} disabled={s.busy} onChange={(e) => setCoop(e.target.value)} placeholder="条数" /></label>
          {s.err && <p className="data-err" role="alert">没存上：{s.err}</p>}
          <div className="dm-actions"><Button size="sm" variant="primary" disabled={s.busy} onClick={save}>{s.busy ? "保存中…" : "保存"}</Button></div>
        </Pop>
      )}
    </span>
  );
}
