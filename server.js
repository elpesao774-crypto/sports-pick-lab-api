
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

app.listen(PORT, () => {
  console.log(`Sports Pick Lab running on port ${PORT}`);
});


