import { z } from "zod";
import { MARKET_PICKS, pickLabel, type MarketKey } from "../combos/markets.ts";
import type { MatchState } from "../combos/settle.ts";
import { TIERS } from "../combos/tiers.ts";
import { SPECIAL_MARKETS, specialLabel, type SpecialMarket, type SpecialPick, type SpecialSelection } from "../specials/markets.ts";
import type { Match, Ticket } from "../types.ts";

// Validates what ui_matches / ui_tickets return before it reaches the UI.
// Timestamps arrive as "…+00:00"; they are normalised to toISOString() so string comparisons stay valid.
const ts = z.string().transform((s, ctx) => {
  const t = Date.parse(s);
  if (Number.isNaN(t)) {
    ctx.addIssue({ code: "custom", message: `date invalide : ${s}` });
    return z.NEVER;
  }
  return new Date(t).toISOString();
});
const odds = z.number().gt(1);
const team = z.object({ id: z.string(), name: z.string(), shortName: z.string() });
// Optional: the app may deploy before the migration that adds them.
const matchTeam = team.extend({ fdId: z.string().nullable().optional(), crest: z.string().nullable().optional() });
const point = z.object({ observedAt: ts, odds });

const MatchRow = z.object({
  id: z.string(),
  competition: z.object({ id: z.string(), name: z.string(), country: z.string() }),
  home: matchTeam,
  away: matchTeam,
  footballDataId: z.string().nullable().optional(),
  kickoffAt: ts,
  status: z.enum(["scheduled", "finished"]),
  homeScore: z.number().int().nullable(),
  awayScore: z.number().int().nullable(),
  lastSyncedAt: ts,
  bookmaker: z.string(),
  confirmedAt: ts.nullable(),
  consensus: z.object({ home: odds, draw: odds, away: odds }).partial(),
  h2h: z.object({ home: z.array(point), draw: z.array(point), away: z.array(point) }),
});

const tier = z.string().transform((c, ctx) => {
  const t = TIERS.find((x) => String(x) === c);
  if (t === undefined) ctx.addIssue({ code: "custom", message: `palier inconnu : ${c}` });
  return t ?? z.NEVER;
});
const market = z.enum(Object.keys(MARKET_PICKS) as [MarketKey, ...MarketKey[]]);
const specialMarket = z.enum(SPECIAL_MARKETS.map(([m]) => m) as [SpecialMarket, ...SpecialMarket[]]);
const isSpecial = (m: MarketKey | SpecialMarket): m is SpecialMarket => specialMarket.safeParse(m).success;
const result = z.enum(["won", "lost", "void"]).nullable();
// Raw matches.status → what settleLeg expects.
const MATCH_STATE: Record<string, MatchState> = { scheduled: "scheduled", live: "live", finished: "finished", postponed: "void", cancelled: "void" };
const matchState = z.enum(["scheduled", "live", "finished", "postponed", "cancelled"]).transform((s) => MATCH_STATE[s]);

const TicketRow = z.object({
  id: z.string(),
  category: tier,
  totalOdds: odds,
  probability: z.number().nullable(),
  featured: z.boolean(),
  result,
  matchDay: z.string().nullable(),
  // Default: the app may deploy before the migration that adds it.
  kind: z.enum(["day", "week", "special"]).default("day"),
  generatedAt: ts,
  methodologyVersion: z.string(),
  legs: z
    .array(
      z.object({
        matchId: z.string(),
        market: z.union([market, specialMarket]),
        outcome: z.string(),
        odds,
        observedAt: ts,
        rationale: z.string(),
        result,
        kickoffAt: ts,
        footballDataId: z.string().nullable(),
        matchStatus: matchState,
        homeScore: z.number().int().nullable(),
        awayScore: z.number().int().nullable(),
        home: team.omit({ id: true }),
        away: team.omit({ id: true }),
        // Special-market legs (poker): their line or player. Optional: the app may deploy before the migration.
        line: z.number().nullable().optional(),
        player: z.string().nullable().optional(),
      }),
    )
    .min(1),
});

export function parseMatches(json: unknown): Match[] {
  return z.array(MatchRow).parse(json);
}

export function parseTickets(json: unknown): Ticket[] {
  // Legacy rows (risk-label categories) are skipped before strict parsing.
  const rows = (json as { category?: unknown }[]).filter((r) => (TIERS as readonly number[]).includes(Number(r.category)));
  return z.array(TicketRow).parse(rows).map(({ category, legs, ...t }) => ({
    ...t,
    tier: category,
    legs: legs.map(({ home, away, matchStatus, line, player, ...l }) => ({
      ...l,
      matchState: matchStatus,
      label: isSpecial(l.market)
        ? specialLabel(l.market, l.outcome as SpecialPick, line ?? null, player ?? null)
        : pickLabel(l.market, l.outcome, home.shortName, away.shortName),
      matchLabel: `${home.name} – ${away.name}`,
    })),
  }));
}

const SpecialRow = z.object({
  id: z.string(),
  matchId: z.string(),
  matchDay: z.string(),
  market: z.enum(SPECIAL_MARKETS.map(([m]) => m) as [SpecialMarket, ...SpecialMarket[]]),
  line: z.number().nullable(),
  pick: z.enum(["over", "under", "yes"]),
  player: z.string().nullable(),
  odds,
  confidence: z.number().int().min(0).max(100),
  rationale: z.string(),
  result,
  generatedAt: ts,
  kickoffAt: ts,
  matchStatus: matchState,
  competition: z.string(),
  home: z.string(),
  away: z.string(),
});

export function parseSpecials(json: unknown): SpecialSelection[] {
  return z.array(SpecialRow).parse(json).map(({ matchStatus, ...s }) => ({ ...s, matchState: matchStatus }));
}

const fdId = z.object({ external_id: z.string().nullable() });
const LinkRow = z.object({ id: z.number(), api_football_id: z.number(), football_data_id: z.string().nullable(), home: fdId, away: fdId });

export function parseLiveLinks(json: unknown) {
  return Object.fromEntries(
    z.array(LinkRow).parse(json).map((r) => [
      String(r.api_football_id),
      { matchId: String(r.id), fdMatchId: r.football_data_id, homeFdId: r.home.external_id, awayFdId: r.away.external_id },
    ]),
  );
}
