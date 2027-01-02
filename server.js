
import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { analyzeGame } from "./prediction.js";
import { createHmac, timingSafeEqual } from "crypto";

const app = express();
app.use(cors());
app.use(express.json());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(express.static(path.join(__dirname, "public")));

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.REALTIME_SPORTS_API_KEY;
const PICKS_API_SECRET = process.env.PICKS_API_SECRET;

function signToken(payload) {
  if (!PICKS_API_SECRET || PICKS_API_SECRET.length < 32) throw new Error("PICKS_API_SECRET debe configurarse en Render con al menos 32 caracteres.");
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 10 * 60 * 1000 })).toString("base64url");
  const signature = createHmac("sha256", PICKS_API_SECRET).update(body).digest("base64url");
  return body + "." + signature;
}
function verifyToken(token, expectedType) {
  if (!PICKS_API_SECRET || typeof token !== "string") return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra) return null;
  const expected = createHmac("sha256", PICKS_API_SECRET).update(body).digest();
  let actual;
  try { actual = Buffer.from(signature, "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (payload.exp < Date.now() || payload.type !== expectedType) return null;
    return payload;
  } catch { return null; }
}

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

      const gameId = String(game.id || game.eventId || game.uid || "");
      const gameToken = signToken({ type: "game", sport, league: config.league, game });
      return {
        ...game,
        gameToken,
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
    const signedGame = verifyToken(req.body?.gameToken, "game");
    if (!signedGame) return res.status(401).json({ status: "NO_BET", error: "Token de partido inválido o vencido. Vuelve a cargar el calendario." });
    const { sport, game, league } = signedGame;
    const market = String(req.body?.market || "");
    if (!SPORTS[sport] || !game || !market) return res.status(400).json({ error: "Datos de análisis inválidos." });
    const startValue = game.date?.start || game.date || game.startTime;
    const startMs = Date.parse(startValue);
    if (!Number.isFinite(startMs)) return res.status(400).json({ status: "NO_BET", message: "No se puede verificar la hora de inicio del partido. No se guarda el pick." });
    if (startMs <= Date.now()) return res.status(409).json({ status: "NO_BET", message: "El partido ya comenzó o su hora de inicio ya pasó. No se guarda el pick." });
    const result = await analyzeGame({ sport, game, market, league });
    const gameId = String(game.id || game.eventId || game.uid || "");
    const gameDate = new Date(startMs).toISOString();
    const homeTeam = game.homeTeam?.name || game.teams?.home?.name || "Local";
    const awayTeam = game.awayTeam?.name || game.teams?.visitors?.name || "Visitante";
    try {
      await supabaseRequest("analysis_runs", {
        method: "POST",
        body: JSON.stringify([{
          sport,
          league: league || null,
          game_id: gameId,
          game_date: gameDate,
          home_team: homeTeam,
          away_team: awayTeam,
          market,
          status: result.status || "NO_BET",
          pick: result.pick || null,
          probability: result.probability == null ? null : Number(result.probability),
          market_probability_no_vig: result.marketProbabilityNoVig == null ? null : Number(result.marketProbabilityNoVig),
          american_odds: result.americanOdds || null,
          bet_status: result.betStatus || (result.status === "EXPERIMENTAL" ? "EXPERIMENTAL" : "NO_BET"),
          projection: result.projection || null,
          source: result.source || null,
          note: result.note || result.message || null,
          model_version: "experimental-v1"
        }])
      });
      result.analysisLogged = true;
    } catch (logError) {
      result.analysisLogged = false;
      console.error("[BACKTEST_LOG_ERROR]", logError.status || "", logError.message || logError);
      result.analysisLogWarning = "No se pudo registrar este análisis en el historial de backtesting.";
    }
    if (result.status === "EXPERIMENTAL" && result.pick) {
      result.saveToken = signToken({ type: "pick", sport, league, gameId: String(game.id || game.eventId || game.uid || ""), gameDate: new Date(startMs).toISOString(), homeTeam: game.homeTeam?.name || game.teams?.home?.name || "Local", awayTeam: game.awayTeam?.name || game.teams?.visitors?.name || "Visitante", market, result });
    }
    return res.json(result);
  } catch (error) {
    return res.status(502).json({ status: "NO_BET", message: "No fue posible completar el análisis estadístico.", details: error.message });
  }
});


