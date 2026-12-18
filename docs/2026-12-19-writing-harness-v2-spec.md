# 导演椅「选题 → 写稿」Harness v2 架构规格（2026-12-19）

> 适用范围：选题发现 → 调研核验 → 立意观点卡 → 写稿与独立对抗自检 → 改稿反馈 → 定稿（工作台「定了」+ 记忆更新勾选）→ 下游剪辑交接。
> 不触碰：Codex 剪辑执行链（`personal-ip-video-loop`、ChatCut sliver、成片登记、`approved` 之后的状态机）。
> 创始人已确认决策（2026-12-19）：**1B**（不强制手填获客线索，以抖音每万播涨粉 + 31 岁+占比 + 视频号转发/收藏/涨粉为核心代理指标，兼容已填 `data-manual.json`）、**2A**（剪辑与写稿彻底解耦，移除旧 `rival`）、**3A**（统一轻量写稿主线支持 `platform`，退役旧 MCP 写稿链与冗余技能）、**4A**（人工拍板点精简为 2 处：选观点卡含开头 + 工作台点「定了」，取消单独 `needs_opening` 门）、**5A**（定稿时给出极短 `memory_diff`，工作台一屏勾选即刻写回 `我的说话/`）。

---

## 0. 对标与偏离

- **对标 1：前沿模型 Agent Harness（Anthropic Effective Agents / Claude Code `CLAUDE.md` 活记忆）**
  - 薄确定性外壳（只守数据、并发、事实边界）+ 工作区纯文本活记忆（人机共改、改完下一篇即生效）+ 直接暴露原始高信号上下文（不提前做有损规则压缩）+ 独立上下文隔离评估者。
- **对标 2：现代创作者工作台（YouTube Studio 作品成绩单 + 单对象文档流）**
  - 一条内容对应一个统一写稿主线（兼容抖音、公众号、小红书、B 站、视频号），账号数据自动串到每条作品的开头/主线/正文，同时展示高表现与哑火样本，消除幸存者偏差。
- **刻意偏离（企业 FDE 获客场景必需）**：
  1. **保留硬性的事实与亲历防线**：`verify_quote` 抓页逐字核验、证据台账、定稿出处清单、`firsthand` 边界（亲历只认一手材料和判断库中 `type === "亲历"` 且 `visibility === "public"` 的条目）。
  2. **目标函数防跑偏**：历史高播放全是旧定位（AI 工具教程，偏学生），成绩单必须明确切分「新定位（2026-10-24 及以后）」与「旧定位」，并把「每万播涨粉 + 31 岁+ 占比 + 视频号转藏粉」排在纯播放之前。
  3. **记忆更新需创始人一屏确认**：不静默自动改写 `我的说话/`，在工作台点「定了」时同屏勾选即落盘，既零发版延迟，又防 AI 品味漂移和客户机密泄露。

---

## 1. 系统边界：代码管什么 vs 坚决不管什么

### 代码坚决管死（确定性不变量）
1. **事实核验与出处映射**：`verify_quote` 抓页比对、证据台账、定稿清单 `draft-final.json`、`citations.json`、`approved` 状态推进。
2. **版本并发与写锁**：`base_version` 乐观并发、单稿 `contentTransaction`、原子写 `writeJsonAtomic` / `writeTextAtomicMkdir`。
3. **数据串账（《账号成绩单》Dossier）**：确定性关联 `outcomes.jsonl` + `data-manual.json`（如有）+ 已发布稿件的开头 15 秒 / 主线 / 支柱 / 定位时期。
4. **活记忆与活爆款库存储安全**：`我的说话/`（位于资料库根 `<libraryRoot>/我的说话/`，独立工作区或测试沙箱无上级库根时落 `<dataDir>/my-voice/`）与 `<dataDir>/benchmarks/` 的安全路径校验、原子写入、隐私过滤（`visibility !== "public"` 不当公开亲历注入，标为仅供口吻参考或跳过）、品味条目硬上限（`MAX_TASTE_ITEMS = 15`）。
5. **信任边界**：工作台「定了」+ 勾选应用 `memory_diff` **只认浏览器登录会话（`authMethod === "session"`）**，bearer token / MCP 宿主只能提 `memory_diff` 提案，绝不能代批或直接覆盖 `我的说话/`。
6. **下游契约不变**：`draft:final_get`、`draft:finalize`、`script:final_get`、`script:finalize`、`DraftFinalPanel`、`citations.json`、`draftFinal`、`approved` 状态流转与 Codex 剪辑交接 100% 向后兼容。

