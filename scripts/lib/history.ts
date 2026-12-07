// Historical results and closing odds from football-data.co.uk, for backtesting models offline (never used by the pipeline).

/** Our competition id → the site's file: one per season ("main" leagues) or one for all seasons ("new" leagues). */
export const HISTORY_LEAGUES = [
  { competition: "1", file: "E0", kind: "main" },
  { competition: "4", file: "D1", kind: "main" },
  { competition: "2", file: "SP1", kind: "main" },
  { competition: "3", file: "I1", kind: "main" },
  { competition: "5", file: "F1", kind: "main" },
  { competition: "6", file: "N1", kind: "main" },
  { competition: "8", file: "B1", kind: "main" },
  { competition: "7", file: "P1", kind: "main" },
  { competition: "9", file: "SC0", kind: "main" },
  { competition: "11", file: "AUT", kind: "new" },
  { competition: "12", file: "DNK", kind: "new" },
  { competition: "13", file: "NOR", kind: "new" },
  { competition: "10", file: "SWZ", kind: "new" },
] as const;
/** Closing odds exist from 2019/20 in the per-season files. */
export const FIRST_SEASON = 2019;

export interface Odds3 { home: number; draw: number; away: number }
export interface HistMatch {
  file: string;
  /** Starting year of the season: 2025 for 2025/26. */
  season: number;
  date: string; // YYYY-MM-DD
  home: string;
  away: string;
  homeGoals: number;
  awayGoals: number;
  /** Shots on target; main leagues only. */
  homeShotsOn: number | null;
  awayShotsOn: number | null;
  /** Market average closing 1X2 (Pinnacle closing when the average is missing). */
  closing: Odds3 | null;
  /** Market average closing over/under 2.5; main leagues only. */
  closingOver25: number | null;
  closingUnder25: number | null;
}

const num = (s: string | undefined) => (s && s.trim() !== "" && Number.isFinite(Number(s)) ? Number(s) : null);

/** dd/mm/yy or dd/mm/yyyy → YYYY-MM-DD. */
function isoDate(s: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${year}-${m[2]}-${m[1]}`;
}

/** One file's rows; `season` is required for per-season files (the "new" ones carry a Season column). Unplayed rows are skipped. */
export function parseHistory(csv: string, file: string, season?: number): HistMatch[] {
  // shortcut: plain comma split; the site's files have no quoted fields. Switch to a CSV parser if one ever does.
  const [head, ...lines] = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const cols = head.split(",");
  const at = (row: string[], ...names: string[]) => {
    for (const n of names) {
      const i = cols.indexOf(n);
      if (i >= 0 && row[i]?.trim()) return row[i].trim();
    }
    return undefined;
  };
  const odds3 = (row: string[], prefix: string): Odds3 | null => {
    const [h, d, a] = ["H", "D", "A"].map((k) => num(at(row, `${prefix}${k}`)));
    return h && d && a && h > 1 && d > 1 && a > 1 ? { home: h, draw: d, away: a } : null;
  };
  const out: HistMatch[] = [];
  for (const line of lines) {
    const row = line.split(",");
    const date = isoDate(at(row, "Date") ?? "");
    const hg = num(at(row, "FTHG", "HG")), ag = num(at(row, "FTAG", "AG"));
    const home = at(row, "HomeTeam", "Home"), away = at(row, "AwayTeam", "Away");
    if (!date || hg === null || ag === null || !home || !away) continue;
    const seasonCol = at(row, "Season"); // "2012/2013" in the "new" files
    out.push({
      file,
      season: seasonCol ? Number(seasonCol.slice(0, 4)) : season!,
      date, home, away, homeGoals: hg, awayGoals: ag,
      homeShotsOn: num(at(row, "HST")),
      awayShotsOn: num(at(row, "AST")),
      closing: odds3(row, "AvgC") ?? odds3(row, "PSC"),
      closingOver25: num(at(row, "AvgC>2.5", "PC>2.5")),
      closingUnder25: num(at(row, "AvgC<2.5", "PC<2.5")),
    });
  }
  return out;
}

/** "2526" for the season starting in 2025. */
export const seasonCode = (year: number) => `${String(year % 100).padStart(2, "0")}${String((year + 1) % 100).padStart(2, "0")}`;

export function historyUrl(file: string, kind: "main" | "new", season?: number): string {
  return kind === "new" ? `https://football-data.co.uk/new/${file}.csv` : `https://football-data.co.uk/mmz4281/${seasonCode(season!)}/${file}.csv`;
}
