/**
 * 定稿面板的「改前」：替换 / 删除条目按 replaces_id 从当前记忆文件里找出原条目（只读）。
 * 只给工作台浏览器会话（创始人看自己的记忆，含 confirm / private）；令牌宿主拿不到。
 * 不进 proposal_hash：提案哈希已覆盖目标文件基线哈希（target_hashes），文件一变提案就对不上。
 * 原条目找不到（文件被改过 / 读不出）→ 不带 before，前端写「原条目已不存在」。
 */
import { parseJudgments, parseTaste, readIfExists, resolveMemoryRoot, targetFile, type MemoryTarget } from "./founder-memory.js";
import { FILE_OF, VIS_ZH, type MemoryDiffItem } from "./memory-proposal.js";

export type ItemWithBefore = MemoryDiffItem & { before?: string };

function findBefore(i: MemoryDiffItem, text: string): string | undefined {
  if (i.target === "judgment") {
    const j = parseJudgments(text).find((x) => x.id === i.replaces_id!.toUpperCase());
    return j ? `${j.id} ${j.title}：${j.judgment}（${VIS_ZH[j.visibility]}${j.status === "retracted" ? " · 已撤回" : ""}）` : undefined;
  }
  const t = parseTaste(text).find((x) => x.id === i.replaces_id);
  return t ? `[${t.id}] ${t.text}` : undefined;
}

export async function attachBefore(items: MemoryDiffItem[], dataDir?: string): Promise<ItemWithBefore[]> {
  if (!items.some((i) => i.op !== "add" && i.replaces_id)) return items;
  const root = await resolveMemoryRoot(dataDir);
  if (!root.ok) return items;
  const texts = new Map<MemoryTarget, string | null>();
  const out: ItemWithBefore[] = [];
  for (const i of items) {
    if (i.op === "add" || !i.replaces_id) { out.push(i); continue; }
    const key = FILE_OF[i.target];
    if (!texts.has(key)) {
      const f = await targetFile(root.root, key);
      texts.set(key, f.exists ? await readIfExists(f.path) : null);
    }
    const text = texts.get(key);
    const before = text ? findBefore(i, text) : undefined;
    out.push(before ? { ...i, before } : i);
  }
  return out;
}
