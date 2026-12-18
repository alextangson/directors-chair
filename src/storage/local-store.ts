import { holdsSeriesLock, seriesTransaction, SERIES_STATES } from "./series-transaction.js";
import { draftHash as contentDraftHash } from "./draft-hash.js";
import type { Outline, TechniqueRef, GapRecord, SeriesReview } from "../modules/writing/series-memory.js";
import { assertManagedPathAvailable } from "./storage-roots.js";
import { portableProjectRecord } from "./project-record.js";
import { contentRoot, isLayoutV2, projectFile, contentFile, ensureContentProject, readProjectRegistry, contentIds, noteMissingProject } from "./content-project.js";
import { commitProjectContent, recoverProjectContent } from "./project-commit.js";
import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { isContentId, isSafeFilename, isTopicId } from "./entity-id.js";
import { writeJsonAtomic, writeTextAtomic } from "./json-atomic.js";
import { resolveDataDir } from "./storage-roots.js";
import { moveFileVerified } from "./move-file.js";
import { historyRefusal, type IMPORTED_HISTORY } from "./imported-history.js";
import { EDITING_VIA_HANDOFF, EDITING_VIA_ONTOLOGY, isVideoPlatform, stageGuardError } from "./stage-guard.js";
// 纯类型 import（编译后擦除，不产生 storage → modules 的运行时依赖）：
// 审稿结论的形状归审稿模块定义，这里复制一份就是把真相分成两处。
import type { ReviewMeta } from "../modules/writing/script-review.js";
import type { ScriptRequest } from "../modules/writing/script-prompt.js";
import type { WritingFeedback } from "../modules/writing/writing-feedback.js";
// 角度卡的形状归简报模块定义（它是简报 schema 的一部分），这里只引用不复制
import type { AngleCard } from "../modules/research/brief-store.js";
// 证据账本的落盘形状归账本模块定义（P1 §3.3），这里同样只引用
import type { EvidenceLedgerSnapshot } from "../modules/research/evidence-ledger.js";
import type { DraftFinalRecord, DraftPathRecord } from "../modules/draft/draft-types.js";
import type { ContentVideoLink } from "../modules/video/handoff/types.js";
import { applyScriptEdit, FOUNDER_ONLY_STATUSES, modelTransitionRefusal, planScriptEdit, projectInLock, recordScriptTransition, type Editor } from "./production-hooks.js";

/**
 * 创始人选定的写作角度（角度卡 spec §1.3）。指针 + **生效卡快照**两样都存：
 * 点选存的是原卡，改写（选择 UI）存的是改写版——读侧统一走 `card`，不必再回简报里找，
 * 也不会因为「改写过」而丢掉创始人的那一版。指针（briefRevision/angleId）只用来判过期：
 * 重跑简报或改了选题文本，这份选择就作废，写稿按「没选」处理。
 */
export interface SelectedAngle {
  briefRevision: number;
  angleId: string;
  card: AngleCard;
  selectedAt: string;
  /** 选题会规则：只有创始人定的卡才放行开写；没有这两格的旧选择不算数 */
  chosenBy?: "founder";
  /** 创始人选卡时的原话（宿主照抄，诚信制） */
  founderWords?: string;
}

/** 创始人自己给的角度（「就写这个角度」）：同样要原话，按选题文本指纹判过期 */
export interface FounderAngle {
  direction: string;
  founderWords: string;
  chosenAt: string;
  topicHash: string;
  /** 写下这条共享选题立意的稿件 id（B15）：同选题并存两篇空白稿时，第二篇保留自己的立意、不覆写共享立意 */
  ownerContentId?: string;
}

export interface Topic {
  id: string;
  title: string;
  description: string;
  tags: string[];
  source?: string;
  /** 入库理由——「为什么值得你写」（IA v4.2 §4：无理由的灵感库 = RSS 收件箱） */
  reason?: string;
  /** 证据链接（雷达原文/对标文章），派活时随 brief 下发 */
  link?: string;
  /** 海外源/项目的原始标题；title 保存加工后的中文可写选题。 */
  originalTitle?: string;
  /** 选题综合分 0-100。 */
  score?: number;
  scoreBreakdown?: {
    audienceFit: number;
    materialRichness: number;
    novelty: number;
    timeliness: number;
  };
  /** 可以直接派给写手展开的角度。 */
  angles?: string[];
  /** 创始人选中/改写的角度卡（角度卡 spec §1.3）；未选 = 字段不落，写稿走「未经角度点选」 */
  selectedAngle?: SelectedAngle;
  /** 创始人自己写的角度（选题会的另一条出口） */
  founderAngle?: FounderAngle;
  scoredAt?: string;
  createdAt: string;
  /**
   * 「最近一次有动作」的时间戳——3 天过期回收以它为锚（缺省回落 createdAt）。
   * 深调研启动即续期一次（深调研 spec §2）：正在被调研的选题不该半路被清走。
   */
  renewedAt?: string;
  /** 软删除时间戳(回收站语义,qingmo 设计细节);null/缺省 = 活跃 */
  deletedAt?: string | null;
  /** 选题会片单位（选题会 spec §4）：选中≠开工，只是进本周片单；会议记录在 meetings/<meetingDate>.json */
  meetingSlot?: { meetingDate: string; slotId: string };
  /** 装好后试跑建的示例选题（onboarding-connect O20）：其下稿件继承，不进数据回流和写作学习，可一键删 */
  example?: boolean;
  /**
   * 创始人打的星（1–5，选题星级 spec §3）：和雷达的机器分 `score` 分开存。
   * 1–2 星 = 进回收站 + 同来源少推；≥3 星不老化；4–5 星钉在选题列最上面。缺省 = 没打。
   */
  stars?: number;
  /** 打星的时间与途径（board = 管线卡上点的；mcp = 对话里转述，带 starWords 原话） */
  starredAt?: string;
  starredVia?: "board" | "mcp";
  starWords?: string;
  /** 从回收站捞回来的时间：捞回 = 显式想要，不再自动老化 */
  restoredAt?: string;
  /** 「待开选题会」：创始人在每日摘要里回了这条的序号，等他到 Claude / Codex 会话里开选题会 */
  topicMeetingRequestedAt?: string;
}

/**
 * 素材在成片里的角色（横屏 spec §2.6）。挂接时必填，是 A-roll 发现与 BGM 选取的唯一依据——
 * 旧数据没有这个字段，消费方按「整篇都没标过角色」回落旧约定，不做数据迁移。
 */
export type AssetRole = "aroll" | "broll" | "bgm" | "other";

/** 视频/音频素材的客观事实（ffprobe 读出，挂接时钉住）：剪辑师 agent 要靠它排时长，指纹给不了 */
export interface AssetMedia {
  durationMs: number;
  width?: number;
  height?: number;
  fps?: number;
}

export interface Asset {
  filename: string;
  /**
   * 文件原地留在项目里时的项目内相对路径（P6 §13.4-F：登记的成片在 07-delivery 原地，不再复制进 assets）。
   * 有它就按它找文件，filename 只作显示与去重。
   */
  projectPath?: string;
  /** 在资料库（工作区）里别处的素材：只记相对工作区的路径，不挪不拷（P6 §13.4-F） */
  libraryPath?: string;
  /** 跨卷挪入后删源失败：原件还在这里（照实告诉创始人，不当失败） */
  sourceLeftAt?: string;
  type: "cover" | "broll" | "image" | "video" | "audio" | "subtitle" | "other";
  /** 一行内容说明；挂接 UI 用素材库 name/tags 预填——不靠人记得改文件名 */
  description?: string;
  addedAt: string;
  role?: AssetRole;
  /**
   * 素材库来源与其元数据**快照**（spec §2.6）。存快照不存引用：素材库改名/改标签
   * 不该悄悄改变一篇已定稿稿件的素材说明，那是「同一版稿件两种事实」。
   */
  sourceLibraryId?: string;
  sourceName?: string;
  tags?: string[];
  media?: AssetMedia;
  /**
   * 所有权标记（视频线 lifecycle spec §3.1）。只有本字段为 `"video-pipeline"` 的登记
   * 才允许被自动清理删除——**绝不按文件名删**：人手挂接的同名 `final-v1.mp4` 没有这个标记，
   * 清理时一律不碰（§4 #11）。历史成片没有这个字段，因此也不会被回溯清理（§4 #14）。
   */
  managedBy?: "video-pipeline";
  /** 与 managedBy 配对：这份成片是哪一版渲染的产物。清理按「所有权 + 版本」双重匹配 */
  renderedRevision?: number;
}

export interface ContentVersion {
  /** 这一版对应的稿件摘要与上下文（spec §4）；旧版本没有 */
  outline?: Outline;
  outlineDraftHash?: string;
  outlineVersion?: number;
  technique_ids?: TechniqueRef[];
  seriesSnapshotId?: string;
  reviewContextHash?: string;
  version: number;
  /** 该版本对应的标题；旧数据可能缺失。 */
  title?: string;
  body: string;
  note?: string;
  savedAt: string;
  /** 宿主直接修订（P6 §3.7）开的版本：`revisionNote` 是宿主自己的修订说明，不是用户反馈，不进 writingFeedback */
  source?: "host";
  revisionNote?: string;
}

export type ContentStatus =
  | "topic_saved"
  | "drafting"
  /**
   * 数字硬门拦下的稿（P1 spec §4.4）：正文写完了，但里面有无据数字，修复轮已耗尽。
   * **不是** draft_ready——放它转正就等于把「[未证实]」当成了放行口。看板上单独可见，
   * 创始人补材料或改稿后按重试重写。
   */
  | "needs_evidence"
  | "draft_ready"
  | "reviewing"
  | "revision"
  | "approved"
  /** 剪辑阶段（阶段制 spec §0）：视频稿定稿之后、封面之前的工作台 */
  | "editing"
  | "cover_pending"
  | "publish_ready"
  | "publishing"
  | "published"
  | "archived";

/** 状态的人话名。后端拒绝话术与事件文案共用一份，前端 VARIANT_STATUS 是它的镜像 */
export const CONTENT_STATUS_LABEL: Record<ContentStatus, string> = {
  topic_saved: "选题已存",
  drafting: "写作中",
  needs_evidence: "缺证据",
  draft_ready: "草稿就绪",
  reviewing: "待审",
  revision: "修订中",
  approved: "已过审",
  editing: "剪辑",
  cover_pending: "封面设计",
  publish_ready: "待发布",
  publishing: "发布中",
  published: "已发布",
  archived: "已归档",
};

/** Legacy status values for backward compatibility */
export type LegacyContentStatus = "draft" | "review";

/** All accepted status values (new + legacy) */
export type AnyContentStatus = ContentStatus | LegacyContentStatus;

/** Map legacy status to new status */
export function normalizeLegacyStatus(s: string): ContentStatus {
  if (s === "draft") return "draft_ready";
  if (s === "review") return "reviewing";
  return s as ContentStatus;
}

/** 采纳裁决（PRD-v4 §8 北极星读数）：口径 = 主观判定，light_edit =「轻改即用」，rewritten =「推倒重写」（裁决 B） */
export type AdoptionVerdict = "adopted" | "light_edit" | "rewritten" | "rejected";

/** 重写原因 chip（IA v4.2 §B6）——最强负信号的一次点击标注，可选，喂纠正路由 */
export type RewriteReason = "style_mismatch" | "factual_error" | "structure_bad";

/** 分镜行（V5.4b）:一镜一行,给拍摄/剪辑用 */
export interface StoryboardShot {
  /** 景别/机位,如「近景怼脸」「中景+屏幕」 */
  shot: string;
  /** 画面内容 */
  visual: string;
  /** 对应口播句(节选) */
  line: string;
  /** 字幕/贴纸/转场提示(可空) */
  overlay?: string;
}

/** 视频发布件（V5.4b）:平台原生发布物料,与口播稿分离存储 */
export interface VideoKit {
  platform: string;
  /** 平台发布标题(按平台字数纪律:小红书 ≤20 字等)——创始人 2026-07-08 裁决:发布配套要齐 */
  postTitle: string;
  /** 平台发布文案(含话题标签,可直接粘贴) */
  caption: string;
  storyboard: StoryboardShot[];
  /** 封面大字(≤8字) */
  coverText: string;
  /** 封面生图 prompt(竖版) */
  coverPrompt: string;
  /** 已生成的封面图路径(相对稿件目录;未生成则缺省) */
  coverPath?: string;
  generatedAt: string;
  /**
   * 做这份发布包时的稿件指纹（与 editorial draft_hash 同算法）。稿件改了 = 发布包过期，
   * pre_publish 报 kit_stale（P6 §3.6）。旧发布包无此字段 = 不判过期。
   */
  draftHash?: string;
  /** 谁做的：host = 宿主经 pre_publish video_kit 提交；engine = GUI 聊天里 prepareVideoKit 生成 */
  source?: "host" | "engine";
  /** 做包时当前登记（video.final.register_hash）：换版后旧包作废（本体 §5 发布出口） */
  registerHash?: string;
  /** 这个平台标题用的方法 id（title-method-library），创始人自己写的记「自拟」；旧发布包没有 = 统计归「未标记」 */
  titleMethod?: string;
  /** 交包时的 3 个四平台通用候选（各带方法 id 和理由） */
  titleCandidates?: Array<{ title: string; method: string; reason: string }>;
  /** 英文平台（Phase 3）：YouTube tags */
  tags?: string[];
  /** 英文平台（Phase 3）：YouTube 章节（已并进 caption，这里留结构给发布手册核对） */
  chapters?: Array<{ at: string; startS: number; title: string }>;
  /** YouTube 英文版：Studio「AI use」那一问的答案（克隆声音 + 对口型 = yes）；旧包没有 = 按 yes */
  aiDisclosure?: "yes" | "no";
  /** 英文平台：做包时批过的英文脚本指纹、配音清单指纹（任何一样变了包就过期） */
  enScriptHash?: string;
  enDubHash?: string;
}

