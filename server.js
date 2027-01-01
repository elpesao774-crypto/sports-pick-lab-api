
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { analyzeGame } from "./prediction.js";

const app = express();
app.use(cors());
app.use(express.json());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.REALTIME_SPORTS_API_KEY;

const SPORTS = {
  nba: { sport: "basketball", league: "nba" },
  soccer: { sport: "soccer", league: "eng.1" },
  nhl: { sport: "hockey", league: "nhl" },
  nfl: { sport: "football", league: "nfl" },
  college: { sport: "football", league: "college-football" }
};

const SOCCER_LEAGUES = {
  "eng.1": "Premier League",
  "esp.1": "LaLiga",
  "ita.1": "Serie A",
  "ger.1": "Bundesliga",
  "fra.1": "Ligue 1",
  "uefa.champions": "Champions League",
  "uefa.europa": "Europa League",
  "uefa.europa.conf": "Conference League"
};

app.get("/", (req, res) => {
  res.json({
    status: "online",
    service: "Sports Pick Lab API"
  });
});

app.get("/api/games", async (req, res) => {
  try {
    if (!API_KEY) {
      return res.status(500).json({
        error: "Realtime Sports API key is missing."
      });
    }

    const { sport, date } = req.query;
    const config = SPORTS[sport] ? { ...SPORTS[sport] } : null;
    if (sport === "soccer") {
      const requestedLeague = String(req.query.league || "eng.1");
      if (!Object.prototype.hasOwnProperty.call(SOCCER_LEAGUES, requestedLeague)) {
        return res.status(400).json({ error: "Unsupported soccer league.", supportedLeagues: SOCCER_LEAGUES });
      }
      config.league = requestedLeague;
    }

    if (!config) {
      return res.status(400).json({
        error: "Unsupported sport."
      });
    }

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        error: "Date must use YYYY-MM-DD."
      });
    }

    const params = new URLSearchParams({
      date,
      limit: "100",
      includeOdds: "true"
    });

    const url =
      `https://www.realtimesportsapi.com/api/v1/sports/${config.sport}/leagues/${config.league}/events?${params}`;

    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${API_KEY}`
      },
      signal: AbortSignal.timeout(20000)
    });

    const data = await response.json();

    if (!response.ok || data.success === false) {
      return res.status(response.status || 502).json({
        error: "Realtime Sports API request failed.",
        details: data
      });
    }

    const events = Array.isArray(data.data) ? data.data : [];

    const games = events.map(game => {
      const home = game.homeTeam || {};
      const away = game.awayTeam || {};

      const logo = value => {
        if (!value) return "";
        return value.startsWith("http")
          ? value
          : `https://www.realtimesportsapi.com${value}`;
      };

      return {
        ...game,
        teams: {
          home: {
            name: home.name || "Local",
            logo: logo(home.logo)
          },
          visitors: {
            name: away.name || "Visitante",
            logo: logo(away.logo)
          }
        },
        scores: {
          home: { points: home.score ?? null },
          visitors: { points: away.score ?? null }
        },
        status: {
          long:
            game.status?.detail ||
            game.status?.description ||
            game.status?.state ||
            "Programado"
        }
      };
    });

    return res.json({
      sport,
      date,
      results: games.length,
      games,
      source: "Realtime Sports API"
    });

  } catch (error) {
    return res.status(500).json({
      error: "Could not retrieve games.",
      details: error.message
    });
  }
});


app.post("/api/analyze", async (req, res) => {
  try {
    const { sport, game, market, league } = req.body || {};
    if (!SPORTS[sport]) return res.status(400).json({ error: "Unsupported sport." });
    const result = await analyzeGame({ sport, game, market, league });
    return res.json(result);
  } catch (error) {
    return res.status(502).json({
      status: "NO_BET",
      message: "No fue posible completar el análisis estadístico.",
      details: error.message
    });
  }
});


const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

app.get("/api/diagnostics/supabase", async (req, res) => {
  let projectHost = null;
  try { projectHost = SUPABASE_URL ? new URL(SUPABASE_URL).host : null; } catch {}
  const result = {
    supabaseUrlConfigured: Boolean(SUPABASE_URL),
    serviceRoleKeyConfigured: Boolean(SUPABASE_SERVICE_ROLE_KEY),
    projectHost,
    tableCheck: "not_checked"
  };
  if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const rows = await supabaseRequest("picks?select=id&limit=1", { method: "GET" });
      result.tableCheck = "ok";
      result.rowsReturned = Array.isArray(rows) ? rows.length : null;
    } catch (error) {
      result.tableCheck = "error";
      result.tableError = error.message;
      result.tableHttpStatus = error.status || null;
    }
  }
  return res.json(result);
});

