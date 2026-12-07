import { describe, expect, it } from "vitest";
import type { MarketKey } from "@/lib/combos/markets";
import { buildTier, GENERATED_TIERS, generateDay, MAX_LEGS, MAX_USES, tierBand, TIERS, type Selection, type Tier } from "@/lib/combos/tiers";

function sel(
  matchId: string,
  market: MarketKey,
  pick: string,
  odds: number,
  probability: number,
  teams: [string, string] = [`${matchId}-h`, `${matchId}-a`],
  dropped = false,
): Selection {
  return {
    matchId,
    teamIds: teams,
    kickoffAt: "2026-10-26T15:00:00Z",
    market,
    pick,
    odds,
    probability,
    observedAt: "2026-10-25T13:15:00Z",
    dropped,
    label: `${market} ${pick}`,
    matchLabel: matchId,
  };
}

// Fixed-seed generator so the "random" cases are reproducible.
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const MARKETS: [MarketKey, string][] = [
  ["h2h", "home"], ["h2h", "draw"], ["h2h", "away"], ["double_chance", "1X"], ["double_chance", "12"],
  ["double_chance", "X2"], ["totals_1.5", "over"], ["totals_1.5", "under"], ["totals_2.5", "over"],
  ["totals_2.5", "under"], ["totals_3.5", "over"], ["totals_3.5", "under"], ["btts", "yes"], ["btts", "no"],
  ["h2h", "home-alt"],
];

function randomDay(seed: number, matches: number, perMatch: number, shareTeam = false): Selection[] {
  const r = rng(seed);
  const out: Selection[] = [];
  for (let m = 0; m < matches; m++) {
    const id = `m${String(m).padStart(2, "0")}`;
    // Optionally make the 3rd and last matches share a team with the first one.
    const teams: [string, string] =
      shareTeam && m === matches - 1 ? ["m00-h", `${id}-a`] : shareTeam && m === 2 ? [`${id}-h`, "m00-h"] : [`${id}-h`, `${id}-a`];
    for (let s = 0; s < perMatch; s++) {
      const odds = Math.round((1.08 + r() * 6) * 100) / 100;
      const [market, pick] = MARKETS[s];
      out.push(sel(id, market, pick, odds, (1 / odds) * (0.88 + r() * 0.1), teams));
    }
  }
  return out;
}

const product = (legs: Selection[], k: "odds" | "probability") => legs.reduce((p, l) => p * l[k], 1);
// Search weight: probability, cut by 2.2 / odds above 2.20.
const score = (legs: Selection[]) => legs.reduce((p, l) => p * l.probability * Math.min(1, 2.2 / l.odds), 1);

// Exhaustive reference: same constraints and tie rule as the spec, written independently.
function bruteForce(selections: Selection[], tier: Tier): number | null {
  const [lo, hi] = tierBand(tier);
  const byMatch = [...Map.groupBy(selections, (s) => s.matchId).values()];
  const best = new Map<number, number>(); // legs → best score
  const walk = (i: number, legs: Selection[]) => {
    if (i === byMatch.length) {
      const odds = product(legs, "odds");
      if (legs.length >= 2 && odds >= lo && odds <= hi) {
        const p = score(legs);
        if (p > (best.get(legs.length) ?? -1)) best.set(legs.length, p);
      }
      return;
    }
    walk(i + 1, legs);
    if (legs.length >= MAX_LEGS) return;
    for (const s of byMatch[i]) {
      if (legs.some((l) => l.teamIds.some((t) => s.teamIds.includes(t)))) continue;
      walk(i + 1, [...legs, s]);
    }
  };
  walk(0, []);
  if (best.size === 0) return null;
  const max = Math.max(...best.values());
  const legs = Math.min(...[...best].filter(([, p]) => p >= max * 0.99).map(([n]) => n));
  return best.get(legs)!;
}

