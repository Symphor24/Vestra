// Walk-forward goal models scored against closing odds (offline research, never used by the pipeline).
import { expectedGoals, modelProbabilities, type Result } from "../../src/lib/stats.ts";
import type { HistMatch } from "./history.ts";

export type Outcome = "home" | "draw" | "away";
export const OUTCOMES: Outcome[] = ["home", "draw", "away"];
export type Probs3 = Record<Outcome, number>;

export interface Prediction {
  match: HistMatch;
  /** Margin-free closing probabilities (proportional method). */
  market: Probs3;
  model: Probs3;
  /** Model probability of over 2.5 goals; market's when the file has the line. */
  modelOver25: number;
  marketOver25: number | null;
}

export interface Params {
  /** Matches after which an old result weighs half as much. */
  halfLife: number;
  /** Share of shots on target (converted to goals) in a team's output; 0 = goals only. */
  shotsWeight: number;
}

/** Ratings need this many matches of each team before their predictions count. */
export const WARMUP = 8;
/** Share of a rating's distance to average kept over the summer. */
const SEASON_CARRY = 0.75;

export const devig = (o: { home: number; draw: number; away: number }): Probs3 => {
  const s = 1 / o.home + 1 / o.draw + 1 / o.away;
  return { home: 1 / o.home / s, draw: 1 / o.draw / s, away: 1 / o.away / s };
};

const resultOf = (m: HistMatch): Outcome => (m.homeGoals > m.awayGoals ? "home" : m.homeGoals < m.awayGoals ? "away" : "draw");
export { resultOf };

interface Team { att: number; def: number; n: number; season: number }

/**
 * Multiplicative attack/defence ratings (λ = league venue average × attack × opposing defence), each nudged
 * towards what the last match showed with an exponential half-life. Matches are processed in date order and
 * each prediction is made before its own result is seen.
 */
export function ewmaPredictions(matches: HistMatch[], p: Params): Prediction[] {
  const out: Prediction[] = [];
  const alpha = 1 - 2 ** (-1 / p.halfLife);
  for (const league of groupByFile(matches)) {
    const teams = new Map<string, Team>();
    // League levels, slowly moving: goals per side and goals per shot on target.
    let homeAvg = 1.5, awayAvg = 1.2, goalsPerShot = 0.32;
    const lg = 1 / 300;
    const team = (name: string, season: number) => {
      let t = teams.get(name);
      // shortcut: a newcomer is usually a promoted side, so it starts below average; no promotion data to do better.
      if (!t) teams.set(name, (t = { att: 0.85, def: 1.15, n: 0, season }));
      if (t.season !== season) Object.assign(t, { att: 1 + SEASON_CARRY * (t.att - 1), def: 1 + SEASON_CARRY * (t.def - 1), season });
      return t;
    };
    for (const m of league) {
      const h = team(m.home, m.season), a = team(m.away, m.season);
      const xgH = homeAvg * h.att * a.def, xgA = awayAvg * a.att * h.def;
      if (m.closing && h.n >= WARMUP && a.n >= WARMUP) {
        const probs = modelProbabilities({ home: xgH, away: xgA });
        out.push({ match: m, market: devig(m.closing), model: probs.h2h as Probs3, modelOver25: probs["totals_2.5"].over, marketOver25: over25(m) });
      }
      const shots = m.homeShotsOn !== null && m.awayShotsOn !== null;
      const w = shots ? p.shotsWeight : 0;
      const outH = (1 - w) * m.homeGoals + w * goalsPerShot * (m.homeShotsOn ?? 0);
      const outA = (1 - w) * m.awayGoals + w * goalsPerShot * (m.awayShotsOn ?? 0);
      // Each side's attack against what this defence usually allows, and the other way round.
      const [ha, hd, aa, ad] = [outH / (homeAvg * a.def), outA / (awayAvg * a.att), outA / (awayAvg * h.def), outH / (homeAvg * h.att)];
      h.att += alpha * (ha - h.att);
      a.def += alpha * (ad - a.def);
      a.att += alpha * (aa - a.att);
      h.def += alpha * (hd - h.def);
      h.n++;
      a.n++;
      homeAvg += lg * (m.homeGoals - homeAvg);
      awayAvg += lg * (m.awayGoals - awayAvg);
      if (shots && m.homeShotsOn! + m.awayShotsOn! > 0) goalsPerShot += lg * ((m.homeGoals + m.awayGoals) / (m.homeShotsOn! + m.awayShotsOn!) - goalsPerShot);
    }
  }
  return out;
}

