# 只有指定盲比才启用

试的是：同样锁住的依据，Gemini 写的全文在他盲选时能不能赢。比的是措辞、节奏和钩子，所以两版要在同等条件下摆给他。

- 你那版第 1 版存下后马上调 `rival{content_id, base_version}`：Gemini 的篇幅按你那版的字数定（只给它字数，不给正文）。拿到 `rival_id` 就接着做你那版的试读，不等它；之后用 `rival{content_id, rival_id}` 取结果，最多等 10 分钟。回 `angle_changed` 就用新版本号再发起一次。
- 回 `not_configured`：这篇跳过比稿，把回执里的配置位置告诉创始人一次，照常单稿。`failed` / `interrupted`：把原因照实告诉他，只交你那版，不要假装比过。
- 仅在已授权试读时对两版分别试读，用同一标准检查两版：不在 `firsthand` 和创始人原话里的「我/我们做过」、证据台账以外的数字和引述、`format_warnings` 那类格式问题。只标出来，两版都不改——改了就不是在比原稿。等他选完再按第 6 步改。
- 随机排成 A / B 给他：两版全文、各自试读、标出的问题。不说哪版是谁写的，不给推荐。
- 他选你那版：`save{body:<你那版当前正文，不改>, rival_pick:{rival_id, picked:"host", founder_words}}`；选 Gemini 那版：`save{body:<Gemini 原文逐字>, rival_pick:{rival_id, picked:"rival", founder_words}, test_read:<它的试读>}`；要拼：按他的话拼好再存，`picked:"merged"`。之后照第 6 步改。
- 回执里的 `tally` 每篇告诉他一句（几篇里各赢几次）；带 `hint` 时请他定去留。

## 跨稿改法

`feedback_history{genre?}` 读以前各稿的意见，和这篇的比。同一个意思在另外至少一篇不同的稿里也出现过，才提升级，`propose_promotion{content_id, target, cites:[{content_id, index}…], text, note}`：
- `target:"playbook"` + `genre`：改那本手册的骨架，`text` 是改后全文；
- `target:"exemplar"` + `exemplar_id`：给范文加一条批注（改前 → 改后片段）；
- `target:"method"`：改写法里的一条。

只出现在这一篇的不提，不再生成档案规则。提了就告诉他「等你拍板」里有一件；批了以后，范文批注会生成范文新版本，写法改动只出一份补丁、显示「已批，等发布」，随代码发布才生效。`pending_lessons` 里有旧会话攒下的待批规则或手册提案时，照回执的 `next_action` 列给他。
