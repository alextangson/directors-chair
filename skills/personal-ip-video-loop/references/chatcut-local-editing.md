# ChatCut Desktop 本机剪辑

默认用本机 ChatCut 编辑、制作分层动效、字幕和导出。只用本人资产与指定参考，不用参考库、Design Style、库存、MG 模板、会员生成与云转录。保留现有人工工程，不迁移旧项目。

## 核对窗口和写入

同一时间只允许一个会话写 ChatCut。别的会话在用时先做本地准备，不能切走对方的窗口。`target_project` 可被其他会话改绑，`get_active_project` 不能证明写入目标。每批写入前用 `read_project` 核对工程名、ID、时间线、画布宽高和修订，写后核实返回 ID 或 `inspect_asset.projectId` 与实际落点。错位立即停写，留存 ID 并说明。不要覆盖用户手调的出入点和时间线。

## 改动顺序

- 先保留可恢复版本和源时间映射。转录明确主旨就发选字问题。`read_script` 找重录，确认上下句再 `apply_script`。`clean_script` 会直接重建字幕，只在需要时用，保护自然停顿和人工剪点。纠字先 `preview:true`。批量紧排先 `validateOnly`。每轮导 SRT 检查短卡、残字、孤帧与重叠。
- 最后设样式和语义断句。新青年体、白字、无描边、柔阴影，先 `maxLines:1` 再拆合，最后改字。抽帧核最长卡、易遮挡处和浅色背景可读性。
- 动作按口播的词与帧对齐，源码同步存项目。`check_slivers` 查外露真人，修完复查。素材内部和导出闪帧按[导出检查](review-delivery.md)核验。原始导出进 `99-cache/edit/raw-export/`，同版交付件进 `07-delivery/`。

参数和例子按需查[粗剪](chatcut-operations.md#粗剪)、[构图](chatcut-operations.md#构图竖屏文件里嵌横屏画面)、[字幕](chatcut-operations.md#字幕)、[动效和补缝](chatcut-operations.md#在-chatcut-里直接写动效)。