### 代码坚决不管（放权给前沿模型）
- 写作步骤顺序与体裁骨架（废除 5 体裁硬编码锁 `PLAYBOOK_IDS`、`validatePins`、`pinnedPlaybook`）。
- 开头单独三选一硬门（废除 `needs_opening` 强制阻塞；开头随观点卡一起定）。
- `chain` 必须 4–6 行的硬校验（放宽为任意 1–16 行非空数组，支持观点链、问题链、故事节拍）。
- `promotions.json`、≥2 篇跨稿复现门槛、`method-patches` 发版补丁队列。
- Gemini `rival` 比稿（移除 `rival` 动作与相关调用；保留 `DraftPathRecord.rivals` 可选历史只读字段不炸旧稿反序列化）。

---

## 2. 四份活资产设计（三飞轮的存储与读路径）

### 资产 ①：创始人活记忆 `我的说话/`（`src/modules/draft/founder-memory.ts`）
目录解析顺序：
1. 若 `dataDir` 位于资料库工作区 `<libraryRoot>/workspaces/<ws>` 且 `<libraryRoot>/我的说话` 存在，使用 `<libraryRoot>/我的说话`；
2. 否则使用 `<dataDir>/my-voice`（新用户/测试沙箱自包含，无需外部依赖）。

四份纯 Markdown 文件（人机可读可编辑，改完下一篇即生效）：
- `判断库.md`（`judgments.md` 兼容）：保留现有格式（`### J01 标题` + 判断/原话/类型/适用/出处/能否公开/状态）。解析器读出结构化条目，**强制过滤隐私**：
  - 标「不进稿」的条目：**彻底排除**，不返回给写稿上下文；
  - 标「需确认」的条目：标明 `needs_confirmation: true`，提示模型引用前须创始人确认；
  - 标「已撤回」的条目：**彻底排除**；
  - 仅 `类型` 含「亲历」且 `可公开` 的条目可作一手亲历，其余标注不可扩写成服务业绩或亲历。
- `口吻语料.md`（`voice.md` 兼容）：说话习惯 + 用词表 + 真实对谈/实拍口播原话语段。优先替代旧 `voice-dy-*` AI 稿循环；若缺失则降级回原片转写并带可见提示 `voice_note`（绝不静默）。
- `品味与避坑.md`（`taste.md` 兼容）：**硬上限 15 条**，每条格式 `- [id] 原则内容（出处：稿件/日期「原话摘录」）`。超过 15 条时，`applyMemoryDiff` 拒绝纯新增并提示必须合并或替换旧条（根治规则膨胀回 43 条）。
- `受众与获客.md`（`audience.md` 兼容）：若存在优先读取；不存在时回退读 `creator-profile.json` 的 `industry` + `audiencePersona` + `never`（**彻底停止下发已废弃的 `writingRules` 列表**，仅下发 `never` 底线，消除规则冲突）。

### 资产 ②：近期原始反馈流（`src/modules/draft/feedback-stream.ts`）
- 每次 `autocrew_draft start` 直接读取最近 **15 篇**（同平台优先，最多 **30 条**，总字符上限 12,000 字）的创始人原始改稿意见（`draftPath.feedback`）+ 最近 5 条实拍口播/手改对照（`recentContrastPairs`），按时间倒序、带稿件标题与日期原样交给前沿模型。
- 不提前做有损规则提炼；模型直接从创始人近期原话中感知最新审美和避坑。

