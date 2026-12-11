import type { LiveMatch, LiveState } from "../live.ts";
import { settleLeg, ticketStatus, type LegResult, type MatchState } from "./settle.ts";
import type { Ticket } from "../types.ts";
import { MARKET_PICKS, type MarketKey } from "./markets.ts";
import { isPoker } from "./tiers.ts";

const isMarketKey = (m: string): m is MarketKey => m in MARKET_PICKS;

/** The four families of tickets, each under its own tab and name. */
export type TicketFamily = "day" | "week" | "poker" | "special";
export const familyOf = (t: Pick<Ticket, "kind" | "tier">): TicketFamily => (t.kind !== "day" ? t.kind : isPoker(t.tier) ? "poker" : "day");
export const FAMILY_NAME: Record<TicketFamily, string> = { day: "Combiné", week: "Combiné de la semaine", poker: "Coup de poker", special: "Combiné spécial" };

const LIVE_STATE: Record<LiveState, MatchState> = { live: "live", paused: "live", finished: "finished", off: "scheduled", scheduled: "scheduled" };
// Only a postponed or cancelled match voids a leg; SUSPENDED or unknown statuses stay pending.
const matchState = (m: LiveMatch): MatchState => (m.state === "off" && (m.status === "POSTPONED" || m.status === "CANCELLED") ? "void" : LIVE_STATE[m.state]);

export interface TicketStatus {
  status: LegResult;
  legStatus: LegResult[];
  live: (LiveMatch | null)[];
}

/** The day to put forward: today's tickets if any, else the most recent day (matchDay is YYYY-MM-DD, so the string maximum). */
export function ticketDay(tickets: Ticket[], now: string): string {
  const today = now.slice(0, 10);
  return tickets.some((t) => t.matchDay === today) ? today : tickets.reduce((d, t) => ((t.matchDay ?? "") > d ? t.matchDay! : d), "");
}

/** Database result first (it is final); otherwise the status the live scores imply right now. */
export function displayStatus(ticket: Ticket, liveById: Map<string, LiveMatch>): TicketStatus {
  const live = ticket.legs.map((l) => (l.footballDataId ? liveById.get(l.footballDataId) ?? null : null));
  const legStatus = ticket.legs.map((l, i) => {
    if (l.result) return l.result;
    const m = live[i];
    // A special market (corners, scorer…) cannot be read from the score: it waits for the statistics.
    if (!m || !isMarketKey(l.market)) return "pending";
    return settleLeg(l.market, l.outcome, m.home.score, m.away.score, matchState(m));
  });
  return { status: ticket.result ?? ticketStatus(legStatus), legStatus, live };
}

/** Lowest leg score of a ticket, read from the rationales the generator writes; null for tickets without scores. */
export function minConfidence(legs: { rationale: string }[]): number | null {
  const scores = legs.map((l) => /Confiance (\d+)\/100/.exec(l.rationale)?.[1]);
  return scores.length && scores.every((s) => s !== undefined) ? Math.min(...scores.map(Number)) : null;
}
