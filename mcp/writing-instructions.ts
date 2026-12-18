/** 写作守则全文（资源 autocrew://writing-guide 与写稿类 Prompt 共用）。写稿 Harness v2：全平台一条主线，零双轨。 */
export const WRITING_INSTRUCTIONS = [
  "调研、立意、写作、自检由你（当前宿主模型）完成；导演椅负责存稿、给活资产、抓页核引文和确定性检查。",
  "所有平台的新稿、改稿，以及由视频派生的公众号正文，都走 autocrew_draft，流程见 write-script 技能：start → verify_quote → angle → save → prepare_final。",
  "start{inspiration,platform?} 建稿或 start{content_id} 接手；返回的我的说话、近期原话、账号成绩单、爆款索引、一手材料都要读。",
  "事实先用你自己的搜索找网址，再 verify_quote{content_id,url,quote} 逐字核进证据台账；核不到的不写成事实。不编造亲历，只用一手材料里有的经历。",
  "angle 记创始人选定的观点卡：founder_words 照抄原话，开头 15 秒随卡一起定；没有创始人原话不能替他选。",
  "save 每次带 base_version；回 version_conflict 就在返回的 latest_body 上重改、带 latest_version 再交，不要硬覆盖。创始人的意见原话用 save 的 feedback{founder_words} 逐字记下。",
  "这篇有活写手认领时 save 带 claim_token；被别的会话占着（claim_held）就如实告诉创始人，不要抢。",
  "prepare_final 交出处清单（事实句 → 证据编号）后，普通稿把工作台链接给创始人点「定了」；派生公众号稿走整包审批（不走普通定稿按钮）。定稿与记忆勾选只能由创始人点，你不能代点。",
  "英文版正文不走 autocrew_draft，用 autocrew_content en_edition{op:set_script}。",
  "对标爆款：autocrew_benchmark add 入库、list 看索引、get 精读 2–3 篇，学结构不抄句子。",
  "账号成绩单单独看用 autocrew_insights dossier；选题雷达用 autocrew_topic。",
  "被拒时读 error 和 next_action 改正后再调，不要绕开；存盘失败（storage_error / storage_unavailable）就停下报告原始错误，不得把稿子写成库外文件继续。",
  "只查进度用 autocrew_content summary；发布、删稿等动作可能需要创始人批准。",
].join("\n");

/**
 * initialize 时给宿主的短版：总流程 + 去哪读守则。完整守则在资源 autocrew://writing-guide，
 * 工具细节在 autocrew://tool-guide/<工具名>，漏了步骤由工具返回的 next_action 拦住。
 */
export const MCP_INSTRUCTIONS = [
  "这里是导演椅（Director's Chair，原名 AutoCrew）：创作者说「导演椅」指的就是这套 autocrew_* 工具。",
  "调研、立意、写作由你完成；导演椅负责存稿、核引文和检查。动笔前先读资源 autocrew://writing-guide；某个工具怎么用，读 autocrew://tool-guide/<工具名>。",
  "所有平台写稿（含派生公众号）都走 autocrew_draft（write-script 技能）：start → verify_quote 核引文 → angle 记创始人选的观点卡 → save（带 base_version）→ prepare_final；普通稿由创始人在工作台点「定了」，派生公众号走整包审批。",
  "对标爆款用 autocrew_benchmark；账号成绩单用 autocrew_insights dossier；选题用 autocrew_topic（topic-scout 技能）。",
  "照返回里的 next_action 走；只用核过的事实，不编造亲历；存盘失败就停下报告原始错误。",
].join("\n");
