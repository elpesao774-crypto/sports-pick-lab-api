import test from "node:test";
import assert from "node:assert/strict";
import { nflSeasonForDate, nflverseHomeSpreadToHandicap, normalizeNbaTeamName } from "../prediction.js";
import { readFile } from "node:fs/promises";

test("NFL uses prior season in January and February", () => {
  assert.equal(nflSeasonForDate(new Date("2027-01-15T12:00:00Z")), 2026);
  assert.equal(nflSeasonForDate(new Date("2027-02-28T12:00:00Z")), 2026);
  assert.equal(nflSeasonForDate(new Date("2027-03-01T12:00:00Z")), 2027);
});

test("nflverse schedule spread is inverted into handicap convention", () => {
  assert.equal(nflverseHomeSpreadToHandicap(3.5), -3.5);
  assert.equal(nflverseHomeSpreadToHandicap(-4), 4);
  assert.equal(nflverseHomeSpreadToHandicap(""), null);
});

test("frontend never contains the server secret and sends signed tokens", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /gameToken:g\.gameToken/);
  assert.match(html, /saveToken/);
  assert.doesNotMatch(html, /PICKS_API_SECRET/);
});

test("server disables public diagnostics and validates signed tokens before saving", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /verifyToken\(req\.body\?\.saveToken, "pick"\)/);
  assert.match(server, /verifyToken\(req\.body\?\.settleToken, "settle"\)/);
  assert.match(server, /status\(404\).*Not found/);
  assert.match(server, /startMs <= Date\.now\(\)/);
});

test("NBA totals are not assigned an unvalidated probability", async () => {
  const prediction = await readFile(new URL("../prediction.js", import.meta.url), "utf8");
  assert.match(prediction, /distribución estadística validada/);
  assert.doesNotMatch(prediction, /gap \* 0\.012/);
});

test("NBA recognizes common provider team aliases", () => {
  assert.equal(normalizeNbaTeamName("LA Clippers"), "losangelesclippers");
  assert.equal(normalizeNbaTeamName("Los Angeles Clippers"), "losangelesclippers");
  assert.equal(normalizeNbaTeamName("Toronto Raptors"), "torontoraptors");
});

test("every market analysis is written to the backtesting table", async () => {
  const server = await readFile(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /supabaseRequest\("analysis_runs"/);
  assert.match(server, /market_probability_no_vig:/);
  assert.match(server, /result\.analysisLogged = true/);
  assert.match(server, /result\.analysisLogged = false/);
});
