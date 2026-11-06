/** 数字缩写（数据页规格 §N.83）：≥10,000 写「1.2万」（整数不带 .0），<10,000 用千分位；精确值放 title 里。 */
export function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) < 10_000) return Math.round(n).toLocaleString("zh-CN");
  const wan = Math.round((n / 10_000) * 10) / 10;
  return `${Number.isInteger(wan) ? wan.toFixed(0) : wan.toFixed(1)}万`;
}

/** 悬停用的精确值 */
export const fmtExact = (n: number): string => (Number.isFinite(n) ? Math.round(n).toLocaleString("zh-CN") : "—");