### 资产 ③：《账号成绩单》Dossier（`src/modules/draft/account-dossier.ts`）
确定性计算，无模型调用，按输入文件 mtime 缓存或实时轻算：
- 数据源：`outcomes.jsonl`（经 `reviewedRow` 过滤异常指标）+ `data-manual.json`（可选兼容，不存在不报错）+ `listContents`（匹配 `contentId` 拿到定稿正文前 120 字作为开头 15 秒快照、主线 `angle.main_line`、题材标签）。
- **明确切分定位期**：`NEW_POSITIONING_CUTOFF = "2026-10-24"`（可被 `受众与获客.md` 或配置覆盖）。
  - `new_positioning`（≥ 2026-10-24）：核心优化区间；
  - `legacy_positioning`（< 2026-10-24）：显式标注「旧定位（个人工具时期，切勿仅凭高播放复刻题材）」。
- **代理获客与老板精准度指标（决策 1B）**：
  - 抖音：`follows_per_10k`（每万播涨粉 = `follows / views * 10000`）、`age31Plus`（31 岁+占比）、`bounce2s`、`completion5s`、`avgWatchSeconds`、`shares`、`favorites`、`views`；
  - 视频号（`wechat_video`）：单独汇总板块（30 岁+ 高浓度阵地），展示 `views`、`shares`、`favorites`、`follows`、`follows_per_10k`、`completionRate`；
  - 若 `data-manual.json` 有填 `pillar` / `leads`，一并附在对应行上，不填则为 `null`。
- **反幸存者偏差视图**：
  - `new_positioning_ranked`：按「精准获客复合信号（优先 31 岁+ 与每万播涨粉，辅以播放）」排序的高表现作品；
  - `new_positioning_flops`：新定位中表现最弱的 5 条作品（含开头 15 秒与主线），显式标明「哑火对照」；
  - `wechat_video_summary`：视频号最新作品对照；
  - `legacy_top_reference`：旧定位 Top 5（仅附 1 行警示说明，防止带偏）。
- 通过 `autocrew_draft start` 给出紧凑摘要（或全文在预算内，约 ≤8,000 字），同时提供 `autocrew_insights { action: "dossier" }` 随时读取完整成绩单供选题与复盘使用。

### 资产 ④：活爆款库 `benchmarks/`（`src/modules/benchmarks/store.ts` + `src/tools/benchmark.ts`）
- 存 `<dataDir>/benchmarks/`，每篇一个 Markdown 文件（YAML frontmatter 或标准元数据头 + 全文 + 爆点/钩子/结构/转化拆解），外加 `index.json`（原子写 + 串行队列）。
- 兼容只读回退旧 `<dataDir>/exemplars/`（不丢旧库数据，但不再要求 5 体裁目录和硬锁定）。
- 新增极简 MCP 工具 **`autocrew_benchmark`**（3 个动作）：
  - `add`：`{ title, url?, source_platform?, track_tags?, goal?: "reach" | "leads" | "both", metrics?: { views?, likes?, shares?, favorites?, comments?, duration? }, hook_analysis, structure_notes, takeaway, avoid?, transcript }` → 校验必填项（标题、原文/转写、至少一条拆解）、生成稳定 slug、原子写入 `benchmarks/<slug>.md` 与 `index.json`；
  - `list`：`{ tag?, goal?, query?, limit? }` → 返回紧凑索引（id、标题、标签、目标、核心指标、一句话 `takeaway`，绝不返回全文撑爆上下文）；
  - `get`：`{ id }` → 按需读取单篇完整爆款原文与拆解。
- 写稿时 `autocrew_draft start` 返回 `benchmarks_index`（紧凑索引），由前沿模型按当前题材与目标自行调 `autocrew_benchmark get` 精读最相关的 2–3 篇。

---

## 3. 统一轻量写稿工具面与状态流（决策 2A / 3A / 4A / 5A）

### `autocrew_draft`（统一多平台，默认 `douyin`，支持 `wechat_mp` / `xiaohongshu` / `bilibili` / `wechat_video` / `x` / `youtube`）

动作收敛为 **6 个正交动作**（兼容保留 `start` / `verify_quote` / `angle` / `save` / `prepare_final` 名称以最小化破坏，新增 `dossier` 或由 `start` 直接带回，移除 `opening` / `exemplars` / `rival` / `feedback_history` / `propose_promotion` 的强依赖——等等：为防止现有会话/工具契约骤断，彻底从 `ACTIONS` 移除 `opening`、`exemplars`、`rival`、`feedback_history`、`propose_promotion`，并同步更新 `mcp/__fixtures__/tool-contract.json` 和所有测试）：

