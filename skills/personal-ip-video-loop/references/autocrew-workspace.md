# 导演椅受管项目

`autocrew_content summary` 确认 content_id、当前轮、缺项、待办与已有决定。需要时才 `get`。从服务绑定定位唯一项目根。`01-script/frozen/` 为定稿快照，按实剪口播另做 SRT。不要手改定稿、生产记录、生成视图或往 broll 另建项目。

## 采用版本

从工作区 `production/rules-v2.md` 确认流程来源。先读项目 `00-project/notes/production-adoption.json`，没有才用工作区 `production/adopted-profile.json`。用 `python3 "$SKILL/scripts/verify_production_profile.py" --library "$LIBRARY" --adoption "$ADOPTION"` 核库、工作区、清单和文件哈希。首次采用将通过校验的记录按原字节留在项目上述位置。校验失败报告差异，不换包或改旧记录。

明确采用全局新版的工作区从 `~/.codex/skills/personal-ip-video-loop/SKILL.md` 路由，固定包保留视觉身份和来源。全局入口缺失就报告。其他工作区沿用原版本与审批，不移植本人身份。未授权不重剪、不加费、不发布。

## 原片与工程

1. 已接受的原片沿用回执路径。首次用 `record{kind:"aroll",path}` 登记。收件箱或允许搬入的下载目录原片可能被服务挪到 `02-aroll/`，先登记再导入。不要自行移动、复制或改名。
2. `pending_match` 等服务匹配，`summary{since_seq}` 按 `next_since_seq` 增量获取，页内 `has_more` 翻完，两轮间隔至少 30 秒。只用状态 `accepted` 的新路径。`candidate/rejected` 告知实际原因，请本人在「等你拍板」确认或指定归属，不换号重报。
3. 先核目标工程、画布与最新人工时间线。首次原片落轨后 `record{kind:"chatcut_project",chatcut_project_id,timeline_id,uses_aroll:[原片 fact_id]}`。已有工程从回执接续，保留人工剪点与源文件引用。写入细节见[本地剪辑](chatcut-local-editing.md)。可逆恢复笔记在 `00-project/notes/`，逐镜证据在 `04-edit/`，持久素材归各阶段目录，缓存放 `99-cache/`。
4. 生成物 `record` 后读回实际路径与状态。项目外文件只被认成候选时，先解决归属。封面放 `05-cover/vNNN/`，一对一个版本，保留 manifest。成片和字幕绑定见[送审](review-delivery.md)，下一步按[决定记录](decisions.md)。
