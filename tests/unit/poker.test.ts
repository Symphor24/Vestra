import { describe, expect, it } from "vitest";
import { classicPokerLegs, POKER_MIN_CONFIDENCE } from "../../scripts/lib/poker";
import { confirms } from "../../scripts/lib/specials";
import { generatePokerDay, generateSpecialTickets, generateWeek, legScore, oneMatchPerTeam, POKER_TIERS, WEEK_BIG_TIERS, WEEK_MAX_LEGS, WEEK_TIERS, type PokerSelection, type Selection } from "../../src/lib/combos/tiers";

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

  it("only builds the poker tiers, one leg per match, mixing special and classic legs", () => {
    const pool = ids(12, "m").map((m, i) =>
      i % 2 ? leg(m, 4.5, 0.2, { market: "corners", pick: "over", label: `Plus de 10,5 corners ${m}` }) : leg(m, 3.8, 0.24));
    const tickets = generatePokerDay(pool);
    expect(tickets.length).toBeGreaterThan(0);
    for (const t of tickets) {
      expect(POKER_TIERS).toContain(t.tier);
      expect(new Set(t.legs.map((l) => l.matchId)).size).toBe(t.legs.length);
    }
    expect(tickets.flatMap((t) => t.legs).some((l) => l.market === "corners")).toBe(true);
  });

  it("goes past ten legs when the legs are short", () => {
    // Thirty matches at 1.60 to 1.80: ~1 000 takes 12 to 14 of them.
    const pool = ids(30, "s").map((m, i) => leg(m, 1.6 + (i % 3) / 10, 0.95 / (1.6 + (i % 3) / 10)));
    const t = generatePokerDay(pool).find((x) => x.tier === 1000)!;
    expect(t.legs.length).toBeGreaterThan(10);
  });
});

describe("generateSpecialTickets", () => {
  it("reaches the tiers with as many matches as they need, one leg per match, never featured", () => {
    // Fourteen corners legs at 1.50: ~100 needs 11 of them, past the poker cap.
    const pool = ids(14, "m").map((m) => leg(m, 1.5, 0.62, { market: "corners", pick: "over", confidence: 80, label: `Plus de 8,5 corners ${m}` }));
    const tickets = generateSpecialTickets(pool);
    // ~50 falls between 1.50⁹ and 1.50¹⁰; ~100 (1.50¹¹) needs selections already in the smaller tickets.
    expect(tickets.map((t) => t.tier)).toEqual([2, 5, 10, 20, 100]);
    expect(Math.max(...tickets.map((t) => t.legs.length))).toBeGreaterThan(10);
    for (const t of tickets) expect(new Set(t.legs.map((l) => l.matchId)).size).toBe(t.legs.length);
    expect(tickets.some((t) => t.featured)).toBe(false);
  });

  it("leaves out near-certain legs and legs under 75", () => {
    const pool = [leg("a", 1.05, 0.93, { confidence: 100 }), leg("b", 1.45, 0.66, { confidence: 80 }), leg("c", 1.3, 0.74, { confidence: 80 }), leg("d", 1.35, 0.7, { confidence: 74 })];
    expect(generateSpecialTickets(pool).flatMap((t) => t.legs.map((l) => l.matchId))).toEqual(["b", "c"]);
  });
});

describe("classicPokerLegs", () => {
  const s = (market: Selection["market"], odds: number, confidence: number): Selection =>
    leg("x", odds, 1 / odds, { market, confidence }) as Selection;

  it("keeps legs from the poker score up", () => {
    expect(classicPokerLegs([s("totals_3.5", 5, POKER_MIN_CONFIDENCE)])).toHaveLength(1);
    expect(classicPokerLegs([s("totals_3.5", 5, POKER_MIN_CONFIDENCE - 1)])).toHaveLength(0);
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

describe("generateWeek", () => {
  const scored = (match: string, odds: number, confidence: number, teams?: [string, string], day = 8): Selection =>
    leg(match, odds, 0.95 / odds, { market: "h2h", pick: "home", confidence, kickoffAt: `2026-12-${String(day).padStart(2, "0")}T20:00:00Z`, ...(teams && { teamIds: teams }) }) as Selection;

  it("keeps each team's best match only", () => {
    const pool = [scored("a", 1.5, 90, ["psg", "x"]), scored("b", 1.5, 80, ["psg", "y"], 12), scored("c", 1.5, 80, ["z", "w"])];
    expect(new Set(oneMatchPerTeam(pool, legScore).map((s) => s.matchId))).toEqual(new Set(["a", "c"]));
  });

  it("uses 75+ legs only at every tier, 14 legs at most, never featured", () => {
    // Twenty matches over the week: solid legs at 1.30 to 1.50, weaker ones (65) at 1.90.
    const pool = Array.from({ length: 20 }, (_, i) => [scored(`s${i}`, 1.3 + (i % 3) / 10, 80, undefined, 8 + (i % 7)), scored(`w${i}`, 1.9, 65, undefined, 8 + (i % 7))]).flat();
    const tickets = generateWeek(pool, 75);
    // 1.50¹⁴ ≈ 292: ~500 and ~2 000 are out of reach of the solid legs, so not offered.
    expect(tickets.map((t) => t.tier)).toEqual([...WEEK_TIERS]);
    expect(tickets.every((t) => t.legs.every((l) => l.confidence! >= 75) && t.legs.length <= WEEK_MAX_LEGS && !t.featured)).toBe(true);
    // Longer solid legs reach them.
    const long = Array.from({ length: 20 }, (_, i) => scored(`l${i}`, 1.6 + (i % 3) / 10, 80, undefined, 8 + (i % 7)));
    expect(generateWeek(long, 75).map((t) => t.tier)).toEqual(expect.arrayContaining([...WEEK_BIG_TIERS]));
  });
});
