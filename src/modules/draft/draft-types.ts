/**
 * 统一轻量写稿主线（Harness v2 §3；前身是 2026-10-04 灵感 → A-roll 薄路径）共用的形状。
 * 一个会话、一个 agent 写完一篇稿（默认抖音口播，也支持公众号 / 小红书 / B 站 / 视频号 / X / YouTube）；
 * AutoCrew 只存东西、给数据、核事实。
 */
import { createHash } from "node:crypto";
import type { DraftFeedbackRecord } from "./draft-feedback.js";
import type { PlaybookPin } from "../playbook/types.js";
import type { ExemplarPin, MethodPin } from "../exemplar/types.js";

/** 旧比稿记录（2026-11 试行，已退役）：只读历史字段，旧稿反序列化不炸 */
export interface RivalRecord {
  id: string;
  status: "running" | "done" | "failed";
  brief_hash: string;
  angle_key: string;
  model: string;
  started_at: string;
  finished_at?: string;
  body?: string;
  reason?: string;
  usage?: Record<string, unknown>;
  cost_usd_estimate?: number;
  pick?: { picked: "host" | "rival" | "merged"; founder_words: string; version: number; test_reads: { host: string | null; rival: string | null }; at: string };
}

/** 旧流程的开头三选一记录（已退役，只读历史字段） */
export interface OpeningPick {
  round: number;
  candidates: string[];
  /** 这一轮创始人的原话（不满意的话也记） */
  founder_words?: string;
  /** 选中的开头全文；没有 = 还在等他选 */
  chosen?: string;
  /** 连着两轮都没选中（回过 back_to_angle）：该回立意重选，不再出候选 */
  exhausted?: boolean;
  at: string;
}

export const TEST_READ_ROLES = ["logic", "audience", "voice", "viewer"] as const;
export type TestReadRole = (typeof TEST_READ_ROLES)[number];

/** 独立自检（逻辑 / 老板观众 / 口吻 / 旧观众试读）：记在它读的那一版上，body_hash 对得上才算这一版的 */
export interface TestReadRecord {
  kind: "viewer_test_read";
  /** 缺省 = 旧版观众试读（viewer） */
  role?: TestReadRole;
  /** 自报的模型名，只作声明 */
  model?: string;
  version: number;
  status: "ok" | "failed" | "unsupported";
  body_hash: string;
  notes: string;
  at: string;
}

export interface TestReadsSummary {
  roles: Partial<Record<TestReadRole, { status: TestReadRecord["status"]; version: number; current: boolean; done: boolean; at: string; model?: string; notes: string }>>;
  /** 读的是现在这版正文且 ok 的角色 */
  done: TestReadRole[];
  versions: number[];
}

/** 多路自检汇总（Codex #12）：按角色取最新一条；只有读的是当前正文且 ok 才算该角色完成 */
export function summarizeTestReads(reads: readonly TestReadRecord[] | undefined, currentBodyHash: string): TestReadsSummary {
  const roles: TestReadsSummary["roles"] = {};
  for (const r of reads ?? []) {
    const role = r.role ?? "viewer";
    const prev = roles[role];
    if (prev && prev.at > r.at) continue;
    const current = r.body_hash === currentBodyHash;
    roles[role] = { status: r.status, version: r.version, current, done: current && r.status === "ok", at: r.at, notes: r.notes, ...(r.model ? { model: r.model } : {}) };
  }
  const done = TEST_READ_ROLES.filter((k) => roles[k]?.done);
  return { roles, done, versions: [...new Set((reads ?? []).map((r) => r.version))] };
}

/** 创始人选定的立意（第 3 步）。主线另记进选题的 founderAngle，存盘入口守卫认的是那一条 */
export interface DraftAngle {
  version: number;
  main_line: string;
  for_whom: string;
  opening: string;
  why_viral: string;
  chain: string[];
  founder_words: string;
  /** 创始人选中的选项当时展示的全文（他只回「B」也看得懂） */
  chosen_option?: string;
  /** 选卡即选体裁：立意时记下的手册与版本（spec 2026-10-13 §2）。没有 = 未归版本的旧立意 */
  playbook?: PlaybookPin;
  /** 立意卡上实际引用的范文（spec 2026-10-15 §15.9）；没有这个字段 = 范文库上线前的旧立意，照旧方式续写 */
  exemplars?: ExemplarPin[];
  /** 范文锁定的时间（换体裁重新选时更新；30 天用量按它算） */
  exemplars_at?: string;
  /** 开写时的「写法」版本（§15.5） */
  method?: MethodPin;
  /** 旧流程的开头三选一（已退役，只读） */
  opening_pick?: OpeningPick;
  /** v2：自由体裁标签、内容支柱、目标、参考的爆款与记忆条目（都只是记录，不锁） */
  genre?: string;
  pillar?: string;
  goal?: string;
  benchmark_ids?: string[];
  memory_refs?: string[];
  at: string;
}