1. **`start`** `{ inspiration?, topic_id?, content_id?, platform? }`
   - 默认 `platform = "douyin"`，支持所有平台（包括派生公众号稿 `content_id` 接手！）。
   - 返回精简、高信号上下文：
     - `memory`：`{ root, files, judgments, voice, taste, audience, never, warnings }`（直接来自 `我的说话/`，失败/缺失必报可见 `warnings`，绝不静默）
     - `feedback_stream`：近期创始人原话反馈 + 实拍/手改对照
     - `dossier`：《账号成绩单》（新定位高表现 + 哑火对照 + 视频号汇总 + 旧定位警示）
     - `benchmarks_index`：活爆款库紧凑索引
     - `series`：同系列最近 5 条主线与开头
     - `firsthand`：本选题创始人原话 + 本选题真实转写 + 已确认可公开亲历提示
     - `progress`：`{ status, version, angle, has_body, test_reads_for, final, pending_memory_diff }`
     - `workbench_url`、`next_action`
2. **`verify_quote`** `{ content_id, url, quote, claim? }`
   - 保持现有确定性抓页逐字核验与证据台账不变。
3. **`angle`** `{ content_id, base_version, main_line, for_whom, opening, why_viral, chain, founder_words, chosen_option?, goal?, pillar?, genre?, benchmark_ids?, memory_refs? }`
   - 记下创始人确认的观点卡（**已含开头 15 秒 `opening` 和 1–16 行 `chain` 推进骨架**）。
   - **不再强制** `genre` 必须属于 5 体裁枚举（`genre` 变为可选自由标签）；**不再强制** `exemplars` 锁定；**不再要求**额外 `opening` 动作。
   - 调用 `recordFounderAngle` 满足存储层 `guardFirstBody` 唯一卡口。
4. **`save`** `{ content_id, base_version, body, title?, note?, test_read?, feedback? }`
   - 取消 `needs_opening` 拦截！立意定完即可直接存第一版正文。
   - **多路独立自检（`test_read`）**：升级支持单个对象或数组 `Array<{ role: "logic" | "audience" | "voice" | "viewer", status: "ok" | "failed" | "unsupported", model?: string, notes: string }>`，每条强制绑定当前正文 `body_hash`（正文一改，旧版自检在 UI 和定稿摘要中明确标为「改稿前旧版」）。兼容旧版单对象 `{ status, notes }` 形状。
   - `feedback`：原样记 `founder_words`（支持正文未改时只记意见），不生成档案规则，立即可被后续 `feedback_stream` 读到。
   - 格式守卫：抖音/口播平台仍检查停顿/镜头标注 `format_warnings`；图文平台（`wechat_mp` 等）跳过口播停顿警告。
5. **`prepare_final`** `{ content_id, base_version, citations, memory_diff? }`
   - 生成定稿出处清单 `draft-final.json`（100% 保留现有事实句与数字核对逻辑、交接出处门预演 `coverageProblems`），推到 `draft_ready`。
   - **新增可选 `memory_diff`**（决策 5A）：数组，每项为：
     ```ts
     export interface MemoryDiffItem {
       id: string; // 服务端稳定生成
       target: "judgment" | "taste" | "vocab" | "audience";
       op: "add" | "replace" | "remove";
       /** 变更后的具体内容（judgment 含判断/类型/原话/公开级别；taste 含原则+原话出处；vocab 含 他的说法→不要用） */
       text: string;
       /** replace / remove 时指明目标旧条目 id 或关键词 */
       replaces_id?: string;
       /** judgment 专属：观点 | 亲历 | 转述 | 假设 */
       kind?: "观点" | "亲历" | "转述" | "假设";
       /** judgment 专属：可公开 | 需确认 */
       visibility?: "可公开" | "需确认";
       /** 来自哪句创始人原话 */
       source_quote: string;
       reason: string;
     }
     ```
   - `memory_diff` 随 `draft-final.json` 落盘，绑定当前 `draft_hash`。**仅提案，绝不自动写入 `我的说话/`**。
   - 工作台 `DraftFinalPanel` 展示出处清单 + 「本次沉淀到『我的说话』」勾选列表（默认全部勾选或可逐条取消勾选）；创始人在工作台点「定了」（`draft:finalize` / `script:finalize`，均严格校验 `authMethod === "session"`）时，传入 `apply_memory_ids: string[]`，服务端在定稿落盘后将选中的项原子写回 `我的说话/` 对应 Markdown 文件（若 `taste` 超 15 条上限且无 `replace`/`remove`，返回可见警告而不破坏定稿，由创始人决定合并哪条）。

