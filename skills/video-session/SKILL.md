---
name: video-session
description: 导演椅一条视频从选题、写稿、原片剪辑到发布的接续入口，按当前阶段加载需要的技能。已有定稿、已剪或已排期都可恢复。
---

# 接着做这一条视频

沿用同一 content_id 和当前项目。先查 `autocrew_content summary` 的当前轮、回执、缺项和下一步。需要正文、项目根或旧版交接才 `get`。已有进度从断点接，不重新派一圈。只请求本次缺失的决定。`storage_unavailable` 报原始错误，不得把稿子写成库外文件。

```text
立意、开头 → 写稿 → 本人定稿 → 原片转录 ─┬─ 定封面字 → 本人选横竖封面 ─┐
                                       └─ 持续剪辑 → 本人审片 ───────┴─ 核登记 → 账号排期 → 授权后提交
```

- **写稿中** 按 [write-script](../write-script/SKILL.md) 用 Gemini 主笔。已有选题复用 `topic_id`。证据不足才调研，复杂事实用 Deep Research。当前宿主控制取舍，Claude 只在有必要且允许时给第二意见。不默认另开会话。其他平台按 `autocrew://writing-guide` 和[旧稿与其他平台](references/other-workflows.md)办理。
- **待录制或剪辑中** 本人定稿后给可念正文。已有原片直接继续 [personal-ip-video-loop](../personal-ip-video-loop/SKILL.md)。转录后能判断主旨即发封面文字选择，等待时剪片，定字后尽快交图。成片和封面谁先好先送审。冻结后不重写定稿。已有旧交接按原代次与审批继续。
- **待发布** 确认同版自动登记、真实素材和所选封面。按同包 [publish-content](../publish-content/SKILL.md) 和实际账号排期确定各平台日期、时间与时区。封面文字逐字复用，平台发布标题单列。先核有效授权，缺什么集中问一次，未覆盖不外发。链接先解析本技能真实目录再取相邻目录。在途投稿仍沿用原会话和发布版本，先查回执，已提交或不明只核实，禁止重投。

## 中文视频完成排期后

真实定时回执齐了才查 `autocrew_content derivative_status`。后台策略已开，沿用服务的派发与去重状态。需要公众号、英文版、预测或复盘时按[相关分支](references/other-workflows.md)办理，只走已授权的部分。未实际公开不能当作已公开。