async function supabaseRequest(pathname, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    const error = new Error("Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en Render.");
    error.status = 503;
    throw error;
  }
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + pathname, {
    ...options,
    headers: {
      "apikey": SUPABASE_SERVICE_ROLE_KEY,
      "Authorization": "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
      "Prefer": options.prefer || "return=representation",
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.text();
  let data = null;
  try { data = body ? JSON.parse(body) : null; } catch { data = body; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.hint || ("Supabase HTTP " + response.status));
    error.status = response.status;
    throw error;
  }
  return data;
}

app.post("/api/picks", async (req, res) => {
  try {
    const items = Array.isArray(req.body?.picks) ? req.body.picks : [];
    if (!items.length) return res.json({ saved: 0 });
    const rows = items.filter(p => p && p.pick && p.game_id && p.market).map(p => ({
      sport: p.sport,
      league: p.league || null,
      game_id: String(p.game_id),
      game_date: p.game_date || null,
      home_team: p.home_team || null,
      away_team: p.away_team || null,
      market: p.market,
      pick: p.pick,
      probability: Number.isFinite(Number(p.probability)) ? Number(p.probability) : null,
      american_odds: p.american_odds || null,
      projection: p.projection || null,
      source: p.source || null,
      result: "pending"
    }));
    if (!rows.length) return res.json({ saved: 0 });
    const data = await supabaseRequest("picks?on_conflict=sport,game_id,market", {
      method: "POST",
      body: JSON.stringify(rows),
      prefer: "resolution=ignore-duplicates,return=representation"
    });
    return res.json({ saved: Array.isArray(data) ? data.length : 0 });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "No se pudieron guardar los picks.", details: error.message });
  }
});

app.get("/api/picks", async (req, res) => {
  try {
    const date = String(req.query.date || "");
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Fecha inválida." });
    const filters = ["select=*", "order=game_date.desc.nullslast,created_at.desc", "limit=300"];
    if (date) {
      const start = encodeURIComponent(date + "T00:00:00");
      const end = encodeURIComponent(date + "T23:59:59.999");
      filters.push("game_date=gte." + start, "game_date=lte." + end);
    }
    if (req.query.sport && SPORTS[req.query.sport]) filters.push("sport=eq." + encodeURIComponent(req.query.sport));
    const data = await supabaseRequest("picks?" + filters.join("&"), { method: "GET" });
    return res.json({ picks: Array.isArray(data) ? data : [] });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "No se pudo cargar el historial.", details: error.message });
  }
});