app.post("/api/automation/scan", async (req, res) => {
  try {
    const secret = process.env.AUTOMATION_SECRET;
    const supplied = req.headers["x-automation-secret"];
    if (!secret || secret.length < 32 || typeof supplied !== "string" || supplied.length !== secret.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(secret))) {
      return res.status(401).json({ error: "Unauthorized automation request." });
    }
    if (!API_KEY) return res.status(503).json({ error: "Realtime Sports API key is missing." });
    const date = new Date().toISOString().slice(0, 10);
    const scanConfigs = [
      { sport: "nba", providerSport: "basketball", league: "nba", markets: ["Moneyline", "Spread", "Over / Under Points"] },
      { sport: "nfl", providerSport: "football", league: "nfl", markets: ["Moneyline", "Spread", "Over / Under Points"] },
      { sport: "soccer", providerSport: "soccer", league: "eng.1", markets: ["1X2", "Double Chance", "Spread (Asian Handicap)", "Over / Under Goals", "Both Teams To Score", "Corners Over / Under"] },
      { sport: "nhl", providerSport: "hockey", league: "nhl", markets: ["Moneyline", "Puck Line", "Over / Under Goals"] },
      { sport: "college", providerSport: "football", league: "college-football", markets: ["Moneyline", "Spread", "Over / Under Points"] }
    ];
    const summary = { date, sportsScanned: 0, gamesFound: 0, analysesAttempted: 0, analysesLogged: 0, providerErrors: [] };
    for (const config of scanConfigs) {
      const params = new URLSearchParams({ date, limit: "100", includeOdds: "true" });
      const url = "https://www.realtimesportsapi.com/api/v1/sports/" + config.providerSport +
        "/leagues/" + config.league + "/events?" + params;
      const response = await fetch(url, {
        headers: { Authorization: "Bearer " + API_KEY },
        signal: AbortSignal.timeout(20000)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        summary.providerErrors.push({ sport: config.sport, status: response.status || 502 });
        continue;
      }
      summary.sportsScanned++;
      const games = (Array.isArray(payload.data) ? payload.data : []).filter(game => {
        const start = Date.parse(game.date?.start || game.date || game.startTime || "");
        return Number.isFinite(start) && start > Date.now();
      }).slice(0, 12);
      summary.gamesFound += games.length;
      for (const game of games) {
        const startMs = Date.parse(game.date?.start || game.date || game.startTime);
        const gameId = String(game.id || game.eventId || game.uid || "");
        const homeTeam = game.homeTeam?.name || "Local";
        const awayTeam = game.awayTeam?.name || "Visitante";
        for (const market of config.markets) {
          summary.analysesAttempted++;
          let result;
          try {
            result = await analyzeGame({ sport: config.sport, game, market, league: config.league });
          } catch (error) {
            result = { status: "NO_BET", message: error.message, source: "automatic-scan" };
          }
          try {
            await supabaseRequest("analysis_runs", {
              method: "POST",
              body: JSON.stringify([{
                sport: config.sport, league: config.league, game_id: gameId,
                game_date: new Date(startMs).toISOString(), home_team: homeTeam, away_team: awayTeam,
                market, status: result.status || "NO_BET", pick: result.pick || null,
                probability: result.probability == null ? null : Number(result.probability),
                market_probability_no_vig: result.marketProbabilityNoVig == null ? null : Number(result.marketProbabilityNoVig),
                american_odds: result.americanOdds || null,
                bet_status: result.betStatus || "NO_BET",
                projection: result.projection || null, source: result.source || "automatic-scan",
                note: result.note || result.message || null, model_version: "experimental-v1-auto"
              }])
            });
            summary.analysesLogged++;
          } catch (error) {
            summary.providerErrors.push({ sport: config.sport, gameId, market, databaseError: error.message });
          }
        }
      }
    }
    return res.json({ ok: true, ...summary });
  } catch (error) {
    return res.status(500).json({ error: "Automatic scan failed.", details: error.message });
  }
});