export interface AdoptionRecord {
  verdict: AdoptionVerdict;
  /** 本次明确裁决对应的标题/正文/平台指纹；历史裁决没有此字段。 */
  draftHash?: string;
  /** 仅 rewritten 时可选携带（§10-B 低摩擦裁决不变：一次点击，可跳过） */
  reason?: RewriteReason;
  /** 自由文本原因（IA v5 V5.0:「哪里不行」不只选择题）——风格蒸馏的高价值负信号,与 chip 归类字段分开 */
  reasonNote?: string;
  /**
   * 发布时刻由系统按「AI 成稿 → 实际发布稿」的改动量推导，不是创始人手点的。
   * 手动改判会整条覆盖这份记录，标记随之消失——改判后的裁决就是人给的。
   */
  derived?: boolean;
  recordedAt: string;
}

/** 三张待办桌（P3 §6.1）。剪辑师的工具面在 P3c，桌子先立起来 */
export type ClaimEmployee = "writer" | "cover" | "editor";

/** 认领（P3 §6.1）。租约与令牌的判定全在 `claims.ts`，这里只定形状 */
export interface ContentClaim {
  machine?: string;
  bindingRevision?: number;
  /** 交接签发的剪辑认领：`report` 心跳续租 48 小时，接管要创始人弹窗确认（P6 §12.4-D） */
  heartbeat?: boolean;
  employee: ClaimEmployee;
  /** 认领方的宿主身份（§4.1 命名 token 的主体：codex / claude-code / dsh / local-user） */
  host: string;
  /** fencing token。**只回给认领者本人**，任何视图里都不许出现 */
  token: string;
  at: string;
  leaseUntil: string;
  /** 最近一次写这份认领的宿主会话（P6 §3.8 归因，只做诊断，不参与令牌门） */
  session?: string;
  /** 最近一次带令牌写入的时刻：同宿主接管只在持有会话闲置满 10 分钟后才生效（P6-e claim-held-asks） */
  lastWriteAt?: string;
}

/** 一次交接（P3 §6.1）：谁把活交给了谁、什么时候、由哪个宿主记的 */
export interface ContentHandoff {
  /** 交出方的角色或宿主名（writer / cover / editor / creator / 或接管时的旧 host） */
  from: string;
  /** 接手方 */
  to: string;
  at: string;
  /** 记这条账的宿主（§4.1 的主体，缺省 local-user） */
  by: string;
  /** 非常规交接的一句话原因（接管（租约过期）/ 接管（同宿主另一会话）/ 认领转交 / 工作台越过认领） */
  note?: string;
  /** `local-user` 越过别人的活认领写入（P6 §3.8）：放行但留账，不静默 */
  override?: boolean;
  /** 记这条账的那次调用来自哪个宿主会话（P6 §3.8 归因，只做诊断） */
  session?: string;
}

/** 一条「我发了」：哪个平台、什么时候标的、可选的作品链接 */
export interface ManualPublication {
  platform: string;
  at: string;
  url?: string;
}

export type DerivationKind = "en_edition" | "wechat_article";

export interface DerivedFrom {
  contentId: string;
  kind: DerivationKind;
  /** 派生那一刻源稿审过的成片身份（见 lineage.approvedCutIdentity） */
  sourceCutHash: string;
  at: string;
  /** 源成片换版后 rebind 过（spec §9.1）：从哪一版换过来、什么时候；逐句对比在派生稿项目的 rebind-diff.json */
  rebound?: { fromCutHash: string; at: string };
}

export interface Content {
  /** 示例稿（O20）：建稿时从选题继承；不进数据回流、不参与写作规则 / 手册学习，可一键删 */
  example?: boolean;
  /**
   * 系统建稿时垫的占位正文（create_variant 不带正文）：选题会卡口只认与它一字不差的正文为占位，
   * 前缀长得像的正文不算。只由系统写，content update 不开放这个字段。
   */
  generatedPlaceholder?: string;
  /** 稿件摘要（spec §3 A）：只对 outlineDraftHash 那版正文有效，正文一改即失效（见 series-memory.validOutline） */
  outline?: Outline;
  outlineDraftHash?: string;
  /** 摘要版本号，每写一次 +1 */
  outlineVersion?: number;
  /** 交稿时用了哪些手法卡（冻结版本） */
  technique_ids?: TechniqueRef[];
  /** 这一稿比对用的冻结快照 id */
  seriesSnapshotId?: string;
  /** 审稿上下文指纹：draft_hash + 有效摘要 + 快照 id + 手法卡版本。draft_hash 含义不变，另算这一份 */
  reviewContextHash?: string;
  /** 最近一次宿主审稿提交的系列比对结果（绑定 reviewContextHash）；没有 = 这一版没做过系列比对 */
  seriesReview?: SeriesReview & { reviewContextHash: string; recordedAt: string };
  /** 未结的缺口记录（材料补不上时交回，不交凑出来的稿） */
  gapRecord?: GapRecord;
  /** 最后一次进入系列白名单状态的时间（快照按它取最近 30 天） */
  seriesEnteredAt?: string;

  id: string;
  title: string;
  body: string;
  /** 公众号摘要(≤20 字钩子):发布时写进草稿 digest 字段,可在发布面板生成/编辑。 */
  digest?: string;
  platform?: string;
  topicId?: string;
  status: ContentStatus;
  tags: string[];
  /** IDs of sibling content (same topic, different platforms) */
  siblings: string[];
  /**
   * 派生关系（全媒体 spec §8 Phase 1 #2）：这条稿是从哪条视频的哪一版审过的成片派生的。
   * 只由 modules/lineage/lineage.ts 的 deriveSibling 写；源成片身份变了 = 这条过期（isStale）。
   */
  derivedFrom?: DerivedFrom;
  /** Platform-specific hashtags */
  hashtags: string[];
  /**
   * 稿成时刻（内容生产计时的中间节点）:占位稿转正为 draft_ready 时盖一次。
   * 「开写」不另设字段——占位稿是开写那一刻创建的,`createdAt` 就是开写时刻,
   * 生产用时的起点一律读 createdAt。旧稿无此字段 → 计时按「缺戳」跳过,不倒推、不编造。
   */
  draftReadyAt?: string;
  /**
   * 成片就绪时刻（视频生产线的终点戳，设计 spec §8.4）：审片确认通过时盖一次。
   * **只盖一次**（publishedAt 同款纪律）——重剪重审不覆盖首次达成的时刻。
   * 视频线的其余状态一律不进 Content（§2.1：updateContent 非原子，并发写会互相覆盖），
   * 全量状态在 `contents/<id>/video/state.json`。
   */
  videoReadyAt?: string;
  /**
   * 「当前这一版成片审过了」——阶段门（spec §1.2）唯一认的凭据。审片通过时视频线写入，
   * 从 done 重开（改选段再出一版）时清除。刻意不复用 `videoReadyAt`：那枚戳只盖一次、
   * 永不覆盖，重剪之后它会放行一版早就作废的成片。
   */
  videoDone?: { renderedRevision: number; at: string };
  /** ISO timestamp when published — 计时终点;首次盖章后不被重复确认覆盖 */
  publishedAt: string | null;
  /** URL on the target platform after publishing */
  publishUrl: string | null;
  /**
   * 创始人自己在平台上发的（看板规格 §22「我发了」）：按平台一条，可撤销。
   * 与 Codex 写的 publish-plan.json 分开记，看板上标「手动」。
   */
  manualPublications?: ManualPublication[];
  /** Platform performance metrics (views, likes, comments, shares, etc.) */
  performanceData: Record<string, number>;
  /** 采纳裁决（三键落库；未裁决 = 不参与采纳率分母） */
  adoption?: AdoptionRecord;
  /** 旧单平台发布包（已迁移到 videoKits，只读兼容） */
  videoKit?: VideoKit;
  /** 按平台的视频发布包（一条视频发多平台）；读写一律经 storage/video-kits.ts，旧 videoKit 读时迁移 */
  videoKits?: Record<string, VideoKit>;
  /** 最近一次生成/处理失败的原因（防呆:失败留痕,成功后清空）。UI 据此显示中断徽章与重试 */
  lastError?: string | null;
  /**
   * 生成占位稿身上钉住的原始写作请求——中断后「在原稿上重写」的唯一依据。
   * 不钉住就只能从标题反推选题（调研材料、对标卡开关全丢），而那正是重试
   * 一次多出一张僵尸卡的老路。转正时清掉：成稿没有「中断」可重试，留一份
   * 过期的请求只会让 meta 里多一处会骗人的事实。旧稿没有此字段，重试走降级还原。
   */
  genRequest?: ScriptRequest;
  /** 初稿实际采用的规划快照；转正后仍保留，审稿和后续改稿使用同一份依据。 */
  writingContract?: string;
  /** 已成功采纳的本稿修改要求，按顺序覆盖原约定；选区反馈不得泛化到全文。 */
  writingFeedback?: WritingFeedback[];
  /** 本稿写作时注入的对标拆解卡 id（收件箱设计 §3.5）：学习闭环归因，无卡时字段不落 */
  usedPatternIds?: string[];
  /** 本稿注入的调研简报版本（深调研 §6）：回溯得到 briefs/<topicId>.v<N>.json 那份不可变输入，无简报时字段不落 */
  usedBriefRevision?: number;
  /** 那份简报的内容指纹（P1 §3.0）：版本号说「哪一版」，指纹说「盘上那份没被换过」 */
  usedBriefHash?: string;
  /**
   * 本稿生效的角度卡（P1 §4.4 归因）：`hash` = 卡的 canonical JSON sha256 前 16。
   * 卡是可改写的，光记 id 说不清「写的时候是哪一版」。手写 direction / 无卡时字段不落。
   */
  usedAngle?: { id: string; cardVersion: number; hash: string };
  /**
   * 这稿是备用端点顶上来的（P2 spec §4.3）。用了备用而稿子上没痕迹，等于兜底从没发生过——
   * 稿卡据此出「备用顶上」徽章，hover 显示主线当时的失败原因。
   */
  usedFallback?: { role: string; from: string; to: string; error: string };
  /** 写手实际注入的内部语料片段（P1 §3.2）：与 `brief.ownMaterialRefs`（立意侧）分记 */
  usedOwnMaterial?: { id: string; excerptHash: string }[];
  /**
   * 本稿的证据账本快照（P1 §3.3）：写手开工**前**先落一次，生成崩了也留得住归因；
   * 收尾再落一次（含写手 find_evidence 查来的条目）。
   */
  evidenceLedger?: EvidenceLedgerSnapshot;
  /**
   * 谁写的这一稿（P3 spec §5.3）。宿主写稿之后「后台生成中」不再是唯一解释：
   * 稿卡要能说出「Claude 写」还是「引擎 deepseek/写手线写」。旧稿无此字段 = 引擎写的老稿。
   */
  writtenBy?: { kind: "host"; host: string } | { kind: "engine"; provider: string; model: string };
  /**
   * 稿子从哪来（P6 §13.4-B）。目前只记用户已有成稿的导入：`content save source=manual_import`
   * 落在稿件上，而不只在回执里——导入稿补证入口（与后续交接快速通道）只认这里。
   */
  writingSource?: { kind: "manual_import"; importedAt: string; reason: string };
  /** 走灵感 → A-roll 薄路径（autocrew_draft）的稿：立意与审稿意见。只由该工具写，content update 不开放 */
  draftPath?: DraftPathRecord;
  /**
   * 「开始写 / 交给 X 写」交出去的那一刻（spec 2026-10-15 §B5）：交给谁、什么时候；agent 用 autocrew_draft start 接手时记 pickedUpAt。
   * 只由看板的交出动作和 draft start 写；看板据此说「已交给 X，等它接手」还是「X 在写」。
   */
  writingHandoff?: { host: string; at: string; pickedUpAt?: string; pickedUpBy?: string };
  /** 创始人在工作台点「定了」（绑定稿件指纹）。只由工作台会话写，交接据此认定稿 */
  draftFinal?: DraftFinalRecord;
  /** 补录的历史作品记录（imported-history.ts）：没有正文，不进任何生产流程 */
  source?: typeof IMPORTED_HISTORY;
  /**
   * 历史作品记录的「存档原稿」（老作品补齐规格 2026-10-04 ②）：从旧资料库只读复制的 draft.md。
   * 只供查看——不是 body，不进写稿 / 审稿 / 剪辑 / 发布任何流程（历史记录本身已被各入口拒收）。
   */
  archiveDraft?: { body: string; sourcePath: string; oldContentId: string; oldTitle?: string; inferred: boolean; copiedAt: string };
  /**
   * 发出去的写作包（P3 §5.2）。`submittedAt` 缺席 + 状态 `drafting` = **包发出去了、稿没回来**，
   * 稿卡据此说「写作包已发给 X，未收到稿（N 分钟）」而不是误报「还在后台写」。
   * `packId` 同时是写手侧的 fencing token：再领一次包换新号，旧号的提交一律被拒。
   */
  pack?: { packId: string; issuedAt: string; host: string; submittedAt?: string; reviewMode?: "host" | "engine" | "none"; reviewPending?: boolean };
  /**
   * 谁在处理这一篇（P3 §6.1）。**认领是软门、令牌是硬门**：没有有效认领时任何宿主直接写
   * 并自动认领（单人单机不设卡）；有认领时别的宿主必须带匹配 `token`，否则被拒并告知持有者。
   * 租约 30 分钟，带匹配令牌的写操作自动续租；过期即可被别的宿主接管——接管换新令牌，
   * 旧令牌的迟到写入随即被拒，这就是 fencing。
   * **`token` 只回给认领者本人**：list/get 一律经 `redactClaim` 抹掉它（`claims.ts`）。
   */
  claim?: ContentClaim;
  /**
   * 交接台账（P3 §6.1，只增不改）：`draft_ready`、`approved`、封面 `approve`、
   * `videoDone` 盖戳、`publish_ready` 五处转换，加上「租约过期被接管」各追加一条。
   * 稿卡的「Claude 写 → Codex 封面」那条链就读它。
   */
  handoffs?: ContentHandoff[];
  /** 数字硬门拦下的那些数字（`needs_evidence` 稿的清单）；也用于 needsHuman 的 advisory 展示 */
  unverifiedNumbers?: string[];
  /** `needs_evidence` 的人话原因（硬门打回文案）；转正时清空 */
  blockedReason?: string | null;
  /**
   * AI 审稿结论（审稿 spec §2.5）：工作台稿卡徽章的唯一读数。旧稿无此字段 = 不显示徽章。
   * 改稿链路（revise_draft / 收下修订）落盘时把 status 改成 "stale"——
   * 改过的稿不得继续顶着「已 AI 审稿」的徽章（§2.7）。
   */
  review?: ReviewMeta;
  /**
   * 交接—登记线（P6 §3.4）：Claude 会话 `handoff` 给 Codex 剪辑工位的当前交接、撤回过的清单哈希、
   * Codex `register` 回来的成片与历史。形状与判定都在 `modules/video/handoff/`。
   */
  video?: ContentVideoLink;
  /** 软删除时间戳(回收站语义);null/缺省 = 活跃。默认读侧全部过滤 */
  deletedAt?: string | null;
  assets: Asset[];
  versions: ContentVersion[];
  createdAt: string;
  updatedAt: string;
}

