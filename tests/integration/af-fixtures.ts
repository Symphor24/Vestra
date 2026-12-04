import type { AfFixture, AfOdds, ApiFootball } from "../../scripts/lib/api-football";
import { after, T0 } from "./fixtures";

/** Tomorrow's fixtures for the seeded `Home i` / `Away i` matches (same kickoffs as seedTwoSyncs). */
export const afFixtures = (): AfFixture[] =>
  [1, 2, 3, 4, 5].map((i) => afFixture(100 + i, after(48 + i).toISOString(), `Home ${i}`, `Away ${i}`, 1000 + i, 2000 + i));

export const afFixture = (id: number, date: string, home: string, away: string, homeId: number, awayId: number, leagueId = 39): AfFixture => ({
  id, date, leagueId, season: 2026, home, away, homeId, awayId, homeLogo: null, awayLogo: null, status: "NS", fullTime: { home: null, away: null },
});

const bet = (id: number, values: [string, string][]) => ({ id, values: values.map(([value, odd]) => ({ value, odd })) });

export const BETS = {
  1: bet(1, [["Home", "1.36"], ["Draw", "5.10"], ["Away", "7.50"]]),
  12: bet(12, [["Home/Draw", "1.12"], ["Home/Away", "1.14"], ["Draw/Away", "2.75"]]),
  5: bet(5, [["Over 1.5", "1.20"], ["Under 1.5", "4.30"], ["Over 2.5", "1.80"], ["Under 2.5", "2.00"], ["Over 3.5", "2.90"], ["Under 3.5", "1.40"], ["Over 0.5", "1.05"]]),
  8: bet(8, [["Yes", "1.57"], ["No", "2.25"]]),
};

export const book = (name: string, bets: AfOdds["bookmakers"][number]["bets"] = Object.values(BETS)) => ({ name, bets });

export const afOdds = (fixtureId: number, bookmakers = [book("Bet365")]): AfOdds => ({
  fixtureId,
  update: after(-0.5, T0).toISOString(),
  bookmakers,
});

/** Fake client; `calls` counts the requests it would have cost. Odds are served one page per league. */
export function fakeAf(opts: Partial<Omit<ApiFootball, "leagueOdds">> & { odds?: (id: number) => AfOdds | null; fixtureList?: AfFixture[] } = {}) {
  const calls = { fixtures: 0, odds: 0, standings: 0, injuries: 0, h2h: 0, range: 0, ids: 0, finished: 0 };
  const list = opts.fixtureList ?? afFixtures();
  const af: ApiFootball = {
    fixtures: async (d) => (calls.fixtures++, opts.fixtures ? opts.fixtures(d) : list),
    leagueOdds: async (league) => {
      calls.odds++;
      const items = list.filter((f) => f.leagueId === league).map((f) => (opts.odds ? opts.odds(f.id) : afOdds(f.id))).filter((o) => o !== null);
      return { items, totalPages: 1 };
    },
    standings: async (l, s) => (calls.standings++, opts.standings ? opts.standings(l, s) : []),
    injuries: async (id) => (calls.injuries++, opts.injuries ? opts.injuries(id) : []),
    headToHead: async (a, b, n) => (calls.h2h++, opts.headToHead ? opts.headToHead(a, b, n) : []),
    fixturesRange: async (l, s, f, t) => (calls.range++, opts.fixturesRange ? opts.fixturesRange(l, s, f, t) : []),
    fixtureDetails: async (ids) => (calls.ids++, opts.fixtureDetails ? opts.fixtureDetails(ids) : []),
    finishedFixtures: async (l, s) => (calls.finished++, opts.finishedFixtures ? opts.finishedFixtures(l, s) : []),
  };
  return { af, calls };
}
