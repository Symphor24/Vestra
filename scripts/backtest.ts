// Usage: npm run backtest (after npm run history) — tunes goal models on seasons up to 2022 and judges them once
// on 2023+ against closing odds: accuracy (log-loss), then value bets by odds band. Offline: no database, no API.
import { readdirSync, readFileSync } from "node:fs";
import { parseHistory } from "./lib/history.ts";
import { ewmaPredictions, logLoss, mix, pValue, roi, seasonPredictions, valueBets, type Bet, type Params, type Prediction } from "./lib/backtest.ts";

const DIR = "data/history";
const LAST_TRAIN_SEASON = 2022;

const matches = readdirSync(DIR).flatMap((f) => {
  const [file, season] = f.replace(".csv", "").split("_");
  return parseHistory(readFileSync(`${DIR}/${f}`, "utf8"), file, season ? Number(season) : undefined);
});
const train = (p: Prediction) => p.match.season <= LAST_TRAIN_SEASON;
const split = (ps: Prediction[]) => ({ train: ps.filter(train), test: ps.filter((p) => !train(p)) });
const r3 = (x: number) => +x.toFixed(4);

// 1. Model parameters, chosen on the training seasons only.
const grid: Params[] = [10, 20, 40, 80].flatMap((halfLife) => [0, 0.5, 1].map((shotsWeight) => ({ halfLife, shotsWeight })));
const tuned = grid
  .map((params) => ({ params, preds: ewmaPredictions(matches, params) }))
  .map((x) => ({ ...x, loss: logLoss(split(x.preds).train, (p) => p.model) }))
  .sort((a, b) => a.loss - b.loss);
const best = tuned[0];
console.log("Réglages testés (log-loss sur 2012–2022, plus bas = meilleur) :");
console.table(tuned.map((t) => ({ "demi-vie": t.params.halfLife, "poids tirs cadrés": t.params.shotsWeight, "log-loss": r3(t.loss) })));

// 2. Share of the model in a market/model blend, also chosen on training seasons.
const weights = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5];
const pickWeight = (ps: Prediction[]) => weights.map((w) => ({ w, loss: logLoss(ps, (p) => mix(p.market, p.model, w)) })).sort((a, b) => a.loss - b.loss)[0].w;
const models = { "nouveau (Elo de buts)": split(best.preds), "actuel Vestra (saison)": split(seasonPredictions(matches)) };

console.log("\nPrécision sur 2023–2026 (jamais vu pendant le réglage) :");
const accuracy = Object.entries(models).map(([name, s]) => {
  const w = pickWeight(s.train);
  return {
    modèle: name, matchs: s.test.length, "log-loss marché": r3(logLoss(s.test, (p) => p.market)), "log-loss modèle": r3(logLoss(s.test, (p) => p.model)),
    "poids optimal du modèle": w, "log-loss mélange": r3(logLoss(s.test, (p) => mix(p.market, p.model, w))),
  };
});
console.table(accuracy);

// 3. Value bets on the test seasons: the model's own probabilities against closing odds, by odds band.
const bands: [string, (o: number) => boolean][] = [
  ["toutes cotes", () => true], ["favoris (< 2)", (o) => o < 2], ["moyennes (2–4)", (o) => o >= 2 && o < 4], ["outsiders (≥ 4)", (o) => o >= 4],
];
const row = (label: string, band: string, bets: Bet[]) => ({
  modèle: label, cotes: band, paris: bets.length, "gagnés %": bets.length ? +(100 * bets.filter((b) => b.won).length / bets.length).toFixed(1) : 0,
  "cote moy.": bets.length ? +(bets.reduce((s, b) => s + b.odds, 0) / bets.length).toFixed(2) : 0, "ROI %": +(100 * roi(bets)).toFixed(1), "p hasard": +pValue(bets).toFixed(3),
});
for (const edge of [0.05, 0.1, 0.2]) {
  console.log(`\nParis « à valeur » sur 2023–2026 : modèle × cote > 1 + ${edge * 100} % (cotes de clôture) :`);
  console.table(Object.entries(models).flatMap(([name, s]) => bands.map(([band, f]) => row(name, band, valueBets(s.test, (p) => p.model, edge, f)))));
}

// 4. Over 2.5 goals (main leagues only: the others have no closing totals).
const totals = models["nouveau (Elo de buts)"].test.filter((p) => p.marketOver25 !== null);
const totalBets = (edge: number): Bet[] =>
  totals.flatMap((p) => {
    const m = p.match;
    const won = m.homeGoals + m.awayGoals > 2.5;
    return [
      { odds: m.closingOver25!, model: p.modelOver25, won, market: p.marketOver25! },
      { odds: m.closingUnder25!, model: 1 - p.modelOver25, won: !won, market: 1 - p.marketOver25! },
    ].filter((b) => b.model * b.odds - 1 > edge).slice(0, 1).map((b) => ({ odds: b.odds, won: b.won, marketProbability: b.market }));
  });
console.log("\nPlus/moins de 2,5 buts sur 2023–2026 (nouveau modèle) :");
console.table([0.05, 0.1, 0.2].map((e) => row("nouveau", `seuil ${e * 100} %`, totalBets(e))));
console.log(`\nRéglage retenu : demi-vie ${best.params.halfLife} matchs, poids des tirs cadrés ${best.params.shotsWeight}.`);