/** 候选标签：a/b/c 是封面台出的候选；codex = 剪辑工位 `register` 登记回来的那组配对封面（P6 §3.4） */
export type CoverVariantLabel = "a" | "b" | "c" | "codex";

export interface CoverVariant {
  label: CoverVariantLabel;
  /** Full image generation prompt used */
  imagePrompt?: string;
  /** Content-specific art direction, not a fixed template name */
  style?: string;
  /** Unique visual idea/metaphor for this candidate */
  creativeConcept?: string;
  /** Production medium, e.g. documentary photo / paper collage */
  visualMedium?: string;
  /** Color and material direction */
  palette?: string;
  /** Chinese title text on the cover (2-9 chars) */
  titleText?: string;
  /** Generated image paths by aspect ratio */
  imagePaths: {
    "3:4"?: string;
    "16:9"?: string;
    "4:3"?: string;
    /** 公众号横版(21:9/16:9 原生出图后垂直裁切) */
    "2.35:1"?: string;
  };
  /** A paired draft is not user approval. Hashes bind both reviewed sizes to one master. */
  draftPair?: {
    sourceSha256: string;
    derivedSha256: string;
    sourceRevision: number;
    /** codex = 剪辑工位登记的封面：生图发生在 Codex 侧，这里只核两张图的字节 */
    model: "gpt-image-2" | "codex";
    generatedAt: string;
  };
  /** 修订轮次(反馈重做递增;文件名带 -rN 防浏览器缓存旧图) */
  revision?: number;
  /** Model used for generation */
  model?: string;
  /** Whether personal IP reference photos were used */
  hasPersonalIP?: boolean;
  /** Layout description */
  layoutHint?: string;
  /** Design reasoning (for display) */
  designReason?: string;
  // Legacy fields (kept for backward compat)
  titleMain?: string;
  titleSub?: string;
  titleLayout?: string;
  stopTrigger?: string;
  keyMoment?: string;
  hookText?: string;
  renderPrompt?: string;
  seedreamPrompt?: string;
  prototypeId?: string;
  prototypeName?: string;
  sourceCategory?: string;
  imagePath?: string;
}

export interface CoverReview {
  platform: string;
  /** Whether concepts came from the LLM art director or the rotating local fallback pool */
  designSource?: "designer" | "hybrid" | "rules";
  /** 候选目标数与逐张失败原因；部分成功也必须可见、可选。 */
  expectedVariantCount?: number;
  generationErrors?: string[];
  /** 候选生成时选定的主比例(横屏 16:9/4:3 = B站/抖音PC;2.35:1 = 公众号超宽横幅);缺省 3:4 */
  primaryRatio?: "3:4" | "16:9" | "4:3" | "2.35:1";
  status: "review_pending" | "approved" | "publish_ready";
  stopReason?: string;
  coverHook?: string;
  variants: CoverVariant[];
  approvedLabel?: CoverVariantLabel;
  approvedImagePath?: string;
  approvedAt?: string;
  notes?: string;
  /** 反馈重做历史(封面「纠正即训练」的原始记录) */
  feedback?: Array<{ label: "a" | "b" | "c"; note: string; prevPrompt?: string; at: string }>;
  createdAt?: string;
  updatedAt?: string;
}

export function getDataDir(customDir?: string): string {
  return resolveDataDir(customDir);
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

function isFileMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException)?.code === "ENOENT";
}

/**
 * 逐 content 写队列（codex 2026-07-27 评审：meta.json 读-改-写并发互相覆盖丢字段）。
 * 同一稿件的写路径按 id 排队（promise 链，inbox-runtime serialize() 同款，也是
 * 视频线 spec §2.1 为 state.json 选定的模式）。只护本进程内的 worker/IPC/回调
 * 并发；跨进程仍是 last-writer-wins（原子写只保证不留半个 JSON）。
 */
const contentWriteChains = new Map<string, Promise<unknown>>();

export function serializeContentWrite<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = contentWriteChains.get(id) ?? Promise.resolve();
  const next = prev.then(fn, fn); // 前一步失败也不许卡住后一步
  const tail = next.then(() => undefined, () => undefined);
  contentWriteChains.set(id, tail);
  void tail.then(() => {
    if (contentWriteChains.get(id) === tail) contentWriteChains.delete(id);
  });
  return next;
}

const RETRY_UNDER_SERIES_LOCK = Symbol("retry-under-series-lock");

async function inSeriesScope(id: string, dataDir?: string): Promise<boolean> {
  const c = await getContent(id, dataDir).catch(() => null);
  return Boolean(c && SERIES_STATES.has(c.status));
}

/**
 * 稿件写锁的统一入口（spec §3 B「核对加登记要一步完成」）：处在系列范围内的稿，任何写入（改正文、
 * 改标题、改状态、回滚……）都先取系列锁再取单稿锁，这样审稿台「核对快照 + 登记结论」期间，
 * 快照里的邻居稿不会被改掉。范围外的稿只取单稿锁；在单稿锁里复核一次，期间进了范围就改走系列锁重来。
 */
function contentWrite<T>(id: string, dataDir: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (holdsSeriesLock()) return serializeContentWrite(id, fn);
  // 调用当下就排进单稿队列，范围判断放到锁里：锁外先 await 读一次，谁先读完谁先排，
  // 先调用的改稿会被后调用的旧快照抢到前面（CI 上 draft-match「共用队列」那条就是这么挂的）
  const first = serializeContentWrite(id, async () => (await inSeriesScope(id, dataDir)) ? RETRY_UNDER_SERIES_LOCK : fn());
  return first.then((out) => out !== RETRY_UNDER_SERIES_LOCK ? out as T : seriesTransaction(() => serializeContentWrite(id, fn)));
}

/** ProductionService 用：在稿件写锁里读 + 用不取锁的原语写（锁不可重入，别在里面再调 updateContent） */
export interface ContentTx {
  read(): Promise<Content | null>;
  write(updates: ContentUpdates & { status?: ContentStatus }): Promise<Content | null>;
}

function lockedTx(id: string, dataDir: string | undefined): ContentTx {
  return { read: () => getContent(id, dataDir), write: (u) => updateContentLocked(id, u, dataDir) };
}

export function contentTransaction<T>(id: string, dataDir: string | undefined, fn: (tx: ContentTx) => Promise<T>): Promise<T> {
  if (!isContentId(id)) throw new Error(`Content ${id} not found`);
  return contentWrite(id, dataDir, () => fn(lockedTx(id, dataDir)));
}

// --- Topics ---

async function topicsDir(dataDir?: string): Promise<string> {
  const dir = path.join(getDataDir(dataDir), "topics");
  await ensureDir(dir);
  return dir;
}

