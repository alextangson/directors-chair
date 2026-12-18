/**
 * ChatCut 时间线快照的形状（spec 2026-09-30 §3 / §12-2）：成片登记时把时间线和它引用的素材元数据冻结成 JSON，
 * 检查只针对快照。ChatCut 工程格式是内部格式（核过的 schemaVersion：4、9、11、14、23、25、29、33–40、72），这里只声明检查要读的字段，
 * 其余原样保留，由 cover-rules 按白名单判断「认不认识」。
 */

/**
 * 逐版核过：检查要读的工程 / 时间线 / 轨道 / 素材字段与 v4 一致（10-11 对过真实 v11 工程；10-26 对过本机 v14、v23、v25 工程：
 * v25 视频条目多了变速 speed、时间线多了 relations 里的 media-link，v11 起特效挂条目改成 target {kind:"item"}；10-27 对过本机 v29 工程：只在时间线顶层多了 markers（时间线标记，不影响画面），条目字段与 v25 相同）。v33：ChatCut 29→33 迁移涉及特效颜色描述、聊天和字幕资源。
 * 11-06 对过本机 v34、v38、v40 工程及 ChatCut 的 v33→v40 迁移：资源表仍用 resourcePath，画面位置 / 时长 / 层级字段沿用原结构。
 * v34 改文件大小字段并增加 fileAssets；v35–38 把调色、美颜、防抖从特效移到条目；v39 清理媒体缓存 / 颜色布局；v40 移除退役特效。
 * 新控制字段仍由 cover-rules 保守判 unknown，不能因版本支持而默认盖住画面。新版本先核再加。
 */
// v72 retains resourcePath and frame positions. Verified 2026-12-18 on two
// timelines against Desktop MCP. Nested visual controls are handled separately.
export const SUPPORTED_SCHEMAS: ReadonlySet<number> = new Set([4, 9, 11, 14, 23, 25, 29, 33, 34, 35, 36, 37, 38, 39, 40, 72]);
/** 判定规则一变就升版本：旧结果的指纹随之失效（v2：认 v11 起的特效写法——v1 会把挂在条目上的遮罩漏掉） */
export const CHECKER_VERSION = "sliver-v5";

export type Json = Record<string, unknown>;

/** 快照里的素材元数据：只存判定要用的字段，外加探针读出的像素格式（null = 读不出） */
export interface SnapshotAsset {
  id: string;
  type: string;
  name?: string;
  path?: string;
  contentSha256?: string;
  /** 微秒 */
  duration?: number;
  /** 动效：属性表（只留 key / defaultValue / type） */
  properties?: Array<{ key: string; defaultValue?: unknown; type?: string }>;
  /** 图片 / 视频：ffprobe 的 pix_fmt；null = 文件读不到或探针失败 */
  pix_fmt?: string | null;
  /** 拍快照时素材文件的真实路径（realpath）；文件不在了 = null。认原片按它比 */
  real_path?: string | null;
  /** 像素格式探针临时失败：可重试，重用快照时再探一次 */
  probe_failed?: true;
}

export interface Snapshot {
  schemaVersion: number;
  project_id: string;
  timeline_id: string;
  timeline: Json;
  assets: Record<string, SnapshotAsset>;
}

export interface Fps { num: number; den: number }

/**
 * 本条 accepted A-roll 事实的素材身份（逐份）：项目原片 / 原始路径，以及逐包验证同源的本项目无损工作副本路径。
 * ChatCut 的 contentSha256 不是文件的完整 sha256，时长相同也证明不了身份（创始人 09-30 定）。
 */
export interface ArollIdentity { facts: Array<{ id: string; label: string; paths: string[] }> }
