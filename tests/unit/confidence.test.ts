import { describe, expect, it } from "vitest";
import { confidence, expectedTotal, MIN_CONFIDENCE, type MatchContext, type TeamContext, type VenueRecord } from "../../src/lib/combos/confidence";

const rec = (played: number, win: number, draw: number, gf: number, ga: number): VenueRecord => ({ played, win, draw, lose: played - win - draw, goalsFor: gf, goalsAgainst: ga });
const team = (over: Partial<TeamContext> = {}): TeamContext => ({
  rank: 10, points: 20, tableSize: 18, form: "WDLWD",
  all: rec(14, 5, 5, 18, 18), home: rec(7, 3, 2, 10, 8), away: rec(7, 2, 3, 8, 10),
  missing: 0, europeNearby: false, ...over,
});
// Leader unbeaten at home against the second-to-last.
const strong = team({ rank: 1, points: 36, form: "WWWDW", all: rec(14, 11, 3, 34, 9), home: rec(7, 6, 1, 20, 3), away: rec(7, 5, 2, 14, 6) });
const weak = team({ rank: 17, points: 9, form: "LLDLL", all: rec(14, 2, 3, 9, 30), home: rec(7, 2, 2, 6, 12), away: rec(7, 0, 1, 3, 18) });
const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({ home: strong, away: weak, derby: false, h2h: [], ...over });

describe("confidence", () => {
  it("rates a clear home favourite above the threshold", () => {
    const r = confidence("h2h", "home", 0.75, ctx());
    expect(r.score).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
    expect(r.reasons).toContain("invaincu à domicile");
  });

  it("rates the underdog low", () => {
    expect(confidence("h2h", "away", 0.1, ctx()).score).toBeLessThan(30);
  });

  it("penalises absentees, European fixtures and derbies", () => {
    const base = confidence("double_chance", "1X", 0.9, ctx()).score;
    const tired = confidence("double_chance", "1X", 0.9, ctx({ home: { ...strong, missing: 5, europeNearby: true }, derby: true }));
    expect(tired.score).toBeLessThan(MIN_CONFIDENCE);
    expect(base - tired.score).toBeGreaterThanOrEqual(40);
    expect(tired.reasons).toEqual(expect.arrayContaining(["5 absents", "match européen à moins de 4 jours", "derby"]));
  });

  it("requires expected goals above 2.8 for over 2.5", () => {
    const low = ctx({ home: team(), away: team() }); // 18 goals for/against in 14 games each
    expect(expectedTotal(low)).toBeLessThan(2.8);
    expect(confidence("totals_2.5", "over", 0.6, low).score).toBe(0);
    const high = ctx({ home: { ...strong, home: rec(7, 6, 1, 25, 6) }, away: { ...weak, away: rec(7, 0, 1, 6, 22) } });
    expect(expectedTotal(high)).toBeGreaterThan(2.8);
    expect(confidence("totals_2.5", "over", 0.6, high).score).toBeGreaterThan(0);
  });

  it("uses head-to-head goals for totals", () => {
    const high = ctx({ home: { ...strong, home: rec(7, 6, 1, 25, 6) }, away: { ...weak, away: rec(7, 0, 1, 6, 22) } });
    const goals = confidence("totals_1.5", "over", 0.8, { ...high, h2h: [{ for: 3, against: 1 }, { for: 2, against: 2 }, { for: 4, against: 0 }] }).score;
    const dry = confidence("totals_1.5", "over", 0.8, { ...high, h2h: [{ for: 0, against: 0 }, { for: 1, against: 0 }, { for: 0, against: 1 }] }).score;
    expect(goals - dry).toBe(20);
  });

  it("never proposes draws, 12, both-teams-to-score or a too-young season", () => {
    expect(confidence("h2h", "draw", 0.3, ctx()).score).toBe(0);
    expect(confidence("double_chance", "12", 0.8, ctx()).score).toBe(0);
    expect(confidence("btts", "yes", 0.6, ctx()).score).toBe(0);
    expect(confidence("h2h", "home", 0.8, ctx({ away: { ...weak, all: rec(4, 0, 0, 1, 9) } })).score).toBe(0);
  });

  it("stays within 0–100", () => {
    const s = confidence("double_chance", "1X", 0.99, ctx({ h2h: [{ for: 3, against: 0 }, { for: 2, against: 0 }, { for: 1, against: 0 }] })).score;
    expect(s).toBeLessThanOrEqual(100);
    expect(confidence("h2h", "away", 0.01, ctx({ derby: true, away: { ...weak, missing: 6, europeNearby: true } })).score).toBe(0);
  });
});
