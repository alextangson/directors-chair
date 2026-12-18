# 按需分支

## 2. 写作线（非抖音口播）

研究、选角、动笔、自审按 MCP 写作守则 autocrew://writing-guide 走，这里只补差异。下面几处若回执还是旧形状，按 `next_action` 走。

- `select_angle` 回 `ready_to_write` 时，`next_action` 已带好 `autocrew_writer pack` 参数，直接领包，不再二次 `prepare`。
- `pack` 回执里的 `project_root` 是后续唯一项目根；读取 `rules_path` 指向的项目 AGENTS.md。调研、文稿通过服务提交，不直接改导出稿和状态。纯图文同样建项目。
- `pack` 通常当场 `ready`。回 `preparing` 时 `pack_status` 最多查 3 次；还没好就照实说，按回执的 `next_action` 重领，不空等。
- `pack` 回的 `claim_token` 带进之后对这篇的每一次写，包括 `autocrew_video handoff` 和 `autocrew_pre_publish`。
- `submit{review:"host"}` 回执里已经带着审稿材料（不只是一个 `review_pack_id`），就直接审完交 `autocrew_review_desk submit`，不再单独领包；没带材料就按 `next_action` 领。
- 收稿（accepted）后还要改：你自己的判断 → `autocrew_writer submit{revision_of:<当前 draft_hash>, revision_note, attempt:<下一号>, …其余同正常交稿}` 直接修订（`draft_hash` 取最近的审稿回执或 `autocrew_editorial inspect`），不绕 feedback → 重领包那条路；用户明确给了改法 → 先 `autocrew_editorial feedback` 记原话，再按它的 `next_action`。改过的版本要重新审到 accepted。修订周期每稿 ≤3，回 `needs_human` 就停下交给用户。


已有旧交接按[旧交接要求](codex-handoff.md)核对已有 generation 与审批。没有旧交接时直接按当前受管流程。

### 中文视频完成排期后：自动衔接公众号和英文版

本用户的默认流程：同一中文视频的本轮目标平台都拿到真实的定时回执后，启动两个独立会话：公众号文章、英文版（YouTube / X）。`scheduled` 是已排期，不是已公开；不要只凭 AutoCrew 看板的「已发布」标签触发。某平台还在审核中、回执不明、失败或用户接管时记录缺口；不能把它当作已排期。用户本次明确排除某条线时遵从其选择。

这项安排授权建立两条制作会话，不自动授权花费、改账号、选择未知排期、发表文章或提交未批准的英文发布包。公众号可先制作整包；插视频号卡片仍需原视频实际公开。英文线可提前制作与审阅，在已授权的金额和宿主限制内执行；发布仍按已授权的账号、素材、时区和时间，以及平台的必要确认进行。

对两条线分别处理：

1. 先在本会话 derive 一次（公众号 `autocrew_content {action:"wechat_article", content_id:<这条视频>, article:{op:"derive"}}`，英文版 `{action:"en_edition", …, edition:{op:"derive"}}`）。回 `line_not_enabled`（档案没勾公众号 / YouTube / X）：请他到「校准 → 席位」勾上再说一声，不替他改设置；`no_approved_cut` / `source_deleted` 照说原因。重复调用拿回同一条，不会重复建。
2. 先用宿主的会话列表和项目已有记录查重：按源 content_id、派生 content_id、线别核对，不只看可能被改过的标题。已存在的会话沿用；建立结果不明时先查，不能盲目再开。
3. 宿主支持且允许自动创建时，用宿主正式的创建会话工具各开一个：标题「<视频标题> · 公众号」/「<视频标题> · 英文版」。brief 带源视频 content_id、派生 content_id、项目根、已核定的源成片身份及相应的「公众号会话」/「英文版会话」步骤。会话创建成功后把实际会话 ID、宿主和线别记到项目发布记录；只在工具确实返回成功后说已启动。不得伪造 initiation 或用户原话，也不绕过宿主要求明确创建新任务的限制。
4. 每条线独立恢复和报告。无创建能力、席位未启用或源素材不符合时，记清具体缺口与可复制的 brief；不要报成已启动。中文排期结果不因派生线失败而改变。

宿主选择、记录格式与恢复步骤见 [派生会话衔接](derivative-dispatch.md)。这是会话内的接力，不是服务端后台触发器：会话中断后须由支持的宿主恢复，不能把写了规则当成自动化已启用。

### 公众号会话

在现有获授权会话中继续，按实际工具和权限执行。

1. `article:{op:"derive"}` 拿回这篇（`stale` 就按 `next_action` 走 `op:"rebind"`：草稿留着、给逐句对比、批准撤掉重审，不删稿重派生）。按回执的 `next_action` 领写作包（`autocrew_writer pack`，带 `content_id`）：底稿自动是成片的登记字幕 + 这条视频的调研台账，用长文包（2500–4000 字）。`note` 说底稿退回了定稿正文，就把原因告诉用户。要补材料走 `autocrew_scout`，新引文先过 verify_quote。写完照常交稿、审稿；图位照写 `[IMAGE: gen: …]` / `[IMAGE: web: …]`。
2. `op:"set_titles"`（3–5 个标题），按编号给用户挑。用户的原话才能定的三样：选标题 `op:"choose_title"{index,founder_quote}`；创作来源 `op:"set_creation_source"{creation_source,founder_quote}`（有生成图时建议「内容由AI生成」，绝不替他选「无需声明」）；篇幅不在 2500–4000 时他说可以才 `op:"override_length"{founder_quote}`。
3. 制作图片：`op:"generate_images"` 出 gen 图位（失败的那张照原因交回，不换图顶）；web 图位用 ego-browser 截官方页面或找官方图，`op:"attach_web_image"{index,path,url,credit}` 登记（只用官方来源和自己截的公开页面，没有链接不登记）；按 cover-generator 的「公众号文章封面」出一张居中安全的横幅主图，`op:"set_cover"` 登记一次（2.35:1 与 1:1 从主图裁）。任务里写明 content_id 和这几条规矩。
4. `op:"status"` 看还差什么；齐了 `autocrew_review_inbox list{item_id:<认稿那件>}` 把图文审阅页（preview.pages）给用户看，他说没问题再 decide approve_script——批的是整包，之后正文、标题、图、封面、创作来源任何一样变了都要重批。
5. 审稿和发布均获授权后提交，记录本人原话：按 publish-content 的 [公众号文章手册](../../publish-content/references/wechat-mp.md)（推草稿箱、创作来源、视频号卡片、定时群发、停在二维码交创始人扫码）。状态用 `op:"publish_status"` 看。

