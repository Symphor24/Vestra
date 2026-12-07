import { describe, expect, it } from "vitest";
import { historyUrl, parseHistory, seasonCode } from "../../scripts/lib/history";

describe("parseHistory", () => {
  it("reads a per-season file by column name, average closing odds first", () => {
    const csv = [
      "﻿Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,HST,AST,PSCH,PSCD,PSCA,AvgCH,AvgCD,AvgCA,AvgC>2.5,AvgC<2.5",
      "E0,16/08/2025,15:00,Arsenal,Chelsea,2,1,6,3,1.9,3.6,4.2,1.85,3.5,4.1,1.8,2.0",
      "E0,17/08/2025,15:00,Leeds,Everton,,,,,,,,,,,,", // not played yet
      "E0,18/08/19,20:00,Wolves,Spurs,0,0,2,4,3.1,3.3,2.4,,,,,", // two-digit year, Pinnacle only
    ].join("\r\n");
    const [a, b] = parseHistory(csv, "E0", 2025);
    expect(a).toEqual({
      file: "E0", season: 2025, date: "2025-08-16", home: "Arsenal", away: "Chelsea", homeGoals: 2, awayGoals: 1,
      homeShotsOn: 6, awayShotsOn: 3, closing: { home: 1.85, draw: 3.5, away: 4.1 }, closingOver25: 1.8, closingUnder25: 2.0,
    });
    expect(b).toMatchObject({ date: "2019-08-18", closing: { home: 3.1, draw: 3.3, away: 2.4 }, closingOver25: null });
  });

  it("reads the all-seasons files, season from their Season column", () => {
    const csv = "Country,League,Season,Date,Time,Home,Away,HG,AG,Res,PSCH,PSCD,PSCA,AvgCH,AvgCD,AvgCA\nAustria,Bundesliga,2012/2013,21/07/2012,15:00,Sturm Graz,Salzburg,0,2,A,3.26,3.34,2.4,2.96,3.2,2.33";
    expect(parseHistory(csv, "AUT")[0]).toMatchObject({ season: 2012, date: "2012-07-21", homeGoals: 0, awayGoals: 2, homeShotsOn: null, closing: { home: 2.96, draw: 3.2, away: 2.33 } });
  });
});

it("builds the site's URLs", () => {
  expect(seasonCode(2026)).toBe("2627");
  expect(seasonCode(2099)).toBe("9900");
  expect(historyUrl("E0", "main", 2025)).toBe("https://football-data.co.uk/mmz4281/2526/E0.csv");
  expect(historyUrl("AUT", "new")).toBe("https://football-data.co.uk/new/AUT.csv");
});
