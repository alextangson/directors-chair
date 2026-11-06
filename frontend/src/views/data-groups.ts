/**
 * 「起来的和卡住的，差在哪」（数据页规格 §K.67）：近 30 天发布、档位已定的作品按档位分组，列信号的组中位数；
 * 结论句按固定优先级（§O.89，创始人 11-06 定）：5 秒完播 → 2 秒跳出 → 收藏 → 转发，取第一个最高档和最低档
 * 都有 ≥2 条读数的信号。外加「让总编辑读一读这批」要的纯文本。全部纯函数。
 */
import { platformLabel } from "../lib";
import { median } from "./data-lib";
import type { Part } from "./data-answers";
import {
  ABS_ORDER, REL_ORDER, TIER_LABEL, TIER_SHORT, availableSignals, recentWorks, signalReading, signalValue, tierOf,
  type Baseline, type CurvePart, type RecentItem, type Signal, type SignalId, type TierKind,
} from "./data-cohort";
import type { DataRow, ManualData } from "./data-lib";
import { PILLAR_LABEL, age31Reading, followsPer10kReading, readingTag } from "./data-position";

/** med = 该档该信号的中位数；n = 该档有这项读数的条数 */
export interface Group { kind: TierKind; count: number; med: Partial<Record<SignalId, number>>; n: Partial<Record<SignalId, number>> }
export interface Groups { total: number; groups: Group[]; signals: Signal[] }

export function tierGroups(rows: DataRow[], platform: string, base: Baseline): Groups {
  const order = platform === "douyin" ? ABS_ORDER : REL_ORDER;
  const signals = availableSignals(rows, platform);
  const decided = recentWorks(rows, platform).works
    .map((w) => ({ w, kind: tierOf(w, platform, base).kind }))
    .filter((x) => order.includes(x.kind));
  const groups = order.map((kind): Group => {
    const ws = decided.filter((x) => x.kind === kind).map((x) => signalReading(x.w));
    const med: Group["med"] = {}, n: Group["n"] = {};
    for (const s of signals) {
      const vs = ws.flatMap((r) => { const v = r ? signalValue(r, s.id) : null; return v === null ? [] : [v]; });
      const m = median(vs);
      if (m !== null) { med[s.id] = m; n[s.id] = vs.length; }
    }
    return { kind, count: ws.length, med, n };
  });
  return { total: decided.length, groups, signals };
}

const SHORT: Partial<Record<TierKind, string>> = { boom: "放量的", push: "加推的", pool: "卡池的", better: "好于平时的", same: "差不多的", worse: "低于平时的" };

export const fmtSignal = (s: Signal, v: number, digits = 1): string => (s.pct ? `${v.toFixed(digits)}%` : v.toFixed(1));

/** §O.89 结论句挑信号的固定顺序 */
export const HEADLINE_ORDER: SignalId[] = ["completion5s", "bounce2s", "favPerK", "sharePerK"];

export function groupAnswer(g: Groups): { parts: Part[]; key: SignalId | null } {
  const present = g.groups.filter((x) => x.count > 0);
  if (!present.length) return { parts: [{ text: "近 30 天还没有定了档的作品，先不比" }], key: null };
  if (present.length === 1) return { parts: [{ text: `近 30 天只有${TIER_LABEL[present[0].kind]}一档（${present[0].count} 条），先不比` }], key: null };
  const top = present[0], bottom = present[present.length - 1];
  const thin = [top, bottom].filter((x) => x.count < 2);
  if (thin.length) return { parts: [{ text: `${thin.map((x) => `${SHORT[x.kind]}只有 ${x.count} 条`).join("、")}，先不比` }], key: null };
  const id = HEADLINE_ORDER.find((k) => g.signals.some((s) => s.id === k) && (top.n[k] ?? 0) >= 2 && (bottom.n[k] ?? 0) >= 2);
  const s = g.signals.find((x) => x.id === id);
  if (!s) return { parts: [{ text: "这几项信号两头都不到 2 条读数，先不比" }], key: null };
  return {
    parts: [
      { text: `${s.label}：${TIER_SHORT[top.kind]} ${fmtSignal(s, top.med[s.id]!, 0)}，` },
      { text: `${TIER_SHORT[bottom.kind]} ${fmtSignal(s, bottom.med[s.id]!, 0)}`, hot: true },
    ],
    key: s.id,
  };
}

// ── 让总编辑读一读这批（纯文本）────────────────────────────────────────────

function curveText(c: CurvePart[]): string {
  if (!c.length) return "数据还没回来";
  return c.map((p) => (p.kind === "value" ? `${p.label} ${Math.round(p.value)}${p.approx ? `（${p.approx}）` : ""}` : p.kind === "gap" ? "—" : p.kind === "stopped" ? `停在 D+${p.age}` : "没到")).join(" → ");
}

/** 支柱（手标）、每万播涨粉、31 岁+（回流优先、手填兜底，都注明来源）；没有就不写 */
function manualText(i: RecentItem, manual: ManualData | undefined): string {
  if (!i.work) return "";
  const m = manual ?? { works: {}, leads: {} };
  const pillar = m.works[i.work.key]?.pillar;
  const per = followsPer10kReading(i.work, m);
  const age = age31Reading(i.work, m);
  return (pillar ? ` | 支柱 ${PILLAR_LABEL[pillar]}` : "")
    + (per ? ` | 每万播涨粉 ${per.value.toFixed(1)}（${readingTag(per)}）` : "")
    + (age ? ` | 31 岁+ ${age.value.toFixed(1)}%（${readingTag(age)}）` : "");
}

export function chiefText(platform: string, items: RecentItem[], base: Baseline, g: Groups, manual?: ManualData): string {
  const sigs = g.signals;
  const baseLine = `账号平时（近 30 天发布、同龄中位）：D+7 ${base.views.value === null ? `样本太少（${base.views.count} 条）` : Math.round(base.views.value)}`
    + sigs.map((s) => ` | ${s.label} ${base.signals[s.id].value === null ? "样本太少" : fmtSignal(s, base.signals[s.id].value!)}`).join("");
  const rows = items.map((i) => `- ${i.day ?? "日期不明"}「${i.row.title}」${TIER_LABEL[i.tier.kind]}${i.tier.provisional ? "（按 D+3 暂定）" : ""}：${curveText(i.curve)}`
    + sigs.map((s) => { const v = i.signals[s.id]; return ` | ${s.label} ${v ? fmtSignal(s, v.value) : "—"}`; }).join("") + manualText(i, manual));
  const groupRows = g.groups.map((x) => `- ${TIER_LABEL[x.kind]} ${x.count} 条：` + sigs.map((s) => `${s.label} ${x.med[s.id] === undefined ? "—" : fmtSignal(s, x.med[s.id]!)}`).join("，"));
  return [
    `请读一读我${platformLabel(platform)}最近这批作品的同龄数据，说说起来的和卡住的在内容上可能差在哪（标题、开头、选题），哪些只是平台分发的结果。数字是回流的原始读数，别编没有的数。`,
    "", `【最近 ${items.length} 条，同龄播放 D+1 → D+3 → D+7】`, baseLine, ...rows,
    "", `【近 30 天按档位分组的中位数（共 ${g.total} 条）】`, ...groupRows,
  ].join("\n");
}
