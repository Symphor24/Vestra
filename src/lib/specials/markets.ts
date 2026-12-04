export type SpecialMarket = "corners" | "cards" | "offsides" | "shots_on_target" | "scorer";
export type SpecialPick = "over" | "under" | "yes";

/** Display order of the filter chips. */
export const SPECIAL_MARKETS: [SpecialMarket, string][] = [
  ["corners", "Corners"], ["cards", "Cartons"], ["offsides", "Hors-jeux"], ["shots_on_target", "Tirs cadrés"], ["scorer", "Buteurs"],
];

const NOUN: Record<Exclude<SpecialMarket, "scorer">, string> = { corners: "corners", cards: "cartons", offsides: "hors-jeux", shots_on_target: "tirs cadrés" };

export function specialLabel(market: SpecialMarket, pick: SpecialPick, line: number | null, player: string | null): string {
  if (market === "scorer") return `Buteur : ${player ?? "?"}`;
  return `${pick === "over" ? "Plus" : "Moins"} de ${String(line).replace(".", ",")} ${NOUN[market]}`;
}

/** A published special selection, as the UI shows it. */
export interface SpecialSelection {
  id: string;
  matchId: string;
  matchDay: string;
  market: SpecialMarket;
  line: number | null;
  pick: SpecialPick;
  player: string | null;
  odds: number;
  confidence: number;
  rationale: string;
  result: "won" | "lost" | "void" | null;
  /** When the odds were read (generation time). */
  generatedAt: string;
  kickoffAt: string;
  matchState: "scheduled" | "live" | "finished" | "void";
  competition: string;
  home: string;
  away: string;
}