export async function saveTopic(topic: Omit<Topic, "id" | "createdAt">, dataDir?: string): Promise<Topic> {
  const dir = await topicsDir(dataDir);
  const id = `topic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const full: Topic = {
    ...topic,
    id,
    createdAt: new Date().toISOString(),
  };
  await writeJsonAtomic(path.join(dir, `${id}.json`), full);
  return full;
}

export async function listTopics(dataDir?: string): Promise<Topic[]> {
  const dir = await topicsDir(dataDir);
  const files = await fs.readdir(dir);
  const topics: Topic[] = [];
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    const raw = await fs.readFile(path.join(dir, f), "utf-8");
    topics.push(JSON.parse(raw));
  }
  return topics.filter((t) => !t.deletedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getTopic(id: string, dataDir?: string): Promise<Topic | null> {
  if (!isTopicId(id)) return null;
  const dir = await topicsDir(dataDir);
  try {
    const raw = await fs.readFile(path.join(dir, `${id}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 严格读选题：不存在 → null；读不出或解析不了 → 抛（不把坏记录当成「没有这条选题」） */
export async function getTopicStrict(id: string, dataDir?: string): Promise<Topic | null> {
  if (!isTopicId(id)) return null;
  const file = path.join(getDataDir(dataDir), "topics", `${id}.json`);
  let raw: string;
  try { raw = await fs.readFile(file, "utf-8"); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  try { return JSON.parse(raw) as Topic; } catch (err) {
    throw new Error(`选题记录 topics/${id}.json 读不出：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function writeTopic(topic: Topic, dataDir?: string): Promise<void> {
  if (!isTopicId(topic.id)) throw new Error("Invalid topic id");
  const dir = await topicsDir(dataDir);
  await writeJsonAtomic(path.join(dir, `${topic.id}.json`), topic);
}

/** 更新灵感加工结果（中文标题、评分、角度等）；id/createdAt 不允许被覆盖。 */
export async function updateTopic(
  id: string,
  updates: Partial<Omit<Topic, "id" | "createdAt">>,
  dataDir?: string,
): Promise<Topic | null> {
  const topic = await getTopic(id, dataDir);
  if (!topic) return null;
  const next: Topic = { ...topic, ...updates, id: topic.id, createdAt: topic.createdAt };
  await writeTopic(next, dataDir);
  return next;
}

/** 选题移入回收站(软删除,可恢复)。不存在 → null */
export async function softDeleteTopic(id: string, dataDir?: string): Promise<Topic | null> {
  const topic = await getTopic(id, dataDir);
  if (!topic) return null;
  topic.deletedAt = new Date().toISOString();
  await writeTopic(topic, dataDir);
  return topic;
}

/**
 * 从回收站捞回：清 deletedAt、记 restoredAt（此后不自动老化）。
 * 因 1–2 星进回收站的，一并清掉星级——误点一颗星，捞回来就是没打过，同来源的负反馈随之撤销。
 */
export async function restoreTopic(id: string, dataDir?: string): Promise<Topic | null> {
  const topic = await getTopic(id, dataDir);
  if (!topic) return null;
  if (topic.deletedAt) topic.restoredAt = new Date().toISOString();
  topic.deletedAt = null;
  if (typeof topic.stars === "number" && topic.stars <= 2) {
    delete topic.stars;
    delete topic.starredAt;
    delete topic.starredVia;
    delete topic.starWords;
  }
  await writeTopic(topic, dataDir);
  return topic;
}

// --- Contents ---

async function contentsDir(dataDir?: string): Promise<string> {
  const dir = path.join(getDataDir(dataDir), "contents");
  await ensureDir(dir);
  return dir;
}

/**
 * Each content is stored as a project directory:
 *   contents/{id}/
 *     meta.json       — metadata (title, status, tags, assets, versions index)
 *     draft.md        — current body as readable markdown
 *     assets/         — media files (covers, broll, images, videos)
 *     versions/       — version history (v1.md, v2.md, ...)
 */
/** 稿件目录（`contents/<id>`）的路径。写作包等**稿件同级**的附属文件从这里取，不各拼各的 */
export function contentDir(id: string, dataDir?: string): string {
  if (!isContentId(id)) throw new Error("Invalid content id");
  return contentRoot(id, dataDir);
}

async function contentProjectDir(id: string, title: string, dataDir?: string, initial?: Content): Promise<string> {
  const dir = await ensureContentProject(id, title, dataDir, initial);
  if (readProjectRegistry(dataDir)) return dir;
  await ensureDir(dir);
  await ensureDir(projectFile(dir, "assets"));
  await ensureDir(projectFile(dir, "versions"));
  return dir;
}

export async function saveContent(
  input: Omit<Content, "id" | "createdAt" | "updatedAt" | "assets" | "versions" | "siblings" | "hashtags" | "publishedAt" | "publishUrl" | "performanceData"> & Partial<Pick<Content, "siblings" | "hashtags" | "publishedAt" | "publishUrl" | "performanceData">> & {
    /** 谁在写这份正文（选题会卡口要看）；带真正文建稿却不标来源会被拒 */
    _provenance?: WriteProvenance;
  },
  dataDir?: string,
): Promise<Content> {
  const { _provenance: provenance, ...content } = input;
  // 选题会唯一卡口：带真正文新建 = 这篇稿的第一份正文
  await guardFirstBody(null, { body: content.body, topicId: content.topicId, generatedPlaceholder: content.generatedPlaceholder }, provenance, dataDir);
  // 初始态也过阶段门（spec §1.2 收口）：from=to 时只有「这个阶段属不属于这种平台」会响，
  // 挡住的正是「把公众号稿直接建在剪辑阶段」这类跳阶段建稿。
  const initial = normalizeLegacyStatus(content.status);
  const illegal = await stageGuardError(content, initial, initial, async () => true);
  if (illegal) throw new Error(`稿件不能直接建在这个阶段：${illegal}`);

  const id = `content-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  // O20：示例选题下建的稿一律是示例稿——所有建稿路径都经过这里，不靠各入口各自记得
  const example = content.example ?? (content.topicId ? (await getTopic(content.topicId, dataDir))?.example : undefined);

  const full: Content = {
    ...content,
    ...(example ? { example: true } : {}),
    id,
    siblings: content.siblings ?? [],
    hashtags: content.hashtags ?? [],
    publishedAt: content.publishedAt ?? null,
    publishUrl: content.publishUrl ?? null,
    performanceData: content.performanceData ?? {},
    assets: [],
    ...(SERIES_STATES.has(content.status) ? { seriesEnteredAt: now } : {}),
    versions: [{ version: 1, title: content.title, body: content.body, note: "初稿", savedAt: now }],
    createdAt: now,
    updatedAt: now,
  };

  const projDir = await contentProjectDir(id, content.title, dataDir, full);
  if (await commitProjectContent(full, dataDir)) return full;

  // meta.json 最后写 = 提交点：中途崩溃只留一个没有 meta 的孤儿目录（读侧会跳过），不留半份稿
  await writeTextAtomic(projectFile(projDir, "draft.md"), `# ${content.title}\n\n${content.body}\n`);
  await writeTextAtomic(projectFile(projDir, "versions", "v1.md"), content.body);
  await writeJsonAtomic(projectFile(projDir, "meta.json"), full);

  return full;
}

/**
 * Normalize a content's status at the read boundary so no downstream consumer
 * ever sees a legacy value. Write paths already normalize (content-save.ts), but
 * pre-S2.7 drafts on disk can still carry "draft"/"review"; normalizing here means
 * every list/get reader (renderer panels, dashboard, flywheel, baselines) is covered
 * in one place. normalizeLegacyStatus is idempotent, so new statuses pass through.
 */
function withNormalizedStatus(c: Content): Content {
  return { ...c, status: normalizeLegacyStatus(c.status) };
}

export async function listContents(dataDir?: string): Promise<Content[]> {
  if (readProjectRegistry(dataDir)) return (await listContentsRaw(dataDir)).filter(c => !c.deletedAt);
  const dir = path.join(getDataDir(dataDir), "contents");
  await ensureDir(dir);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const contents: Content[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(dir, entry.name, "meta.json");
    try {
      const raw = await fs.readFile(metaPath, "utf-8");
      contents.push(JSON.parse(raw));
    } catch {
      // Legacy flat JSON file support (DEPRECATED — will be removed in v0.3.0)
      if (entry.name.endsWith(".json")) {
        try {
          console.warn(`[autocrew] DEPRECATED: Legacy flat file "${entry.name}" detected. Run migration to project-directory format.`);
          const raw = await fs.readFile(path.join(dir, entry.name), "utf-8");
          contents.push(JSON.parse(raw));
        } catch { /* skip */ }
      }
    }
  }
  // Also read any legacy flat .json files at the contents/ level (DEPRECATED — will be removed in v0.3.0)
  for (const entry of entries) {
    if (entry.isDirectory() || !entry.name.endsWith(".json")) continue;
    try {
      const raw = await fs.readFile(path.join(dir, entry.name), "utf-8");
      const parsed = JSON.parse(raw);
      if (!contents.find(c => c.id === parsed.id)) {
        contents.push(parsed);
      }
    } catch { /* skip */ }
  }
  return contents
    .filter((c) => !c.deletedAt)
    .map(withNormalizedStatus)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** 读全量含已删(回收站专用)。日常读侧一律走 listContents(已过滤) */
async function listContentsRaw(dataDir?: string): Promise<Content[]> {
  if (readProjectRegistry(dataDir)) {
    // 项目文件夹被手动删掉的稿（创始人删已发布的稿，2026-10-31）：展示列表跳过它，不让一条拖垮整张列表；
    // 别的读错照旧抛。严格读走 listContentsStrict
    const all = await Promise.all((await contentIds(dataDir)).map(id => getContent(id, dataDir).catch((e: unknown) => {
      if (e instanceof Error && e.message.startsWith("project_missing:")) { noteMissingProject(id); return null; }
      throw e;
    })));
    return all.filter((c): c is Content => c !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const dir = path.join(getDataDir(dataDir), "contents");
  await ensureDir(dir);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const contents: Content[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      contents.push(JSON.parse(await fs.readFile(path.join(dir, entry.name, "meta.json"), "utf-8")));
    } catch { /* skip */ }
  }
  return contents.map(withNormalizedStatus).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export { TOPIC_PLACEHOLDER_BODY_PREFIX, isPlaceholderBody } from "./first-body-guard.js";
import { guardFirstBody, topicPlaceholderBody, type WriteProvenance } from "./first-body-guard.js";

/**
 * 严格全量读（含已删）：任何一条读不出、解析不了就抛，不跳过。
 * 给「读漏一条就会判错」的决策用（片单闸口：漏读一篇已有稿 ≠ 没有稿）。
 */
export async function listContentsStrict(dataDir?: string): Promise<Content[]> {
  if (readProjectRegistry(dataDir)) {
    const out: Content[] = [];
    for (const id of await contentIds(dataDir)) {
      const c = await getContent(id, dataDir);
      if (!c) throw new Error(`稿件 ${id} 读不出`);
      out.push(c);
    }
    return out;
  }
  const dir = path.join(getDataDir(dataDir), "contents");
  let entries: import("node:fs").Dirent[];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const read = async (file: string, name: string): Promise<Content> => {
    try { return withNormalizedStatus(JSON.parse(await fs.readFile(file, "utf-8"))); } catch (err) {
      throw new Error(`稿件记录 contents/${name} 读不出：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  // 同 listContents：目录里的 meta.json 优先，平铺的旧 <id>.json 只补目录里没有的 id
  const byId = new Map<string, Content>();
  for (const e of entries) if (e.isDirectory()) { const c = await read(path.join(dir, e.name, "meta.json"), `${e.name}/meta.json`); byId.set(c.id, c); }
  for (const e of entries) {
    if (e.isDirectory() || !e.name.endsWith(".json")) continue;
    const c = await read(path.join(dir, e.name), e.name);
    if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()];
}

/** 稿件移入回收站(软删除,可恢复)。不存在 → null */
export async function softDeleteContent(id: string, dataDir?: string): Promise<Content | null> {
  return updateContent(id, { deletedAt: new Date().toISOString() }, dataDir);
}

export async function restoreContent(id: string, dataDir?: string): Promise<Content | null> {
  return updateContent(id, { deletedAt: null }, dataDir);
}

export interface TrashList {
  topics: Topic[];
  contents: Content[];
}

/** 回收站聚合(qingmo 设计细节:已删选题 + 已删稿件一屏,可逐项恢复) */
export async function listTrash(dataDir?: string): Promise<TrashList> {
  const dir = await topicsDir(dataDir);
  const files = await fs.readdir(dir);
  const topics: Topic[] = [];
  for (const f of files) {
    if (!f.endsWith(".json")) continue;
    try {
      const t = JSON.parse(await fs.readFile(path.join(dir, f), "utf-8")) as Topic;
      if (t.deletedAt) topics.push(t);
    } catch { /* skip */ }
  }
  const contents = (await listContentsRaw(dataDir)).filter((c) => c.deletedAt);
  return {
    topics: topics.sort((a, b) => (b.deletedAt || "").localeCompare(a.deletedAt || "")),
    contents,
  };
}

export async function getContent(id: string, dataDir?: string): Promise<Content | null> {
  if (!isContentId(id)) return null;
  if (readProjectRegistry(dataDir)) {
    await recoverProjectContent(id, dataDir);
    return withNormalizedStatus(portableProjectRecord(JSON.parse(await fs.readFile(contentFile(id, dataDir, "meta.json"), "utf8")), contentDir(id, dataDir), true));
  }
  const projDir = contentDir(id, dataDir);
  try {
    const raw = await fs.readFile(projectFile(projDir, "meta.json"), "utf-8");
    return withNormalizedStatus(JSON.parse(raw));
  } catch {
    // Legacy flat file fallback (DEPRECATED — will be removed in v0.3.0)
    const legacyPath = path.join(getDataDir(dataDir), "contents", `${id}.json`);
    try {
      console.warn(`[autocrew] DEPRECATED: Reading legacy flat file for content "${id}". Run migration to project-directory format.`);
      const raw = await fs.readFile(legacyPath, "utf-8");
      return withNormalizedStatus(JSON.parse(raw));
    } catch {
      return null;
    }
  }
}

/**
 * 严格读稿件：不存在 → null；读不出 / 解析不了 → 抛。不像 getContent 那样把坏记录当成「没有」，
 * 也不在目录稿读坏时退回平铺旧副本（那份可能是过期的）。
 */
export async function getContentStrict(id: string, dataDir?: string): Promise<Content | null> {
  if (!isContentId(id)) return null;
  const parse = (raw: string, where: string): Content => {
    try { return withNormalizedStatus(JSON.parse(raw)); } catch (err) {
      throw new Error(`稿件记录 ${where} 读不出：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  if (readProjectRegistry(dataDir)) {
    try { return await getContent(id, dataDir); } catch (err) {
      if (isFileMissing(err)) return null;
      throw err;
    }
  }
  const projDir = contentDir(id, dataDir);
  try { return parse(await fs.readFile(projectFile(projDir, "meta.json"), "utf-8"), `${id}/meta.json`); } catch (err) {
    if (!isFileMissing(err)) throw err;
  }
  try { return parse(await fs.readFile(path.join(getDataDir(dataDir), "contents", `${id}.json`), "utf-8"), `${id}.json`); } catch (err) {
    if (isFileMissing(err)) return null;
    throw err;
  }
}

/**
 * 状态在类型上就不许从这里写（阶段制 spec §1.2 收口）：`status` 的唯一写入通道是
 * `transitionStatus`——只有它在写锁内跑过阶段门。放开这里等于让任何一处 update 跳阶段。
 */
export type ContentUpdates = Partial<Omit<Content, "status">> & {
  _versionNote?: string;
  /** 只落到本次新版本上的来源标注，不进 meta 顶层 */
  _versionMeta?: Pick<ContentVersion, "source" | "revisionNote">;
  /**
   * 谁改的正文（本体 §13-C）：创始人自己改（工作台、我的内容回写）→ 认稿重绑新正文；
   * 缺省按 agent 算 → 认稿随正文哈希失效。不进 meta。
   */
  _editor?: Editor;
  /** 谁写的正文（选题会卡口）：第一份真正文不标来源会被拒；不进 meta */
  _provenance?: WriteProvenance;
};

/** 收口通道内部用：全仓只有 `transitionStatusLocked` 能带 status 走这条路 */
type StatusfulUpdates = ContentUpdates & { status?: ContentStatus };

/** 审稿上下文指纹（spec §4）：正文指纹 + 有效摘要 + 快照 id + 手法卡版本 */
export function reviewContextHash(
  draft: Pick<Content, "title" | "body" | "platform">,
  ctx: Pick<Content, "outline" | "outlineDraftHash" | "technique_ids" | "seriesSnapshotId">,
): string {
  const draftHash = contentDraftHash(draft);
  const outline = ctx.outline && ctx.outlineDraftHash === draftHash ? ctx.outline : null;
  return createHash("sha256").update(JSON.stringify([draftHash, outline, ctx.seriesSnapshotId ?? null, (ctx.technique_ids ?? []).map((t) => [t.id, t.version])])).digest("hex");
}

/**
 * 契约（codex 2026-07-27 评审后收紧）：null 只表示「稿件不存在」；
 * 坏 JSON、写盘失败等一律向上抛——吞成 null 会让并发覆盖与磁盘故障都不可见。
 * 同一稿件的读-改-写按 id 串行，防止多写方（worker/IPC/回调）互相覆盖字段。
 */
export async function updateContent(id: string, updates: ContentUpdates, dataDir?: string): Promise<Content | null> {
  if (!isContentId(id)) return null;
  return contentWrite(id, dataDir, () => updateContentLocked(id, updates, dataDir));
}

/** 锁内按当前稿算补丁再写（逐平台发布包这类「改一格、别的原样」的合并写） */
export async function updateContentWith(id: string, patch: (current: Content) => ContentUpdates, dataDir?: string): Promise<Content | null> {
  if (!isContentId(id)) return null;
  return contentWrite(id, dataDir, async () => {
    const current = await getContent(id, dataDir);
    return current ? updateContentLocked(id, patch(current), dataDir) : null;
  });
}

/**
 * 锁内先核再写：`check` 拿锁内读到的当前稿件判定，返回拒绝原因就不写。
 * 调用方在锁外的预检挡不住并发——检查与写入之间别的写口（流转、选封面）可能已改了事实。
 */
export async function updateContentChecked(
  id: string,
  updates: ContentUpdates,
  check: (current: Content) => Promise<string | null>,
  dataDir?: string,
): Promise<{ ok: true; content: Content } | { ok: false; reason: string } | null> {
  if (!isContentId(id)) return null;
  return contentWrite(id, dataDir, async () => {
    const current = await getContent(id, dataDir);
    if (!current) return null;
    const refused = await check(current);
    if (refused) return { ok: false, reason: refused };
    const updated = await updateContentLocked(id, updates, dataDir);
    return updated ? { ok: true, content: updated } : null;
  });
}

export type DraftMatchResult =
  | { ok: true; content: Content }
  | { ok: false; reason: "stale" | "missing" };

/**
 * 针对用户看到的那版稿原子保存反馈/结论。核对与写入共享所有稿件写路径的锁，
 * 避免校验后编辑器另存新稿，旧反馈却被套上去。只保证本进程并发（同 updateContent）。
 */
export async function updateContentIfDraftMatches(
  id: string,
  expected: Pick<Content, "title" | "body" | "platform">,
  updates: ContentUpdates | ((current: Content) => ContentUpdates),
  dataDir?: string,
): Promise<DraftMatchResult> {
  if (!isContentId(id)) return { ok: false, reason: "missing" };
  return contentWrite(id, dataDir, async () => {
    const current = await getContent(id, dataDir);
    if (!current) return { ok: false, reason: "missing" };
    if (current.title !== expected.title || current.body !== expected.body || current.platform !== expected.platform) {
      return { ok: false, reason: "stale" };
    }
    const patch = typeof updates === "function" ? updates(current) : updates;
    const updated = await updateContentLocked(id, patch, dataDir);
    return updated ? { ok: true, content: updated } : { ok: false, reason: "missing" };
  });
}

/** 缺省宿主身份：没有命名 token 的调用（工作台、老配置）一律记 `local-user`（§4.1） */
export const LOCAL_HOST = "local-user";

/**
 * 交接台账的**唯一追加口**（§6.1）。五处转换与「租约过期接管」都从这里写；
 * 各写各的就会变成六套互不相同的 from/to 口径，稿卡那条链也就读不成一句人话。
 */
export function withHandoff(
  content: Pick<Content, "handoffs">,
  entry: Omit<ContentHandoff, "at"> & { at?: string },
): ContentHandoff[] {
  return [...(content.handoffs ?? []), { ...entry, at: entry.at ?? new Date().toISOString() }];
}

/**
 * 由状态转换触发的那三处交接的 from/to。视频稿多两站（剪辑、封面），所以按平台分叉；
 * 返回 null = 这次转换不是一次交接（写账只记「活交给了谁」，不记每一次状态抖动）。
 */
function handoffForStatus(content: Content, target: ContentStatus): { from: string; to: string } | null {
  const video = isVideoPlatform(content.platform);
  if (target === "draft_ready") return { from: "writer", to: "creator" };
  if (target === "approved") return { from: "creator", to: video ? "editor" : "publisher" };
  if (target === "publish_ready") return { from: video ? "cover" : "creator", to: "publisher" };
  return null;
}

async function updateContentLocked(id: string, updates: StatusfulUpdates, dataDir?: string): Promise<Content | null> {
  await recoverProjectContent(id, dataDir);
  const projDir = contentDir(id, dataDir);
  const metaPath = projectFile(projDir, "meta.json");
  let raw: string;
  try {
    raw = await fs.readFile(metaPath, "utf-8");
  } catch (err) {
    if (isFileMissing(err)) return null;
    throw err;
  }
  const existing: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
  // 选题会唯一卡口：所有改正文的写口（含流转补丁、带期望正文的写）都汇到这里
  await guardFirstBody(existing, { body: updates.body, topicId: "topicId" in updates ? updates.topicId : undefined }, updates._provenance, dataDir);
  const now = new Date().toISOString();
  // 本体钩子（§2.5 冻结、§13-C 认稿去留）：所有写正文的口都从这里过
  const scriptPlan = updates.body !== undefined
    ? await planScriptEdit(id, dataDir, existing, updates.body, updates._editor ?? "agent")
    : null;
  if (scriptPlan?.status && updates.status === undefined) updates.status = scriptPlan.status;

  // 成片审过 = 剪辑师把活交给封面师（§6.1 五处之一）。账记在这里而不是视频线里：
  // `videoDone` 全仓只有这一个落盘口，记在别处早晚会漏掉一个写入方。
  const videoHandoff =
    updates.videoDone && updates.videoDone.at !== existing.videoDone?.at
      ? withHandoff(existing, { from: "editor", to: "cover", by: existing.claim?.host ?? LOCAL_HOST, at: now })
      : null;

  // 正文或标题变化都形成新版本；版本不再只记录 body，标题优化也可追溯。
  const bodyChanged = updates.body !== undefined && updates.body !== existing.body;
  const titleChanged = updates.title !== undefined && updates.title !== existing.title;
  // 摘要/手法卡/快照也算这一版的一部分（spec §4）：它们变了同样记新版本，否则同一版本号对应两份审稿依据
  // 快照 id 只进指纹不单独记版本：补审换快照不是改稿
  const contextChanged = (["outline", "technique_ids"] as const).some((key) =>
    key in updates && JSON.stringify(updates[key]) !== JSON.stringify(existing[key]));
  // 「没传」和「显式传 undefined（=清掉）」要分开：用 ?? 会把清掉当成沿用旧值，而后面的展开又把它删了，
  // 稿件、版本记录、指纹三方就对不上（Codex 评审 P2）。一律按合并后的实际状态算。
  const merged = <K extends keyof Content>(key: K): Content[K] => (key in updates ? (updates as Partial<Content>)[key] : existing[key]) as Content[K];
  const draftAfter = { title: merged("title"), body: merged("body"), platform: merged("platform") };
  if (updates.outline !== undefined) {
    updates.outlineVersion = (existing.outlineVersion ?? 0) + 1;
    updates.outlineDraftHash = contentDraftHash(draftAfter);
  } else if ("outline" in updates) {
    updates.outlineDraftHash = undefined;
  }
  const ctx = {
    outline: merged("outline"), outlineDraftHash: merged("outlineDraftHash"),
    technique_ids: merged("technique_ids"), seriesSnapshotId: merged("seriesSnapshotId"),
  };
  updates.reviewContextHash = ctx.outline || ctx.technique_ids || ctx.seriesSnapshotId ? reviewContextHash(draftAfter, ctx) : undefined;
  if (bodyChanged || titleChanged || contextChanged) {
    const nextVersion = (existing.versions?.length || 0) + 1;
    const versionEntry: ContentVersion = {
      ...(ctx.outline ? { outline: ctx.outline, outlineDraftHash: ctx.outlineDraftHash, outlineVersion: merged("outlineVersion") } : {}),
      ...(ctx.technique_ids ? { technique_ids: ctx.technique_ids } : {}),
      ...(ctx.seriesSnapshotId ? { seriesSnapshotId: ctx.seriesSnapshotId } : {}),
      ...(updates.reviewContextHash ? { reviewContextHash: updates.reviewContextHash } : {}),
      version: nextVersion,
      title: updates.title ?? existing.title,
      body: updates.body ?? existing.body,
      note: updates._versionNote || `第 ${nextVersion} 版`,
      savedAt: now,
      ...(updates._versionMeta ?? {}),
    };
    existing.versions = [...(existing.versions || []), versionEntry];
    if (!readProjectRegistry(dataDir)) await writeTextAtomic(projectFile(projDir, "versions", `v${nextVersion}.md`), versionEntry.body);
  }

  const { _versionMeta: _dropVersionMeta, _editor: _dropEditor, _provenance: _dropProvenance, ...fields } = updates;
  const updated: Content = {
    ...existing,
    ...fields,
    id: existing.id,
    assets: updates.assets || existing.assets || [],
    versions: existing.versions,
    siblings: updates.siblings || existing.siblings || [],
    hashtags: updates.hashtags || existing.hashtags || [],
    publishedAt: updates.publishedAt !== undefined ? updates.publishedAt : existing.publishedAt ?? null,
    publishUrl: updates.publishUrl !== undefined ? updates.publishUrl : existing.publishUrl ?? null,
    performanceData: updates.performanceData || existing.performanceData || {},
    ...(videoHandoff ? { handoffs: videoHandoff } : {}),
    createdAt: existing.createdAt,
    updatedAt: now,
  };

  // 宿主结论只适用于其指纹绑定的稿件；改稿与失效同锁落盘，避免竞态留下旧的通过徽章。
  // 核对合并后的新稿和新结论，不会把本次写入、已匹配新稿的审阅误标过期。
  if (updated.review?.source?.draftHash && updated.review.status !== "stale") {
    const draftHash = createHash("sha256").update(JSON.stringify([updated.title, updated.body, updated.platform])).digest("hex");
    if (updated.review.source.draftHash !== draftHash) updated.review = { ...updated.review, status: "stale" };
  }

  if (!(await commitProjectContent(updated, dataDir))) {
    // draft.md 先写、meta.json 最后写 = 提交点：镜像超前可被下次成功写自愈，meta 不留中间态
    await writeTextAtomic(projectFile(projDir, "draft.md"), `# ${updated.title}\n\n${updated.body}\n`);
    await writeJsonAtomic(metaPath, updated);
  }
  if (scriptPlan && (await applyScriptEdit(id, dataDir, scriptPlan))) {
    await projectInLock(id, dataDir, lockedTx(id, dataDir));
    return (await getContent(id, dataDir)) ?? updated;
  }
  return updated;
}

// --- Assets ---

/** 采纳裁决三键落库（PRD-v4 §8：北极星「采纳率」的读数来源）。重复裁决 = 覆盖（改判允许） */
export async function recordAdoption(
  id: string,
  verdict: AdoptionVerdict,
  dataDir?: string,
  reason?: RewriteReason,
  reasonNote?: string,
  opts?: { derived?: boolean },
): Promise<Content | null> {
  return updateContent(id, {
    adoption: {
      verdict,
      ...(verdict === "rewritten" && reason ? { reason } : {}),
      ...(verdict === "rewritten" && reasonNote ? { reasonNote } : {}),
      ...(opts?.derived ? { derived: true } : {}),
      recordedAt: new Date().toISOString(),
    },
  }, dataDir);
}

export interface AdoptionStats {
  /** 已裁决稿数（分母），包括明确退稿 rejected */
  judged: number;
  adopted: number;
  lightEdit: number;
  rewritten: number;
  /** 采纳率 = (采纳 + 轻改) / 已裁决；无裁决时 null（不显示假 0%） */
  rate: number | null;
}

export async function adoptionStats(dataDir?: string): Promise<AdoptionStats> {
  const contents = await listContents(dataDir);
  const judged = contents.filter((c) => c.adoption);
  const count = (v: AdoptionVerdict) => judged.filter((c) => c.adoption?.verdict === v).length;
  const adopted = count("adopted");
  const lightEdit = count("light_edit");
  return {
    judged: judged.length,
    adopted,
    lightEdit,
    rewritten: count("rewritten"),
    rate: judged.length === 0 ? null : (adopted + lightEdit) / judged.length,
  };
}

/**
 * 挂接素材的落盘一步：同卷硬链接，跨卷退回复制。
 *
 * A-roll 是 GB 级的——直传已经在 `library/uploads/` 存了一份，挂接再 copyFile
 * 就是双份占盘。硬链接让两侧共享同一份字节，且删除语义天然正确：任一侧 unlink
 * 只断自己那条链接，最后一条断掉数据才消失，content:asset_remove 与素材库的
 * uploads 连带清理都无需特判。
 *
 * 先 rm 再 link：link 不覆盖已存在的目标（EEXIST），rm 对齐 copyFile 的覆盖语义
 * （半途失败留下的孤儿字节重挂时要能盖掉）。
 */
async function linkOrCopyFile(src: string, dest: string): Promise<void> {
  assertManagedPathAvailable(dest);
  await fs.rm(dest, { force: true });
  try {
    await fs.link(src, dest);
  } catch {
    // 跨卷（EXDEV）或文件系统不支持硬链接时退回复制；
    // src 真不可读的话 copyFile 会把真实错误照旧抛上去，失败不静默
    await fs.copyFile(src, dest);
  }
}

export async function addAsset(
  contentId: string,
  asset: Omit<Asset, "addedAt"> & { sourcePath?: string },
  dataDir?: string,
): Promise<{ ok: boolean; asset?: Asset; error?: string }> {
  if (!isContentId(contentId)) return { ok: false, error: "Invalid content id" };
  if (!isSafeFilename(asset.filename)) return { ok: false, error: "Invalid asset filename" };
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");

    let raw: string;
    try {
      raw = await fs.readFile(metaPath, "utf-8");
    } catch (err) {
      if (isFileMissing(err)) return { ok: false, error: `Content ${contentId} not found` };
      throw err;
    }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    const now = new Date().toISOString();

    // Link (or copy) source file into assets/ if provided（失败向上抛，不再伪装成 not found）
    if (asset.sourcePath) {
      const destPath = projectFile(projDir, "assets", asset.filename);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await linkOrCopyFile(asset.sourcePath, destPath);
    }

    const { sourcePath: _copied, ...fields } = asset;
    const newAsset: Asset = { ...fields, addedAt: now };

    content.assets = [...(content.assets || []), newAsset];
    content.updatedAt = now;
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);

    return { ok: true, asset: newAsset };
  });
}

/**
 * `autocrew_asset add{source_path}`：素材只写路径（P6 §13.4-F，评审 #9），不上传、不复制。
 * 项目内 → projectPath；资料库内别处 → libraryPath；库外 → 挪进项目的 assets（03-broll/assets）再记，
 * 挪前挪后核 sha256、不覆盖同名。工作台从素材库挂接仍走 addAsset 的硬链接，不受影响。
 */
export async function addAssetByPath(
  contentId: string,
  asset: Omit<Asset, "addedAt" | "projectPath" | "libraryPath" | "sourceLeftAt">,
  sourcePath: string,
  dataDir?: string,
): Promise<{ ok: boolean; asset?: Asset; error?: string }> {
  if (!isContentId(contentId)) return { ok: false, error: "Invalid content id" };
  if (!isSafeFilename(asset.filename)) return { ok: false, error: "Invalid asset filename" };
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");
    let raw: string;
    try { raw = await fs.readFile(metaPath, "utf-8"); }
    catch (err) { if (isFileMissing(err)) return { ok: false, error: `Content ${contentId} not found` }; throw err; }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    if ((content.assets ?? []).some(a => a.filename === asset.filename)) return { ok: false, error: `已有同名素材：${asset.filename}，换个 filename` };
    const located = await placeSource(sourcePath, projDir, projectFile(projDir, "assets", asset.filename), dataDir);
    const now = new Date().toISOString();
    const newAsset: Asset = { ...asset, ...located, addedAt: now };
    content.assets = [...(content.assets || []), newAsset];
    content.updatedAt = now;
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
    return { ok: true, asset: newAsset };
  });
}

async function placeSource(source: string, projDir: string, dest: string, dataDir?: string): Promise<Pick<Asset, "projectPath" | "libraryPath" | "sourceLeftAt">> {
  if (!path.isAbsolute(source)) throw new Error(`source_path 必须是绝对路径：${source}`);
  const abs = await fs.realpath(source);
  if (!(await fs.stat(abs)).isFile()) throw new Error(`source_path 不是文件：${source}`);
  const [project, library] = await Promise.all([fs.realpath(projDir), fs.realpath(resolveDataDir(dataDir))]);
  if (isWithinDir(project, abs)) return { projectPath: path.relative(project, abs) };
  if (isWithinDir(library, abs)) return { libraryPath: path.relative(library, abs) };
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const moved = await moveFileVerified(source, dest);
  return moved.sourceLeft ? { sourceLeftAt: source } : {};
}
function isWithinDir(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * 幂等登记：同名素材**替换**而不是追加（视频线 lifecycle spec §3.1）。
 *
 * `addAsset` 是无条件 append——重试一次渲染就会在 meta 里留两条同名记录，
 * 之后 `removeAsset` 一删删两条、`detach` 也说不清删的是哪条。成片这种「同一版只该有一条」
 * 的登记必须走这里。文件仍然照拷（同名覆盖字节是期望行为：那是同一版的重渲结果）。
 */
export async function upsertAsset(
  contentId: string,
  asset: Omit<Asset, "addedAt"> & { sourcePath?: string },
  dataDir?: string,
): Promise<{ ok: boolean; asset?: Asset; error?: string }> {
  if (!isContentId(contentId)) return { ok: false, error: "Invalid content id" };
  if (!isSafeFilename(asset.filename)) return { ok: false, error: "Invalid asset filename" };
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");
    let raw: string;
    try {
      raw = await fs.readFile(metaPath, "utf-8");
    } catch (err) {
      if (isFileMissing(err)) return { ok: false, error: `Content ${contentId} not found` };
      throw err;
    }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    if (asset.sourcePath) {
      await fs.mkdir(projectFile(projDir, "assets"), { recursive: true });
      const destPath = projectFile(projDir, "assets", asset.filename);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      // 先断链再拷：dest 若是挂接留下的硬链接，copyFile 的截断写会穿透改写素材库那份共享字节
      assertManagedPathAvailable(destPath);
      await fs.rm(destPath, { force: true });
      await fs.copyFile(asset.sourcePath, destPath);
    }
    const { sourcePath: _copied, ...fields } = asset;
    const now = new Date().toISOString();
    const existing = (content.assets || []).find((a) => a.filename === asset.filename);
    const next: Asset = { ...fields, addedAt: existing?.addedAt ?? now };
    content.assets = [...(content.assets || []).filter((a) => a.filename !== asset.filename), next];
    content.updatedAt = now;
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
    return { ok: true, asset: next };
  });
}

/**
 * 反登记一版受管成片（视频线 lifecycle spec §3.1）：**只删所有权与版本都对得上的那一条**。
 *
 * 刻意不复用 `removeAsset`：那个按文件名删，会把所有同名记录连同文件一起删掉——
 * 人手挂接的同名 `final-v1.mp4` 会被误伤，而清理是自动动作，误伤不可撤销。
 * 返回 false = 没有匹配的受管登记（历史成片、别人的文件），此时**什么都没动**。
 */
export async function removeManagedFinalAsset(
  contentId: string,
  renderedRevision: number,
  dataDir?: string,
): Promise<boolean> {
  if (!isContentId(contentId) || !Number.isInteger(renderedRevision)) return false;
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");
    let raw: string;
    try {
      raw = await fs.readFile(metaPath, "utf-8");
    } catch (err) {
      if (isFileMissing(err)) return false;
      throw err;
    }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    const owned = (content.assets || []).filter(
      (a) => a.managedBy === "video-pipeline" && a.renderedRevision === renderedRevision,
    );
    if (owned.length === 0) return false;
    const doomed = new Set(owned.map((a) => a.filename));
    content.assets = (content.assets || []).filter((a) => !doomed.has(a.filename));
    content.updatedAt = new Date().toISOString();
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
    for (const filename of doomed) {
      if (!isSafeFilename(filename)) continue;
      try {
        await fs.unlink(projectFile(projDir, "assets", filename));
      } catch {
        /* 文件已被人手删掉：登记清干净就算完成 */
      }
    }
    return true;
  });
}

export async function listAssets(contentId: string, dataDir?: string): Promise<Asset[]> {
  if (!isContentId(contentId)) return [];
  const projDir = contentDir(contentId, dataDir);
  try {
    const raw = await fs.readFile(projectFile(projDir, "meta.json"), "utf-8");
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    return content.assets || [];
  } catch {
    return [];
  }
}

export async function removeAsset(contentId: string, filename: string, dataDir?: string): Promise<boolean> {
  if (!isContentId(contentId) || !isSafeFilename(filename)) return false;
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");
    let raw: string;
    try {
      raw = await fs.readFile(metaPath, "utf-8");
    } catch (err) {
      if (isFileMissing(err)) return false; // false 只表示稿件不存在；写失败向上抛
      throw err;
    }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    content.assets = (content.assets || []).filter(a => a.filename !== filename);
    content.updatedAt = new Date().toISOString();
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
    // Also delete the file
    try { await fs.unlink(projectFile(projDir, "assets", filename)); } catch { /* ok */ }
    return true;
  });
}

