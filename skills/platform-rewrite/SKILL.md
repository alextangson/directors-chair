---
name: platform-rewrite
surfaces: gui, harness
gui_summary: 一稿多发时用——按平台腔调重写而不是裁剪，含发布前分叉
description: |
  平台 native 改写 skill。把一个母稿改成不同平台的版本，强调"重写而不是裁剪"。每个非抖音目标平台单独 prepare、选角、领写作包并提交审稿；目标是抖音口播时，把母稿当灵感另开会话走 write-script。
---

# 多平台改写

同一份事实可以复用，每个平台的读者、目的和表达要单独确定。每个版本走独立写作包，避免串稿。目标平台是抖音口播时不走下面的写作包：把母稿当灵感，另开会话按 `write-script` 写。

1. 用 `autocrew_content {action:"get", id}` 读取原稿全文与来源，复用其 `topicId`；若无选题则建立相关选题并记录原稿来源。确认用户这次指定的平台和要求，已明确的不重复询问。
2. 原稿代表已有表达，不自动成为事实证明。将仍有效的资料、引文出处和原稿一起交入 `research`，说明哪些事实已核查、哪些仅为原稿陈述。
3. 每个平台调用 `autocrew_workflow {action:"prepare", topic_id, platform, requirements, research_mode:"provided", research}`；材料不足则按 next_action 到 `autocrew_scout` 由当前宿主完成研究，不能等待后台模型自动补料。`requirements` 写清这是适配、要保留的核心意思、可变化的结构与口吻。仅明确改变立意时使用 `direction`。
4. 展示需要选择的角度和推荐理由；确定后按 `spawn-writer`：`autocrew_writer pack → pack_status → 宿主写作 → submit → autocrew_review_desk pack/submit → submit_status`。不要用通用存稿或旧适配工具的保存开关绕过提交检查。
5. 默认 `review=host`，普通 MCP 无需配置 engine；单宿主自审标为 `host_self_review`，不宣称独立评审。每个版本都说明保留了什么、改变了什么、质量状态与未解决问题。不要凭版本保存成功宣布“全平台已过审”。标题、标签和 CTA 服从平台与用户要求，不为凑字段添加。

原稿批准不等于新平台版本批准。事实或结论发生改动需重新核对；发布操作另走发布前检查及用户明确的发布要求。

GUI 中只在确实有对应工具时使用局部编辑能力；MCP 使用上面的业务工具，不调用工作台内部的编辑器函数。

## GUI

本节仅供 AutoCrew 工作台加载；纯 MCP 宿主执行上文。

读取当前稿件与本次平台要求。工作台实际可见 `adapt_platform` 时可发起适配；每个平台单独确定读者、目的与事实范围，不能把上个平台的口吻机械复制过去。

适配结果只是新版本候选，不代表已经经过完整语义审稿或得到作者认可。显示原意如何保留、哪些内容变化、证据与平台限制；用户要求检查时可用工作台实际的 `audience_review`，未完成的审稿明确标出。

修改走当前可见的编辑提案或改稿工具；发布前遵守产品状态机与作者确认。不得在 GUI 文案里承诺没有实际调用的 prepare/pack/submit 结果。
