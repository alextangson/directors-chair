/**
 * IPC channel contract — dependency-free on purpose.
 *
 * preload.ts bundles this module; it must NOT pull in the engine (execute*
 * modules use node builtins, which the sandboxed preload cannot require).
 * ipc.ts re-exports from here so the contract has a single source.
 */

export const IPC_CHANNELS = [
  "storage:status",
  "storage:preview",
  "storage:configure",
  "storage:cancel",
  "flywheel:report",
  "generate:script",
  // 中断稿原地重写：在**原稿件 id** 上重跑生成，不新建——重试不该往看板堆重复卡
  "generate:retry",
  "style:distill",
  "style:absorb",
  "style:rules",
  "content:list",
  "content:get",
  "publish:clipboard",
  "publish:preflight",
  "publish:digest",
  "publish:confirm",
  // 发布前检查(任意平台)：GUI 的「进入发布检查」CTA 走它——全过自动流转 publish_ready
  "publish:pre_check",
  "publish:request_wechat",
  "publish:wechat_draft",
  "article_images:get",
  "article_images:generate",
  "article_images:regenerate",
  "article_images:remove",
  "article_images:suggest",
  "article_images:add_slot",
  "article_images:remove_slot",
  "article_images:upload",
  "chat:turn",
  // 对话控制面设计 §Phase 3：turn 寻址与中止链路 + 断线恢复
  "chat:abort",
  "chat:turn_status",
  // 右栏模型切换器的只读数据源：模型名 + 档位字，绝不含 apiKey/baseUrl
  "chat:model_options",
  // v1.1：对话改名
  "conversations:rename",
  "settings:get",
  "settings:set",
  // 端点配置的逃生门（设计 §Phase 4）：用系统默认应用打开实际生效的 engine.json
  "settings:open_config",
  // 配置面的反馈闭环：拿**已保存的**配置真发一次极小调用，回耗时与上游实际回的模型名
  "settings:test_route",
  // 缺线路时的第三方中转推荐（spec 2026-10-25 §4）：只认预设地址读模型列表 / 服务端追加端点 / 本机推荐偏好
  "settings:list_models",
  "settings:engine_attach_preset",
  "settings:offer_set",
  "settings:creator_get",
  "settings:schedule_set",
  // 线路健康只读通道（P2 spec §4.1）：每个端点最近一次探针 + 最近一次真实调用的结果。
  // 不轮询——变更时服务端发既有 `engine` SSE 事件（kind:"engine_health"），前端据此重拉
  "engine:health",
  // 复查（过时的失败重探 / 「重新检查」按钮）：只探挂着红点的端点，探完回最新视图
  "engine:recheck",
  // 「接入更多 · 宿主」卡（P3 spec §4.1）：已发出去的命名令牌 + 一键撤销。
  // 只出宿主名与时间戳，token 值一个字节都不进这条通道
  "hosts:list",
  "hosts:revoke",
  "settings:publish_get",
  "settings:publish_set",
  "style:update_rule",
  "persona:generate",
  "persona:save",
  "cover:create",
  "cover:get",
  "cover:approve",
  "cover:revise",
  "cover:ratios",
  "cover:identity",
  "settings:cover_get",
  "settings:cover_set",
  "logs:list",
  "logs:get_run",
  "skills:list",
  "goal:get",
  "goal:set",
  "retro:generate",
  "retro:list",
  "retro:get",
  "onboarding:status",
  "onboarding:init",
  "flywheel:import_csv",
  "flywheel:record",
  "flywheel:wechat_pull",
  // 三平台自动回流控制面（回流 spec §4.4）：状态 / 手动抓 / 开关，
  // 三条与定时 tick 共用后端 single-flight，前端置灰只是 UX
  "flywheel:pull_status",
  "flywheel:pull_now",
  "flywheel:pull_toggle",
  // 在 ego lite 里打开平台后台让人登录（2026-10-25：回流 / 发布用 ego lite 的登录态，不开默认浏览器）
  "ego:open_console",
  // 假设台账只读（spec §5.3）：open + 已裁决两组，裁决是代码算的观察性结论
  "flywheel:hypotheses_list",
  // 预测账本只读（预测账本规格 §一）：页面上不能新建、修改或删除预测
  "calibration:ledger",
  "dialog:pick_file",
  "knowledge:status",
  "radar:status",
  "radar:refresh",
  "radar:more",
  "radar:rescore",
  "radar:sources_set",
  "profile:update",
  "content:update",
  "content:transition",
  "content:allowed_transitions",
  "content:versions",
  "content:revert",
  "draft:rewrite_selection",
  "draft:adopt_revision",
  "style:record_edit",
  "conversations:list",
  "conversations:get",
  "conversations:delete",
  "library:list",
  "library:add",
  "library:update",
  "library:remove",
  "library:folder_create",
  "library:folder_remove",
  // 常备素材池开关（视频线 lifecycle spec §1）：开启前置是 description 非空，判定在 library-pool
  "library:set_reusable",
  "dialog:pick_media",
  "content:asset_add",
  "content:asset_remove",
  "content:adoption",
  "today:summary",
  "dashboard:summary",
  "events:recent",
  "workspace:list",
  "workspace:create",
  "workspace:switch",
  "campaign:list",
  "campaign:get",
  "campaign:create",
  "campaign:plan_team",
  "campaign:transition",
  "campaign:run_ready",
  "campaign:retry_task",
  "campaign:artifact_get",
  "campaign:set_autonomy",
  "campaign:patch_propose",
  "campaign:patch_decide",
  "campaign:replan",
  "topics:list",
  "topic:create",
  "topic:update",
  "topic:delete",
  // 一键删示例（onboarding-connect O20）：示例选题连同其下的稿一起进回收站
  "topic:delete_example",
  "topic:restore",
  // 选题星级（管线重规划 §3）：1–5 星，0 = 清掉；1–2 星进回收站
  "topic:rate",
  // 角度点选（角度卡 spec §1.4）：点选 = 只带 angle_id；改写 = 额外带改写后的 card
  "topic:select_angle",
  "topic:clear_angle",
  // 灵感 → A-roll 薄路径定稿（2026-10-04）：清单 + 「定了」（只认浏览器会话）
  "draft:final_get",
  "draft:finalize",
  // 定稿后记忆没写完：续跑已授权条目（只认浏览器会话）
  "draft:apply_memory",
  "script:final_get",
  "script:finalize",
  "content:delete",
  "content:restore",
  "content:open_folder",
  "trash:list",
  "doctor:inbox",
  "inbox:list",
  "inbox:retry",
  "inbox:delete",
  "inbox:reingest",
  "inbox:settings_get",
  "inbox:settings_set",
  "inbox:status",
  // 每日选题摘要（摘要 spec §2.5）：立刻发一份，当天幂等对它不生效；60 秒内连点第二次会被挡下
  "inbox:digest_send_now",
  "patterns:list",
  "patterns:update",
  "patterns:delete",
  "research:status",
  "research:brief_get",
  "research:list_assets",
  "research:import_asset",
  // 视频生产线 V0a（设计 spec §8.2）：全部投递即返回，进度走 SSE `video:updated` + 重拉 status
  "video:build_start",
  "video:status",
  "video:transcript_get",
  "video:cut_confirm",
  "video:rough_cut_rerun",
  // 重跑转写（转写纠错 spec §7）：门上看见错字时唯一能回到转写的入口
  "video:transcribe_rerun",
  // 手工改字（转写纠错 spec §6）：热词与清洗都没治好的错字，人在门上自己改
  "video:transcript_text_edit",
  "video:editor_plan_get",
  "video:editor_confirm",
  "video:editor_rerun",
  "video:editor_slot_fill",
  // 槽位精修与门二回退（lifecycle spec §2.2 / §2.3）：删槽与填槽共用同一个派生函数
  "video:editor_slot_remove",
  "video:editor_back_to_cut",
  "video:cut_preview",
  "video:reassemble",
  "video:review_confirm",
  "video:retry",
  "video:asr_warmup",
  "video:asr_status",
  "video:settings_get",
  "video:settings_set",
] as const;