// --- Versions ---

export async function listVersions(contentId: string, dataDir?: string): Promise<ContentVersion[]> {
  if (!isContentId(contentId)) return [];
  const projDir = contentDir(contentId, dataDir);
  try {
    const raw = await fs.readFile(projectFile(projDir, "meta.json"), "utf-8");
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    return content.versions || [];
  } catch {
    return [];
  }
}

export async function getVersion(contentId: string, version: number, dataDir?: string): Promise<string | null> {
  if (!isContentId(contentId) || !Number.isInteger(version) || version < 1) return null;
  if (readProjectRegistry(dataDir)) return (await getContent(contentId, dataDir))?.versions.find(v => v.version === version)?.body ?? null;
  const projDir = contentDir(contentId, dataDir);
  try {
    return await fs.readFile(projectFile(projDir, "versions", `v${version}.md`), "utf-8");
  } catch {
    return null;
  }
}

export async function revertToVersion(contentId: string, version: number, dataDir: string | undefined, provenance: WriteProvenance | undefined): Promise<Content | null> {
  const [body, versions] = await Promise.all([
    getVersion(contentId, version, dataDir),
    listVersions(contentId, dataDir),
  ]);
  if (body === null) return null;
  const target = versions.find((item) => item.version === version);
  return updateContent(
    contentId,
    { body, ...(target?.title ? { title: target.title } : {}), _versionNote: `回滚到 v${version}`, _provenance: provenance },
    dataDir,
  );
}

