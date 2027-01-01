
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


const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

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
    if (date && !/^\\d{4}-\\d{2}-\\d{2}$/.test(date)) return res.status(400).json({ error: "Fecha inválida." });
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
\napp.listen(PORT, () => {
  console.log(`Sports Pick Lab running on port ${PORT}`);
});