export type IpcChannel = (typeof IPC_CHANNELS)[number];

/** 主进程 → renderer 推送事件名（preload 白名单监听；不走 invoke）。 */
export const CHAT_PROGRESS_EVENT = "chat:progress";

/** 引擎事件推送（P1 一期：工作日志/presence 的实时通道；回放走 events:recent）。 */
export const ENGINE_EVENT = "engine:event";

/**
 * Converts an IPC channel name to a camelCase method name.
 * e.g. "flywheel:report" → "flywheelReport"
 *
 * All 50 methods exposed on window.autocrew:
 *   flywheelReport / generateScript / styleDistill / styleAbsorb / styleRules /
 *   contentList / contentGet / publishClipboard / publishConfirm / publishWechatDraft / chatTurn /
 *   settingsGet / settingsSet / styleUpdateRule /
 *   onboardingStatus / onboardingInit / flywheelImportCsv / dialogPickFile /
 *   knowledgeStatus / radarStatus / radarRefresh / profileUpdate /
 *   contentUpdate / contentTransition / contentAllowedTransitions /
 *   contentVersions / contentRevert / draftRewriteSelection / styleRecordEdit /
 *   conversationsList / conversationsGet / conversationsDelete /
 *   libraryList / libraryAdd / libraryUpdate / libraryRemove /
 *   libraryFolderCreate / libraryFolderRemove / dialogPickMedia /
 *   contentAssetAdd / contentAssetRemove / contentAdoption / todaySummary / eventsRecent /
 *   topicsList / topicCreate / topicDelete / topicRestore / contentDelete / contentRestore / trashList
 */
export function chToMethod(ch: string): string {
  const [ns, action] = ch.split(":");
  const camel = action.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return ns + camel.charAt(0).toUpperCase() + camel.slice(1);
}
