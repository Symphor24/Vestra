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
  const tickets = scoredTickets(day);
  const byTier = new Map(tickets.map((t) => [t.tier, t]));

  it("keeps tiers up to ~100 strict, so it leaves out what solid legs cannot reach", () => {
    for (const t of tickets.filter((x) => x.tier <= 100)) expect(t.legs.every((l) => l.confidence! >= MIN_CONFIDENCE)).toBe(true);
    expect(byTier.has(20)).toBe(true); // 1.25^14 ≈ 22.7
    expect(byTier.has(100)).toBe(false); // 1.25^15 ≈ 28 at most
  });

  it("always builds the big tiers by lowering the bar, and never features them", () => {
    for (const tier of [500, 1000, 5000, 20000] as const) expect(byTier.get(tier)?.featured).toBe(false);
    expect(byTier.get(20000)!.legs.some((l) => l.confidence === 40)).toBe(true);
  });

  it("leaves out legs below the last step (draws, both teams to score: 0)", () => {
    const zero = day.map((s) => (s.market === "h2h" ? { ...s, confidence: 0 } : s));
    expect(scoredTickets(zero).some((t) => t.tier >= 500)).toBe(false);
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
