import { useState, type FormEvent } from "react";
import { invoke } from "../transport";
import { METRIC_VIDEO_ORDER, PLATFORM_CAPS } from "../lib";
import { PlatformLogo } from "../components/PlatformLogo";

type Rule = {
  platform: string; account: string; time: string; timezone: string;
  cadence: "daily" | "alternate" | "weekly"; start?: string; days?: number[];
};
export type CreatorSettings = { rules: Rule[]; revision: string; geminiInstalled: boolean };
const days = ["一", "二", "三", "四", "五", "六", "日"];
const timezoneNames: Record<string, string> = {
  "Asia/Shanghai": "北京时间", "Asia/Hong_Kong": "香港时间", "Asia/Singapore": "新加坡时间",
  "Asia/Tokyo": "东京时间", "Europe/London": "伦敦时间", "America/Los_Angeles": "洛杉矶时间",
  "America/New_York": "纽约时间", UTC: "UTC",
};
function description(rule: Rule) {
  const frequency = rule.cadence === "daily" ? "每天" : rule.cadence === "alternate"
    ? `从 ${rule.start} 起隔天` : "每周" + rule.days?.map(n => days[n-1]).join("、");
  return `${frequency} ${rule.time} · ${timezoneNames[rule.timezone] ?? rule.timezone}`;
}

export function AccountSchedule({ settings, platforms, onSaved }: {
  settings: CreatorSettings; platforms: string[]; onSaved: (data: CreatorSettings) => void;
}) {
  const { rules, revision } = settings;
  const enabled = METRIC_VIDEO_ORDER.filter(id => platforms.includes(id));
  const [edit, setEdit] = useState<{ index: number; row: Rule; targets: string[] }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const begin = (index: number) => {
    const row = rules[index] ?? { platform: enabled[0], account: "", time: "", timezone: "Asia/Shanghai", cadence: "daily" };
    setEdit({ index, row, targets: [row.platform] });
    setRemoving(false); setError(""); setNotice("");
  };
  const change = (patch: Partial<Rule>) => {
    if (edit) setEdit({ ...edit, row: { ...edit.row, ...patch } });
    setError("");
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!edit || busy) return;
    const { row, index, targets } = edit;
    const next = rules.slice();
    if (removing) next.splice(index, 1);
    else {
      if (!targets.length) return setError("请选择一个或多个平台");
      if (!row.account.trim()) return setError("请填写平台上的账号昵称");
      // Read the committed native picker values, including autofill that did not emit React change.
      const fields = new FormData(event.currentTarget);
      const time = String(fields.get("time") ?? row.time);
      const start = row.cadence === "alternate" ? String(fields.get("start") ?? row.start ?? "") : undefined;
      const entries = targets.map(platform => ({ ...row, platform, account: row.account.trim(), time, start }));
      if (index < 0) next.push(...entries);
      else next.splice(index, 1, ...entries);
    }
    setError(""); setBusy(true);
    try {
      const reply = await invoke("settings:schedule_set", { revision, rules: next });
      if (!reply.ok || !reply.data) return setError(reply.error || "排期未保存，请重试");
      onSaved({ ...settings, ...(reply.data as Pick<CreatorSettings, "revision" | "rules">) });
      setEdit(undefined); setNotice(removing ? "已移除时段，已定时的作品不受影响" : "已保存常用时段");
    } finally { setBusy(false); }
  };
  const row = edit?.row;
  return <div className="cs-schedule">
    <div className="cs-line">
      <div><h4>账号排期</h4>
        <p>{!enabled.length ? "先启用中文视频平台，再设置常用时段。" :
          rules.length ? "按账号建议空档，定时前核对授权。" : "未设置时，发布前单独选时间。"}</p>
      </div>
      {!edit && enabled.length > 0 && <button className={rules.length ? "" : "primary"} onClick={() => begin(-1)}>
        {rules.length ? "添加时段" : "设置时段"}</button>}
    </div>
    {rules.map((rule, index) => <div key={index} className="cs-line cs-time">
      <PlatformLogo id={rule.platform} label={PLATFORM_CAPS[rule.platform].label} size={26} />
      <div><strong>{PLATFORM_CAPS[rule.platform].label} · {rule.account}</strong>
        <p>{description(rule)}{!enabled.includes(rule.platform) && " · 平台未启用"}</p>
      </div>
      {!edit && <button onClick={() => begin(index)} aria-label={`修改${PLATFORM_CAPS[rule.platform].label}的${rule.account}时段`}>修改</button>}
    </div>)}
    {notice && <p role="status" className="cs-success">{notice}</p>}
    {edit && row && <form onSubmit={save} className="cs-editor">
      <fieldset disabled={busy}>
        <legend>{edit.index < 0 ? "添加常用时段" : "修改" + PLATFORM_CAPS[row.platform].label + "时段"}</legend>
        {removing ? <p>移除 {row.account} 的常用时段？已在平台定时的作品不受影响。</p> : <>
          {edit.index < 0 && <div className="cs-choices" role="group" aria-label="使用同一昵称和时段的平台">
            {enabled.map(id => <label key={id}><input type="checkbox" checked={edit.targets.includes(id)}
              onChange={e => setEdit({ ...edit, targets: e.target.checked ? [...edit.targets, id] : edit.targets.filter(t => t !== id) })} />
              {PLATFORM_CAPS[id].label}</label>)}
          </div>}
          <div className="cs-fields">
            <label>{edit.targets.length > 1 ? "共同的账号昵称" : "账号昵称"}<input required maxLength={100} value={row.account}
              placeholder="与平台显示一致" onChange={e => change({ account: e.target.value })} /></label>
            <label>发布频率<select value={row.cadence} onChange={e => change({ cadence: e.target.value as Rule["cadence"] })}>
              <option value="daily">每天</option><option value="alternate">隔天</option><option value="weekly">每周指定日</option>
            </select></label>
            <label>发布时间<input type="time" name="time" required defaultValue={row.time} /></label>
            <label>时区<select value={row.timezone} onChange={e => change({ timezone: e.target.value })}>
              {[...new Set([...Object.keys(timezoneNames), row.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone])].map(t =>
                <option key={t} value={t}>{timezoneNames[t] ?? t}</option>)}
            </select></label>
            {row.cadence === "alternate" && <label>起始日期<input type="date" name="start" required defaultValue={row.start ?? ""} /></label>}
          </div>
          {row.cadence === "weekly" && <div className="cs-choices" role="group" aria-label="每周哪几天">
            {days.map((day, i) => <label key={day}><input type="checkbox" checked={!!row.days?.includes(i+1)}
              onChange={e => change({ days: e.target.checked ? [...(row.days ?? []), i+1] : row.days?.filter(n => n !== i+1) })} />周{day}</label>)}
          </div>}
          <p>仅用于推荐发布时间。你确认封面、成片并授权后，才能提交到平台。</p>
        </>}
        {error && <p role="alert">{error}</p>}
        <div className="cs-actions">
          {edit.index >= 0 && !removing && <button className="btn-ghost cs-remove" type="button" onClick={() => setRemoving(true)}>移除时段</button>}
          <button type="button" onClick={() => { setEdit(undefined); setError(""); }}>取消</button>
          <button className="primary" type="submit">{busy ? "保存中…" : removing ? "确认移除" : "保存时段"}</button>
        </div>
      </fieldset>
    </form>}
  </div>;
}
