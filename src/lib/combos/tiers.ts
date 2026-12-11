// Relative .ts imports: this module is shared with the Node scripts (no path aliases there).
import type { MarketKey } from "./markets.ts";
import type { SpecialMarket, SpecialPick } from "../specials/markets.ts";

/** Every tier a ticket was ever generated for: older days still show theirs. */
export const TIERS = [2, 5, 10, 20, 50, 100, 500, 1000, 2000, 5000, 20000] as const;
export type Tier = (typeof TIERS)[number];
/** Tiers generated today: short tickets win far more often (no 6+ leg ticket ever came in, 2026-11/12). */
export const GENERATED_TIERS: readonly Tier[] = [2, 5, 10];
/** A selection appears in at most this many of the day's tickets, so one upset cannot sink them all. */
export const MAX_USES = 2;

export const FEATURE_DROP_BONUS = 0.05;
export const FEATURE_THIRD_RATIO = 0.8;
const FEATURED_TIERS: readonly Tier[] = [2, 5, 10];
const TIE_RATIO = 0.99; // spec §3: probabilities less than 1 % apart count as equal
// Search granularity: states are grouped by log(total odds) in slots this wide, keeping the best few per slot.
const SLOT_WIDTH = 0.02;
const PER_SLOT = 4;
/** Every leg must come in: past five, a ticket almost never does. */
export const MAX_LEGS = 5;
/** Legs priced above this are penalised in the search (not in the displayed probability). */
export const SAFE_MAX_ODDS = 2.2;

/**
 * Ranking weight of a leg: its probability, scaled down by SAFE_MAX_ODDS / odds above that price, so a
 * 9.50 outsider counts for less than its market probability (long shots also carry most of the margin),
 * and by its confidence score when it has one.
 */
export function legScore(s: Selection<string>): number {
  return s.probability * Math.min(1, SAFE_MAX_ODDS / s.odds) * (s.confidence === undefined ? 1 : s.confidence / 100);
}

/** What a poker leg on a special market needs to be stored and settled (special_selections). */
export interface SpecialLeg {
  market: SpecialMarket;
  line: number | null;
  pick: SpecialPick;
  player: { id: number; name: string; teamId: number } | null;
  bookmaker: string;
  confidence: number;
  reasons: string[];
}

/** A leg the search can use; `M` widens to special markets for poker tickets only. */
export interface Selection<M extends string = MarketKey> {
  matchId: string;
  teamIds: [string, string];
  kickoffAt: string;
  market: M;
  pick: string;
  odds: number;
  /** Estimated probability: the margin-free market one, blended with the stats model when available. */
  probability: number;
  marketProbability?: number;
  modelProbability?: number;
  /** Robustness score 0–100 (see confidence.ts) and what drove it; absent when the match was not scored. */
  confidence?: number;
  confidenceReasons?: string[];
  observedAt: string;
  dropped: boolean;
  label: string;
  matchLabel: string;
  /** Set on special-market legs (poker tickets only). */
  special?: SpecialLeg;
}

export type PokerSelection = Selection<MarketKey | SpecialMarket>;

export interface TierTicket<S extends Selection<string> = Selection> {
  tier: Tier;
  legs: S[];
  totalOdds: number;
  probability: number;
  featured: boolean;
}

export function tierBand(t: Tier): [number, number] {
  return t === 20000 ? [17000, Infinity] : [0.85 * t, 1.15 * t];
}

// Legs are a parent-linked list so extending a state never copies an array.
interface State {
  leg: Selection<string> | null;
  parent: State | null;
  count: number;
  odds: number;
  probability: number;
  /** What the search maximises: product of legScore. */
  score: number;
  contested: number; // bits of the team-sharing matches used
}

function usesMatch(st: State, matchIds: Set<string>): boolean {
  for (let n: State | null = st; n?.leg; n = n.parent) if (matchIds.has(n.leg.matchId)) return true;
  return false;
}

