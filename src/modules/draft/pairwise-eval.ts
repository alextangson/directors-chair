/**
 * 历史「爆款 vs 扑街」成对盲排评测集生成器（短视频 Eval 第二层）。
 *
 * 从同一新定位期（cutoff 之后）且核心指标完整（31 岁+、每万播涨粉、播放量）的作品里，
 * 确定性配对高表现 vs 哑火样本：
 * 1. 只在同定位期内配对，且优先配对发布时间接近的作品，降低时期噪音；
 * 2. 严格区分「盲考题面 blind_pairs」（彻底剥离一切播放/涨粉/年龄/得分/发布日期）与「独立答案表 answer_key」；
 * 3. A/B 顺序由 SHA-256 确定性打散，消除位置偏差；
 * 4. 评审 Agent 在题库上稳定跑出 80%+ 胜率后，其发布前改稿建议才可信。
 */
import { createHash } from "node:crypto";
import type { Content } from "../../storage/local-store.js";
import type { AccountDossier, DossierRow } from "./account-dossier.js";

export interface BlindCandidate {
  title: string;
  text: string;
  text_source: "body" | "opening";
}

export interface PairwiseBlindItem {
  pair_id: string;
  a: BlindCandidate;
  b: BlindCandidate;
}

export interface PairwiseAnswer {
  pair_id: string;
  winner: "A" | "B";
  score_gap: number;
  winner_meta: { title: string; content_id: string | null; published_day: string | null; views: number | null; follows_per_10k: number | null; age31Plus: number | null; score: number };
  flop_meta: { title: string; content_id: string | null; published_day: string | null; views: number | null; follows_per_10k: number | null; age31Plus: number | null; score: number };
}

export interface PairwiseEvalPack {
  cutoff: string;
  target_win_rate: number;
  total_pairs: number;
  sample_warning?: string;
  instructions: string;
  blind_pairs: PairwiseBlindItem[];
  answer_key: PairwiseAnswer[];
}

const DEFAULT_MAX_PAIRS = 20;
const MIN_SCORE_GAP = 0.15;
const BODY_MAX_CHARS = 2_400;

function candidateText(row: DossierRow, byId: Map<string, Content>): { text: string; source: "body" | "opening" } | null {
  const body = row.content_id ? byId.get(row.content_id)?.body?.trim() ?? "" : "";
  if (body) return { text: body.length > BODY_MAX_CHARS ? `${body.slice(0, BODY_MAX_CHARS)}…` : body, source: "body" };
  const opening = row.opening?.trim() ?? "";
  if (opening) return { text: opening, source: "opening" };
  return null;
}

function dayNum(day: string | null): number {
  if (!day) return 0;
  const ms = Date.parse(day);
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : 0;
}

function winnerIsA(seed: string, wKey: string, fKey: string): boolean {
  const digest = createHash("sha256").update(`${seed}:${wKey}:${fKey}`).digest();
  return (digest[0] & 1) === 0;
}

const rowKey = (r: DossierRow) => `${r.content_id ?? ""}::${r.title}::${r.published_day ?? ""}`;

/**
 * 纯函数：从 AccountDossier + Content 列表确定性构造「爆款 vs 扑街」成对盲排题库。
 */
export function buildPairwiseEval(
  dossier: Pick<AccountDossier, "cutoff" | "new_positioning_ranked" | "new_positioning_flops">,
  contents: Content[],
  opts: { maxPairs?: number; seed?: string; minScoreGap?: number } = {},
): PairwiseEvalPack {
  const maxPairs = Math.max(1, opts.maxPairs ?? DEFAULT_MAX_PAIRS);
  const seed = opts.seed ?? dossier.cutoff;
  const minGap = opts.minScoreGap ?? MIN_SCORE_GAP;
  const byId = new Map(contents.map((c) => [c.id, c]));

  const winners = dossier.new_positioning_ranked
    .map((row) => ({ row, text: candidateText(row, byId) }))
    .filter((x): x is { row: DossierRow; text: { text: string; source: "body" | "opening" } } => x.text !== null && typeof x.row.score === "number");
  const flops = dossier.new_positioning_flops
    .map((row) => ({ row, text: candidateText(row, byId) }))
    .filter((x): x is { row: DossierRow; text: { text: string; source: "body" | "opening" } } => x.text !== null && typeof x.row.score === "number");

  const usedFlops = new Set<string>();
  const blindPairs: PairwiseBlindItem[] = [];
  const answerKey: PairwiseAnswer[] = [];

  for (const w of winners) {
    if (blindPairs.length >= maxPairs) break;
    const wKey = rowKey(w.row);
    // 同定位期内优先配对发布日期最接近、且分差足够的哑火样本，降低时间噪音
    const candidates = flops
      .filter((f) => {
        const fKey = rowKey(f.row);
        if (fKey === wKey || usedFlops.has(fKey)) return false;
        return (w.row.score! - f.row.score!) >= minGap;
      })
      .sort((a, b) => {
        const da = Math.abs(dayNum(w.row.published_day) - dayNum(a.row.published_day));
        const db = Math.abs(dayNum(w.row.published_day) - dayNum(b.row.published_day));
        return da - db || (a.row.score! - b.row.score!);
      });
    const f = candidates[0];
    if (!f) continue;
    const fKey = rowKey(f.row);
    usedFlops.add(fKey);

    const pairId = `P${String(blindPairs.length + 1).padStart(2, "0")}`;
    const wCand: BlindCandidate = { title: w.row.title, text: w.text.text, text_source: w.text.source };
    const fCand: BlindCandidate = { title: f.row.title, text: f.text.text, text_source: f.text.source };
    const wIsA = winnerIsA(seed, wKey, fKey);
    blindPairs.push({ pair_id: pairId, a: wIsA ? wCand : fCand, b: wIsA ? fCand : wCand });
    answerKey.push({
      pair_id: pairId,
      winner: wIsA ? "A" : "B",
      score_gap: Math.round((w.row.score! - f.row.score!) * 1000) / 1000,
      winner_meta: {
        title: w.row.title, content_id: w.row.content_id, published_day: w.row.published_day,
        views: w.row.views, follows_per_10k: w.row.follows_per_10k, age31Plus: w.row.age31Plus, score: w.row.score!,
      },
      flop_meta: {
        title: f.row.title, content_id: f.row.content_id, published_day: f.row.published_day,
        views: f.row.views, follows_per_10k: f.row.follows_per_10k, age31Plus: f.row.age31Plus, score: f.row.score!,
      },
    });
  }

  return {
    cutoff: dossier.cutoff,
    target_win_rate: 0.8,
    total_pairs: blindPairs.length,
    ...(blindPairs.length < 10 ? { sample_warning: `当前仅配出 ${blindPairs.length} 组样本（不足 10 组），胜率仅作方向参考，切勿把小样本高命中当成稳定 ≥80%` } : {}),
    instructions: "只把 blind_pairs 交给独立评审读者盲猜「A 还是 B 高价值表现（31 岁+占比与每万播涨粉）更好、具体好在哪」，禁止泄漏 answer_key；盲考完核对 answer_key，在足够样本量下胜率稳定 ≥ 80% 时该评审标准才可信。",
    blind_pairs: blindPairs,
    answer_key: answerKey,
  };
}