---

## 4. 选题端升级（雷达 + 选题技能）

1. **三支柱雷达过滤与评分**（`src/modules/radar/`）：
   - 保留 `autocrew_topic`（`create` / `list` / `delete` / `rate` / `radar_pool` / `radar_score`），优化 `radar_pool` 摘要输出：自动附上当前 `受众与获客.md`（三支柱：A 拆作业 / B AI 进赚钱环节真实账 / C 买前验收单）+ 精简版《账号成绩单》方向信号（新定位哪种题 31 岁+ 和每万播涨粉高），让宿主模型在 `radar_score` 或日常选题时，把 AI 热点直接转译成企业老板视角选题，而不是科技快讯。
2. **新增 `autocrew_insights` 的 `dossier` 动作**：让 `topic-scout` 技能或复盘会话一键拿到与写稿完全同源的《账号成绩单》。

---

## 5. 技能包与 MCP 说明重构

### 技能大瘦身（选题 → 写稿维度）
- **重写 `skills/write-script/SKILL.md`（~65 行）**：
  - 彻底删除 100 多行互相打架的槽位写法规则与过时案例；
  - 保留：账号目的（帮老板看懂企业 AI 落地与获客防坑）、4 条硬底线（核事实、不编亲历、说人话、只交可念正文）、四份活资产怎么读（按需读 `benchmarks`、全量看 `memory` / `feedback_stream` / `dossier`）、两道拍板点（观点卡含开头 + 工作台点「定了」含记忆勾选）、**交稿前独立对抗自检**（并行隔离上下文：逻辑与证据读者 + 动态老板读者 + 口吻对照读者，支持跨模型挑刺；最多自改 2 轮，不过关照实标出交创始人）。
- **新增 / 更新三个独立读者提示词**：
  - `skills/write-script/readers/logic-reader.md`（逻辑断点 + 推论越界 + 因果检查）
  - `skills/write-script/readers/audience-reader.md`（动态注入 `受众与获客.md`，查划走点 / 收获感 / 网感 / 像不像广告 / 会不会转给高管或私信）
  - `skills/write-script/readers/voice-reader.md`（动态注入 `口吻语料.md` + 用词表，挑 AI 腔句子并按创始人说法改写）
  - 保留 `viewer-test-read-prompt.md` 同步更新为与 `audience-reader.md` 一致（防止外部引用断掉）。
- **新增精简 `skills/topic-scout/SKILL.md`（~55 行）**：统一替代分散且互相冲突的 `topic-meeting` / `topic-ideas` / `schedule-meeting` / `research` 的日常选题入口，围绕「三支柱 + 账号成绩单 + 活爆款库 + 判断库」做选题。
- **清理冲突旧写稿技能**：删除或瘦身已退役旧写稿链的冲突技能（`spawn-writer`、`spawn-batch-writer`、`platform-rewrite`、`topic-meeting`、`research`、`memory-distill`、`content-review`、`humanizer-zh`、`schedule-meeting`、`topic-ideas`——保留 `video-session`、`personal-ip-video-loop`、`cover-generator`、`publish-content`、`style-calibration`、`onboarding`、`pre-publish`、`manage-pipeline` 等剪辑/发布/配置相关技能，并更新 `video-session/SKILL.md` 第 2 节对接新 `write-script`）。