// --- Cover review ---

export async function saveCoverReview(
  contentId: string,
  review: Omit<CoverReview, "updatedAt">,
  dataDir?: string,
  expectedReviewSha256?: string,
): Promise<CoverReview | null> {
  if (!isContentId(contentId)) return null;
  return contentWrite(contentId, dataDir, async () => {
    const projDir = contentDir(contentId, dataDir);
    const metaPath = projectFile(projDir, "meta.json");
    const reviewPath = projectFile(projDir, "cover-review.json");

    let raw: string;
    try {
      raw = await fs.readFile(metaPath, "utf-8");
    } catch (err) {
      if (isFileMissing(err)) return null; // null 只表示稿件不存在；写失败向上抛
      throw err;
    }
    const content: Content = portableProjectRecord(JSON.parse(raw), projDir, true);
    if (expectedReviewSha256) {
      let currentReview: string;
      try {
        currentReview = await fs.readFile(reviewPath, "utf-8");
      } catch (err) {
        if (isFileMissing(err)) return null;
        throw err;
      }
      const currentHash = createHash("sha256").update(JSON.stringify(JSON.parse(currentReview))).digest("hex");
      if (currentHash !== expectedReviewSha256) return null;
    }
    const now = new Date().toISOString();
    // createdAt 保留首次值——反馈重做会反复保存,历史起点不许被覆盖
    const full: CoverReview = {
      ...review,
      createdAt: review.createdAt ?? now,
      updatedAt: now,
    };

    await writeJsonAtomic(reviewPath, readProjectRegistry(dataDir) ? portableProjectRecord(full, projDir) : full);
    content.updatedAt = now;
    if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
    return full;
  });
}

export async function getCoverReview(contentId: string, dataDir?: string): Promise<CoverReview | null> {
  if (!isContentId(contentId)) return null;
  const reviewPath = contentFile(contentId, dataDir, "cover-review.json");
  try {
    const raw = await fs.readFile(reviewPath, "utf-8");
    return portableProjectRecord(JSON.parse(raw), contentDir(contentId, dataDir), true);
  } catch {
    return null;
  }
}

