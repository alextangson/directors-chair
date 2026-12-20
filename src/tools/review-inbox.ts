/**
 * `autocrew_review_inbox` — 在对话里处理「等你拍板」（spec 2026-10-06 chat-approval，修订：对话原话直接定）。
 *
 * list 列条目（带看板深链、成片路径）；decide 按创始人原话记决定；revoke 撤回刚才的批准。
 * 手动收件（spec 2026-10-06）：inbox_list 列收件箱里的视频；inbox_attach 把创始人点名的文件挂到他点名的稿；sync 立即跑一轮安全巡检。
 * 宿主身份取 MCP 传输层注入的 `_host` / `_session`，不取 agent 写的参数。
 */
import { Type } from "@sinclair/typebox";
import { getDataDir } from "../storage/local-store.js";
import { chatDecide, chatRevoke, type ChatDecideInput } from "../modules/production/chat-approval/decide.js";
import { listForChat, sweepDecided } from "../modules/production/chat-approval/present.js";
import { attachInbox, listInbox } from "../modules/production/intake.js";
import { founderDecision } from "../modules/production/decisions.js";
import { withProvenance } from "../modules/production/decision-provenance.js";
import { requesterOf } from "../modules/production/chat-approval/view.js";
import { runSweep, sweepHealth } from "../modules/production/sweep.js";
import { reshoot, setDestination } from "../modules/theme/actions.js";
import { isContentId } from "../storage/entity-id.js";

const ACTIONS = ["list", "decide", "revoke", "inbox_list", "inbox_attach", "sync", "theme_skip", "theme_restore", "theme_reshoot", "waive_av_eval"] as const;
const DECISIONS = ["confirm_receipt", "correct_publish", "i_published", "answer_ask", "ask_resend", "publish_check_confirm", "publish_check_revise", "publish_check_override", "pick_cover", "retire_cover_group", "reject_cover", "approve_cut", "reject_cut", "confirm_candidate", "reject_candidate", "approve_rule", "reject_rule", "replace_rule", "approve_playbook", "reject_playbook", "playbook_batch", "approve_promotion", "reject_promotion", "waive_sliver_check", "waive_sliver", "waive_av_eval", "approve_script", "revise_script", "approve_en_package", "revise_en_package"] as const;

export const reviewInboxSchema = Type.Object({
  action: Type.Unsafe<(typeof ACTIONS)[number]>({ type: "string", enum: [...ACTIONS], description: "list | decide | revoke | inbox_list | inbox_attach | sync | theme_skip | theme_restore | theme_reshoot | waive_av_eval" }),
  item_id: Type.Optional(Type.String({ description: "decide：list 给的 item_id；list 带上就只看这一件" })),
  preview_dir: Type.Optional(Type.String({ description: "你这个会话的工作目录（绝对路径）：要看的文件放进它下面的 review-preview/" })),
  gen: Type.Optional(Type.String({ description: "decide：list 给的 gen（你给创始人看的那一版）" })),
  decision: Type.Optional(Type.Unsafe<(typeof DECISIONS)[number]>({ type: "string", enum: [...DECISIONS], description: "decide：要记的决定" })),
  group_id: Type.Optional(Type.String({ description: "封面有不止一组时必带：哪一组（list 带上 = 看这一组）" })),
  fact_id: Type.Optional(Type.String({ description: "成片有不止一版时必带：哪一版（list 带上 = 看这一版）" })),
  url: Type.Optional(Type.String({ description: "i_published：他给的作品链接，原样" })),
  option_id: Type.Optional(Type.String({ description: "answer_ask：他选的选项 id" })),
  cover_text: Type.Optional(Type.String({ description: "pick_cover：创始人说的封面字；不带就用这组自己的字" })),
  note: Type.Optional(Type.String({ description: "reject_cover / reject_cut / revise_script：要改哪里" })),
  founder_words: Type.Optional(Type.String({ description: "创始人在对话里的原话，照抄" })),
  request_id: Type.Optional(Type.String({ description: "请求号，重试用同一个" })),
  content_id: Type.Optional(Type.String({ description: "revoke：稿件 id；list 带上就只列这条稿的事" })),
  decision_id: Type.Optional(Type.String({ description: "revoke：decide 回执里的决定 id" })),
  platform: Type.Optional(Type.String({ description: "revoke：他说没发的平台；theme_skip/restore：去向平台 id" })),
  round: Type.Optional(Type.Number({ description: "theme_reshoot：卡上的轮次" })),
  target_rule_id: Type.Optional(Type.String({ description: "replace_rule：要换掉的那条生效规则 id" })),
  sliver_key: Type.Optional(Type.String({ description: "waive_sliver：哪一处（facts.points 里的 sliver_key）" })),
  items: Type.Optional(Type.Unknown({ description: "playbook_batch 的各条" })),
  file: Type.Optional(Type.String({ description: "inbox_attach：inbox_list 给的文件名" })),
  sha256: Type.Optional(Type.String({ description: "inbox_attach：inbox_list 给的 sha256（列出之后文件换过就拒）" })),
  confirm_other: Type.Optional(Type.Boolean({ description: "inbox_attach：文件名更像别条、创始人确认还挂这条时带 true" })),
});