### MCP 说明与工具面清理（决策 3A）
- 从 MCP 暴露工具面移除旧写稿链工具：`autocrew_workflow`、`autocrew_scout`、`autocrew_writer`、`autocrew_review_desk`、`autocrew_playbook`、`autocrew_humanize`、`autocrew_rewrite`；新增 `autocrew_benchmark`。
- 更新 `src/tools/wechat-article.ts`（`derive` 的 `next_action` 改为 `autocrew_draft { action: "start", content_id }`）与 `src/tools/content-summary.ts`（状态指路统一指向 `autocrew_draft`）。
- 重写 `mcp/writing-instructions.ts`（精简到 ~15 行，全平台统一走 `autocrew_draft`，零双轨冲突）与 `mcp/server.ts` 中的 MCP Prompts（`write_content` / `write_wechat` / `revise_content` / `review_content` 统一指路 `autocrew_draft`）。
- 同步更新 `mcp/tool-docs.ts`、`mcp/misuse-guide.ts`、`mcp/__fixtures__/tool-contract.json`。
- **代码大减法（精确清理，不伤及仍在使用的共享工具）**：
  - **保留**被 `draft-final` / `pre-publish` / `desktop` / `en-edition` 引用的共享工具：`number-gate.ts`、`english-numbers.ts`、`series-memory.ts`、`title-hashtag.ts`、`title-methods.ts`、`title-method-stats.ts`、`title-method-library.ts`、`suggest-images.ts`、`image-markers.ts`、`selection-rewrite.ts`、`writing-feedback.ts`、`generate-script.ts`（仅若 `desktop/chat-router.ts` / `ipc.ts` / `orphan-reconcile.ts` 仍依赖）等。
  - **删除**零外部引用（或仅被已退役 MCP 写稿工具引用）的死写稿工具与模块：`src/tools/draft-opening.ts`、`src/tools/draft-rival.ts`、`src/tools/draft-learn.ts`、`src/modules/draft/rival-brief.ts`、`src/modules/draft/rival-gemini.ts`、`src/modules/draft/rival-store.ts`、`src/tools/workflow*.ts`、`src/tools/scout*.ts`、`src/tools/writer*.ts`、`src/tools/host-review.ts`、`src/tools/playbook.ts`、`src/tools/humanize.ts`、`src/tools/rewrite.ts` 及其独占模块与旧测试（逐一 `grep` 核实零残留引用，绝不破坏 `desktop/`、`frontend/`、`publish/`、`video/`）。

---

## 6. 工作台 UI 联动（最小、优雅改动）

- **`frontend/src/views/DraftFinalPanel.tsx` & `draft-final-lib.ts`**：
  1. 兼容渲染多路自检结果（逻辑读者 / 老板观众读者 / 口吻对照读者，清晰展示每路状态、模型名与正文版本是否匹配）。
  2. 当定稿清单包含 `memory_diff` 时，在「出处清单」下方展示「**顺手记进『我的说话』**」勾选列表（默认勾选，显示分类标签、改写内容与原话出处，可自由取消勾选）。
  3. 当创始人在工作台点击定稿按钮（`FinalizeButton` / `draft:finalize` / `script:finalize`）时，把当前勾选的 `apply_memory_ids` 一并传给服务端（若用户没取消，默认应用勾选列表；也可在定稿面板单独提供「保存勾选」或同步给顶栏定稿按钮）。
- **`src/desktop/draft-handlers.ts` & `src/modules/draft/draft-finalize.ts` & `src/modules/draft/script-finalize.ts`**：
  - 在 `finalizeByFounder` 和 `finalizeScript`（仅 `authMethod === "session"`）中支持 `applyMemoryIds?: string[]`，定稿成功后把勾选的 `memory_diff` 条目原子写入 `我的说话/`，并在 `draft-final.json` 标记 `memory_applied_at` 与已应用 id（防重复点击幂等写入）。

---

## 7. 验收与验证标准