describe("tier generator", () => {
  const day = randomDay(42, 12, 8, true);

  it("respects the band", () => {
    const tickets = generateDay(day);
    expect(tickets.length).toBeGreaterThan(0);
    for (const t of tickets) {
      const [lo, hi] = tierBand(t.tier);
      expect(t.totalOdds).toBeGreaterThanOrEqual(lo);
      expect(t.totalOdds).toBeLessThanOrEqual(hi);
      expect(t.totalOdds).toBeCloseTo(product(t.legs, "odds"), 9);
      expect(t.probability).toBeCloseTo(product(t.legs, "probability"), 12);
      expect(t.legs.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("one selection per match and no shared team", () => {
    for (const t of generateDay(day)) {
      for (let i = 0; i < t.legs.length; i++) {
        for (let j = i + 1; j < t.legs.length; j++) {
          expect(t.legs[i].matchId).not.toBe(t.legs[j].matchId);
          expect(t.legs[i].teamIds.filter((x) => t.legs[j].teamIds.includes(x))).toEqual([]);
        }
      }
    }
  });

  it("leaves an unreachable tier empty", () => {
    const small = ["a", "b", "c"].map((m) => sel(m, "h2h", "home", 1.3, 0.72));
    expect(buildTier(small, 100)).toBeNull();
    const tiers = generateDay(small).map((t) => t.tier);
    expect(tiers).toContain(2);
    expect(tiers).not.toContain(100);
  });

  it("finds the optimum on small cases", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const shareTeam = seed % 2 === 0;
      const small = randomDay(seed, 6, 4, shareTeam);
      for (const tier of TIERS) {
        const expected = bruteForce(small, tier);
        const legs = buildTier(small, tier);
        if (expected === null) expect(legs).toBeNull();
        else expect(score(legs!)).toBeCloseTo(expected, 9);
      }
    }
  });

  it("prefers fewer legs at equal probability", () => {
    const s = [
      sel("a", "h2h", "home", 2.2, 0.45),
      sel("b", "h2h", "home", 2.2, 0.45), // a+b: 4.84, 0.2025
      sel("c", "h2h", "home", 1.7, 0.5887),
      sel("d", "h2h", "home", 1.7, 0.5887),
      sel("e", "h2h", "home", 1.7, 0.5887), // c+d+e: 4.913, 0.20403 (less than 1 % above)
    ];
    expect(buildTier(s, 5)!.map((l) => l.matchId)).toEqual(["a", "b"]);
  });

  it("never exceeds the leg cap, even when more short legs would reach the band", () => {
    const s = Array.from({ length: 20 }, (_, i) => sel(`m${String(i).padStart(2, "0")}`, "h2h", "home", 1.5, 0.63));
    expect(buildTier(s, 10)).toBeNull(); // 1.5^5 ≈ 7.6: six legs would be needed
    expect(buildTier(s, 5)!.length).toBeLessThanOrEqual(MAX_LEGS);
  });

  it("generates the small tiers only, and spreads selections over the tickets", () => {
    const tickets = generateDay(day);
    expect(tickets.every((t) => GENERATED_TIERS.includes(t.tier))).toBe(true);
    const uses = new Map<string, number>();
    for (const l of tickets.flatMap((t) => t.legs)) uses.set(`${l.matchId}|${l.market}|${l.pick}`, (uses.get(`${l.matchId}|${l.market}|${l.pick}`) ?? 0) + 1);
    expect(Math.max(...uses.values())).toBeLessThanOrEqual(MAX_USES);
  });

  it("gives a later tier other legs once the best ones are used twice", () => {
    // Two outstanding legs (a, b) and ordinary ones. ~2 = a·b (1.96) and ~5 = a·b·c·d (5.02) both take them;
    // ~10 would otherwise be a + four 1.60 (9.17), but a is used up: the five ordinary legs (10.5) instead.
    const s = [sel("a", "h2h", "home", 1.4, 0.8), sel("b", "h2h", "home", 1.4, 0.8),
      ...["c", "d", "e", "f", "g"].map((m) => sel(m, "h2h", "home", 1.6, 0.58))];
    const [two, five, ten] = generateDay(s);
    expect(two.legs.map((l) => l.matchId)).toEqual(["a", "b"]);
    expect(five.legs.map((l) => l.matchId)).toEqual(["a", "b", "c", "d"]);
    expect(ten.legs.map((l) => l.matchId)).toEqual(["c", "d", "e", "f", "g"]);
  });

  it("is deterministic", () => {
    const r = rng(9);
    const shuffled = [...day].sort(() => r() - 0.5);
    expect(generateDay(shuffled)).toEqual(generateDay(day));
  });

  it("features the most probable small tiers with the drop bonus", () => {
    const build = (dropped: boolean) => [
      sel("m1", "h2h", "home", 1.4, Math.sqrt(0.4)),
      sel("m2", "h2h", "home", 1.4, Math.sqrt(0.4)), // tier 2: 0.40
      sel("m3", "btts", "yes", 2.2, Math.sqrt(0.37), undefined, dropped),
      sel("m4", "btts", "yes", 2.2, Math.sqrt(0.37), undefined, dropped), // tier 5: 0.37
      sel("m5", "totals_2.5", "over", 3.2, Math.sqrt(0.31)),
      sel("m6", "totals_2.5", "over", 3.2, Math.sqrt(0.31)), // tier 10: 0.31
    ];
    const featured = (s: Selection[]) => generateDay(s).filter((t) => t.featured).map((t) => t.tier).sort((a, b) => a - b);
    // No drop: 0.40, 0.37, then 0.31 ≥ 0.8 × 0.37 → three featured.
    expect(featured(build(false))).toEqual([2, 5, 10]);
    // Drops lift tier 5 to 0.407, ahead of tier 2 (0.40): the 3rd now needs 0.32 and tier 10 drops out.
    expect(featured(build(true))).toEqual([2, 5]);
  });

  it("runs fast", () => {
    const big = randomDay(1, 60, 15);
    // CPU time of this test process, not wall time: the suite runs files in parallel on a shared machine.
    const start = process.cpuUsage();
    const tickets = generateDay(big);
    const { user, system } = process.cpuUsage(start);
    // ~600 ms alone, up to ~1 050 ms while the other files run (CPU time inflates under contention):
    // the bound catches a blow-up of the search, not small variations.
    expect((user + system) / 1000).toBeLessThan(2000);
    expect(tickets.length).toBe(GENERATED_TIERS.length);
  });
});