/** 模型调用想给视频稿定封面：锁内按当前平台判定（锁外预检挡不住并发改平台，P6 §14.7 #1） */
export class VideoCoverApprovalRefused extends Error {}

export async function approveCoverVariant(
  contentId: string,
  label: CoverVariantLabel,
  dataDir?: string,
  opts: { modelCall?: boolean } = {},
): Promise<CoverReview | null> {
  if (!isContentId(contentId)) return null;
  return contentWrite(contentId, dataDir, () => approveCoverVariantLocked(contentId, label, dataDir, opts));
}

async function approveCoverVariantLocked(
  contentId: string,
  label: CoverVariantLabel,
  dataDir: string | undefined,
  opts: { modelCall?: boolean },
): Promise<CoverReview | null> {
  const projDir = contentDir(contentId, dataDir);
  const reviewPath = projectFile(projDir, "cover-review.json");
  const metaPath = projectFile(projDir, "meta.json");

  let reviewRaw: string;
  let metaRaw: string;
  try {
    [reviewRaw, metaRaw] = await Promise.all([
      fs.readFile(reviewPath, "utf-8"),
      fs.readFile(metaPath, "utf-8"),
    ]);
  } catch (err) {
    if (isFileMissing(err)) return null; // 稿件或评审单不存在；其余失败向上抛
    throw err;
  }
  const review: CoverReview = portableProjectRecord(JSON.parse(reviewRaw), projDir, true);
  const content: Content = portableProjectRecord(JSON.parse(metaRaw), projDir, true);
  if (opts.modelCall && isVideoPlatform(content.platform)) throw new VideoCoverApprovalRefused();
  const selected = review.variants.find((variant) => variant.label === label);
  if (!selected) {
    return null;
  }
  if (selected.draftPair) {
    const pair = selected.draftPair;
    const master = selected.imagePaths["3:4"];
    const derived = selected.imagePaths["4:3"];
    if (!master || !derived || pair.sourceRevision !== (selected.revision ?? 1)) return null;
    const [masterBytes, derivedBytes] = await Promise.all([fs.readFile(master), fs.readFile(derived)]);
    if (createHash("sha256").update(masterBytes).digest("hex") !== pair.sourceSha256 ||
        createHash("sha256").update(derivedBytes).digest("hex") !== pair.derivedSha256) return null;
  }

  const now = new Date().toISOString();
  review.status = "publish_ready";
  review.approvedLabel = label;
  // 修复存量 bug:create_candidates 只写 imagePaths,旧字段 imagePath 从未赋值。
  // 主比例可选(V5.6.1 横屏封面),取主比例成图,再兜底其他比例
  review.approvedImagePath =
    selected.imagePaths?.[review.primaryRatio ?? "3:4"] ??
    selected.imagePaths?.["3:4"] ??
    selected.imagePaths?.["16:9"] ??
    selected.imagePaths?.["4:3"] ??
    selected.imagePath;
  review.approvedAt = now;
  review.updatedAt = now;
  // 阶段制起（spec §0 清扫 1）：选封面**只做标记，不碰稿件状态**。
  // 推进阶段是人的动作，走顶栏推进按钮；这里代改状态会把人刚推到的阶段悄悄倒拨回去。
  // 但账要记：封面定稿 = 封面师把活交出去（§6.1 五处之一），推进仍走 pre_publish。
  content.handoffs = withHandoff(content, {
    from: "cover",
    to: "publisher",
    by: content.claim?.host ?? LOCAL_HOST,
    at: now,
  });
  content.updatedAt = now;

  await writeJsonAtomic(reviewPath, readProjectRegistry(dataDir) ? portableProjectRecord(review, projDir) : review);
  if (!(await commitProjectContent(content, dataDir))) await writeJsonAtomic(metaPath, content);
  // 共享项目里 Codex 登记的配对封面本来就在 05-cover/vNNN 里：再复制「封面*.png」只会在版本目录旁边多出无主副本
  if (selected.draftPair && isLayoutV2(projDir)) return review;
  // 人机协同(V5.6.1):选定封面在文件夹根留一份「拿了就走」的副本(重选自动覆盖)
  if (review.approvedImagePath) {
    const ext = path.extname(review.approvedImagePath) || ".png";
    await fs.copyFile(review.approvedImagePath, projectFile(projDir, `封面${ext}`)).catch(() => {});
  }
  if (selected.draftPair) {
    for (const ratio of ["3:4", "4:3"] as const) {
      const source = selected.imagePaths[ratio]!;
      await fs.copyFile(source, projectFile(projDir, `封面-${ratio.replace(":", "x")}${path.extname(source) || ".png"}`));
    }
  }
  return review;
}

// --- Content Status Machine ---

/**
 * Valid state transitions: from → allowed targets.
 * 前向推进 + 显式回退（创始人反馈：状态卡住不能退回）。回退边刻意收敛为
 * 「退一步」语义,不做任意跳转——保持管线可读,又允许纠错。
 */
const STATE_TRANSITIONS: Record<ContentStatus, ContentStatus[]> = {
  topic_saved: ["drafting"],
  // revision 这条边是宿主写稿开的（P3 §5.3）：审稿点了 blocker，稿子回宿主改，
  // 改完带 attempt+1 再提交。内部写手的修订轮在同一个进程里跑完，不经过这条边。
  drafting: ["draft_ready", "needs_evidence", "revision", "topic_saved"],
  // 缺证据（P1 §4.4）：重试回 drafting；补材料后重跑一轮**完整生成**才能到 draft_ready
  // （那一轮从 drafting 走正常边过来，不是从这里直推）。人工判定「这些数字我认」时也
  // 允许直接放行——所以 draft_ready 留着，但它是人的动作，不是生成管线的出口。
  needs_evidence: ["drafting", "draft_ready", "archived"],
  // editing：P6 交接（`autocrew_video handoff`）——审过的稿直接交剪辑工位，阶段门另核平台
  // revision：P6 §3.7 宿主直接修订（writer submit{revision_of}）——不重领包，开一个新的修订周期
  draft_ready: ["reviewing", "drafting", "editing", "revision"],
  reviewing: ["revision", "approved", "draft_ready"],
  revision: ["reviewing", "approved", "draft_ready"],
  // 阶段制（spec §1.1）：视频稿定稿后走 editing → cover_pending → publish_ready。
  // 表保持平台无关的单表——公众号照旧 approved → publish_ready 直通，
  // 「哪条边属于哪种平台」由阶段门判定（stage-guard），不在这里分叉。
  approved: ["publish_ready", "reviewing", "editing"],
  // draft_ready = 撤回交接；publish_ready = 剪辑工位登记（成片戳 + 封面定稿由阶段门核）
  editing: ["cover_pending", "approved", "draft_ready", "publish_ready"],
  cover_pending: ["publish_ready", "editing"],
  publish_ready: ["publishing", "approved"],
  publishing: ["published", "publish_ready"],
  published: ["archived", "publish_ready"],
  archived: ["draft_ready"],
};

export interface TransitionResult {
  ok: boolean;
  content?: Content;
  error?: string;
  /** true = 被阶段门拦下（不是状态图形状不对）。调用方据此说「卡在阶段门」 */
  blocked?: boolean;
  /** 机器可读的拒绝原因（目前只有 `editing_requires_handoff`） */
  code?: string;
  /** 稿件与调用方审阅的版本不符，状态和交接记录均未推进。 */
  staleDraft?: boolean;
  /** If an auto-trigger fired, describes what happened */
  autoTriggered?: string;
}

export interface TransitionOptions {
  /** 只越得过**状态图形状**（看板拖拽这类人工工具）；越不过阶段门（spec §1.2） */
  force?: boolean;
  /**
   * 仅限受信任的定稿/整包审批内部入口传入（B01/B02），绝不从外部 IPC / MCP params 透传。
   * - workbench_finalize：普通薄路径稿工作台定稿（draft-finalize / script-finalize）
   * - package_approval：派生公众号/英文版整包审批（inbox-decide）
   */
  trustedApproval?: "workbench_finalize" | "package_approval";
  /**
   * 调用方手里那一版的状态。与盘上不符即拒绝、不覆盖——开着的旧标签页与
   * 推进按钮双击都靠它，人看到的是一句人话而不是被静默改掉的状态。
   */
  expectedStatus?: ContentStatus;
  /** 在状态写锁内再次核对正文，避免审稿落盘后编辑器改稿再被旧结论推进。 */
  expectedDraft?: Pick<Content, "title" | "body" | "platform">;
  /** 认稿时创始人看着的那一版正文的哈希（等你拍板 2a 整分支审 4 P1）：写锁内核对，别的会话改过就拒 */
  expectedBodyHash?: string;
  diffNote?: string;
  /** 记这次交接的宿主（§4.1）。缺省时回落到当前认领人，再回落 `local-user` */
  host?: string;
  /**
   * 与状态**同一次落盘**的附带字段（P6 交接/登记：状态与 `video` 记录分两次写就会出现
   * 「状态推进了、记录没落」的中间态）。函数形式拿锁内读到的当前稿件算补丁。不许带 status。
   */
  patch?: ContentUpdates | ((current: Content) => ContentUpdates);
  /** 只有 P6 交接置 true：「剪辑中」只能由交接进入（§13.4-C），其余入口一律被阶段门拒绝 */
  viaHandoff?: boolean;
  /**
   * 谁在推（本体 §2.1）：agent 推到认稿及之后一律拒（force 也不行）；founder 认稿即写认稿决定。
   * 缺省 = 内部流程（写手转正、交接、登记），不写决定也不拦。
   */
  decidedBy?: Editor;
  /**
   * 锁内前置提交钩子（B03/B04）：在状态、正文哈希、阶段门全部核验通过后，于同一把 contentWrite 锁内执行
   * （例如合并台账、写 citations.json、冻结记忆授权）。返回 ok:false 则中止整个流转、不改状态。
   */
  beforeCommit?: (current: Content) => Promise<{ ok: true; patch?: ContentUpdates } | { ok: false; code?: string; error: string }>;
}

/** 封面是否已定稿：复用既有判定（选用即写 approvedLabel，revise 掉它即作废） */
async function coverApproved(contentId: string, dataDir?: string): Promise<boolean> {
  const review = await getCoverReview(contentId, dataDir);
  return Boolean(review?.approvedLabel);
}

/**
 * 阶段门的**不写盘**预判：推进下拉的灰显原因、发布预检的「卡在阶段门」提示，
 * 与真正写入时跑的是同一个判定，不许两处结论打架。
 */
export async function stageBlockReason(
  content: Content,
  targetStatus: ContentStatus,
  dataDir?: string,
): Promise<string | null> {
  return stageGuardError(content, normalizeLegacyStatus(content.status), targetStatus, () =>
    coverApproved(content.id, dataDir),
  );
}

/**
 * 稿件状态的**唯一写入通道**（阶段制 spec §1.2）。
 *
 * 「读当前状态 → 校验 → 写入」整段跑在按 id 串行的写锁**内**：从前是锁外读、锁内写，
 * 两个并发推进都能读到同一个旧状态，各自算出「合法」再互相覆盖。
 *
 * 两层校验各管各的：`force` 越得过状态图形状（看板拖拽是人工工具），
 * 越不过阶段门——没剪的片子不许被强推进封面台。
 *
 * Note: opts.diffNote is accepted but no longer consumed here — the ad-hoc snapshot
 * write (learnings/edits) that used it is retired; content-save's recordDiff wiring
 * now owns the revision-edit cycle.  The param is kept because review.ts:283 passes it
 * and removing it would be a breaking API change with no immediate gain.
 */
/**
 * 只读预检：这次流转会不会被状态机或阶段门拒绝。写口在过认领门之前先跑它，
 * 被拒的流转就不会留下新占或续约的认领（P6 §13.4-D 同一原则）。锁内的正式检查照旧。
 */
const PRE_APPROVAL_STATUSES: ReadonlySet<ContentStatus> = new Set([
  "topic_saved", "drafting", "needs_evidence", "draft_ready", "reviewing", "revision",
]);

/** B01/B02：薄路径稿必须走工作台定稿，派生稿必须走整包审批；通用流转 / update(status) 均不可绕过 */
function approvalChannelRefusal(
  content: Content,
  currentStatus: ContentStatus,
  targetStatus: ContentStatus,
  trustedApproval?: TransitionOptions["trustedApproval"],
): { code: string; error: string } | null {
  if (targetStatus !== "approved" || !PRE_APPROVAL_STATUSES.has(currentStatus)) return null;
  if (content.derivedFrom && trustedApproval !== "package_approval") {
    return {
      code: "derived_use_package_approval",
      error: content.derivedFrom.kind === "wechat_article"
        ? "派生公众号文章必须走图文整包审批（等你拍板里的认稿），不能经通用状态流转直接批准"
        : "派生稿件必须走对应的整包审批，不能经通用状态流转直接批准",
    };
  }
  if (content.draftPath && !content.derivedFrom && trustedApproval !== "workbench_finalize") {
    return {
      code: "workbench_finalize_required",
      error: "薄路径稿必须走工作台定稿（落 draftFinal、citations.json 与记忆勾选），不能经通用状态流转绕过",
    };
  }
  return null;
}

