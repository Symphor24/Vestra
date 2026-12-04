import { describe, expect, it } from "vitest";
import { overUnderLines, samePlayer } from "../../scripts/lib/specials";
import { lineConfidence, scorerConfidence, SPECIAL_MIN_CONFIDENCE, type PlayerGame, type StatLine } from "../../src/lib/specials/confidence";
import { specialLabel } from "../../src/lib/specials/markets";
import { settleSpecial } from "../../src/lib/specials/settle";

const games = (n: number, f: number, a: number, home: boolean): StatLine[] => Array.from({ length: n }, () => ({ for: f, against: a, home }));

describe("lineConfidence", () => {
  // Home side wins ~7 corners at home and concedes 4; away side wins 5 and concedes 6 away: ~11 expected.
  const home = games(10, 7, 4, true), away = games(10, 5, 6, false);

  it("keeps an over well below the expected total", () => {
    const r = lineConfidence("corners", "over", 8.5, 0.6, home, away);
    expect(r.score).toBeGreaterThanOrEqual(SPECIAL_MIN_CONFIDENCE);
    expect(r.reasons[0]).toBe("11,0 attendus");
  });

  it("refuses a line the expected total does not clear, and too short a history", () => {
    expect(lineConfidence("corners", "over", 11.5, 0.5, home, away).score).toBe(0);
    expect(lineConfidence("corners", "under", 8.5, 0.4, home, away).score).toBe(0);
    expect(lineConfidence("corners", "over", 8.5, 0.6, home.slice(0, 4), away)).toEqual({ score: 0, reasons: ["historique insuffisant"] });
  });

  it("prefers the side's matches at its venue when there are enough", () => {
    const mixed = [...games(5, 9, 3, true), ...games(5, 3, 9, false)];
    const atHome = lineConfidence("corners", "over", 9.5, 0.5, mixed, away);
    expect(atHome.reasons[0]).toBe("11,5 attendus"); // (9 + 6) / 2 + (5 + 3) / 2
  });

  it("counts the fouls for cards", () => {
    const h = games(10, 2.5, 2, true), a = games(10, 2.5, 2.5, false);
    const calm = lineConfidence("cards", "over", 3.5, 0.6, h, a, 18).score;
    const rough = lineConfidence("cards", "over", 3.5, 0.6, h, a, 26);
    expect(rough.score - calm).toBe(5);
    expect(rough.reasons).toContain("26,0 fautes par match");
  });
});

describe("scorerConfidence", () => {
  const striker: PlayerGame[] = Array.from({ length: 10 }, (_, i) => ({ minutes: 90, substitute: false, goals: i % 2 ? 1 : 0, shotsOn: 2 }));

  it("keeps an elite scorer only: one goal every other game is not enough", () => {
    expect(scorerConfidence(1 / 1.9, striker, 2.2, false).score).toBe(72);
    const elite = striker.map((g, i) => ({ ...g, goals: i % 5 === 4 ? 0 : i % 3 ? 1 : 2 }));
    const r = scorerConfidence(1 / 1.6, elite, 2.2, false);
    expect(r.score).toBeGreaterThanOrEqual(SPECIAL_MIN_CONFIDENCE);
    expect(r.reasons[0]).toBe("11 buts en 10 matchs");
  });

  it("excludes an injured, rotated or unknown player", () => {
    expect(scorerConfidence(0.5, striker, 2, true).score).toBe(0);
    const benched = striker.map((g, i) => (i < 2 ? { ...g, substitute: true } : g));
    expect(scorerConfidence(0.5, benched, 2, false).reasons).toEqual(["titularisation incertaine"]);
    expect(scorerConfidence(0.5, striker.slice(0, 4), 2, false).score).toBe(0);
  });

  it("does not invent the opponent's defence when unknown", () => {
    expect(scorerConfidence(0.5, striker, null, false).score).toBeLessThan(scorerConfidence(0.5, striker, 2, false).score);
  });
});

describe("settleSpecial", () => {
  const totals = { corners: 9, cards: 4, offsides: null, shots_on_target: 8 };
  it("settles totals and waits for missing figures", () => {
    expect(settleSpecial({ market: "corners", pick: "over", line: 8.5 }, "finished", totals)).toBe("won");
    expect(settleSpecial({ market: "cards", pick: "over", line: 4.5 }, "finished", totals)).toBe("lost");
    expect(settleSpecial({ market: "offsides", pick: "under", line: 3.5 }, "finished", totals)).toBe("pending");
    expect(settleSpecial({ market: "corners", pick: "over", line: 8.5 }, "scheduled", null)).toBe("pending");
    expect(settleSpecial({ market: "corners", pick: "over", line: 8.5 }, "postponed", null)).toBe("void");
  });

  it("settles scorers, void when the player did not play", () => {
    const sel = { market: "scorer" as const, pick: "yes" as const, line: null };
    expect(settleSpecial(sel, "finished", null, { minutes: 80, goals: 1 })).toBe("won");
    expect(settleSpecial(sel, "finished", null, { minutes: 80, goals: 0 })).toBe("lost");
    expect(settleSpecial(sel, "finished", null, { minutes: 0, goals: 0 })).toBe("void");
    expect(settleSpecial(sel, "finished", null, null)).toBe("void");
    expect(settleSpecial(sel, "finished", null, undefined)).toBe("pending");
  });
});

describe("odds parsing", () => {
  it("keeps complete half lines only", () => {
    const v = [["Over 9.5", "1.67"], ["Under 9.5", "2.10"], ["Over 10", "1.92"], ["Under 10", "1.80"], ["Over 8.5", "1.40"]].map(([value, odd]) => ({ value, odd }));
    expect([...overUnderLines(v)]).toEqual([[9.5, { over: 1.67, under: 2.1 }]]);
  });

  it("matches bookmaker and API player names", () => {
    expect(samePlayer("Bruno Fernandes", "B. Fernandes")).toBe(true);
    expect(samePlayer("Vinícius Júnior", "Vinicius Junior")).toBe(true);
    expect(samePlayer("Bruno Fernandes", "Bernardo Silva")).toBe(false);
    expect(samePlayer("Bruno Fernandes", "R. Fernandes")).toBe(false);
  });

  it("labels selections", () => {
    expect(specialLabel("corners", "over", 8.5, null)).toBe("Plus de 8,5 corners");
    expect(specialLabel("scorer", "yes", null, "Erling Haaland")).toBe("Buteur : Erling Haaland");
  });
});
