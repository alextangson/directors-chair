/**
 * 定稿清单 + 记忆勾选的共享状态（Codex #6）：Editor 持有，顶栏 FinalizeButton 和正文下的 DraftFinalPanel 共用一份。
 * 勾选按 contentId + proposal_hash 隔离：换稿、读失败、提案过期（current=false）时勾选立即清零，旧勾选不带到新稿 / 新提案。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../transport";
import type { DraftPanelData } from "./draft-final-lib";
import { defaultMemorySelection, memoryKey, memoryPayload } from "./draft-memory-lib";

export interface DraftFinalState {
  data: DraftPanelData | null;
  loadError: string | null;
  load: () => Promise<void>;
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  /** 交给 script:finalize / draft:finalize 的记忆入参 */
  memory: { expected_proposal_hash?: string; apply_memory_ids: string[] };
}

const EMPTY: ReadonlySet<string> = new Set();

/** 只认这条通道的形状：别的稿（不走 autocrew_draft）回 data:null */
function panelData(raw: unknown): DraftPanelData | null {
  const d = raw as DraftPanelData | null | undefined;
  return d && typeof d.draft_hash === "string" && Array.isArray(d.review_notes) ? d : null;
}

export function useDraftFinalState(contentId: string, refreshKey: string): DraftFinalState {
  const [loaded, setLoaded] = useState<{ id: string; data: DraftPanelData | null; error: string | null } | null>(null);
  const [sel, setSel] = useState<{ key: string; ids: Set<string> } | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    const r = await invoke("draft:final_get", { id: contentId });
    if (mine !== seq.current) return; // 换稿后旧请求回来：丢掉
    // 读失败要看得见、能重试；数据清空 → 勾选随之清零
    if (!r.ok) { setLoaded({ id: contentId, data: null, error: r.error ?? "定稿清单读取失败" }); setSel(null); return; }
    setLoaded({ id: contentId, data: panelData(r.data), error: null });
  }, [contentId]);
  useEffect(() => { setSel(null); void load(); }, [load, refreshKey]);

  const data = loaded?.id === contentId ? loaded.data : null;
  const proposal = data && !data.finalized?.current ? data.memory_proposal : null;
  const key = memoryKey(contentId, proposal);
  useEffect(() => { if (!key) setSel(null); }, [key]);
  const selected: ReadonlySet<string> = !key || !proposal ? EMPTY : sel?.key === key ? sel.ids : defaultMemorySelection(proposal);
  const toggle = useCallback((id: string) => {
    if (!key) return;
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSel({ key, ids: next });
  }, [key, selected]);
  return {
    data, loadError: loaded?.id === contentId ? loaded.error : null, load, selected, toggle,
    memory: memoryPayload(proposal, selected),
  };
}