app.post("/api/automation/settle", async (req, res) => {
  try {
    const secret = process.env.AUTOMATION_SECRET;
    const supplied = req.headers["x-automation-secret"];
    if (!secret || secret.length < 32 || typeof supplied !== "string" || supplied.length !== secret.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(secret))) {
      return res.status(401).json({ error: "Unauthorized automation request." });
    }
    if (!API_KEY) return res.status(503).json({ error: "Realtime Sports API key is missing." });
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    const pending = await supabaseRequest(
      "analysis_runs?select=id,sport,league,game_id,game_date,home_team,away_team,market,pick&result=eq.pending&pick=not.is.null&game_date=gte." +
      encodeURIComponent(since) + "&game_date=lt." + encodeURIComponent(new Date().toISOString()) + "&order=game_date.asc&limit=500",
      { method: "GET" }
    );
    if (!pending.length) return res.json({ checked: 0, settled: 0, message: "No hay análisis pendientes recientes para liquidar." });

    const groups = new Map();
    for (const row of pending) {
      const day = String(row.game_date).slice(0, 10);
      const league = row.league || (row.sport === "soccer" ? "eng.1" : SPORTS[row.sport]?.league);
      const key = [row.sport, league, day].join("|");
      if (!groups.has(key)) groups.set(key, { sport: row.sport, league, day, rows: [] });
      groups.get(key).rows.push(row);
    }
    const gamesByGroup = new Map();
    const errors = [];
    for (const [key, group] of groups) {
      const config = SPORTS[group.sport];
      if (!config) continue;
      const params = new URLSearchParams({ date: group.day, limit: "100", includeOdds: "false" });
      try {
        const response = await fetch("https://www.realtimesportsapi.com/api/v1/sports/" + config.sport +
          "/leagues/" + group.league + "/events?" + params, {
          headers: { Authorization: "Bearer " + API_KEY }, signal: AbortSignal.timeout(20000)
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.success === false) {
          errors.push({ sport: group.sport, date: group.day, status: response.status || 502 });
          continue;
        }
        gamesByGroup.set(key, Array.isArray(payload.data) ? payload.data : []);
      } catch (error) {
        errors.push({ sport: group.sport, date: group.day, error: error.message });
      }
    }

    let settled = 0;
    const updates = [];
    for (const [key, group] of groups) {
      const games = gamesByGroup.get(key) || [];
      for (const row of group.rows) {
        const game = games.find(g => String(g.id || g.eventId || g.uid || "") === String(row.game_id));
        if (!game) continue;
        const statusText = String(game.status?.detail || game.status?.description || game.status?.state || "").toLowerCase();
        const final = /final|finished|complete|completed|ended|full time|\bft\b/.test(statusText);
        const hs = Number(game.homeTeam?.score), as = Number(game.awayTeam?.score);
        if (!final || !Number.isFinite(hs) || !Number.isFinite(as)) continue;
        const margin = hs - as, total = hs + as;
        const selection = String(row.pick || "").trim();
        let outcome = null;
        const home = String(row.home_team || game.homeTeam?.name || "").toLowerCase();
        const away = String(row.away_team || game.awayTeam?.name || "").toLowerCase();
        if (["Moneyline", "1X2"].includes(row.market)) {
          const winner = margin > 0 ? home : margin < 0 ? away : "draw";
          outcome = selection.toLowerCase() === winner ? "won" : "lost";
          if (row.market === "Moneyline" && margin === 0) outcome = "push";
          if (row.market === "1X2" && ["empate", "draw", "x"].includes(selection.toLowerCase())) outcome = margin === 0 ? "won" : "lost";
        } else if (row.market === "Double Chance") {
          const keyPick = selection.toUpperCase().replace(/\s/g, "");
          if (["1X", "12", "X2"].includes(keyPick)) {
            const hit = keyPick === "1X" ? margin >= 0 : keyPick === "12" ? margin !== 0 : margin <= 0;
            outcome = hit ? "won" : "lost";
          }
        } else if (["Both Teams To Score"].includes(row.market)) {
          if (/^(sí|si|yes|no)$/i.test(selection)) {
            const yes = hs > 0 && as > 0;
            outcome = yes === /^(sí|si|yes)$/i.test(selection) ? "won" : "lost";
          }
        } else if (["Over / Under Points", "Over / Under Goals"].includes(row.market)) {
          const m = selection.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
          if (m) {
            const line = Number(m[2]);
            outcome = total === line ? "push" : ((total > line) === (m[1].toLowerCase() === "over") ? "won" : "lost");
          }
        } else if (["Spread", "Spread (Asian Handicap)", "Puck Line"].includes(row.market)) {
          const m = selection.match(/^(.+?)\s+([+-]\d+(?:\.\d+)?)$/);
          if (m) {
            const team = m[1].trim().toLowerCase(), line = Number(m[2]);
            const diff = (team === home ? margin : team === away ? -margin : NaN) + line;
            if (Number.isFinite(diff)) outcome = diff === 0 ? "push" : diff > 0 ? "won" : "lost";
          }
        }
        // Corner totals and unrecognized selections stay pending; never guess a result.
        if (!outcome) continue;
        await supabaseRequest("analysis_runs?id=eq." + encodeURIComponent(row.id), {
          method: "PATCH",
          body: JSON.stringify({ result: outcome, settled_at: new Date().toISOString() }),
          prefer: "return=minimal"
        });
        settled++;
        updates.push({ id: row.id, sport: row.sport, market: row.market, result: outcome });
      }
    }
    return res.json({ ok: true, checked: pending.length, settled, updates, providerErrors: errors,
      message: "Solo se liquidan mercados reconocidos con marcador final confirmado. Los demás permanecen pendientes." });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "Automatic settlement failed.", details: error.message });
  }
});


