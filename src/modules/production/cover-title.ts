import type { ProductionDoc } from "../../storage/production-types.js";
import type { GroupView } from "./cover-groups.js";

/** Only the latest question in this round counts. A withdrawal must not revive a previous answer. */
export function currentCoverTitle(doc: ProductionDoc) {
  const ask = doc.asks?.filter(a => a.round === doc.round && a.kind === "封面标题").at(-1);
  if (!ask || (ask.state !== "open" && ask.state !== "answered")) return;
  const pick = ask.state === "answered" ? ask.answer : undefined;
  const text = pick?.option_id === "custom" ? pick.note : ask.options.find(o => o.id === pick?.option_id)?.label;
  return { ask_id: ask.id, state: ask.state, ...(text ? { text, at: pick?.at } : {}) };
}

/** A title is a default for new artwork only. Never relabel an older pair or an explicitly captioned image. */
export function groupWording(doc: ProductionDoc, handoff: string) {
  const choice = currentCoverTitle(doc);
  const legacy = doc.asks?.some(a => a.round === doc.round && a.kind === "封面标题") ? "" : handoff;
  return (view: GroupView) => {
    if (view.text.trim()) return view.text;
    if (!choice?.text || !choice.at) return legacy;
    const at = choice.at;
    return view.group.at >= at && Object.values(view.slots).flat().every(f => f.at >= at) ? choice.text : "";
  };
}
