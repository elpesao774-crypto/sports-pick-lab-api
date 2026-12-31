const CACHE_MS = 30 * 60 * 1000;
let nbaCache = { at: 0, teams: null };

function clean(value = "") {
  return String(value).replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

async function getNbaTeams() {
  if (nbaCache.teams && Date.now() - nbaCache.at < CACHE_MS) return nbaCache.teams;
  const response = await fetch("https://basketballstats.net/leagues/nba", {
    headers: { "User-Agent": "SportsPickLab/1.0 (+https://sports-pick-lab-api.onrender.com)" },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("BasketballStats respondió HTTP " + response.status);
  const html = await response.text();
  const teams = {};
  const rows = html.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
  let maxCells = 0;
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m => clean(m[1]));
    maxCells = Math.max(maxCells, cells.length);
    if (cells.length < 15) continue;
    const name = cells[1];
    if (!name || !/[A-Za-z]/.test(name)) continue;
    // Last 5 results occupy separate text cells; discard non-numeric cells first.
    // Numeric order: MP, W, L, WR%, Form, PPG, OR, DR, Pace, RPG...
    const nums = cells.slice(2)
      .map(v => v.replace(/,/g, "").trim())
      .filter(v => /^-?\d+(?:\.\d+)?%?$/.test(v))
      .map(v => Number(v.replace("%", "")));
    const ppg = nums[5], off = nums[6], def = nums[7], pace = nums[8];
    if ([ppg, off, def, pace].every(Number.isFinite) && off > 80 && off < 140 && def > 80 && def < 140) {
      teams[name.toLowerCase()] = { name, ppg, off, def, pace };
    }
  }
  if (Object.keys(teams).length < 20) {
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "sin título";
    const anchor = html.indexOf("San Antonio Spurs");
    const excerpt = anchor >= 0 ? html.slice(Math.max(0, anchor - 900), Math.min(html.length, anchor + 1800)) : html.slice(0, 1800);
    const sample = excerpt.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/\s+/g, " ").trim().slice(0, 1600);
    throw new Error("Lectura BasketballStats incompleta: equipos=" + Object.keys(teams).length + ", filas=" + rows.length + ", maxCeldas=" + maxCells + ", html=" + html.length + ", título=" + clean(title) + ", fragmentoHTML=" + sample);
  }
  nbaCache = { at: Date.now(), teams };
  return teams;
}

function findTeam(teams, name) {
  const target = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let best = null, bestScore = 0;
  for (const team of Object.values(teams)) {
    const key = team.name.toLowerCase().replace(/[^a-z0-9]/g, "");
    const score = key === target ? 100 : (key.includes(target) || target.includes(key) ? Math.min(key.length, target.length) : 0);
    if (score > bestScore) { best = team; bestScore = score; }
  }
  return bestScore >= 5 ? best : null;
}

function americanProbability(odds) {
  const n = Number(odds);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 0 ? 100 / (n + 100) : -n / (-n + 100);
}

function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

function analyzeNba(game, market) {
  return getNbaTeams().then(teams => {
    const homeName = game.homeTeam?.name || game.teams?.home?.name || game.home?.name;
    const awayName = game.awayTeam?.name || game.teams?.visitors?.name || game.teams?.away?.name || game.away?.name;
    const home = findTeam(teams, homeName), away = findTeam(teams, awayName);
    if (!home || !away) return { status: "NO_BET", message: "No se encontraron ambos equipos en BasketballStats. No se genera pronóstico.", source: "BasketballStats.net" };
    const homeExpected = (home.off + away.def) / 2;
    const awayExpected = (away.off + home.def) / 2;
    const pace = (home.pace + away.pace) / 2;
    const paceFactor = pace / 100;
    const projectedHome = homeExpected * paceFactor;
    const projectedAway = awayExpected * paceFactor;
    const margin = projectedHome - projectedAway + 2.0;
    const total = projectedHome + projectedAway;
    // Transparent, preliminary rating model. Not calibrated or back-tested; never labels a wager +EV.
    const homeWin = sigmoid(margin / 7.2);
    const marketData = game.odds?.data || game.odds || game.bettingOdds || {};
    const ml = marketData.moneyline || {};
    const homeOdds = Number(ml.home), awayOdds = Number(ml.away);
    const pHomeMarket = americanProbability(homeOdds), pAwayMarket = americanProbability(awayOdds);
    let pick = null, probability = null, odds = null, note = "";
    if (market === "Moneyline") {
      pick = homeWin >= 0.5 ? homeName : awayName;
      probability = Math.max(homeWin, 1 - homeWin);
      odds = homeWin >= 0.5 ? homeOdds : awayOdds;
      note = "Estimación preliminar basada en ratings ofensivos/defensivos y ritmo de BasketballStats. No está calibrada ni validada históricamente.";
      if (!Number.isFinite(odds)) return { status: "NO_BET", message: "Hay estadísticas de ambos equipos, pero faltan cuotas Moneyline válidas.", source: "BasketballStats.net" };
    } else if (market === "Over / Under Points") {
      const totalOdds = marketData.overUnder || marketData.total || {};
      const line = Number(totalOdds.total);
      if (!Number.isFinite(line)) return { status: "NO_BET", message: "No hay línea total válida para contrastar con la proyección.", projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1) }, source: "BasketballStats.net" };
      pick = total >= line ? "OVER " + line : "UNDER " + line;
      const gap = Math.abs(total - line);
      probability = 0.5 + Math.min(0.12, gap * 0.012);
      odds = Number(total >= line ? totalOdds.over : totalOdds.under);
      note = "Total proyectado a partir de ratings y ritmo. Probabilidad orientativa, no calibrada; no se declara +EV.";
    } else {
      return { status: "NO_BET", message: "El modelo NBA actual solo estima Moneyline y total de puntos. Este mercado todavía no está modelado.", source: "BasketballStats.net" };
    }
    const fairMarket = pHomeMarket !== null && pAwayMarket !== null ? pHomeMarket / (pHomeMarket + pAwayMarket) : null;
    return {
      status: "EXPERIMENTAL",
      pick,
      probability: +((probability || 0) * 100).toFixed(1),
      americanOdds: Number.isFinite(odds) ? (odds > 0 ? "+" : "") + odds : null,
      projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1), marginHome: +margin.toFixed(1) },
      marketProbabilityNoVig: fairMarket === null ? null : +(fairMarket * 100).toFixed(1),
      expectedValue: null,
      recommendation: "NO DECLARAR +EV: modelo experimental pendiente de backtesting",
      note,
      source: "BasketballStats.net",
      updatedAt: new Date(nbaCache.at).toISOString()
    };
  });
}

export async function analyzeGame({ sport, game, market }) {
  if (!game || !market) return { status: "NO_BET", message: "Faltan datos del partido o mercado." };
  if (sport === "nba") return analyzeNba(game, market);
  const sources = { soccer: "SoccerSTATS", nfl: "NFL.com", nhl: "NHL.com" };
  return {
    status: "NO_BET",
    message: "El motor estadístico de " + sport.toUpperCase() + " todavía no está integrado. No se genera un pick basado únicamente en las cuotas.",
    source: sources[sport] || "Sin fuente validada"
  };
}
