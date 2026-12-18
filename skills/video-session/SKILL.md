---
name: video-session
description: 导演椅一条视频从选题、写稿、原片剪辑到发布的接续入口，按当前阶段加载需要的技能。已有定稿、已剪或已排期都可恢复。
---

# 接着做这一条视频

沿用同一 content_id 和当前项目。先查 `autocrew_content summary` 的当前轮、回执、缺项和下一步。需要正文、项目根或旧版交接才 `get`。已有进度从断点接，不重新派一圈。只请求本次缺失的决定。`storage_unavailable` 报原始错误，不得把稿子写成库外文件。

```text
本人定稿 → 原片转录 ─┬─ 定封面字 → 本人选横竖封面 ─┐
                     └─ 持续剪辑 → 本人审片 ───────┴─ 核登记 → 账号排期 → 授权后提交
```

## 1. 开工

已有原片或剪辑进度直接接第 4 或第 5 步。需要写稿时按 [write-script](../write-script/SKILL.md)，一个会话只写一篇。

- 从晨报来：晨报已给出 `topic_id` 和标题。裸请求：`autocrew_topic {action:"list"}` 找现成选题，没有再 `create`；用户点名一篇已有稿就按上面接上。
- 新稿（任何平台）：照 `write-script` 技能走 `autocrew_draft`，立意由创始人在观点卡上定，不另开选题会；还没选题、要先找题就照 `topic-scout`。
- 平台（只能一个：`xiaohongshu` / `douyin` / `wechat_video` / `bilibili`）和目标口播时长没说就一次问清；其余照对话原话进 `requirements`。
- 会话标题：选题定下时、`angle` 成功后、定稿时标题变了，调桌面工具 `mcp__ccd_session_mgmt__set_session_title{session_id:"self", title}`。这是尽力而为：工具不在（终端 `claude`、Codex、dsh）或用户自己改过标题就跳过，不重试，交付时提一句。

## 2. 写稿

照 `write-script` 技能走：`autocrew_draft start`（带 `topic_id` 或 `content_id`、`platform`）→ 调研并 `verify_quote` 核事实 → 观点卡由创始人定，`angle` → `save` 正文 → 三个隔离读者自检 → `prepare_final`，把工作台链接给创始人点「定了」。

- 创始人在工作台点「定了」后，经 `prepare_final` 定稿的稿件已自动生成与当前 `draft_hash` 绑定的 `citations.json` 并进入 `approved`，交接时不必重复提交；若为无定稿清单的旧批准稿，交接前仍按第 4 步用 `autocrew_video citations` 补齐。不要替他定，也不要用聊天里的「可以」冒充定稿。
- 创始人提修改：把他的原话放进 `save` 的 `feedback`，改完重新自检；正文改了，之前的定稿清单作废，要重新 `prepare_final`。
- 被拒时读 `error` 和 `next_action` 改正后再调；存盘失败就停下报原始错误。

## 3. 等 A-roll

核实 `approved` 和 `draftFinal` 后交付可念正文，等本人给原片。已有原片就核对项目、画面和音轨，继续剪辑。

## 4. 交剪辑

- 按 [personal-ip-video-loop](../personal-ip-video-loop/SKILL.md) 核对项目绑定、采用的制作包和已有登记。普通项目用 `autocrew_content record` 登记制作事实。冻结的稿件不重写。
- 仅旧式交接走 [旧交接约定](references/codex-handoff.md)。无定稿清单的旧批准稿先用 `autocrew_video citations` 补齐当前 `draft_hash` 的出处，再带原片绝对路径、有效认领令牌和本人剪辑原话交接。已有交接沿用服务返回的代次和审批，不重复派工。

## 5. 剪辑期间

转录后能判断粗剪保留的主旨，立即在对话请本人选封面字或自拟。等答复时继续剪辑。定字后尽快按 [cover-generator](../cover-generator/SKILL.md) 交横竖封面对。封面和成片谁先好先送审，分别记本人决定。以工具回执核实同版成片、字幕、封面和登记状态。

## 6. 发布包与发布

按同包 [publish-content](../publish-content/SKILL.md) 和实际账号排期确定各平台日期、时间与时区。封面文字逐字复用，平台发布标题单列。先核有效授权，缺什么集中问一次，未覆盖不外发。链接先解析本技能真实目录再取相邻目录。在途投稿仍沿用原会话和发布版本，先查回执，已提交或不明只核实，禁止重投。

## 中文视频完成排期后

真实定时回执齐了才查 `autocrew_content derivative_status`。后台策略已开，沿用服务的派发与去重状态。需要公众号、英文版、预测或复盘时按[相关分支](references/other-workflows.md)办理，只走已授权的部分。未实际公开不能当作已公开。
