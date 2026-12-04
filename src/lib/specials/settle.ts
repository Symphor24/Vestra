import type { LegResult } from "../combos/settle.ts";
import type { SpecialMarket, SpecialPick } from "./markets.ts";

/** Match totals from both sides' statistics; null when the API has no figure yet. */
export interface SpecialTotals { corners: number | null; cards: number | null; offsides: number | null; shots_on_target: number | null }

/**
 * Settles one special selection once its match is over. Cards: every yellow and red card counts 1
 * (bookmakers that count a red as 2 may settle differently). Scorer: a player who did not play is void,
 * as bookmakers do; own goals are not credited to the player by the API.
 * `player` is undefined while the match's player lines are unknown, null when the player is not in them.
 */
export function settleSpecial(
  sel: { market: SpecialMarket; pick: SpecialPick; line: number | null },
  status: string,
  totals: SpecialTotals | null,
  player?: { minutes: number | null; goals: number | null } | null,
): LegResult {
  if (status === "postponed" || status === "cancelled") return "void";
  if (status !== "finished") return "pending";
  if (sel.market === "scorer") {
    if (player === undefined) return "pending";
    if (player === null || !player.minutes) return "void";
    return (player.goals ?? 0) > 0 ? "won" : "lost";
  }
  const total = totals?.[sel.market];
  if (total === null || total === undefined || sel.line === null) return "pending";
  return (sel.pick === "over" ? total > sel.line : total < sel.line) ? "won" : "lost";
}