const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

app.get("/api/diagnostics/supabase", (req, res) => res.status(404).json({ error: "Not found." }));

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
    const signed = verifyToken(req.body?.saveToken, "pick");
    if (!signed) return res.status(401).json({ error: "Autorización inválida o vencida. Vuelve a generar el análisis." });
    const { sport, league, gameId, gameDate, homeTeam, awayTeam, market, result } = signed;
    if (!SPORTS[sport] || !gameId || !market || !result?.pick) return res.status(400).json({ error: "Pick firmado inválido." });
    if (Date.parse(gameDate) <= Date.now()) return res.status(409).json({ error: "El partido ya comenzó; no se puede guardar." });
    const row = {
      sport, league: league || null, game_id: gameId, game_date: gameDate,
      home_team: homeTeam, away_team: awayTeam, market, pick: result.pick,
      probability: Number.isFinite(Number(result.probability)) ? Number(result.probability) : null,
      american_odds: result.americanOdds || null, projection: result.projection || null,
      source: result.source || null, result: "pending"
    };
    const data = await supabaseRequest("picks?on_conflict=sport,game_id,market", {
      method: "POST", body: JSON.stringify([row]),
      prefer: "resolution=ignore-duplicates,return=representation"
    });
    return res.json({ saved: Array.isArray(data) ? data.length : 0 });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "No se pudieron guardar los picks.", details: error.message });
  }
});