/** Vestra's current model (season-to-date Maher Poisson, src/lib/stats.ts) on the same matches. */
export function seasonPredictions(matches: HistMatch[]): Prediction[] {
  const out: Prediction[] = [];
  for (const league of groupByFile(matches)) {
    const ids = new Map<string, number>();
    const id = (n: string) => ids.get(n) ?? (ids.set(n, ids.size + 1), ids.size);
    let season = -1;
    let results: Result[] = [];
    for (const m of league) {
      if (m.season !== season) [season, results] = [m.season, []];
      const xg = m.closing ? expectedGoals(results, id(m.home), id(m.away)) : null;
      if (xg && m.closing) {
        const probs = modelProbabilities(xg);
        out.push({ match: m, market: devig(m.closing), model: probs.h2h as Probs3, modelOver25: probs["totals_2.5"].over, marketOver25: over25(m) });
      }
      results.push({ utcDate: m.date, homeId: id(m.home), awayId: id(m.away), homeGoals: m.homeGoals, awayGoals: m.awayGoals });
    }
  }
  return out;
}

function over25(m: HistMatch): number | null {
  if (!m.closingOver25 || !m.closingUnder25) return null;
  return 1 / m.closingOver25 / (1 / m.closingOver25 + 1 / m.closingUnder25);
}

function groupByFile(matches: HistMatch[]): HistMatch[][] {
  const by = new Map<string, HistMatch[]>();
  for (const m of matches) by.set(m.file, [...(by.get(m.file) ?? []), m]);
  return [...by.values()].map((xs) => xs.sort((a, b) => a.date.localeCompare(b.date)));
}

export const mix = (a: Probs3, b: Probs3, w: number): Probs3 => ({
  home: (1 - w) * a.home + w * b.home, draw: (1 - w) * a.draw + w * b.draw, away: (1 - w) * a.away + w * b.away,
});

/** Mean log-loss of 1X2 probabilities (lower is better). */
export function logLoss(preds: Prediction[], probs: (p: Prediction) => Probs3): number {
  return preds.reduce((s, p) => s - Math.log(Math.max(probs(p)[resultOf(p.match)], 1e-12)), 0) / preds.length;
}

export interface Bet { odds: number; won: boolean; marketProbability: number }

/** 1X2 bets where the probability × closing odds beats 1 + edge (at most one per match: the largest edge). */
export function valueBets(preds: Prediction[], probs: (p: Prediction) => Probs3, edge: number, filter: (odds: number) => boolean = () => true): Bet[] {
  const bets: Bet[] = [];
  for (const p of preds) {
    const c = p.match.closing!;
    const best = OUTCOMES.map((o) => ({ o, odds: c[o], ev: probs(p)[o] * c[o] - 1 }))
      .filter((x) => x.ev > edge && filter(x.odds))
      .sort((x, y) => y.ev - x.ev)[0];
    if (best) bets.push({ odds: best.odds, won: resultOf(p.match) === best.o, marketProbability: p.market[best.o] });
  }
  return bets;
}

export const roi = (bets: Bet[]) => (bets.length ? bets.reduce((s, b) => s + (b.won ? b.odds : 0), 0) / bets.length - 1 : 0);

/** Chance of a ROI at least this good if the market's margin-free probabilities were exactly right (Monte Carlo). */
export function pValue(bets: Bet[], sims = 4000, rand = Math.random): number {
  if (!bets.length) return 1;
  const observed = roi(bets);
  let hits = 0;
  for (let i = 0; i < sims; i++) {
    let gain = 0;
    for (const b of bets) if (rand() < b.marketProbability) gain += b.odds;
    if (gain / bets.length - 1 >= observed) hits++;
  }
  return hits / sims;
}
