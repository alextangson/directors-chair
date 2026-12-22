# Editorial quality and effective visual coverage

## Semantic coverage, not footage quota

Read the complete approved rough-cut SRT and representative A-roll. Use that timeline's ID, revision, FPS and duration, not an older rough cut's timing.

Classify beats as `aroll`, `broll`, `mixed` or `keyword`. Full B-roll counts; mixed counts only when explanation is visually dominant and the viewer can follow the process/comparison. Tiny picture-in-picture, subtitle, watermark, keyword and decorative layers do not count.

Report union duration separately for full-frame B-roll, explanation-dominant mixed, and their combined union. Avoid double-counting overlapping intervals.

Every Gate 2 review page must display these durations **and percentages of the current cut's total duration** in its top summary, together with the remaining A-roll/keyword-only duration and percentage. State the denominator, timeline revision and whether the numbers are planned or verified from the actual placed timeline. Split mixed shots into their actual full-frame, dominant-composite and creator-led spans; do not classify a whole shot by its title. Save the frame-interval input and coverage audit output with the versioned review. Keyword-only layers, subtitles and tiny PiP contribute zero effective coverage. For a non-overlapping breakdown, assign simultaneous full-frame and mixed time to the visible full-frame layer; use the union for the combined total.

There is no arbitrary fixed B-roll quota, **but effective coverage and metaphor completeness are enforced by `CE-07` and `JE-04`** (founder, 2026-12-20, after 12/24–12/30 cuts left long bare A-roll stretches and missed vivid metaphors like "把公司上 AI 想成买新车" in 12/28 `S07 00:58.7–01:12.1`):
- Decide beat by beat, with **hard floors**: full + explanation-dominant mixed union coverage `>= 55%` on checklist/multi-point videos (`>= 48%` on narrative videos, target `>= 55%`), no single bare A-roll stretch `> 30s`, and at most 2 stretches `>= 20s`.
- **Vivid metaphors & concrete business scenes (`JE-04`)**: any spoken beat lasting `>= 4s` that uses a concrete metaphor or real business conflict MUST have B-roll or sticker/scene illustration — never leave it as bare A-roll.
- **Checklist / multi-point A-roll side cards (`CE-07`)**: when enumerating points/questions on camera, use the left/right empty space of the A-roll frame to dock high-contrast floating point cards (`mixed_frames > 0`) as each point lands.

Use `scripts/audit_workflow.py coverage coverage.json` and `scripts/av_eval_gate.py --project <dir>` (or `autocrew_content action=check_av_eval`) to verify placed coverage and bare-gap bounds before `mark_ready`.

## Keep the creator present

Reserve A-roll for trust, feeling, responsibility, personal judgment and calls to action. Use B-roll to demonstrate a task, rule, consequence or comparison. Improve dense stretches where useful; do not insert an effect blindly every N seconds.

Choose the simplest medium that communicates:

- actual workflow/UI evidence when available and authorized;
- deterministic diagram, number, keyword or relationship;
- generated Xiaolu/Agent action when embodiment, causality or humor helps.

Half visual coverage need not mean half the runtime is paid generated footage. Estimate usable seconds after trimming; budget handles and rejected takes explicitly.

For this user's demonstration/presentation layer, anchor craft to the **2026-12-20《企业AI落地，千万别直连ERP》** (`content-1797576895785-ap1ic5`) and **2026-12-22《人人都在用AI，公司为什么没变快？》** (`content-1796660202171-1d4er3`) positive benchmarks (editorial magazine collage, tactile paper/desk-mat textures, bespoke 3D Xiaolu acting, multi-layer stickers & highlight annotations) plus **12/24《权限》v002** continuous causal acting — see [explainer-packaging.md](explainer-packaging.md). **Do NOT degenerate into flat dark-blue code-grid Canvas rounded rectangles, bare OA white form mockups, or cross-project copied 7-sticker packs** (`CE-06`, `JE-01`). Do not restyle authentic product UI into fabricated evidence; whenever an explanatory B-roll shot depicts mocked/miniature product or software UI (ERP/Excel tables, Feishu/WeChat/Slack threads, approval modals, notifications, terminals, receipts/stamps, dashboards, or cursor demos), read `~/.codex/skills/stageshow/SKILL.md` + `references/{framing,craft,motion,verify}.md` first and follow the `stageshow` rules in [explainer-packaging.md](explainer-packaging.md#产品-ui-与光标演示stageshow-触发与执行规则).

## Cards must be editable scenes

Show actual first/result states, source claim, viewer takeaway, action, props, camera, post labels, entry/exit match and planned usable interval. Keep review labels outside clean inputs.

Reuse the visual bible and only approved library entries. A directory existing does not approve every outfit/expression. Do not revive legacy sketch/particle styles.

Humor should reinforce the source: blind efficiency, literal metaphor, scale mismatch or delayed reaction. One mechanism per beat with enough setup/payoff time; no universal 1–2 second joke length or arbitrary memes.

Read `minimax-h3-video-creator/references/director-prompts.md` for causal examples, endpoint prompts, semantic repair and continuous clip QA. It is the single prompt source; do not maintain another copy here.

## A/B transition grammar

Choose a visible match: gesture, screen direction, object, texture, foreground occlusion, paper edge or pencil line. Design it in the card and validate the actual assembled cut. An isolated exit frame is insufficient.

Do not force generated transitions where a straight cut, sound bridge or restrained graphic is clearer. Protect face, gesture and caption safe areas in mixed layouts.
