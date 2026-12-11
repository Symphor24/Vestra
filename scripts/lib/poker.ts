import { MIN_CONFIDENCE } from "../../src/lib/combos/confidence.ts";
import { MARKET_PICKS, type MarketKey } from "../../src/lib/combos/markets.ts";
import { generatePokerDay, POKER_TIERS, type PokerSelection, type Selection } from "../../src/lib/combos/tiers.ts";
import { insertDay } from "./combos.ts";
import type { Db } from "./db.ts";

/** Every poker leg needs this score, as every other ticket's (special legs also need the statistics to confirm them). */
export const POKER_MIN_CONFIDENCE = MIN_CONFIDENCE;
/**
 * No poker leg above this price: the big total comes from many plausible legs (a regular scorer at 2.50,
 * not one at 13.00 whose history barely beats an 8 % price). Long shots also win less often than their
 * closing odds say (backtest 2023–2026, 3 900 results at 4+: −23 %).
 */
export const POKER_MAX_LEG_ODDS = 4;

/** The day's scored classic selections that may enter a poker ticket. */
export const classicPokerLegs = (selections: Selection[]): PokerSelection[] =>
  selections.filter((s) => (s.confidence ?? 0) >= POKER_MIN_CONFIDENCE);

export interface PokerResult { created: number; skipped: "already-generated" | null; candidates: number }

const isClassic = (m: string): m is MarketKey => m in MARKET_PICKS;

/**
 * The day's poker tickets (~1 000, ~5 000, ~20 000), once. Their special-market legs are stored in
 * special_selections first (unpublished unless the specials page already shows them), so the statistics settle them.
 */
export async function generatePoker(db: Db, day: string, now: Date, pool: PokerSelection[]): Promise<PokerResult> {
  const out: PokerResult = { created: 0, skipped: null, candidates: pool.length };
  const existing = await db.query("select 1 from public.tickets where match_day = $1::date and kind = 'day' and category = any($2::text[]) limit 1", [day, POKER_TIERS.map(String)]);
  if (existing.rows.length) return { ...out, skipped: "already-generated" };
  const tickets = generatePokerDay(pool.filter((l) => l.odds <= POKER_MAX_LEG_ODDS && (l.confidence ?? 0) >= POKER_MIN_CONFIDENCE));
  if (!tickets.length) return out;

  const specials = [...new Set(tickets.flatMap((t) => t.legs).filter((l) => l.special))];
  const ids = new Map<PokerSelection, number>();
  for (const l of specials) {
    const sp = l.special!;
    // The unique index (match, market, player, line, pick) makes this idempotent; a published row is reused as is.
    const { rows } = await db.query<{ id: string }>(
      `with ins as (
         insert into public.special_selections (match_id, match_day, market, line, pick, player_af_id, player_name, team_af_id, odds, bookmaker,
           confidence, rationale, generated_at, published)
         values ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, false)
         on conflict do nothing returning id)
       select id::text as id from ins
       union all
       select id::text from public.special_selections
       where match_id = $1 and market = $3 and coalesce(player_af_id, 0) = coalesce($6::bigint, 0) and coalesce(line, 0) = coalesce($4::numeric, 0) and pick = $5
       limit 1`,
      [l.matchId, day, sp.market, sp.line, sp.pick, sp.player?.id ?? null, sp.player?.name ?? null, sp.player?.teamId ?? null, l.odds, sp.bookmaker,
        sp.confidence, `${sp.reasons.join(", ")}.`, now.toISOString()],
    );
    ids.set(l, Number(rows[0].id));
  }
  // Classic legs of a poker ticket keep their market key; special ones point at their row.
  out.created = await insertDay(db, tickets, day, now, (l) => (isClassic(l.market) ? null : ids.get(l) ?? null));
  return out;
}