### 英文版会话

只出用户明确勾了的 YouTube / X（旧档案里的「推特」只管图文推，不算 X）。按实际工具和授权继续完成英文版。

1. `edition:{op:"derive"}` 拿回这条；`stale` 就走 `edition:{op:"rebind"}`（见[英文版制作做法](en-edition-recipe.md)的 rebind 一节）。
2. `edition:{op:"source"}` 拿成片字幕的时间槽，写英文脚本：轻本地化（骨架不动，西方观众不认识的例子 / 产品换掉），英文比中文长 5–25%，写紧、守每段时间槽。`op:"set_script"{segments:[{cues:"1-2", en, swaps?, keyword?}]}`：中文原句和时间由字幕给，不能改；每处换例写 `{from, to, reason}`，替换例带事实就 `factual:true` 并先 `op:"verify_quote"{url, quote}` 拿 `evidence_id` 填上，不编事实；每段最多一个字幕标黄词 `keyword`。
3. `op:"status"` 看还差什么，齐了 `autocrew_review_inbox list{item_id:<认稿那件>}` 把中英对照审阅页给用户——他看中文判断。他说没问题再 decide approve_script；之后任何一段改了都要重批。
4. 脚本批过后：按 cover-generator 的「英文版 16:9 缩略图」出图并 `op:"set_thumbnail"{path}` 登记；同时按[英文版制作做法](en-edition-recipe.md)做配音、口型对齐、字卡、字幕和英文成片登记（配音和口型对齐都是付费生成，未覆盖的费用先报价和请示）。
5. 英文成片登记（record kind:cut + kind:srt）后：`op:"chapters"` 拿段起点，你写发布文案，按第 6 节交 `video_kit`：youtube 包 `{post_title ≤100, caption, tags, chapters:[{at:"0:00", title}…], hashtags?}`，x 包 `{post_text ≤280, hashtags?}`，按字符计、只收英文。默认排在北京时间 21:00–23:00（美国上午）。
6. 英文成片在英文版这条稿上审过（approve_cut）、缩略图登记了、各平台的包交齐后，`op:"package_status"` 看还差什么；齐了「等你拍板」里会出「英文发布包」那件，把审阅页（缩略图、各平台文案、章节、成片）给用户，他说没问题再 decide approve_en_package——这也是缩略图的批准。之后任何一样变了，那件会带着原因重新出现，要重批。英文版不走中文的登记（不要 3:4 + 4:3 封面）。
7. 批过后按 publish-content 的 YouTube / X 手册发布，也分两趟，但不走中文的 `autocrew_publish check`：第一趟 `ego_lite_prepare` 拿英文包、填好表、跑 en_edition `final_check{platform}`，停在点安排 / 发帖前交回；创始人说发，第二趟带原话执行。

撤回只凭用户一句话：由当前持有认领的会话携带有效令牌调 `autocrew_video {action:"revoke", content_id, claim_token}`。状态回 `draft_ready`，这一代永久作废；之后改稿、重录、重交都是新一代。


## 仅需要校准预测时

盲预测（判断要对账）：`video_kit` 回执里的 `calibration` 就是提示。先问创始人有没有看过这条的任何数据；已发布满 3 天或看过数据就不做盲预测（只能记 `reconstructed:true`，不进校准池）。
   - 你先独立逐维自评（9 维 0–5，rubric 见 `calib_status`），**再** `autocrew_insights {action:"calib_blind", calib:{content_id, self_scores, seen_data?}}`；盲评通道只看稿子和评分表。回 `blind_failed` 照实告诉创始人，重试或经他同意 `skip_blind:true`（会被晨报持续提醒）。
   - `needs_decision` 里每一维摆给创始人选「信盲评 / 信主通道 / 自己给分」，然后 `calib_predict`（已发布的再带一次 `seen_data:false`；落盘时满 3 天会自动记成 reconstructed）交 bucket + 5 档概率（合计 100，冷启动更平）+ 中枢 + 一句理由、推理因素、每档反事实、关键校准假设。预测落盘后不可改，要重做只能 `redo_of`。

## 7. 发布后复盘（T+3）

发布满 3 天（晨报「N 条预测等复盘」）回到这个会话：`autocrew_insights {action:"calib_retro", calib:{content_id, hypothesis_conclusion, verified_factors, observations}}`。数据只取回流；回 `no_data` 就请创始人开回流或手填 `manual_metrics`，不编。不到 3 天别复盘（创始人坚持才 `force_early:true`，升级时降权）；D+7 用 `reading:"d7"` 追加读数；回执里提示可以升级或该清算时，转告创始人，升级走 `calib_bump`，不自己改评分表。
