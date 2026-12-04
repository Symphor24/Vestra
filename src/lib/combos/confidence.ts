// Relative .ts imports: this module is shared with the Node scripts (no path aliases there).
import type { MarketKey } from "./markets.ts";

/** Legs below this score never enter a ticket of ~100 or less. */
export const MIN_CONFIDENCE = 75;
/** Tiers above this odds cannot be reached with MIN_CONFIDENCE legs (they are short prices). */
export const STRICT_MAX_TIER = 100;
/**
 * Bigger tiers lower the bar by steps until a ticket exists, down to the last step: odds of 500 to
 * 20 000 need legs around 1.5–2, which the strictest scores rarely allow. Each ticket shows its lowest score.
 */
export const BIG_TIER_STEPS = [75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5];
/** Below this many league games for either team, standings say too little: score 0. */
export const MIN_GAMES = 5;

export interface VenueRecord { played: number; win: number; draw: number; lose: number; goalsFor: number; goalsAgainst: number }
export interface TeamContext {
  rank: number;
  points: number;
  tableSize: number;
  /** Last five results, any venue ("WWDLW"). */
  form: string;
  all: VenueRecord;
  home: VenueRecord;
  away: VenueRecord;
  /** Players confirmed out ("Missing Fixture"). */
  missing: number;
  /** Plays a European match less than 4 days before or after this one. */
  europeNearby: boolean;
}
export interface MatchContext {
  home: TeamContext;
  away: TeamContext;
  derby: boolean;
  /** Last meetings, goals seen from the current home team. */
  h2h: { for: number; against: number }[];
}
export interface Confidence { score: number; reasons: string[] }

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const rate = (r: VenueRecord, k: "win" | "lose") => (r.played ? r[k] / r.played : 0);
const fmt = (x: number) => x.toFixed(1).replace(".", ",");

/** Total goals expected from each side's attack at its venue and the opponent's defence at its own. */
export function expectedTotal(c: MatchContext): number {
  const per = (r: VenueRecord, all: VenueRecord, k: "goalsFor" | "goalsAgainst") => (r.played >= 3 ? r[k] / r.played : all[k] / all.played);
  const home = (per(c.home.home, c.home.all, "goalsFor") + per(c.away.away, c.away.all, "goalsAgainst")) / 2;
  const away = (per(c.away.away, c.away.all, "goalsFor") + per(c.home.home, c.home.all, "goalsAgainst")) / 2;
  return home + away;
}

/** A total line is only proposed when the expected goals clear it by this much (over) or stay this far below (under). */
const OVER_GATE: Record<string, number> = { "1.5": 2.2, "2.5": 2.8, "3.5": 3.6 };
const UNDER_GATE: Record<string, number> = { "1.5": 1.6, "2.5": 2.2, "3.5": 2.8 };

function sideScore(p: number, side: "home" | "away", c: MatchContext): Confidence {
  const t = c[side], o = c[side === "home" ? "away" : "home"];
  const reasons: string[] = [`${t.rank}e contre ${o.rank}e`];
  let s = 40 * p;
  s += 20 * clamp((o.rank - t.rank) / (t.tableSize / 2));
  s += 15 * clamp((t.points / t.all.played - o.points / o.all.played) / 1.0);
  s += 15 * rate(t[side], "win");
  // shortcut: standings give the last five games at any venue, not the last five at home; the season's
  // venue record completes it. Upgrade with fixtures?team&last if the hit rate calls for it.
  if (t.form.length >= 5 && !t.form.includes("L")) {
    s += 10;
    reasons.push("invaincu sur 5 matchs");
  }
  if (t[side].played >= 3 && t[side].lose === 0) {
    s += 5;
    reasons.push(side === "home" ? "invaincu à domicile" : "invaincu à l'extérieur");
  }
  if (c.h2h.length >= 3) {
    const lost = c.h2h.filter((g) => (side === "home" ? g.for < g.against : g.for > g.against)).length;
    if (lost === 0) s += 5;
    else if (lost >= Math.ceil(c.h2h.length / 2)) {
      s -= 10;
      reasons.push("confrontations directes défavorables");
    }
  }
  if (t.missing >= 3) {
    // shortcut: the API says who is out, not who matters; a count stands in for "major absentees".
    s -= t.missing >= 5 ? 25 : 15;
    reasons.push(`${t.missing} absents`);
  }
  if (t.europeNearby) {
    s -= 10;
    reasons.push("match européen à moins de 4 jours");
  }
  if (c.derby) {
    s -= 15;
    reasons.push("derby");
  }
  return { score: s, reasons };
}

function totalScore(p: number, line: string, over: boolean, c: MatchContext): Confidence {
  const xg = expectedTotal(c);
  const reasons = [`${fmt(xg)} buts attendus`];
  const margin = over ? xg - OVER_GATE[line] : UNDER_GATE[line] - xg;
  if (margin <= 0) return { score: 0, reasons };
  let s = 40 * p + 10 + 35 * clamp(margin / 0.8);
  if (c.h2h.length >= 3) {
    const avg = c.h2h.reduce((n, g) => n + g.for + g.against, 0) / c.h2h.length;
    const agrees = over ? avg > Number(line) : avg < Number(line);
    s += agrees ? 10 : -10;
    reasons.push(`${fmt(avg)} buts par confrontation`);
  }
  if (c.derby) {
    s -= 10;
    reasons.push("derby");
  }
  return { score: s, reasons };
}

/**
 * Robustness of one pick, 0–100, from the standings, form, venue records, head-to-head, absentees and
 * fixture congestion. Draws, "12" and both-teams-to-score are never proposed (score 0): nothing in
 * these data makes them predictable.
 */
export function confidence(market: MarketKey, pick: string, probability: number, c: MatchContext): Confidence {
  if (Math.min(c.home.all.played, c.away.all.played) < MIN_GAMES) return { score: 0, reasons: ["saison trop jeune"] };
  let r: Confidence;
  if (market === "h2h" && pick !== "draw") r = sideScore(probability, pick as "home" | "away", c);
  else if (market === "double_chance" && pick !== "12") r = sideScore(probability, pick === "1X" ? "home" : "away", c);
  else if (market.startsWith("totals_")) r = totalScore(probability, market.slice("totals_".length), pick === "over", c);
  else return { score: 0, reasons: [] };
  return { score: Math.round(Math.min(100, Math.max(0, r.score))), reasons: r.reasons };
}
