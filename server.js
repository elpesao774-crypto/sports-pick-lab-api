
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
const app = express();
app.use(cors());
app.use(express.json());
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
app.use(express.static(path.join(__dirname, "public")));
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_SPORTS_KEY;

const SPORTS = {
  nba: {
    host: "https://v2.nba.api-sports.io",
    endpoint: "/games"
  },
  soccer: {
    host: "https://v3.football.api-sports.io",
    endpoint: "/fixtures"
  },
  nhl: {
    host: "https://v1.hockey.api-sports.io",
    endpoint: "/games"
  },
  nfl: {
    host: "https://v1.american-football.api-sports.io",
    endpoint: "/games"
  },
  college: {
    host: "https://v1.american-football.api-sports.io",
    endpoint: "/games"
  }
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
        error: "API key is not configured on the server."
      });
    }

    const { sport, date } = req.query;
    const config = SPORTS[sport];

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

    const params = new URLSearchParams({ date });

    if (sport === "soccer") {
      params.set("timezone", "America/New_York");
    }

    if (sport === "college") {
      const league = process.env.NCAA_LEAGUE_ID;

      if (!league) {
        return res.status(400).json({
          error: "NCAA league ID has not been configured yet."
        });
      }

      params.set("league", league);
    }

    const url =
      `${config.host}${config.endpoint}?${params.toString()}`;

    const response = await fetch(url, {
      method: "GET",
      headers: {
        "x-apisports-key": API_KEY
      },
      signal: AbortSignal.timeout(15000)
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: "Sports provider request failed.",
        details: data
      });
    }

    if (data.errors && Object.keys(data.errors).length > 0) {
      return res.status(502).json({
        error: "Sports provider returned an error.",
        details: data.errors
      });
    }

    res.json({
      sport,
      date,
      results: data.results ?? 0,
      games: data.response ?? [],
      source: "API-SPORTS"
    });

  } catch (error) {
    res.status(500).json({
      error: "Could not retrieve games.",
      details: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`Sports Pick Lab API running on port ${PORT}`);
});
