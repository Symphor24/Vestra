import { describe, expect, it } from "vitest";
import { classicPokerLegs, POKER_MAX_RESULT_ODDS, POKER_MIN_CONFIDENCE } from "../../scripts/lib/poker";
import { confirms } from "../../scripts/lib/specials";
import { generatePokerDay, POKER_MAX_LEGS, POKER_TIERS, type PokerSelection, type Selection } from "../../src/lib/combos/tiers";

const leg = (match: string, odds: number, probability: number, extra: Partial<PokerSelection> = {}): PokerSelection => ({
  matchId: match, teamIds: [`${match}h`, `${match}a`], kickoffAt: "2026-12-08T20:00:00Z", market: "totals_2.5", pick: "over",
  odds, probability, observedAt: "2026-12-07T13:00:00Z", dropped: false, label: `${match} ${odds}`, matchLabel: match, ...extra,
});
const ids = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

describe("generatePokerDay", () => {
  it("maximises the chance of the ticket: few long legs beat many short ones at the same total", () => {
    // ~1 000 as three 10.00 legs (5 % margin, P ≈ 8.6e-4) or four 5.60 legs (P ≈ 8.4e-4). The regular
    // search, which damps prices above 2.20, would take the four; poker takes the better chance.
    const pool = [...ids(3, "long").map((m) => leg(m, 10, 0.095)), ...ids(4, "mid").map((m) => leg(m, 5.6, 0.17))];
    const t = generatePokerDay(pool).find((x) => x.tier === 1000)!;
    expect(t.legs.map((l) => l.odds)).toEqual([10, 10, 10]);
  });

  it("only builds the poker tiers, within the leg cap, mixing special and classic legs", () => {
    const pool = ids(12, "m").map((m, i) =>
      i % 2 ? leg(m, 4.5, 0.2, { market: "corners", pick: "over", label: `Plus de 10,5 corners ${m}` }) : leg(m, 3.8, 0.24));
    const tickets = generatePokerDay(pool);
    expect(tickets.length).toBeGreaterThan(0);
    for (const t of tickets) {
      expect(POKER_TIERS).toContain(t.tier);
      expect(t.legs.length).toBeLessThanOrEqual(POKER_MAX_LEGS);
      expect(new Set(t.legs.map((l) => l.matchId)).size).toBe(t.legs.length);
    }
    expect(tickets.flatMap((t) => t.legs).some((l) => l.market === "corners")).toBe(true);
  });
});

describe("classicPokerLegs", () => {
  const s = (market: Selection["market"], odds: number, confidence: number): Selection =>
    leg("x", odds, 1 / odds, { market, confidence }) as Selection;

  it("keeps legs from the poker score up, without long-shot results", () => {
    expect(classicPokerLegs([s("totals_3.5", 5, POKER_MIN_CONFIDENCE)])).toHaveLength(1);
    expect(classicPokerLegs([s("totals_3.5", 5, POKER_MIN_CONFIDENCE - 1)])).toHaveLength(0);
    expect(classicPokerLegs([s("h2h", POKER_MAX_RESULT_ODDS, 80)])).toHaveLength(1);
    expect(classicPokerLegs([s("h2h", POKER_MAX_RESULT_ODDS + 0.5, 80), s("double_chance", 4.5, 80)])).toHaveLength(0);
  });
});

describe("confirms", () => {
  it("needs a positive score and a history rate at least the market's", () => {
    expect(confirms({ score: 40, reasons: [], rate: 0.5 }, 0.3)).toBe(true);
    expect(confirms({ score: 40, reasons: [], rate: 0.25 }, 0.3)).toBe(false);
    expect(confirms({ score: 0, reasons: [], rate: 0.9 }, 0.3)).toBe(false); // expected total on the wrong side, or no history
    expect(confirms({ score: 40, reasons: [] }, 0.3)).toBe(false);
  });
});
