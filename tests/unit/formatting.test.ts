import { describe, expect, it } from "vitest";
import { probabilityText } from "../../src/lib/formatting";

describe("probabilityText", () => {
  it("keeps one decimal from 0.1 % up, and two significant digits with the odds against below", () => {
    expect(probabilityText(0.164)).toBe("16,4 %");
    expect(probabilityText(0.000578)).toBe("0,058 % (1 sur 1 700)");
    expect(probabilityText(0.000084)).toBe("0,0084 % (1 sur 12 000)");
  });
});
