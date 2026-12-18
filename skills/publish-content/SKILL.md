---
name: publish-content
description: 导演椅已审核视频的发布准备、账号排期、授权后定时、回执与中断恢复。适用于抖音、视频号、小红书和 B 站，按需处理派生内容。
---

# 先核对要发布的作品

`autocrew_content summary` 核当前轮。本人选定一对横竖封面、确认成片、同版 SRT 及发布件登记有效后，立即检查排期。只剪辑或只做发布准备的委托，到给出可确认的具体发布包为止。审批和发布授权分开判断。全程用 `ego-browser`，遵守宿主操作边界。

## 先查回执，再找空档

1. 读本条 `06-publish/publish-plan.json` 与已有 `execution-state.json`。同一视频沿用同一 content_id，各平台各一行。若已接管，停同一操作，等本人明确交回。已上传先恢复原表单。已提交、审核中、定时中、回执未知只查管理页，禁止重投。详见[恢复](references/execution.md)。
2. 按[发布契约](references/publishing-contract.md)复核批准、登记、路径和哈希，保持已定封面文字。发布标题、简介、话题、声明按实际口播和平台写，按需要走 `autocrew_pre_publish video_kit`。同一批一次备齐。平台开关和历史昵称仅提供线索。核本人指定的目标账号、稳定身份和真实登录，不猜昵称或自动加平台。
3. 用[排期工具](references/schedule.md)核本人本次指定的时间，或从工作区已保存的规则找下一空档。真实账号日历和允许的提前量以平台为准。没有明确规则不套历史间隔。冲突、超时或时区不明不改成立即发，列出具体可行日期和缺项。
4. `autocrew_publish activities` 读台账，只深入核对与本片相关且有效的[活动与表单](references/campaigns-and-followup.md)。按契约逐平台 `autocrew_publish check`，汇总时保留 `summary_table` 原文。已有授权完整覆盖同一账号、作品、文案、活动、日期、时间和时区就复用。只缺某项时集中问一次。批准、登记及文件变化拦截不能豁免。审核、登记与发布状态单独报告。

## 获授权后提交

- 先跑 `python3 -B "$SKILL/scripts/preflight.py" "$PLAN"`。它只核本地文件、哈希、字段和恢复状态。按平台分批检查可加 `--platform`，只执行通过且已授权的行。每行按 `next_action` 继续。失败排查对应项，不改审批。即使返回 ok，`verify_receipt_only` 也不能重新上传。授权范围、平台身份和实时状态仍须本人原话与平台核对。
- 一个任务空间，每平台独立页签。先对齐实际账号，再开始该平台上传。上传等待时处理其他已授权平台。沿用[批量填写办法](references/batch.md)与 [DOM 辅助](scripts/browser-helpers.mjs)。只读当前平台手册，[抖音](references/douyin.md)、[视频号](references/wechat-video.md)、[小红书](references/xiaohongshu.md)、[B站](references/bilibili.md)。
- 提交前集中读回封面槽、完整文案、话题、声明、账号、排期和活动。发布件改变重跑受影响平台的 check，复核授权。按契约在本地记录 `check_id`、真实提交时刻与 `submission_unknown`，最终按钮只点一次。逐平台保存真实结果并 `record kind=publish`。定时回执要能核作品、账号、日期与时间。已提交、审核中、已定时、已公开分开说。
- 目标中文平台定时回执齐后，按 [video-session](../video-session/SKILL.md) 查 `derivative_status`。后台派发已启用就不重复建会话。仅按需读[公众号](references/wechat-mp.md)、[YouTube](references/youtube.md) 或 [X](references/x.md)，派生发布各自核授权。实际公开后完成已授权返稿，保留回执，不为后续核验重复投稿。