export interface DraftReviewNote { version: number; notes: string | Record<string, unknown> | unknown[]; at: string }

/** 稿件上的薄路径标记：有它 = 这篇走 autocrew_draft，工作台据此显示定稿清单 */
export interface DraftPathRecord {
  kind: "thin";
  startedAt: string;
  /** start 时创始人的灵感原话：存在稿上，不改共享选题；接手时仍算一手材料 */
  inspiration?: string;
  angle?: DraftAngle;
  /** agent 自己跑的 Codex 审稿意见（或调不通的原因），按版本号附在稿旁；只是参考 */
  reviewNotes?: DraftReviewNote[];
  /** 观众试读记录（按版本） */
  testReads?: TestReadRecord[];
  /** 对话里的改稿意见（save 带 feedback）：每版的创始人原话与概括出的规则去向 */
  feedback?: DraftFeedbackRecord[];
  /** 最近一次 prepare_final 出清单的时间：稿件随之更新，工作台面板据此重读清单 */
  checklistAt?: string;
  /** 旧比稿记录（已退役，只读历史） */
  rivals?: RivalRecord[];
}

/** 创始人在工作台点「定了」的记录：绑定当时的稿件指纹，正文一改即失效 */
export interface DraftFinalRecord {
  draftHash: string;
  finalizedAt: string;
  source: "founder-workbench";
  kept: string[];
  /** 顶栏「定稿」不等清单：没出清单 / 清单是旧稿的就照定，记下来（交接出处门照旧把关） */
  checklist?: "none" | "stale";
  /** 定稿时立意记的手册版本：统计按它归属（spec 2026-10-13 §9.4） */
  playbook?: PlaybookPin;
}

export const DRAFT_PLATFORM = "douyin";
export const DRAFT_PLATFORMS = ["douyin", "wechat_mp", "xiaohongshu", "bilibili", "wechat_video", "x", "youtube"] as const;
/** 图文平台：不查口播停顿 / 镜头标注 */
export const TEXT_PLATFORMS: ReadonlySet<string> = new Set(["wechat_mp", "x"]);

/** 版本号 = 已存版本数；乐观并发用它比对 base_version */
export function currentVersion(c: { versions?: unknown[] }): number { return c.versions?.length ?? 0; }

export function workbenchUrl(contentId: string): string {
  return `http://127.0.0.1:${Number(process.env.AUTOCREW_PORT) || 4317}/#/editor/${encodeURIComponent(contentId)}`;
}

export interface DraftState {
  id: string; status: string; needsAngle: boolean; hasBody: boolean;
  /** 这一版已附过任一路自检（任何状态）或旧的 Codex 审稿：之后按创始人意见改不再催 */
  reviewed: boolean;
  checklistCurrent: boolean;
  /** 派生公众号稿走整包审批，不走工作台普通「定了」 */
  isDerived?: boolean;
}

/**
 * 回执里的 next_action 随稿件状态走。自检失败 / 不支持也算「附过了」（如实附上原因，不反复催），
 * 但不算「已审」——工作台另按 status 区分。
 */
export function draftNextNote(s: DraftState): string {
  if (s.status === "draft_ready" && !s.checklistCurrent) return "稿在「等你认稿」但出处清单缺失或已过期（正文改过）：调 prepare_final 重新出清单";
  if (s.status === "draft_ready") {
    const reviewHint = s.reviewed ? "" : "（注意：当前版本还没有跑通的独立对抗自检，建议补自检后再定）";
    return s.isDerived
      ? `派生公众号稿在「等你认稿」${reviewHint}：把工作台链接 ${workbenchUrl(s.id)} 给创始人，走公众号整包审批（不走普通定稿按钮）`
      : `稿在「等你认稿」${reviewHint}：把工作台链接 ${workbenchUrl(s.id)} 给创始人，请他看清单、勾记忆条目后点「定了」`;
  }
  if (s.needsAngle) return "按 write-script 技能走：读 memory / feedback_stream / dossier，按需 autocrew_benchmark get 精读爆款 → 调研（verify_quote）→ 出观点卡（含开头 15 秒）让创始人选 → angle 记下 → 写（save）";
  if (!s.hasBody) return "按选定的观点卡（开头 + 推进骨架）写全文，再 save";
  if (!s.reviewed) return "交稿前做独立对抗自检：并行起逻辑读者、老板观众读者、口吻读者（隔离上下文，只给正文），用 save{同一版正文, test_read:[{role,status,notes,model?}]} 附上（失败 / 不支持也如实附上）";
  return s.isDerived
    ? "按创始人意见改、只改他说的地方；他说定稿后调 prepare_final（派生公众号走整包审批）"
    : "按创始人意见改、只改他说的地方；他说「定了」就调 prepare_final（可带 memory_diff 提案）";
}

/** 观众试读绑定的正文指纹 */
export const bodyHash = (body: string) => createHash("sha256").update(body).digest("hex").slice(0, 16);