export async function transitionPreflight(
  contentId: string,
  targetStatus: ContentStatus,
  opts?: Pick<TransitionOptions, "force" | "viaHandoff" | "decidedBy" | "trustedApproval">,
  dataDir?: string,
): Promise<Pick<TransitionResult, "ok" | "error" | "blocked" | "code">> {
  const content = isContentId(contentId) ? await getContent(contentId, dataDir) : null;
  if (!content) return { ok: false, error: `Content ${contentId} not found` };
  const currentStatus = normalizeLegacyStatus(content.status);
  if (currentStatus === targetStatus) return { ok: true };
  const allowed = STATE_TRANSITIONS[currentStatus];
  if (!opts?.force && (!allowed || !allowed.includes(targetStatus))) {
    return { ok: false, error: `Invalid transition: ${currentStatus} → ${targetStatus}. Allowed: ${(allowed || []).join(", ") || "none"}` };
  }
  const blocked = await stageGuardError(content, currentStatus, targetStatus, () => coverApproved(contentId, dataDir), { viaHandoff: opts?.viaHandoff });
  if (blocked) return { ok: false, blocked: true, error: await editingMessage(blocked, contentId, dataDir), ...(blocked === EDITING_VIA_HANDOFF ? { code: "editing_requires_handoff" } : {}) };
  // 本体 §2.1 认稿硬门：模型推到认稿及之后一律拒（force 越得过状态图，越不过这里）
  const refused = modelTransitionRefusal(targetStatus, opts?.decidedBy);
  if (refused) return { ok: false, blocked: true, error: refused, code: "founder_decision_required" };
  const channelRefused = approvalChannelRefusal(content, currentStatus, targetStatus, opts?.trustedApproval);
  if (channelRefused) return { ok: false, blocked: true, ...channelRefused };
  return { ok: true };
}

/** 「剪辑中只能交接进」的拒绝说法按这条是否按本体走换：启用后指向 record / summary，不再指向交接 */
async function editingMessage(blocked: string, contentId: string, dataDir?: string): Promise<string> {
  if (blocked !== EDITING_VIA_HANDOFF) return blocked;
  const { isOntologyActive } = await import("./production-store.js");
  return (await isOntologyActive(dataDir, contentId)) ? EDITING_VIA_ONTOLOGY : blocked;
}

export async function transitionStatus(
  contentId: string,
  targetStatus: ContentStatus,
  opts?: TransitionOptions,
  dataDir?: string,
): Promise<TransitionResult> {
  if (!isContentId(contentId)) return { ok: false, error: `Content ${contentId} not found` };
  const run = () => contentWrite(contentId, dataDir, () => transitionStatusLocked(contentId, targetStatus, opts, dataDir));
  // 进入系列范围与「审稿核对快照+登记」互斥（series-transaction）；其余转换不取这把锁
  return SERIES_STATES.has(targetStatus) ? seriesTransaction(run) : run();
}

async function transitionStatusLocked(
  contentId: string,
  targetStatus: ContentStatus,
  opts: TransitionOptions | undefined,
  dataDir?: string,
): Promise<TransitionResult> {
  const content = await getContent(contentId, dataDir);
  if (!content) return { ok: false, error: `Content ${contentId} not found` };
  // 历史作品记录不走状态机——force（看板强推）也越不过
  const history = historyRefusal(content);
  if (history) return { ok: false, blocked: true, error: history };

  const currentStatus = normalizeLegacyStatus(content.status);
  const label = (s: ContentStatus) => CONTENT_STATUS_LABEL[s] ?? s;

  if (opts?.expectedBodyHash && createHash("sha256").update(content.body ?? "").digest("hex") !== opts.expectedBodyHash) {
    return { ok: false, staleDraft: true, error: "稿子刚改过，重新看一眼" };
  }
  if (opts?.expectedDraft && (content.title !== opts.expectedDraft.title || content.body !== opts.expectedDraft.body || content.platform !== opts.expectedDraft.platform)) {
    return { ok: false, staleDraft: true, error: "稿件已变化，本次状态推进未应用；请重新审阅当前稿" };
  }

  if (opts?.expectedStatus && opts.expectedStatus !== currentStatus) {
    return {
      ok: false,
      error:
        `这篇现在是「${label(currentStatus)}」，你手上那份还写着「${label(opts.expectedStatus)}」` +
        `——刷新一下再推进，免得盖掉别处刚做的改动`,
    };
  }

  // 带版本约束的恢复重试已抵达同一站时直接收口，不重复记交接；旧调用语义保持不变。
  if (opts?.expectedDraft && currentStatus === targetStatus) return { ok: true, content };

  if (!opts?.force) {
    const allowed = STATE_TRANSITIONS[currentStatus];
    if (!allowed || !allowed.includes(targetStatus)) {
      return {
        ok: false,
        error: `Invalid transition: ${currentStatus} → ${targetStatus}. Allowed: ${(allowed || []).join(", ") || "none"}`,
      };
    }
  }

  // 阶段门在写锁内、force 之后——它是产品事实，强推不得（spec §1.2）
  const blocked = await stageGuardError(content, currentStatus, targetStatus, () =>
    coverApproved(contentId, dataDir),
  { viaHandoff: opts?.viaHandoff });
  if (blocked) return { ok: false, blocked: true, error: await editingMessage(blocked, contentId, dataDir), ...(blocked === EDITING_VIA_HANDOFF ? { code: "editing_requires_handoff" } : {}) };
  const refused = modelTransitionRefusal(targetStatus, opts?.decidedBy);
  if (refused) return { ok: false, blocked: true, error: refused, code: "founder_decision_required" };
  const channelRefused = approvalChannelRefusal(content, currentStatus, targetStatus, opts?.trustedApproval);
  if (channelRefused) return { ok: false, blocked: true, ...channelRefused };

  let hookPatch: ContentUpdates | undefined;
  if (opts?.beforeCommit) {
    const pre = await opts.beforeCommit(content);
    if (!pre.ok) return { ok: false, ...(pre.code ? { code: pre.code } : {}), error: pre.error };
    hookPatch = pre.patch;
  }

  const now = new Date().toISOString();
  const patch = typeof opts?.patch === "function" ? opts.patch(content) : opts?.patch;
  // 从范围外进入系列白名单状态才记时间；白名单内部流转（draft_ready→approved…）不算重新进入
  const entersSeries = SERIES_STATES.has(targetStatus) && !SERIES_STATES.has(currentStatus);
  const updates: StatusfulUpdates = { ...(hookPatch ?? {}), ...(patch ?? {}), status: targetStatus, ...(entersSeries ? { seriesEnteredAt: now } : {}) };
  // 创始人的「定了」（薄路径 draftFinal）只对认稿状态作数：从认稿及之后拉回写稿段就清掉，交接不再认它
  if (content.draftFinal && FOUNDER_ONLY_STATUSES.has(currentStatus) && !FOUNDER_ONLY_STATUSES.has(targetStatus)) updates.draftFinal = undefined;

  // 交接台账（§6.1）：五处里的三处是状态转换。写在锁内、与状态同一次落盘——
  // 分两次写就会出现「状态已推进但账没记」的中间态。
  const handoff = handoffForStatus(content, targetStatus);
  if (handoff) {
    // 补丁里已经记过账（如顶栏定稿释放写手认领）就接在后面，不盖掉
    updates.handoffs = withHandoff(updates.handoffs ? { handoffs: updates.handoffs } : content, {
      ...handoff,
      by: opts?.host ?? content.claim?.host ?? LOCAL_HOST,
      at: now,
    });
    // 交接即释放（真机 2026-09-06）：写手交了稿、创作者过了审，写手那枚认领若还挂着，
    // 封面师看到的永远是「被 claude-code 持有」，只能排队等 30 分钟租约过期。
    // 活已经交出去的那一岗，认领随交接清掉；别的岗位的认领不动。
    if (content.claim && content.claim.employee === handoff.from) updates.claim = undefined;
  }

  // Auto-trigger: draft_ready → reviewing (signal to caller)
  let autoTriggered: string | undefined;
  if (targetStatus === "draft_ready") {
    autoTriggered = "draft_ready reached — auto-transition to reviewing recommended";
  }

  // Set publishedAt when transitioning to published
  if (targetStatus === "published" && !content.publishedAt && !updates.publishedAt) {
    updates.publishedAt = now;
  }

  const updated = await updateContentLocked(contentId, updates, dataDir);
  if (!updated) return { ok: false, error: "Failed to update content" };
  // 认稿 / 撤回落盘后在同一把锁里投影与冻结（写稿段已有制作事实时，认稿即进剪辑中并冻结）
  if (await recordScriptTransition(contentId, dataDir, updated, currentStatus, targetStatus, opts?.decidedBy)) {
    await projectInLock(contentId, dataDir, lockedTx(contentId, dataDir));
    return { ok: true, content: (await getContent(contentId, dataDir)) ?? updated, autoTriggered };
  }
  return { ok: true, content: updated, autoTriggered };
}

/**
 * 状态图形状允许的下一站（不含阶段门判定）。
 * UI 要「灰显带原因」时另配 `stageBlockReason` 逐条预判。
 */
export function getAllowedTransitions(status: ContentStatus): ContentStatus[] {
  return STATE_TRANSITIONS[status] || [];
}

export interface AllowedTransition {
  status: ContentStatus;
  /** 非空 = 形状允许但阶段门拦着：下拉里灰显这一条，并把原因摆出来 */
  blockedReason?: string;
}

/** 推进下拉的数据源：形状 + 阶段门预判一次算完，前端不必自己推演规则 */
export async function describeAllowedTransitions(
  content: Content,
  dataDir?: string,
): Promise<AllowedTransition[]> {
  const from = normalizeLegacyStatus(content.status);
  const out: AllowedTransition[] = [];
  for (const status of getAllowedTransitions(from)) {
    const reason = await stageBlockReason(content, status, dataDir);
    out.push(reason ? { status, blockedReason: reason } : { status });
  }
  return out;
}

// --- Multi-platform distribution ---

/**
 * Create a platform-specific variant from a topic.
 * Automatically sets up sibling relationships.
 */
export async function createPlatformVariant(
  topicId: string,
  platform: string,
  opts?: { title?: string; body?: string; writingSource?: Content["writingSource"]; provenance?: WriteProvenance },
  dataDir?: string,
): Promise<{ ok: boolean; content?: Content; error?: string }> {
  const topic = await getTopic(topicId, dataDir);
  if (!topic) return { ok: false, error: `Topic ${topicId} not found` };

  // Find existing siblings for this topic
  const allContents = await listContents(dataDir);
  const existingSiblings = allContents.filter(
    (c) => c.topicId === topicId,
  );

  // Check if this platform already has a variant
  const existing = existingSiblings.find((c) => c.platform === platform);
  if (existing) {
    return { ok: false, error: `Platform variant already exists: ${existing.id}` };
  }

  // Create the new content
  const placeholder = topicPlaceholderBody(topicId, topic.description ?? "");
  const content = await saveContent(
    {
      title: opts?.title || `${topic.title} (${platform})`,
      body: opts?.body || placeholder,
      ...(opts?.body ? {} : { generatedPlaceholder: placeholder }),
      platform,
      topicId,
      status: "topic_saved",
      tags: [...topic.tags],
      ...(opts?.writingSource ? { writingSource: opts.writingSource } : {}),
      ...(opts?.provenance ? { _provenance: opts.provenance } : {}),
    },
    dataDir,
  );

  // Update all siblings to reference each other
  const allSiblingIds = [...existingSiblings.map((c) => c.id), content.id];
  for (const sib of existingSiblings) {
    const siblingIds = allSiblingIds.filter((id) => id !== sib.id);
    await updateContent(sib.id, { siblings: siblingIds }, dataDir);
  }
  // Update the new content's siblings
  const newSiblingIds = allSiblingIds.filter((id) => id !== content.id);
  if (newSiblingIds.length > 0) {
    await updateContent(content.id, { siblings: newSiblingIds }, dataDir);
  }

  // Re-read to get the updated version
  const final = await getContent(content.id, dataDir);
  return { ok: true, content: final || content };
}

/**
 * List all sibling content items (same topic, different platforms).
 */
export async function listSiblings(
  contentId: string,
  dataDir?: string,
): Promise<Content[]> {
  const content = await getContent(contentId, dataDir);
  if (!content) return [];

  const siblingIds = content.siblings || [];
  if (siblingIds.length === 0 && content.topicId) {
    // Fallback: find by topicId
    const all = await listContents(dataDir);
    return all.filter((c) => c.topicId === content.topicId && c.id !== contentId);
  }

  const siblings: Content[] = [];
  for (const id of siblingIds) {
    const sib = await getContent(id, dataDir);
    if (sib) siblings.push(sib);
  }
  return siblings;
}
