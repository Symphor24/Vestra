// Relative .ts imports: this module is shared with the Node scripts (no path aliases there).
import type { SpecialMarket } from "./markets.ts";

/** Special selections below this score are not published. Change it here only. */
export const SPECIAL_MIN_CONFIDENCE = 75;
/** Fewer past matches than this (per team, or per player) and nothing is proposed. */
export const MIN_SAMPLES = 5;
/** How many recent matches of a team are looked at. */
export const HISTORY = 10;

/** `rate`: how often the event happened in the history the score read (line cleared, player scored). */
export interface Confidence { score: number; reasons: string[]; rate?: number }
/** One past match of a team for the market's statistic: what it made, what its opponent made, and where. */
export interface StatLine { for: number; against: number; home: boolean }
export interface PlayerGame { minutes: number | null; substitute: boolean; goals: number | null; shotsOn: number | null }

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const fmt = (x: number) => x.toFixed(1).replace(".", ",");
const done = (s: number, reasons: string[], rate?: number): Confidence => ({ score: Math.round(Math.min(100, Math.max(0, s))), reasons, rate });

/** The side's matches at the venue it plays at, when there are enough; its recent matches otherwise. */
function venue(lines: StatLine[], home: boolean): StatLine[] {
  const at = lines.filter((l) => l.home === home);
  return at.length >= MIN_SAMPLES ? at : lines;
}

/**
 * Over/under on a match total (corners, cards, offsides, shots on target), 0–100. The expected total
 * crosses each side's production with what the opponent concedes, at the venue they play at (home
 * pressure on corners); the hit rate is how often the two teams' recent matches cleared the line.
 * For cards, `fouls` (average fouls per match of both teams, summed) stands in for the intensity of duels.
 */
export function lineConfidence(
  market: Exclude<SpecialMarket, "scorer">, pick: "over" | "under", line: number, probability: number,
  home: StatLine[], away: StatLine[], fouls?: number,
): Confidence {
  if (home.length < MIN_SAMPLES || away.length < MIN_SAMPLES) return { score: 0, reasons: ["historique insuffisant"] };
  const h = venue(home, true), a = venue(away, false);
  const expected = (avg(h.map((l) => l.for)) + avg(a.map((l) => l.against))) / 2 + (avg(a.map((l) => l.for)) + avg(h.map((l) => l.against))) / 2;
  const reasons = [`${fmt(expected)} attendus`];
  const margin = pick === "over" ? expected - line : line - expected;
  if (margin <= 0) return { score: 0, reasons };
  const past = [...home, ...away].map((l) => l.for + l.against);
  const hits = past.filter((t) => (pick === "over" ? t > line : t < line)).length / past.length;
  reasons.push(`ligne passée dans ${Math.round(hits * 100)} % de leurs ${past.length} derniers matchs`);
  let s = 40 * probability + 30 * clamp(margin / line / 0.15) + 30 * hits;
  if (market === "cards" && fouls !== undefined) {
    if (pick === "over" ? fouls >= 24 : fouls <= 20) {
      s += 5;
      reasons.push(`${fmt(fouls)} fautes par match`);
    }
  }
  return done(s, reasons, hits);
}

/**
 * Anytime goalscorer, 0–100: scoring regularity (goals per 90, share of games with a goal), likely
 * playing time (starts in the last five team matches), the opponent's goals conceded, and availability.
 * `games` are the team's last matches, most recent first; a match the player missed has minutes null/0.
 */
export function scorerConfidence(probability: number, games: PlayerGame[], opponentConceded: number | null, unavailable: boolean): Confidence {
  if (unavailable) return { score: 0, reasons: ["blessé ou suspendu"] };
  if (games.length < MIN_SAMPLES) return { score: 0, reasons: ["historique insuffisant"] };
  const starts = games.slice(0, 5).filter((g) => (g.minutes ?? 0) > 0 && !g.substitute).length;
  if (starts < 4) return { score: 0, reasons: ["titularisation incertaine"] };
  const played = games.filter((g) => (g.minutes ?? 0) > 0);
  const minutes = played.reduce((n, g) => n + g.minutes!, 0);
  const goals = played.reduce((n, g) => n + (g.goals ?? 0), 0);
  const scored = played.filter((g) => (g.goals ?? 0) > 0).length / played.length;
  const shotsOn = played.reduce((n, g) => n + (g.shotsOn ?? 0), 0);
  const reasons = [`${goals} buts en ${played.length} matchs`, `${fmt((shotsOn / minutes) * 90)} tirs cadrés par 90 min`];
  let s = 40 * probability + 25 * clamp((goals / minutes) * 90 / 0.8) + 20 * clamp(scored / 0.5);
  if (opponentConceded !== null) {
    s += 15 * clamp(opponentConceded / 2);
    reasons.push(`l'adversaire encaisse ${fmt(opponentConceded)} buts par match`);
  }
  return done(s, reasons, scored);
}
