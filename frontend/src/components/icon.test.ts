/** 工作台图标（数据页规格 §N.81）：每个名字都出内嵌单色 svg、对读屏隐藏、不引外部地址 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICON_NAMES, Icon } from "./Icon";

describe("Icon", () => {
  it("每个图标都是 currentColor 描边的内嵌 svg，aria-hidden，不含外部地址", () => {
    expect(ICON_NAMES.length).toBeGreaterThan(20);
    for (const name of ICON_NAMES) {
      const html = renderToStaticMarkup(createElement(Icon, { name }));
      expect(html).toMatch(/^<svg class="ic"/);
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toMatch(/https?:|xlink:href|<image/);
    }
  });
  it("默认 16px，可选 14px；额外 class 跟在 ic 后面", () => {
    expect(renderToStaticMarkup(createElement(Icon, { name: "info" }))).toContain('width="16"');
    expect(renderToStaticMarkup(createElement(Icon, { name: "info", size: 14, className: "x" }))).toMatch(/class="ic x"[^>]*width="14"/);
  });
});
