# 按账号找下一个空档

在工作台「设置 → 发布安排 → 账号排期」保存经常使用的时段。一个平台和昵称对应一条规则，使用北京时间或所选时区。每天、指定起始日隔天、每周指定星期均可。修改仅影响新建议。没有规则或旧服务没有设置页时，按本人本次明确给定的时间办，缺时间就集中问，不要求先配置。

`SKILL` 指本技能目录，`PLAN` 指服务绑定工作区内 `projects/<本项目>/06-publish/publish-plan.json`。按[示例](publish-plan.example.json)准备真实目标行，已有文件保留回执。先填已知平台、账号、稳定主页、content_id 和已定时间。不得让模型自己写工作区排期规则。平台提前量、转码和填写所需时间可以用 `--lead-minutes` 传入。

```bash
python3 -B "$SKILL/scripts/schedule_slots.py" "$PLAN"
```

- 只读工作区 `production/account-schedule.json`、项目发布计划和同目录的 `execution-state.json`。`verify_suggested_slot` 给候选，`verify_existing_time` 保留本次明确时间。核对平台真实日历、待审稿件、时区、冲突和可选范围，再把各平台精确时间写入本次计划。不得直接以脚本输出作为授权或定时回执。
- `wait_for_user_resume` 停止该操作直到本人明确交回，`needs_review` 只补缺项，`check_platform_first` 核实上传和接管状态，`verify_receipt_only` 只查已有回执。同一视频可能已在另一项目提交，先核账号和作品。核不清不能上传。固定时间失效、已占用或发生时间变更时给可选时间请本人确认。仅在明确授权立即发时用 `immediate`。
- `preflight.py` 要求实际授权原话、check_id、已批成片凭据、实际文件与 SHA-256。`approved_covers` 和各平台 `covers` 填已批图的绝对路径、ratio 和 sha256。批准或哈希缺失按服务记录找原件，不可自行补造。部分平台未就绪时可加 `--platform douyin` 等逐个检查同一份计划，结果只覆盖列出的账号，不能借用其他平台的通过记录。主体身份、平台活动、定时与投稿仍按[发布契约](publishing-contract.md)核实。