app.get("/api/top-picks", async (req, res) => {
  try {
    const sport = String(req.query.sport || "");
    const date = String(req.query.date || "");
    const requestedLeague = String(req.query.league || "eng.1");
    if (!["nba", "soccer"].includes(sport)) return res.status(400).json({ error: "Top 3 disponible solo para NBA y Soccer." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Fecha inválida." });
    if (!API_KEY) return res.status(500).json({ error: "Falta REALTIME_SPORTS_API_KEY en Render." });

    const leagueCodes = sport === "soccer" ? Object.keys(SOCCER_LEAGUES) : [null];
    const markets = sport === "nba"
      ? ["Moneyline"]
      : ["1X2", "Double Chance", "Spread (Asian Handicap)", "Over / Under Goals", "Both Teams To Score", "Corners Over / Under"];
    const candidates = [], skipped = [], leagueResults = [];

    for (const league of leagueCodes) {
      const config = { ...SPORTS[sport] };
      if (sport === "soccer") config.league = league;
      try {
        const params = new URLSearchParams({ date, limit: "100", includeOdds: "true" });
        const url = `https://www.realtimesportsapi.com/api/v1/sports/${config.sport}/leagues/${config.league}/events?${params}`;
        const response = await fetch(url, { headers: { Authorization: `Bearer ${API_KEY}` }, signal: AbortSignal.timeout(20000) });
        const payload = await response.json();
        if (!response.ok || payload.success === false) {
          leagueResults.push({ league, name: SOCCER_LEAGUES[league] || league, games: 0, status: "provider_error" });
          skipped.push({ league, reason: "Proveedor no disponible para esta competición." });
          continue;
        }
        const games = Array.isArray(payload.data) ? payload.data : [];
        leagueResults.push({ league, name: SOCCER_LEAGUES[league] || league, games: games.length, status: "loaded" });
        for (const game of games) {
          for (const market of markets) {
            try {
              const result = await analyzeGame({ sport, game, market, league: league || requestedLeague });
              if (result.status !== "EXPERIMENTAL" || !result.pick || !Number.isFinite(Number(result.probability)) || !result.americanOdds || result.betStatus !== "MODEL_EDGE_UNVALIDATED") {
                skipped.push({ league, game: game.name || game.shortName || "Partido", market, reason: result.recommendation || result.message || "No supera el filtro de punto de equilibrio." });
                continue;
              }
              candidates.push({
                gameId: String(game.id || game.eventId || game.uid || ""),
                game: game.name || game.shortName || ((game.awayTeam?.name || "Visitante") + " @ " + (game.homeTeam?.name || "Local")),
                league: SOCCER_LEAGUES[league] || league || "NBA",
                leagueCode: league,
                homeTeam: game.homeTeam?.name || "",
                awayTeam: game.awayTeam?.name || "",
                kickoff: game.date?.start || game.date || game.startTime || null,
                market, pick: result.pick, probability: Number(result.probability),
                americanOdds: result.americanOdds, breakEvenProbability: result.breakEvenProbability ?? null,
                expectedValuePer100: result.expectedValuePer100 ?? null,
                marketProbabilityNoVig: result.marketProbabilityNoVig ?? null,
                projection: result.projection || null, note: result.note || "", source: result.source || "Modelo experimental"
              });
            } catch (error) {
              skipped.push({ league, game: game.name || game.shortName || "Partido", market, reason: error.message });
            }
          }
        }
      } catch (error) {
        leagueResults.push({ league, name: SOCCER_LEAGUES[league] || league, games: 0, status: "error" });
        skipped.push({ league, reason: error.message });
      }
    }

    const ranked = candidates.sort((a, b) => {
      const aHasMarket = Number.isFinite(Number(a.marketProbabilityNoVig));
      const bHasMarket = Number.isFinite(Number(b.marketProbabilityNoVig));
      if (aHasMarket && bHasMarket) {
        const edge = (b.probability - Number(b.marketProbabilityNoVig)) - (a.probability - Number(a.marketProbabilityNoVig));
        if (edge !== 0) return edge;
      } else if (aHasMarket !== bHasMarket) return aHasMarket ? -1 : 1;
      return b.probability - a.probability;
    });
    const top = ranked.slice(0, 3).map(x => {
      const hasMarket = Number.isFinite(Number(x.marketProbabilityNoVig));
      const edge = hasMarket ? x.probability - Number(x.marketProbabilityNoVig) : null;
      return { ...x, modelEdgePercentagePoints: edge === null ? null : +edge.toFixed(1), qualifies: edge !== null && edge > 0, comparisonAvailable: hasMarket };
    });
    const positiveEdgeCount = ranked.filter(x => Number.isFinite(Number(x.marketProbabilityNoVig)) && x.probability > Number(x.marketProbabilityNoVig)).length;
    return res.json({
      sport, date, league: sport === "soccer" ? "Todas las competiciones europeas configuradas" : null,
      leaguesChecked: leagueResults, marketsChecked: markets,
      picks: top, candidatesEvaluated: candidates.length, rankedCount: ranked.length,
      positiveEdgeCount, comparisonUnavailableCount: ranked.filter(x => !Number.isFinite(Number(x.marketProbabilityNoVig))).length,
      skippedCount: skipped.length,
      status: positiveEdgeCount ? "EXPERIMENTAL" : "NO_BET",
      message: "Ranking experimental entre competiciones y mercados con datos disponibles. Los modelos no están calibrados ni validados; los mercados sin cuotas suficientes se descartan."
    });
  } catch (error) {
    return res.status(502).json({ error: "No se pudo generar el Top 3.", details: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Sports Pick Lab running on port ${PORT}`);
});