app.post("/api/picks/settle", async (req, res) => {
  try {
    const signed = verifyToken(req.body?.settleToken, "settle");
    if (!signed) return res.status(401).json({ error: "Autorización inválida o vencida." });
    const date = String(signed.date || "");
    const sport = String(signed.sport || "nba");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: "Fecha inválida." });
    if (!["nba", "soccer"].includes(sport)) return res.status(400).json({ error: "La liquidación automática está disponible para NBA y Soccer." });
    if (!API_KEY) return res.status(503).json({ error: "Falta REALTIME_SPORTS_API_KEY." });

    const startDate = encodeURIComponent(date + "T00:00:00");
    const endDate = encodeURIComponent(date + "T23:59:59.999");
    const pending = await supabaseRequest("picks?select=id,sport,league,game_id,game_date,home_team,away_team,market,pick,result&sport=eq." + sport + "&result=eq.pending&game_date=gte." + startDate + "&game_date=lte." + endDate, { method: "GET" });
    if (!pending.length) return res.json({ checked: 0, settled: 0, message: "No hay picks pendientes para esta fecha." });

    const leagueCodes = sport === "soccer"
      ? [...new Set(pending.map(p => SOCCER_LEAGUES[p.league] ? p.league : "eng.1"))]
      : ["nba"];
    const gamesByLeague = new Map();
    for (const league of leagueCodes) {
      const config = { ...SPORTS[sport], ...(sport === "soccer" ? { league } : {}) };
      const params = new URLSearchParams({ date, limit: "100", includeOdds: "false" });
      const response = await fetch("https://www.realtimesportsapi.com/api/v1/sports/" + config.sport + "/leagues/" + config.league + "/events?" + params, {
        headers: { Authorization: "Bearer " + API_KEY }, signal: AbortSignal.timeout(20000)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) continue;
      gamesByLeague.set(league, Array.isArray(payload.data) ? payload.data : []);
    }

    let settled = 0;
    const updates = [];
    for (const pick of pending) {
      const league = sport === "soccer" ? (SOCCER_LEAGUES[pick.league] ? pick.league : "eng.1") : "nba";
      const games = gamesByLeague.get(league) || [];
      const game = games.find(g => String(g.id || g.eventId || g.uid || "") === String(pick.game_id));
      if (!game) continue;
      const statusText = String(game.status?.detail || game.status?.description || game.status?.state || "").toLowerCase();
      const isFinal = /final|finished|complete|completed|ended|full time|ft/.test(statusText);
      const homeScore = Number(game.homeTeam?.score);
      const awayScore = Number(game.awayTeam?.score);
      if (!isFinal || !Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;

      const margin = homeScore - awayScore;
      const total = homeScore + awayScore;
      const selection = String(pick.pick || "").trim();
      let result = null;
      if (sport === "nba") {
        if (pick.market === "Moneyline") {
          const winner = margin > 0 ? pick.home_team : margin < 0 ? pick.away_team : "Empate";
          result = selection.toLowerCase() === String(winner).toLowerCase() ? "won" : "lost";
        } else if (pick.market === "Spread") {
          const m = selection.match(/^(.+?)\s+([+-]\d+(?:\.\d+)?)$/);
          if (m) {
            const team = m[1].trim().toLowerCase(), line = Number(m[2]);
            const isHome = team === String(pick.home_team).toLowerCase();
            const isAway = team === String(pick.away_team).toLowerCase();
            if (isHome || isAway) {
              const adjusted = (isHome ? margin : -margin) + line;
              result = adjusted > 0 ? "won" : adjusted < 0 ? "lost" : "push";
            }
          }
        } else if (pick.market === "Over / Under Points") {
          const m = selection.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
          if (m) {
            const line = Number(m[2]);
            result = total > line ? (m[1].toLowerCase() === "over" ? "won" : "lost")
              : total < line ? (m[1].toLowerCase() === "under" ? "won" : "lost") : "push";
          }
        }
      } else {
        const homeName = String(pick.home_team || game.homeTeam?.name || "").toLowerCase();
        const awayName = String(pick.away_team || game.awayTeam?.name || "").toLowerCase();
        const homeWon = homeScore > awayScore, awayWon = awayScore > homeScore, draw = homeScore === awayScore;
        if (pick.market === "1X2") {
          result = selection.toLowerCase() === homeName ? (homeWon ? "won" : "lost")
            : selection.toLowerCase() === awayName ? (awayWon ? "won" : "lost")
            : selection.toLowerCase() === "empate" || selection.toLowerCase() === "draw" ? (draw ? "won" : "lost") : null;
        } else if (pick.market === "Double Chance") {
          const key = selection.toUpperCase().replace(/\s/g, "");
          if (["1X", "12", "X2"].includes(key)) {
            const hit = key === "1X" ? (homeWon || draw) : key === "12" ? (homeWon || awayWon) : (awayWon || draw);
            result = hit ? "won" : "lost";
          }
        } else if (pick.market === "Both Teams To Score") {
          const m = selection.match(/^(sí|si|yes|no)$/i);
          if (m) {
            const scoredBoth = homeScore > 0 && awayScore > 0;
            const wantsYes = /^(sí|si|yes)$/i.test(m[1]);
            result = scoredBoth === wantsYes ? "won" : "lost";
          }
        } else if (pick.market === "Over / Under Goals") {
          const m = selection.match(/^(over|under)\s+(\d+(?:\.\d+)?)$/i);
          if (m) {
            const line = Number(m[2]);
            result = total > line ? (m[1].toLowerCase() === "over" ? "won" : "lost")
              : total < line ? (m[1].toLowerCase() === "under" ? "won" : "lost") : "push";
          }
        } else if (pick.market === "Spread (Asian Handicap)") {
          const m = selection.match(/^(.+?)\s+([+-]\d+(?:\.\d+)?)$/);
          if (m) {
            const team = m[1].trim().toLowerCase(), line = Number(m[2]);
            const isHome = team === homeName, isAway = team === awayName;
            if (isHome || isAway) {
              const adjusted = (isHome ? margin : -margin) + line;
              result = adjusted > 0 ? "won" : adjusted < 0 ? "lost" : "push";
            }
          }
        }
      }
      // Corners are intentionally not settled: the connected free data source
      // does not provide a verified final corner count.
      if (result) {
        await supabaseRequest("picks?id=eq." + encodeURIComponent(pick.id), {
          method: "PATCH", body: JSON.stringify({ result, settled_at: new Date().toISOString() }), prefer: "return=minimal"
        });
        settled++;
        updates.push({ id: pick.id, sport, league, market: pick.market, result });
      }
    }
    return res.json({ checked: pending.length, settled, updates, message: "Solo se liquidan picks con partido final, marcador válido y mercado reconocido. Córners quedan pendientes por falta de resultado verificable." });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "No se pudieron actualizar los resultados.", details: error.message });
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
    const settleToken = date && ["nba", "soccer"].includes(String(req.query.sport || "")) ? signToken({ type: "settle", date, sport: String(req.query.sport) }) : null;
    return res.json({ picks: Array.isArray(data) ? data : [], settleToken });
  } catch (error) {
    return res.status(error.status || 502).json({ error: "No se pudo cargar el historial.", details: error.message });
  }
});

