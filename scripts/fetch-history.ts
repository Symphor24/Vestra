// Usage: npm run history — downloads football-data.co.uk results and closing odds into data/history/ (git-ignored),
// then prints what each league holds. Offline backtesting only: no database, no API quota. Re-run to refresh the current season.
import { mkdir, writeFile } from "node:fs/promises";
import { getWithRetry } from "./lib/http.ts";
import { FIRST_SEASON, HISTORY_LEAGUES, historyUrl, parseHistory, type HistMatch } from "./lib/history.ts";

const DIR = "data/history";
const now = new Date();
const current = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1; // seasons start in July/August

await mkdir(DIR, { recursive: true });
const all: HistMatch[] = [];
const failures: string[] = [];
for (const l of HISTORY_LEAGUES) {
  const seasons = l.kind === "new" ? [undefined] : Array.from({ length: current - FIRST_SEASON + 1 }, (_, i) => FIRST_SEASON + i);
  for (const season of seasons) {
    const url = historyUrl(l.file, l.kind, season);
    try {
      const csv = await (await getWithRetry(url)).text();
      await writeFile(`${DIR}/${l.file}${season ? `_${season}` : ""}.csv`, csv);
      all.push(...parseHistory(csv, l.file, season));
    } catch (e) {
      failures.push(`${url} : ${(e as Error).message}`);
    }
  }
}

const pct = (xs: HistMatch[], f: (m: HistMatch) => unknown) => `${Math.round((100 * xs.filter(f).length) / Math.max(xs.length, 1))} %`;
console.table(
  HISTORY_LEAGUES.map((l) => {
    const xs = all.filter((m) => m.file === l.file);
    const seasons = xs.map((m) => m.season);
    return {
      fichier: l.file, matchs: xs.length, saisons: xs.length ? `${Math.min(...seasons)}–${Math.max(...seasons)}` : "-",
      "cote clôture 1X2": pct(xs, (m) => m.closing), "clôture +/-2,5": pct(xs, (m) => m.closingOver25), "tirs cadrés": pct(xs, (m) => m.homeShotsOn !== null),
    };
  }),
);
console.log(`${all.length} matchs au total.`);
if (failures.length) {
  console.error(`Échecs :\n${failures.join("\n")}`);
  process.exitCode = 1;
}
