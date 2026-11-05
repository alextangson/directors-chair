/**
 * 工作台图标（数据页规格 §N.81）：自己画的单色细线条内联 SVG，不引图标库（DESIGN.md §8）。
 * 24×24 画布、stroke = currentColor、1.6 线宽；默认 16px，行内小号 14px。装饰性图标一律 aria-hidden，
 * 要让读屏念出来的意思放在外层按钮的 aria-label / title 上。平台标志不在这里，用 pipeline-glyphs 的 PGlyph。
 */
const PATHS = {
  /** 播放 / 播放量 */
  play: <><circle cx="12" cy="12" r="9" /><path d="M10 8.5v7l6-3.5z" /></>,
  /** 2 秒跳出 */
  exit: <><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" /><path d="M9 16l-4-4 4-4" /><path d="M5 12h10" /></>,
  /** 5 秒完播 */
  timer: <><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2" /><path d="M10 2h4" /></>,
  /** 收藏 */
  bookmark: <path d="M6 4h12v17l-6-4-6 4z" />,
  /** 转发 */
  share: <><path d="M14 5l6 6-6 6" /><path d="M20 11H10a6 6 0 0 0-6 6v2" /></>,
  /** 涨粉 */
  userPlus: <><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0" /><path d="M19 8v6M16 11h6" /></>,
  /** 31 岁+（老板向观众） */
  boss: <><circle cx="12" cy="7" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /><path d="M12 13l-1.5 3 1.5 4 1.5-4z" /></>,
  /** 私信线索 / 对话 */
  chat: <><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9.5h8M8 12.5h5" /></>,
  /** 多轮放量 */
  rocket: <><path d="M12 3c4 2 6 6 5 11l-3 3h-4l-3-3c-1-5 1-9 5-11z" /><circle cx="12" cy="10" r="2" /><path d="M8 17l-3 4M16 17l3 4" /></>,
  /** 加推一档 / 在涨 */
  trendUp: <><path d="M5 17l6-6 4 4 5-6" /><path d="M15 9h5v5" /></>,
  /** 卡在测试池 */
  box: <><rect x="4" y="6" width="16" height="13" rx="2" /><path d="M4 10h16" /></>,
  /** 数据停了 */
  pause: <><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></>,
  /** 还在测 */
  hourglass: <path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9" />,
  /** 数据还没回来 / 没有同龄读数 */
  cloudOff: <><path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.3-1.5A4.5 4.5 0 0 1 18 18z" /><path d="M4 4l16 16" /></>,
  /** 必须处理的提醒 */
  warn: <><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></>,
  /** 口径 / 说明（悬停看） */
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></>,
  /** 行尾更多操作 */
  dots: <path d="M6 12h.5M12 12h.5M18 12h.5" strokeWidth={3} />,
  /** 支柱标签 */
  tag: <><path d="M3 12V4h8l10 10-8 8z" /><circle cx="7.5" cy="8.5" r="1.2" /></>,
  /** 手填 / 编辑 */
  pen: <path d="M4 20l4-1 11-11-3-3L5 16z" />,
  /** 问总编辑 */
  spark: <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
  /** 复盘 */
  book: <><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5" /></>,
  /** 写法实验 */
  flask: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3" />,
  /** 预测账本 / 目标 */
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  /** 全部作品 / 列表 */
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.5M4 12h.5M4 18h.5" />,
  /** 粉丝 */
  users: <><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0 1 14 0" /><path d="M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3" /></>,
  /** 重抓 / 刷新 */
  refresh: <><path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" /><path d="M4 3v5h5" /><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" /><path d="M20 21v-5h-5" /></>,
  /** 打开外部后台 */
  external: <><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>,
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon(props: { name: IconName; size?: 14 | 16; className?: string }) {
  const size = props.size ?? 16;
  return (
    <svg className={"ic" + (props.className ? " " + props.className : "")} width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[props.name]}
    </svg>
  );
}