app.get("/api/picks/performance", async (req, res) => {
  try {
    const sport = String(req.query.sport || "");
    const filters = ["select=sport,market,probability,american_odds,result", "order=created_at.desc", "limit=5000"];
    if (sport && SPORTS[sport]) filters.push("sport=eq." + encodeURIComponent(sport));
    const picks = await supabaseRequest("picks?" + filters.join("&"), { method: "GET" });
    const groups = new Map();
    const sports = new Map();
    const overall = { total:0, won:0, lost:0, push:0, pending:0, oddsCount:0, netUnits:0, stakedUnits:0 };
    const add = (g,p) => {
      g.total++;
      if (p.result === "won") g.won++;
      else if (p.result === "lost") g.lost++;
      else if (p.result === "push") g.push++;
      else g.pending++;
      const odds = Number(String(p.american_odds ?? "").replace("+", ""));
      if (["won","lost","push"].includes(p.result) && Number.isFinite(odds) && odds !== 0) {
        g.oddsCount++; g.stakedUnits++;
        if (p.result === "won") g.netUnits += odds > 0 ? odds / 100 : 100 / Math.abs(odds);
        else if (p.result === "lost") g.netUnits -= 1;
      }
    };
    for (const p of (Array.isArray(picks) ? picks : [])) {
      const sportName = String(p.sport || "unknown");
      const marketName = String(p.market || "unknown");
      const key = sportName + "|" + marketName;
      if (!groups.has(key)) groups.set(key, { sport:sportName, market:marketName, total:0, won:0, lost:0, push:0, pending:0, oddsCount:0, netUnits:0, stakedUnits:0 });
      if (!sports.has(sportName)) sports.set(sportName, { sport:sportName, total:0, won:0, lost:0, push:0, pending:0, oddsCount:0, netUnits:0, stakedUnits:0 });
      add(groups.get(key),p); add(sports.get(sportName),p); add(overall,p);
    }
    const finish = g => ({
      ...g,
      winRate: g.won + g.lost ? +(100 * g.won / (g.won + g.lost)).toFixed(1) : null,
      netUnits: +g.netUnits.toFixed(2),
      roi: g.stakedUnits ? +(100 * g.netUnits / g.stakedUnits).toFixed(1) : null
    });
    const summary = [...groups.values()].map(finish).sort((a,b) => (b.roi ?? -999) - (a.roi ?? -999));
    const sportSummary = [...sports.values()].map(finish).sort((a,b) => (b.roi ?? -999) - (a.roi ?? -999));
    return res.json({
      sport: sport || "all",
      overall: finish(overall),
      totalPicks: Array.isArray(picks) ? picks.length : 0,
      settled: overall.won + overall.lost + overall.push,
      sports: sportSummary,
      groups: summary,
      note: "ROI calculado con 1 unidad apostada por pick y solo cuotas americanas disponibles. Los picks sin cuota se excluyen del ROI. Es rendimiento histórico descriptivo, no una garantía ni validación predictiva."
    });
  } catch (error) {
    return res.status(error.status || 502).json({ error:"No se pudo calcular el rendimiento.", details:error.message });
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