function legsOf(st: State): Selection<string>[] {
  const legs: Selection<string>[] = [];
  for (let n: State | null = st; n?.leg; n = n.parent) legs.unshift(n.leg);
  return legs;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Selections grouped by match, in a canonical order so the output never depends on input order. */
function canonicalMatches<S extends Selection<string>>(selections: S[]): S[][] {
  // Odds ≤ 1 cannot be priced into a ticket (and would break the log-odds slots).
  const sorted = selections.filter((s) => s.odds > 1).sort(
    (a, b) => cmp(a.kickoffAt, b.kickoffAt) || cmp(a.matchId, b.matchId) || cmp(a.market, b.market) || cmp(a.pick, b.pick),
  );
  const groups: S[][] = [];
  for (const s of sorted) {
    const last = groups.at(-1);
    if (last && last[0].matchId === s.matchId) last.push(s);
    else groups.push([s]);
  }
  return groups;
}

/**
 * Best-scoring accumulator per tier, from one shared search: a cell's content only depends on the
 * cells below it, so searching every tier at once gives each tier the same result as its own search.
 */
export interface SearchOptions {
  maxLegs: number;
  /** What the search maximises, multiplied over the legs. */
  score: (s: Selection<string>) => number;
  /** Tickets a selection may enter (default MAX_USES). */
  maxUses?: number;
}
const DEFAULT_SEARCH: SearchOptions = { maxLegs: MAX_LEGS, score: legScore };

function searchTiers<S extends Selection<string>>(selections: S[], tiers: readonly Tier[], opts: SearchOptions): Map<Tier, S[]> {
  const matches = canonicalMatches(selections);
  // Per tier: best finished ticket per leg count, so the 1 % tie rule can be applied at the end.
  const bands = tiers.map((t) => ({ tier: t, band: tierBand(t), byLegs: new Map<number, State>() }));
  const maxHi = Math.max(...bands.map((b) => b.band[1]));
  // A state at 17 000+ can only serve the open tier, where another leg never helps: no slot past it.
  const cap = Math.min(maxHi, 17000);
  const slots = Math.ceil(Math.log(cap) / SLOT_WIDTH) + 1;

  // Earlier matches sharing a team with each match (rare: only then do states need a team check).
  const teamMatches = new Map<string, number[]>();
  const conflicts = matches.map((m, mi) => {
    const ids = new Set<string>();
    for (const team of new Set(m.flatMap((s) => s.teamIds))) {
      const seen = teamMatches.get(team) ?? [];
      for (const other of seen) ids.add(matches[other][0].matchId);
      teamMatches.set(team, [...seen, mi]);
    }
    return ids.size ? ids : null;
  });
  // States that differ in which team-sharing match they use are not comparable, so each such match gets
  // a bit in the state's cell key. shortcut: past 30 such matches bits are shared (search less exact),
  // never seen in practice since a team plays once a day.
  const contestedBit = new Array<number>(matches.length).fill(0);
  let nextBit = 0;
  for (const ids of teamMatches.values()) {
    if (ids.length < 2) continue;
    for (const mi of ids) if (!contestedBit[mi]) contestedBit[mi] = 1 << (nextBit++ % 30);
  }

  const record = (st: State) => {
    const hit = bands.find(({ band: [lo, hi] }) => st.odds >= lo && st.odds <= hi);
    if (!hit) return;
    const prev = hit.byLegs.get(st.count);
    if (!prev || st.score > prev.score) hit.byLegs.set(st.count, st);
  };

  let states: State[] = [{ leg: null, parent: null, count: 0, odds: 1, probability: 1, score: 1, contested: 0 }];
  matches.forEach((match, mi) => {
    // Each cell (odds slot, team-sharing matches used) keeps its PER_SLOT best-scoring states, sorted
    // desc; ties keep the first (canonical) one.
    const tables = new Map<number, State[][]>();
    const offer = (st: State) => {
      // Leg count is part of the key: a full state (MAX_LEGS) must not push out a shorter one that can still grow.
      const key = st.contested * (opts.maxLegs + 1) + st.count;
      let table = tables.get(key);
      if (!table) tables.set(key, (table = Array.from({ length: slots }, () => [])));
      const cell = table[Math.min(slots - 1, Math.floor(Math.log(st.odds) / SLOT_WIDTH))];
      let i = cell.length;
      while (i > 0 && cell[i - 1].score < st.score) i--;
      if (i < PER_SLOT) {
        cell.splice(i, 0, st);
        if (cell.length > PER_SLOT) cell.pop();
      }
    };
    for (const st of states) {
      offer(st); // skip this match
      if (st.count >= opts.maxLegs || (conflicts[mi] && usesMatch(st, conflicts[mi]))) continue;
      for (const s of match) {
        const odds = st.odds * s.odds;
        if (odds > maxHi) continue;
        const child = {
          leg: s,
          parent: st,
          count: st.count + 1,
          odds,
          probability: st.probability * s.probability,
          score: st.score * opts.score(s),
          contested: st.contested | contestedBit[mi],
        };
        if (child.count >= 2) record(child);
        if (odds < cap) offer(child);
      }
    }
    states = [...tables.values()].flat(2);
  });

  const result = new Map<Tier, S[]>();
  for (const { tier, byLegs } of bands) {
    if (byLegs.size === 0) continue;
    const max = Math.max(...[...byLegs.values()].map((s) => s.score));
    const fewest = Math.min(...[...byLegs].filter(([, s]) => s.score >= max * TIE_RATIO).map(([n]) => n));
    result.set(tier, legsOf(byLegs.get(fewest)!) as S[]);
  }
  return result;
}

/** Best-scoring accumulator whose total odds fall in the tier's band, or null if none exists. */
export function buildTier<S extends Selection<string>>(selections: S[], tier: Tier, opts: SearchOptions = DEFAULT_SEARCH): S[] | null {
  return searchTiers(selections, [tier], opts).get(tier) ?? null;
}

// The label tells apart two lines of one special market (over 9.5 / over 10.5 corners).
const legKey = (s: Selection<string>) => `${s.matchId}|${s.market}|${s.pick}|${s.label}`;

/** One ticket per tier, smallest first; a selection leaves the pool once it is in MAX_USES tickets. */
export function generateTiers<S extends Selection<string>>(selections: S[], tiers: readonly Tier[], opts: SearchOptions = DEFAULT_SEARCH): TierTicket<S>[] {
  const uses = new Map<string, number>();
  const tickets: TierTicket<S>[] = [];
  for (const tier of tiers) {
    const legs = buildTier(selections.filter((s) => (uses.get(legKey(s)) ?? 0) < (opts.maxUses ?? MAX_USES)), tier, opts);
    if (!legs) continue;
    for (const l of legs) uses.set(legKey(l), (uses.get(legKey(l)) ?? 0) + 1);
    tickets.push({
      tier,
      legs,
      totalOdds: legs.reduce((p, l) => p * l.odds, 1),
      probability: legs.reduce((p, l) => p * l.probability, 1),
      featured: false,
    });
  }

  const ranked = tickets
    .filter((t) => FEATURED_TIERS.includes(t.tier))
    .map((t) => ({ t, score: t.probability * (1 + FEATURE_DROP_BONUS * t.legs.filter((l) => l.dropped).length) }))
    .sort((a, b) => b.score - a.score);
  ranked.forEach(({ t, score }, i) => {
    t.featured = i < 2 || (i === 2 && score >= FEATURE_THIRD_RATIO * ranked[1].score);
  });
  return tickets;
}

/** The day's regular tickets. */
export const generateDay = (selections: Selection[]) => generateTiers(selections, GENERATED_TIERS);

/** "Coups de poker": the big tiers, shown under their own banner (older 1 000+ tickets included). */
export const POKER_TIERS: readonly Tier[] = [1000, 5000, 20000];
export const isPoker = (t: Tier) => t >= POKER_TIERS[0];
/** Each leg the bookmaker's margin shrinks the chance, so a long shot is reached with few legs. */
export const POKER_MAX_LEGS = 10;

/**
 * The best chance of reaching each poker tier: P(ticket) = Π probability = (Π probability × odds) / total odds,
 * so for a given total the search maximises the product of probabilities, which favours few legs and
 * low-margin markets. The pool decides what counts as a confirmed leg (see scripts/lib/poker.ts).
 */
export const generatePokerDay = (selections: PokerSelection[]) =>
  generateTiers(selections, POKER_TIERS, { maxLegs: POKER_MAX_LEGS, score: (s) => s.probability });

/**
 * "Combinés de la semaine": matches of the next WEEK_DAYS days. The solid legs (as the day's tickets) build
 * the first tiers; the big ones are out of their reach in 14 legs, so they also take legs from WEEK_BIG_MIN_CONFIDENCE.
 */
export const WEEK_TIERS: readonly Tier[] = [10, 50, 100];
export const WEEK_BIG_TIERS: readonly Tier[] = [500, 2000];
export const WEEK_BIG_MIN_CONFIDENCE = 60;
export const WEEK_DAYS = 7;
export const WEEK_MAX_LEGS = 14;
/**
 * Each team's best match only (by its best leg), the others dropped. Over a week many teams play twice, and
 * every such pair doubles the search's state space (see contestedBit): this keeps it to one day's size.
 */
export function oneMatchPerTeam<S extends Selection<string>>(selections: S[], score: (s: S) => number): S[] {
  const best = new Map<string, number>();
  for (const s of selections) best.set(s.matchId, Math.max(best.get(s.matchId) ?? 0, score(s)));
  const teams = new Set<string>();
  const kept = new Set<string>();
  const order = [...best].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
  for (const [matchId] of order) {
    const ids = selections.find((s) => s.matchId === matchId)!.teamIds;
    if (ids.some((t) => teams.has(t))) continue;
    ids.forEach((t) => teams.add(t));
    kept.add(matchId);
  }
  return selections.filter((s) => kept.has(s.matchId));
}

/** Below this price a special leg is near certain (over 0.5 cards at 1.05): it barely adds to the total but can still sink the ticket. */
export const SPECIAL_TICKET_MIN_ODDS = 1.2;

/**
 * "Combinés spéciaux": the day's published special selections (corners, cards, scorers…) at every tier,
 * as many matches as the tier needs (still one leg per match), a selection in as many tickets as it fits:
 * a day has ~15 of them, too few to share out. Never featured: the featured tickets are the day's.
 */
export const generateSpecialTickets = (all: PokerSelection[]) => {
  const selections = all.filter((s) => s.odds >= SPECIAL_TICKET_MIN_ODDS);
  return generateTiers(selections, TIERS, { maxLegs: new Set(selections.map((s) => s.matchId)).size, score: legScore, maxUses: Infinity })
    .map((t) => ({ ...t, featured: false }));
};

/** `selections` are scored (confidence set); never featured: the featured tickets are the day's. */
export function generateWeek(selections: Selection[], minConfidence: number): TierTicket[] {
  const opts = { maxLegs: WEEK_MAX_LEGS, score: legScore };
  const from = (min: number) => oneMatchPerTeam(selections.filter((s) => (s.confidence ?? 0) >= min), legScore);
  return [...generateTiers(from(minConfidence), WEEK_TIERS, opts), ...generateTiers(from(WEEK_BIG_MIN_CONFIDENCE), WEEK_BIG_TIERS, opts)]
    .map((t) => ({ ...t, featured: false }));
}