1. **单元测试与边界回归**：
   - `founder-memory.test.ts`：严格枚举隐私过滤（仅 `active + public + firsthand` 进亲历；`private`/`retracted`/未知默认全排除；`confirm` 仅返回不含原文的标识）、`品味与避坑.md` 15 条按批后净数量硬上限、跨稿并发写同一记忆文件不丢数据、崩溃重试幂等不重复追加、跨工作区隔离与 symlink 逃逸拒绝、结构化提案防 Markdown 注入。
   - `account-dossier.test.ts`：复用共享 `work-metrics`（同快照 `follows/views*10000`、最新有效 `age31Plus`、`outcome-links.json` 合并、按 `publishedAt >= 2026-10-24` 切分新旧定位、视频号独立汇总、周线索独立展示不分摊、缺失指标不进哑火榜）。
   - `benchmark.test.ts`：入库校验、索引紧凑返回、按需取全文、兼容读旧 `exemplars/` 时严格排除 `voice_ref`/退役/历史版本。
   - `draft-v2.test.ts`：按稿件来源分派（普通视频稿 / 独立公众号稿 / 派生公众号稿继承底稿与台账 / 显式拒绝英文派生稿）、取消 `needs_opening` 后立意即允许存首稿、`chain` 支持 1–16 行、`summarizeTestReads` 按 `role + body_hash` 聚合、同正文替换提案 `proposal_hash` 校验、聊天 `review_inbox` 拒绝直接批准普通薄路径稿、活认领校验。
   - `mcp/tool-surface.test.ts`、`mcp/writing-guidance.test.ts`、`mcp/writing-flow.test.ts`、`mcp/misuse-guide.test.ts`、`mcp/server.test.ts`、跨模块测试全部更新并全绿。
2. **下游契约与全量门禁**：
   - 现有 `video-approval-forgery.test.ts`、`draft-finalize.test.ts`、`script-finalize.test.ts`、`chat-script-sliver.test.ts`、`derived-pack.test.ts` 及剪辑交接测试全部通过。
   - 全仓 `npm run check`（typecheck + eslint + vitest）与 `frontend` 构建/测试一次全绿。
3. **现网只读冒烟验证**：
   - 在临时只读副本（绝不改动创始人现网目录）上运行 `account-dossier` 与 `founder-memory` 读取，实测验证真实数据输出。

---

## 8. Codex 架构会审意见及处理（2026-12-19，13 条全部采纳；与前文冲突时以本节为准）

