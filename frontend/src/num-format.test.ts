import { describe, expect, it } from "vitest";
import { fmtCompact, fmtExact } from "./num-format";

describe("fmtCompact（§N.83）", () => {
  it("万以下用千分位，万以上一位小数、整数不带 .0", () => {
    expect(fmtCompact(0)).toBe("0");
    expect(fmtCompact(9_419)).toBe("9,419");
    expect(fmtCompact(9_999)).toBe("9,999");
    expect(fmtCompact(10_000)).toBe("1万");
    expect(fmtCompact(11_165)).toBe("1.1万");
    expect(fmtCompact(108_535)).toBe("10.9万");
    expect(fmtCompact(1_000_000)).toBe("100万");
  });
  it("坏值写破折号；精确值千分位", () => {
    expect(fmtCompact(NaN)).toBe("—");
    expect(fmtExact(108_535)).toBe("108,535");
  });
});
