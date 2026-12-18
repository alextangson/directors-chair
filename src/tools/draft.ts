/**
 * autocrew_draft：统一轻量写稿主线（Harness v2 §3）。默认抖音口播，也支持公众号 / 小红书 / B 站 / 视频号 / X / YouTube，
 * 以及由视频派生的公众号文章（继承源视频底稿与台账）。英文版派生稿不走这里（en_edition set_script）。
 * 只做存稿、给活资产、核事实；流程写在 write-script 技能里。「定了」只由创始人在工作台点。
 */
import { Type } from "@sinclair/typebox";
import { draftArgs } from "./draft-args.js";
import { draftStart } from "./draft-start.js";
import { draftSave, draftVerifyQuote } from "./draft-actions.js";
import { draftAngle } from "./draft-angle.js";
import { draftPrepareFinal } from "./draft-prepare.js";
import { DRAFT_PLATFORMS } from "../modules/draft/draft-types.js";

const ACTIONS = ["start", "verify_quote", "angle", "save", "prepare_final"] as const;

export const DRAFT_DESCRIPTION =
  `写稿主线（write-script 技能按步骤调用），platform 默认 douyin，可选 ${DRAFT_PLATFORMS.join(" / ")}。` +
  "start{inspiration,topic_id?,platform?} 建稿或 start{content_id} 接手，返回活资产：memory（我的说话）、feedback_stream（近期原话）、dossier（账号成绩单）、benchmarks_index（爆款索引，autocrew_benchmark get 精读）、series、firsthand、progress 和 version；" +
  "verify_quote{content_id,url,quote} 抓网页逐字核引文进证据台账；" +
  "angle{content_id,base_version,main_line,for_whom,opening,why_viral,chain(1–16 行),founder_words,chosen_option?,genre?,pillar?,goal?,benchmark_ids?,memory_refs?,expected_angle_version?} 记创始人选定的观点卡（含开头 15 秒）；" +
  "save{content_id,base_version,body,title?,note?,test_read?,feedback?,claim_token?} 存一版（test_read 附一路或多路独立自检 [{role:logic|audience|voice|viewer,status,notes,model?}]；feedback 记创始人原话，正文没改也能记）；" +
  "prepare_final{content_id,base_version,citations,memory_diff?} 出出处清单推到等你认稿，可附「顺手记进我的说话」提案；「定了」和记忆勾选只由创始人在工作台点。base_version 对不上回 version_conflict。";

export const draftSchema = Type.Object({
  action: Type.Unsafe<(typeof ACTIONS)[number]>({ type: "string", enum: [...ACTIONS], description: "按 write-script 技能的步骤调用" }),
  content_id: Type.Optional(Type.String({ description: "start 返回的稿件 id" })),
  topic_id: Type.Optional(Type.String({ description: "start：复用的已有选题 id" })),
  base_version: Type.Optional(Type.Integer({ description: "你最后读到的版本号；save / angle / prepare_final 必带" })),
  inspiration: Type.Optional(Type.String({ description: "start：创始人的一句灵感原话" })),
  platform: Type.Optional(Type.String({ description: `start：${DRAFT_PLATFORMS.join(" / ")}，默认 douyin` })),
  url: Type.Optional(Type.String({ description: "verify_quote：引文所在网页" })),
  quote: Type.Optional(Type.String({ description: "verify_quote：从原网页逐字复制的一段" })),
  claim: Type.Optional(Type.String({ description: "verify_quote：这段引文撑的是哪句话" })),
  main_line: Type.Optional(Type.String({ description: "angle：我们的判断，一句" })),
  for_whom: Type.Optional(Type.String({ description: "angle：给谁看" })),
  opening: Type.Optional(Type.String({ description: "angle：开头 15 秒原话（随观点卡一起定）" })),
  why_viral: Type.Optional(Type.String({ description: "angle：为什么可能爆（引真实数字）" })),
  chain: Type.Optional(Type.Unknown({ description: "angle：1–16 行推进骨架（观点链 / 问题链 / 故事节拍）" })),
  founder_words: Type.Optional(Type.String({ description: "angle：创始人的原话，照抄" })),
  chosen_option: Type.Optional(Type.String({ description: "angle：选中选项的展示全文" })),
  genre: Type.Optional(Type.String({ description: "angle：自由体裁标签（可选）" })),
  pillar: Type.Optional(Type.String({ description: "angle：内容支柱（可选）" })),
  goal: Type.Optional(Type.String({ description: "angle：这条的目标（可选）" })),
  benchmark_ids: Type.Optional(Type.Unknown({ description: "angle：参考了哪几篇爆款（autocrew_benchmark 的 id）" })),
  memory_refs: Type.Optional(Type.Unknown({ description: "angle：用到的判断库 / 品味条目 id" })),
  expected_angle_version: Type.Optional(Type.Integer({ description: "angle：你读到的立意版本号（progress.angle.version，没有就 0）" })),
  title: Type.Optional(Type.String({ description: "save：标题" })),
  body: Type.Optional(Type.String({ description: "save：全文（口播平台只交纯朗读正文）" })),
  note: Type.Optional(Type.String({ description: "save：这一版改了什么" })),
  review_notes: Type.Optional(Type.Unknown({ description: "save：旧版 Codex 审稿结果（旧会话照收）" })),
  test_read: Type.Optional(Type.Unknown({ description: "save：独立自检，单个或数组 [{role: logic|audience|voice|viewer, status: ok|failed|unsupported, notes, model?}]，body 传它读的那一版正文" })),
  feedback: Type.Optional(Type.Unknown({ description: "save：创始人这次的意见 {founder_words: 原话逐字, chosen_option?}；第一版不收" })),
  claim_token: Type.Optional(Type.String({ description: "save：这篇有活写手认领时带上认领令牌" })),
  citations: Type.Optional(Type.Array(Type.Object({
    text: Type.String(),
    evidence_ids: Type.Array(Type.String()),
    kind: Type.Optional(Type.String({ enum: ["claim", "example", "judgment"] })),
  }), { description: "prepare_final：事实句 → 证据编号，对不上给空数组；kind example/judgment 不需出处" })),
  memory_diff: Type.Optional(Type.Unknown({ description: "prepare_final：可选「顺手记进我的说话」提案 [{target: judgment|taste|vocab|audience, op: add|replace|remove, source_quote, replaces_id?, title?, judgment?, kind?, visibility?, applies_to?, text?, section?, prefer?, avoid?, reason?}]；只是提案，创始人勾选才写" })),
});

const HANDLERS: Record<string, (a: ReturnType<typeof draftArgs>) => Promise<Record<string, unknown>>> = {
  start: draftStart, angle: draftAngle, save: draftSave, verify_quote: draftVerifyQuote, prepare_final: draftPrepareFinal,
};

export async function executeDraft(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const a = draftArgs(params);
  const handler = HANDLERS[a.action];
  if (!handler) return { ok: false, code: "bad_param", error: `未知动作：${a.action || "（空）"}；可用 ${ACTIONS.join(" / ")}` };
  try {
    return await handler(a);
  } catch (err) {
    return { ok: false, code: "storage_error", error: `存盘或读取失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