export const REVIEW_INBOX_DESCRIPTION = [
  "在对话里处理「等你拍板」：认稿、选封面、审成片、处理画面闪帧、认候选文件、答 agent 的请示、发之前再看一眼、确认发没发。创始人在对话里说的原话就是决定，所以你只记他明确说了的。",
  "1) list{preview_dir:你会话的工作目录, content_id?, item_id?}：列等创始人定的事。能在对话里定的每件带 brief（服务端写好的「要你判断」）、shown（这次给他看的那一组 / 一版）、preview（文件放进会话文件夹后的相对路径）。chat_decidable:false 的（登记卡住、其他提案等）只能在看板定：给他 board_link。",
  "2) brief 原样转述，不要自己加判断标准；preview.files 的 path 写成 markdown 链接 [名字](path)；preview.opened / problems 照说给他；preview.pages 是网页，给绝对路径，list{item_id} 单看时才在浏览器打开。不止一件时按 number 列编号清单。他要看更早的一组 / 一版，list{item_id, group_id / fact_id, preview_dir}。",
  "3) decide{item_id, gen, decision, group_id?/fact_id?, cover_text?, note?, founder_words, request_id, preview_dir?}：founder_words 一字不改照抄他的原话。他的话能对上不止一件 / 一组 / 一种决定（比如只说「行」「第一个」）就先问清，别猜。多组 / 多版时必须带 group_id / fact_id（reject_cover 除外：它和看板一样打回所有还没定的组，不点名；他只想改其中一组就先问清，或请他去看板）。reject_cover / reject_cut 要带 note（改哪里）。",
  "请示：decide{decision:\"answer_ask\", option_id, note?}——他的话对得上唯一一个选项才定，多说的话放 note；只说「行」而选项不止一个、或对不上任何选项，就先问他，别猜。附件变过时只能 ask_resend（让它重发）。分镜请示提交时还会再核分镜，拒了就把原因照说。",
  "发之前再看一眼（publish_check）：没问题 = publish_check_confirm（被拦时不给）；还要改 = publish_check_revise + note；破例 = publish_check_override（只在被拦时，他的原话放 founder_words 原样记）。他说「都没问题」：对这次 list 里列出来给他看过的每件 publish_check 各 decide 一次（同一句原话，各自的 item_id、gen、request_id）；他点了哪些平台就只定那些；没在这次列表里给他看过的绝不顺带定。",
  "发了没：publish_claim（有人说发了但核不了、或报的定时过了一天还没核到公开）= confirm_receipt「对，发了」/ correct_publish「没发」；带本平台链接或报了定时的 AI 回执直接算已投出、不进列表，他说某个平台其实没发就 revoke{content_id, platform}；published_ask（发了吗）= i_published，他给了作品链接就原样放 url，链接域名对不上平台会被拒，照原因问他。他说「都发了」：和发前检查同一规则——只对这次列表里给他看过的每件各定一次，点了平台就只定那些。",
  "写作规则（writing_rule，改稿时攒下的待批规则）：要 = approve_rule；不要 = reject_rule（留墓碑，以后同一句不再提）；替换 = replace_rule + target_rule_id（新规则生效、旧规则停用）。生效规则满 12 条时只能替换（回 rule_cap_reached 带 active，问他换哪条）。他只说「你定 / 都行」不算批准（founder_words_not_approval），问他要哪条。",
  "改稿攒下的经验按稿分组（groups），编号「组-条」。同组 merge_key 相同的手册意见是同一份改动：decide{decision:\"playbook_batch\", items:[{item_id,gen,decision}]} 一次定完、每条都列上；stale = 手册改过，整组按新版重提。",
  "体裁手册改动（playbook_change）：brief 有改前改后，原样给他看；批 = approve_playbook（生成新版本），不要 = reject_playbook（同一段以后不再提）；只说「你定 / 都行」不算批准。回 stale = 手册之后改过，这份作废。",
  "改稿意见升级（writing_promotion，范文批注 / 写法）：brief 原样给他看；批 = approve_promotion（范文出新版本；写法出补丁，显示「已批，等发布」），不要 = reject_promotion；只说「你定 / 都行」不算批准。",
  "认稿（draft）：brief 里有稿子全文，原样贴给他；没问题 = approve_script，还要改 = revise_script + note。认完再 list 一次：成片 / 封面审阅这时才出现，马上给他看。稿子在 list 之后改过会回 stale 带新 brief，重新给他看。",
  "画面闪帧（sliver）：不查了 = waive_sliver_check（只在检查没跑成、decisions 里有时）；第 N 处是故意的 = waive_sliver + sliver_key（facts.points 里第 N 处的）；都是故意的 = 每一处各 decide 一次；去改 = reject_cut + note。不止一处没点名会回 selector_required，问他。他一句话连成片一起定（「不查了，用」）：先定闪帧，再 list 拿成片新的 gen，用同一句原话 decide approve_cut。",
  "4) revoke{content_id, decision_id, founder_words, request_id}：他说「撤回刚才那个」时用，decision_id 取 decide 回执；只能撤成片 / 封面的批准。他说某个平台其实没发：revoke{content_id, platform, founder_words, request_id}，纠正这个平台本轮的发布记录。",
  "5) 收原片：创始人说「原片放进去了，是《XX》那条」→ inbox_list 列收件箱里的视频（name、sha256、used_by 已挂在哪条、still_copying 还在拷）和能挂的稿 contents；他点名哪个文件是哪条，inbox_attach{file:文件名, sha256:列表里的, content_id:稿件 id, founder_words, request_id}。文件或稿对不上唯一一个就问他，别猜（回 ambiguous_file / ambiguous_content 带 candidates）；file_changed = 列出之后文件换过，重新 list；looks_like_other = 文件名更像别条，问他，确认后换新 request_id 带 confirm_other:true。他自己导出的成片也让他说是哪条，照 record 记。",
  "6) sync：创始人说「同步一下」时立即跑一轮安全巡检（项目文件夹对账 + 我的内容同步，平时 30 分钟一轮）；正在跑就等这一轮，joined:true。errors / warnings 照说给他。",
  "7) 主题去向与重拍（只对中文视频源稿，content_id 用源视频的 id，不用公众号 / 英文版的）：他说「这条不出 YouTube」= theme_skip{content_id, platform, founder_words}；又要发了 = theme_restore{同上}。他说这条要重拍 = theme_reshoot{content_id, round, founder_words}：本轮原片 / 成片 / 批准转入历史，沿用原稿回「录制」；回执里 to_cancel 是已定时还没公开的平台，照说给他、请他自己去后台撤（不会自动撤），published 是已发保留的。founder_words 一字不改照抄，没有原话不要调。",
  "8) waive_av_eval{content_id, sha256?, note?, founder_words, request_id?}：仅当成片被 B-roll/视听 Eval 门禁拦截且创始人明确指示豁免放行本版成片时调用；founder_words 逐字照抄，放行绑定本轮与该版成片 sha256。",
  "返回 stale：这件事变了，把返回的新 item 重新给他看；already_handled：已经在别处定了；selector_required：问他是哪一组 / 哪一版；file_changed：文件变过、什么都没记，把返回的新 item 重新给他看；stale_selector：你点名的那一组 / 一版已经不在了，把返回的 item 重新给他看；warnings：预览清理没成，照说（决定不受影响）。",
].join("\n");

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function inputOf(params: Record<string, unknown>): ChatDecideInput {
  return {
    preview_dir: str(params.preview_dir)?.trim() || undefined, url: str(params.url),
    item_id: str(params.item_id)?.trim() ?? "", gen: str(params.gen)?.trim() ?? "", decision: str(params.decision)?.trim() ?? "",
    group_id: str(params.group_id), fact_id: str(params.fact_id), option_id: str(params.option_id), cover_text: str(params.cover_text), note: str(params.note),
    content_id: str(params.content_id), decision_id: str(params.decision_id), platform: str(params.platform),
    target_rule_id: str(params.target_rule_id), sliver_key: str(params.sliver_key), items: params.items, founder_words: str(params.founder_words) ?? "", request_id: str(params.request_id), host: params._host, session: params._session,
  };
}