| # | 级别 | Codex 发现 | 折入方案 |
|---|---|---|---|
| 1 | P0 | `review_inbox` 允许聊天 `approve_script` 绕过工作台定稿，导致 `approved` 缺 `draftFinal`、剪辑交接卡死 | 普通薄路径稿（`draftPath` 且非派生）在服务端拒绝聊天 `approve_script`，只返回工作台链接；保留派生稿整包审批，禁止通用 `approved` 状态变化触发记忆写入 |
| 2 | P0 | 多平台放开 `autocrew_draft` 若只看 `platform`，会破坏派生公众号底稿/台账继承和英文版双语正文一致性 | 按稿件来源分派：①普通视频稿→`draft.save`+`finalizeScript`；②独立非视频稿→`draft.save`+`finalizeByFounder`；③派生公众号稿→`draft.start/save` 继承 `articleSource` 底稿与台账，批准仍走 `articleApproveGate`；④派生英文版→`draft.start/save` 显式拒绝，只走 `en_edition.set_script` |
| 3 | P0 | `draft_hash` 不覆盖 `memory_diff`，同正文换提案可致旧页面误批新提案 | 引入不可变 `proposal_hash`（覆盖规范化提案 + 稿件 ID + `draft_hash` + 目标记忆文件基线哈希）；定稿入参改为 `{ expected_proposal_hash, apply_memory_ids }`，缺省或空数组不应用；未知/重复/过期拒绝；`replace`/`remove`/提权操作前端默认不勾选且展示改前改后 |
| 4 | P0 | 活记忆缺跨稿写锁和崩溃恢复，两稿并发会丢写入、半途崩溃无法重试或重复追加 | 按规范化记忆根目录加串行锁 + 校验目标文件基线哈希；写入逐项落可恢复回执（`pending`/`applied`/`conflict`/`failed`，稳定操作 ID = `proposal_hash:item.id`）；已定稿但记忆未写完时提供独立 session-only 重试通道 `draft:apply_memory`（仅恢复已授权待处理项，不接受换选）；15 条上限按整批净结果校验 |
| 5 | P1 | `writer-pack`、`rewrite`、`workflow-views`、`rival-store`、`promotions`、`playbook/types` 仍有内部生产代码依赖 | 分两层解耦：本轮将旧写稿工具从 MCP 宿主清单和调用面彻底退役（不再给宿主暴露、MCP 守则与技能统一指向 `autocrew_draft`），同步清理真正零外部依赖的旧 `draft` 子模块（`draft-opening.ts`、`draft-rival.ts`、`draft-learn.ts`、`rival-brief.ts`、`rival-gemini.ts`，`RivalRecord` 历史只读类型内联到 `draft-types.ts` 后删 `rival-store.ts`）；保留被 `desktop/`、`editorial`、`pre-publish`、`review_inbox` 历史只读路径依赖的内部实现，避免破坏桌面端 |
| 6 | P1 | `Editor.tsx` 里 `FinalizeButton` 与 `DraftFinalPanel` 独立，`memory_diff` 状态未打通 | 在 `Editor.tsx` 抽出共享 hook 管理定稿清单与勾选（按 `contentId + proposal_hash` 隔离，切稿/加载失败/过期立即清零）；顶栏 `FinalizeButton` 透传 `expected_proposal_hash` 与 `apply_memory_ids`；独立非视频稿在面板接入 `draft:finalize`；视频无清单仍可定稿（应用 0 条记忆）；记忆部分失败时持续展示失败项与重试按钮 |
| 7 | P1 | 判断库过滤语义不统一、`需确认` 发原文会先泄密、`memory_diff.text` 允许自由 Markdown 注入 | 统一内部枚举（`kind`: `opinion\|firsthand\|hearsay\|hypothesis\|unknown`，`visibility`: `public\|confirm\|private`，`status`: `active\|pending\|retracted`），未知/冲突一律默认 `private`；仅精确 `active + public + firsthand` 进亲历；`confirm` 只返回 `{id, title, visibility:"confirm", needs_confirmation:true}` 不发原文；判断提案用结构化字段由服务端渲染安全 Markdown；`replace`/`remove` 只认唯一 ID；`feedback_stream` 排除 `example` 与 `deletedAt` 稿 |
| 8 | P1 | 共享根目录 `我的说话/` 会跨工作区串写记忆；`library-manager` 迁移白名单漏新目录 | 仅 `default` 工作区（且经 `realpath` 拒绝 symlink 逃逸）绑定 `<libraryRoot>/我的说话/`，其余工作区独立落 `<dataDir>/my-voice/`；在 `library-manager.ts` 补 `my-voice` 与 `benchmarks` 迁移白名单 |
| 9 | P1 | `base_version` 未覆盖立意版本、活认领、多平台同选题立意覆写与定稿锁内外竞争 | 支持可选 `expected_angle_version`；对已有活写手认领校验 `assertClaimToken`；同选题非首稿/派生稿不覆写共享选题 `founderAngle`；定稿证据合并在单稿锁内重核状态与清单后再落盘 |
| 10 | P1 | 成绩单直接按 `contentId` 关联会漏 `outcome-links`、分母错配、误把周线索摊到单篇 | 抽取 `src/desktop/data-page.ts` 的 `buildWorks` 与同快照指标口径为共享纯模块 `src/modules/flywheel/work-metrics.ts`，成绩单与数据页共用同一口径；按 `publishedAt >= 2026-10-24` 切定位期；周线索独立展示；缺指标作品不进哑火榜 |
| 11 | P2 | 爆款库存储与旧 `exemplars` 兼容需防串入 `voice_ref`/退役/旧版 | `benchmarks/` 复用简洁串行队列与版本校验；回退只读旧 `exemplars/` 时严格过滤 `kind !== "voice_ref" && !retired` 且仅取 `current` 版 |
| 12 | P2 | 多路自检 `.at(-1)` 会把失败或旧版标成已审 | 统一 `summarizeTestReads(reads, currentBodyHash)` 按 `role` 分组取最新，仅 `body_hash === currentBodyHash && status === "ok"` 算该角色完成；自报 `model` 仅作声明 |
| 13 | P2 | 跨模块测试与保留技能仍指旧工具 | 同步迁移受影响的跨模块测试，清理 `video-session`、`onboarding`、`style-calibration`、`manage-pipeline`、`pre-publish` 中的旧工具指令，补全 7 个高风险新验收用例 |

