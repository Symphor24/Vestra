import { describe, expect, it } from "vitest";
import { scoredTickets } from "../../scripts/lib/combos";
import { MIN_CONFIDENCE } from "../../src/lib/combos/confidence";
import { minConfidence } from "../../src/lib/combos/display";
import type { Selection } from "../../src/lib/combos/tiers";

// 20 matches, each with a solid short price (85/100 at 1.25) and a riskier one (40/100 at 2.10).
const leg = (i: number, market: Selection["market"], pick: string, odds: number, probability: number, confidence: number): Selection => ({
  matchId: `m${String(i).padStart(2, "0")}`, teamIds: [`h${i}`, `a${i}`], kickoffAt: "2026-12-05T15:00:00Z", market, pick, odds, probability,
  confidence, observedAt: "2026-12-04T13:00:00Z", dropped: false, label: `${market} ${pick}`, matchLabel: `H${i} – A${i}`,
});
const day = Array.from({ length: 20 }, (_, i) => [leg(i, "totals_1.5", "over", 1.25, 0.78, 85), leg(i, "h2h", "home", 2.1, 0.45, 40)]).flat();

describe("scoredTickets", () => {
  it("only uses legs at MIN_CONFIDENCE or above, whatever the tier", () => {
    for (const t of scoredTickets(day)) expect(t.legs.every((l) => l.confidence! >= MIN_CONFIDENCE)).toBe(true);
  });

  it("leaves out a tier the solid legs cannot reach instead of lowering the bar", () => {
    // Five 1.25 legs make 3.05 at most: ~2 exists, ~5 and ~10 would need the 40/100 legs.
    expect(scoredTickets(day).map((t) => t.tier)).toEqual([2]);
  });
});

describe("minConfidence", () => {
  it("reads the lowest score from the rationales, null when one is missing", () => {
    const r = (c?: number) => ({ rationale: `Cote 1.20, probabilité selon le marché 80 %${c === undefined ? "" : `. Confiance ${c}/100 (derby)`}` });
    expect(minConfidence([r(88), r(62), r(91)])).toBe(62);
    expect(minConfidence([r(88), r()])).toBeNull();
    expect(minConfidence([])).toBeNull();
  });
});