/** 「同步一下」：跑完才回（单飞：正在跑就等那一轮）；整轮没跑成要看得见 */
async function syncNow(dataDir: string): Promise<Record<string, unknown>> {
  const r = await runSweep(dataDir).catch((e: unknown) => ({ errors: [], warnings: [], view_errors: [], error: e instanceof Error ? e.message : String(e), skipped: undefined, joined: undefined }));
  const health = sweepHealth();
  if (health && r.error === undefined && !r.skipped) return { ok: true, ...(r.joined ? { joined: true } : {}), errors: r.errors, warnings: r.warnings, view_errors: r.view_errors, scheduled_error: health };
  if (r.skipped) return { ok: false, code: "updating", error: "正在更新导演椅，这一轮巡检跳过了：更新完再说「同步一下」" };
  if (r.error) return { ok: false, code: "sweep_failed", error: `巡检没跑成：${r.error}` };
  return { ok: true, ...(r.joined ? { joined: true } : {}), errors: r.errors, warnings: r.warnings, view_errors: r.view_errors };
}

export async function executeReviewInbox(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const dataDir = getDataDir(str(params._dataDir) || undefined);
  const action = str(params.action)?.trim() ?? "list";
  const previewDir = str(params.preview_dir)?.trim() || undefined;
  if (action === "list") return listForChat(dataDir, { preview_dir: previewDir, content_id: str(params.content_id)?.trim() || undefined, item_id: str(params.item_id)?.trim() || undefined, group_id: str(params.group_id), fact_id: str(params.fact_id) });
  if (action === "decide") {
    const r = await chatDecide(inputOf(params), dataDir);
    // 定掉了：这件事放进会话文件夹的预览随手清掉；清不掉照说（决定已经记下，不受影响）
    const warnings = r.ok === true && previewDir ? await sweepDecided(dataDir, previewDir) : [];
    return warnings.length ? { ...r, warnings } : r;
  }
  if (action === "revoke") return chatRevoke(inputOf(params), dataDir);
  if (action === "inbox_list") return listInbox(dataDir);
  if (action === "inbox_attach") return attachInbox({ file: str(params.file) ?? "", sha256: str(params.sha256) ?? "", content_id: str(params.content_id) ?? "", founder_words: str(params.founder_words) ?? "",
    request_id: str(params.request_id) ?? "", confirm_other: params.confirm_other === true || params.confirm_other === "true", host: params._host, session: params._session }, dataDir);
  if (action === "sync") return syncNow(dataDir);
  if (action === "theme_skip" || action === "theme_restore" || action === "theme_reshoot") {
    const id = str(params.content_id)?.trim() ?? "";
    if (!isContentId(id)) return { ok: false, code: "invalid_params", error: "content_id 不对" };
    const who = { via: "chat" as const, ...(typeof params._host === "string" ? { host: params._host } : {}) };
    if (action === "theme_reshoot") return { ...(await reshoot(id, params.founder_words, params.round, who, dataDir)) };
    return { ...(await setDestination(id, params.platform, action === "theme_skip", params.founder_words, who, dataDir)) };
  }
  if (action === "waive_av_eval") {
    const id = str(params.content_id)?.trim() ?? "";
    const words = str(params.founder_words)?.trim() ?? "";
    if (!isContentId(id)) return { ok: false, code: "invalid_params", error: "waive_av_eval 需要有效的 content_id" };
    if (!words) return { ok: false, code: "founder_words_required", error: "waive_av_eval 必须逐字带上创始人的原话（founder_words）" };
    const reqId = str(params.request_id)?.trim() || `waive-av-${Date.now()}`;
    return withProvenance(
      { source: "chat", founder_words: words, requested_by: requesterOf(params._host, params._session), request_id: reqId },
      () => founderDecision(id, "waive_av_eval", { cut_sha: str(params.sha256)?.trim() || undefined, note: str(params.note)?.trim() || words }, dataDir),
    );
  }
  return { ok: false, code: "invalid_params", error: `不认识的 action：${action}（list | decide | revoke | inbox_list | inbox_attach | sync | theme_skip | theme_restore | theme_reshoot | waive_av_eval）` };
}
