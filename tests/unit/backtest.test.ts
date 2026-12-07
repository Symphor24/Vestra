import { describe, expect, it } from "vitest";
import { devig, ewmaPredictions, pValue, roi, valueBets, WARMUP, type Prediction } from "../../scripts/lib/backtest";
import type { HistMatch } from "../../scripts/lib/history";

const game = (i: number, home: string, away: string, hg: number, ag: number): HistMatch => ({
  file: "T", season: 2020, date: `2020-01-${String(1 + Math.floor(i / 2)).padStart(2, "0")}`, home, away, homeGoals: hg, awayGoals: ag,
  homeShotsOn: null, awayShotsOn: null, closing: { home: 2.5, draw: 3.2, away: 2.9 }, closingOver25: null, closingUnder25: null,
});

describe("ewmaPredictions", () => {
  // Strong always beats Weak 3-0, home or away; the other two draw.
  const games = Array.from({ length: 30 }, (_, i) =>
    i % 2 ? game(i, "Mid", "Other", 1, 1) : i % 4 ? game(i, "Weak", "Strong", 0, 3) : game(i, "Strong", "Weak", 3, 0));

  it("predicts nothing before both teams have played the warm-up", () => {
    const preds = ewmaPredictions(games, { halfLife: 10, shotsWeight: 0 });
    for (const p of preds) expect(games.indexOf(p.match)).toBeGreaterThanOrEqual(2 * WARMUP);
  });

  it("learns who is stronger from results only, without seeing the match it predicts", () => {
    const preds = ewmaPredictions(games, { halfLife: 10, shotsWeight: 0 });
    const last = preds.findLast((p) => p.match.home === "Weak")!;
    expect(last.model.away).toBeGreaterThan(0.6);
    expect(last.model.home + last.model.draw + last.model.away).toBeCloseTo(1, 6);
  });
});

it("devig removes the margin proportionally", () => {
  const p = devig({ home: 2, draw: 3.5, away: 4 });
  expect(p.home + p.draw + p.away).toBeCloseTo(1, 10);
  expect(p.home).toBeGreaterThan(p.away);
});

describe("value bets", () => {
  const pred = (model: [number, number, number], result: [number, number]): Prediction => ({
    match: { ...game(0, "A", "B", ...result), closing: { home: 2, draw: 3.5, away: 4 } },
    market: devig({ home: 2, draw: 3.5, away: 4 }), model: { home: model[0], draw: model[1], away: model[2] }, modelOver25: 0.5, marketOver25: null,
  });

  it("takes the single largest edge above the threshold, filtered by odds", () => {
    const p = pred([0.4, 0.25, 0.35], [0, 2]); // EVs: home -20 %, draw -12.5 %, away +40 %
    expect(valueBets([p], (x) => x.model, 0.05)).toEqual([{ odds: 4, won: true, marketProbability: p.market.away }]);
    expect(valueBets([p], (x) => x.model, 0.05, (o) => o < 2)).toEqual([]);
  });

  it("ROI and the chance of luck", () => {
    expect(roi([{ odds: 4, won: true, marketProbability: 0.2 }, { odds: 4, won: false, marketProbability: 0.2 }])).toBe(1);
    const sure = Array.from({ length: 50 }, () => ({ odds: 2, won: true, marketProbability: 0.5 }));
    expect(pValue(sure, 500)).toBeLessThan(0.01);
    expect(pValue(sure.map((b) => ({ ...b, won: false })), 500)).toBe(1);
  });
});
