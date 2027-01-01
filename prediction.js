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

  // BasketballStats renders the team table as linked content blocks, not <tr> rows.
  const knownTeams = new Set([
    "Atlanta Hawks","Boston Celtics","Brooklyn Nets","Charlotte Hornets","Chicago Bulls",
    "Cleveland Cavaliers","Dallas Mavericks","Denver Nuggets","Detroit Pistons","Golden State Warriors",
    "Houston Rockets","Indiana Pacers","Los Angeles Clippers","Los Angeles Lakers","Memphis Grizzlies",
    "Miami Heat","Milwaukee Bucks","Minnesota Timberwolves","New Orleans Pelicans","New York Knicks",
    "Oklahoma City Thunder","Orlando Magic","Philadelphia 76ers","Phoenix Suns","Portland Trail Blazers",
    "Sacramento Kings","San Antonio Spurs","Toronto Raptors","Utah Jazz","Washington Wizards"
  ]);
  const anchors = [];
  const anchorRegex = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(html)) !== null) {
    const name = clean(match[1]);
    if (knownTeams.has(name)) anchors.push({ name, end: anchorRegex.lastIndex });
  }

  const teams = {};
  for (let i = 0; i < anchors.length; i++) {
    const current = anchors[i];
    const nextStart = anchors[i + 1] ? html.indexOf("<a", current.end) : -1;
    // Use the next recognized team anchor as the boundary, not arbitrary links.
    const nextTeam = anchors[i + 1];
    const segmentEnd = nextTeam ? html.lastIndexOf("<a", nextTeam.end) : Math.min(html.length, current.end + 5000);
    const segment = html.slice(current.end, segmentEnd > current.end ? segmentEnd : Math.min(html.length, current.end + 1800));
    const plain = clean(segment);
    const nums = (plain.match(/-?\d+(?:\.\d+)?%?/g) || [])
      .map(v => Number(v.replace("%", "")));
    // MP, W, L, WR%, Form, PPG, OR, DR, Pace
    const [mp, wins, losses, winRate, form, ppg, off, def, pace] = nums;
    if (
      [mp, wins, losses, winRate, form, ppg, off, def, pace].every(Number.isFinite) &&
      mp >= 1 && mp <= 100 && wins >= 0 && wins <= 82 &&
      losses >= 0 && losses <= 82 && ppg > 70 && ppg < 150 &&
      off > 80 && off < 140 && def > 80 && def < 140 &&
      pace > 80 && pace < 115
    ) {
      teams[current.name.toLowerCase()] = { name: current.name, ppg, off, def, pace };
    }
  }

  if (Object.keys(teams).length < 20) {
    throw new Error("BasketballStats: se detectaron " + anchors.length +
      " enlaces de equipos, pero solo " + Object.keys(teams).length +
      " registros estadísticos válidos. Se cancela el análisis para evitar datos inventados.");
  }
  nbaCache = { at: Date.now(), teams };
  return teams;
}

const SOCCERSTATS_PATHS = {
  "eng.1": ["england","premier-league","england"],
  "esp.1": ["spain","laliga","spain"],
  "ita.1": ["italy","serie-a","italy"],
  "ger.1": ["germany","bundesliga","germany"],
  "fra.1": ["france","ligue-1","france"],
  "ned.1": ["netherlands","eredivisie","netherlands"],
  "por.1": ["portugal","liga-portugal","portugal"],
  "sco.1": ["scotland","premiership","scotland"],
  "uefa.champions": ["uefa","champions-league","cleague"],
  "uefa.europa": ["uefa","europa-league","eleague"],
  "uefa.europa.conf": ["uefa","conference-league","cfleague"]
};
const soccerCache = new Map();

function htmlText(value = "") {
  return String(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ").trim();
}
function parseSoccerTableSection(section) {
  const result = {};
  const rows = section.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
  for (const row of rows) {
    const cells = row.match(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi) || [];
    if (cells.length < 10) continue;
    const name = htmlText((cells[1].match(/<a\b[^>]*>([\s\S]*?)<\/a>/i) || [])[1] || cells[1]);
    const nums = cells.slice(2).map(cell => {
      const value = htmlText(cell).replace(/,/g, "");
      const m = value.match(/[+-]?\d+(?:\.\d+)?/);
      return m ? Number(m[0]) : NaN;
    });
    const [gp,w,d,l,gf,ga,gd,pts,ppg] = nums;
    if (name && [gp,w,d,l,gf,ga,pts,ppg].every(Number.isFinite) && gp > 0 && gp <= 50 && gf >= 0 && ga >= 0) {
      result[name.toLowerCase()] = { name, gp, gf, ga, ppg };
    }
  }
  return result;
}
async function getSoccerStats(league) {
  const path = SOCCERSTATS_PATHS[league];
  if (!path) throw new Error("Competición sin ruta SoccerSTATS configurada: " + league);
  const cached = soccerCache.get(league);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached;
  const base = "https://www.soccerstats.com/en-gb/leagues/" + path.join("/");
  const response = await fetch(base + "/table/homeaway", {
    headers: { "User-Agent": "Mozilla/5.0 SportsPickLab/1.0", "Accept": "text/html" },
    signal: AbortSignal.timeout(18000)
  });
  if (!response.ok) throw new Error("SoccerSTATS respondió HTTP " + response.status + " para " + league);
  const html = await response.text();
  const homeAt = html.search(/Home table/i);
  const awayAt = html.search(/Away table/i);
  const relativeAt = html.search(/Relative Home\s*\/?\s*Away Performance/i);
  if (homeAt < 0 || awayAt < 0 || awayAt <= homeAt) {
    throw new Error("SoccerSTATS no entregó tablas Home/Away para " + league + "; no se calcula el pick.");
  }
  const homeSection = html.slice(homeAt, awayAt);
  const awaySection = html.slice(awayAt, relativeAt > awayAt ? relativeAt : html.length);
  const home = parseSoccerTableSection(homeSection);
  const away = parseSoccerTableSection(awaySection);
  const homeRows = Object.values(home), awayRows = Object.values(away);
  if (homeRows.length < 8 || awayRows.length < 8) {
    throw new Error("SoccerSTATS: lectura insuficiente en " + league + " (locales " + homeRows.length + ", visitantes " + awayRows.length + ").");
  }
  const homeGP = homeRows.reduce((s,t)=>s+t.gp,0);
  const awayGP = awayRows.reduce((s,t)=>s+t.gp,0);
  const avgHome = homeRows.reduce((s,t)=>s+t.gf,0) / homeGP;
  const avgAway = awayRows.reduce((s,t)=>s+t.gf,0) / awayGP;
  if (!(avgHome > 0 && avgAway > 0)) throw new Error("Promedios de goles inválidos en SoccerSTATS para " + league);
  const data = { at: Date.now(), home, away, avgHome, avgAway };
  soccerCache.set(league, data);
  return data;
}
function normalizeClub(name = "") {
  return String(name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}
function matchSoccerTeam(table, name) {
  const target = normalizeClub(name);
  let best = null, score = 0;
  for (const team of Object.values(table)) {
    const candidate = normalizeClub(team.name);
    const s = candidate === target ? 100 : (candidate.includes(target) || target.includes(candidate) ? Math.min(candidate.length,target.length) : 0);
    if (s > score) { best = team; score = s; }
  }
  return score >= 5 ? best : null;
}
function poisson(lambda, k) {
  let p = Math.exp(-lambda);
  for (let i=1;i<=k;i++) p *= lambda/i;
  return p;
}
function soccerGoalMatrix(lh, la) {
  const max=9, matrix=[];
  for(let h=0;h<=max;h++){
    matrix[h]=[];
    for(let a=0;a<=max;a++) matrix[h][a]=poisson(lh,h)*poisson(la,a);
  }
  return matrix;
}
function soccerProbabilities(matrix) {
  let home=0,draw=0,away=0,btts=0,over15=0,over25=0,over35=0;
  for(let h=0;h<matrix.length;h++) for(let a=0;a<matrix[h].length;a++){
    const p=matrix[h][a];
    if(h>a)home+=p; else if(h===a)draw+=p; else away+=p;
    if(h>0&&a>0)btts+=p;
    if(h+a>1)over15+=p;
    if(h+a>2)over25+=p;
    if(h+a>3)over35+=p;
  }
  return {home,draw,away,btts,over15,over25,over35};
}
function marketOdds(game) {
  const data=game.odds?.data||game.odds||game.bettingOdds||{};
  return data;
}
async function analyzeSoccer(game, market, league) {
  const stats=await getSoccerStats(league);
  const homeName=game.homeTeam?.name||game.teams?.home?.name||game.home?.name;
  const awayName=game.awayTeam?.name||game.teams?.visitors?.name||game.teams?.away?.name||game.away?.name;
  const home=matchSoccerTeam(stats.home,homeName), away=matchSoccerTeam(stats.away,awayName);
  if(!home||!away) return {status:"NO_BET",message:"No se encontraron ambos equipos en las tablas local/visitante de SoccerSTATS. No se genera pronóstico.",source:"SoccerSTATS",league};
  if(home.gp<4||away.gp<4) return {status:"NO_BET",message:"Muestra insuficiente: cada equipo necesita al menos 4 partidos en su condición local/visitante.",source:"SoccerSTATS",league};
  // Shrink team scoring/conceding rates toward the league average to reduce small-sample extremes.
  const prior=5;
  const hGF=(home.gf+stats.avgHome*prior)/(home.gp+prior);
  const hGA=(home.ga+stats.avgHome*prior)/(home.gp+prior);
  const aGF=(away.gf+stats.avgAway*prior)/(away.gp+prior);
  const aGA=(away.ga+stats.avgAway*prior)/(away.gp+prior);
  const lambdaHome=Math.max(0.15,Math.min(3.5,stats.avgHome*(hGF/stats.avgHome)*(aGA/stats.avgHome)));
  const lambdaAway=Math.max(0.15,Math.min(3.5,stats.avgAway*(aGF/stats.avgAway)*(hGA/stats.avgAway)));
  const probs=soccerProbabilities(soccerGoalMatrix(lambdaHome,lambdaAway));
  const odds=marketOdds(game);
  let pick=null,probability=null,americanOdds=null,marketProbabilityNoVig=null;
  if(market==="1X2"){
    const options=[{name:homeName,p:probs.home,odd:Number(odds.moneyline?.home)},{name:"Empate",p:probs.draw,odd:Number(odds.moneyline?.draw)},{name:awayName,p:probs.away,odd:Number(odds.moneyline?.away)}];
    const best=options.reduce((a,b)=>b.p>a.p?b:a);
    pick=best.name; probability=best.p;
    const valid=options.filter(x=>Number.isFinite(x.odd)&&x.odd!==0);
    if(valid.length===3){const raw=valid.map(x=>x.odd>0?100/(x.odd+100):-x.odd/(-x.odd+100));marketProbabilityNoVig=raw[options.indexOf(best)]/raw.reduce((a,b)=>a+b,0);}
    if(Number.isFinite(best.odd)&&best.odd!==0)americanOdds=(best.odd>0?"+":"")+best.odd;
  } else if(market==="Double Chance"){
    const options=[{name:"1X",p:probs.home+probs.draw},{name:"12",p:probs.home+probs.away},{name:"X2",p:probs.draw+probs.away}];
    const best=options.reduce((a,b)=>b.p>a.p?b:a);pick=best.name;probability=best.p;
  } else if(market==="Both Teams To Score"){
    pick=probs.btts>=0.5?"Sí":"No";probability=probs.btts>=0.5?probs.btts:1-probs.btts;
  } else if(market==="Over / Under Goals"){
    const total=odds.overUnder||odds.total||{};
    const line=Number(total.total);
    if(!Number.isFinite(line)) return {status:"NO_BET",message:"SoccerSTATS leyó los equipos, pero el proveedor no entregó una línea Over/Under válida.",projection:{home:+lambdaHome.toFixed(2),away:+lambdaAway.toFixed(2),total:+(lambdaHome+lambdaAway).toFixed(2)},source:"SoccerSTATS",league};
    const overProb=line<=1.5?probs.over15:line<=2.5?probs.over25:line<=3.5?probs.over35:null;
    if(overProb===null) return {status:"NO_BET",message:"La línea "+line+" todavía no está cubierta por el modelo de goles.",source:"SoccerSTATS",league};
    pick=overProb>=0.5?"OVER "+line:"UNDER "+line;probability=overProb>=0.5?overProb:1-overProb;
    const chosen=overProb>=0.5?Number(total.over):Number(total.under);
    if(Number.isFinite(chosen)&&chosen!==0)americanOdds=(chosen>0?"+":"")+chosen;
  } else {
    return {status:"NO_BET",message:"Mercado de soccer no reconocido por el modelo.",source:"SoccerSTATS",league};
  }
  return {
    status:"EXPERIMENTAL",pick,probability:+(probability*100).toFixed(1),americanOdds,
    projection:{home:+lambdaHome.toFixed(2),away:+lambdaAway.toFixed(2),total:+(lambdaHome+lambdaAway).toFixed(2)},
    marketProbabilityNoVig:marketProbabilityNoVig===null?null:+(marketProbabilityNoVig*100).toFixed(1),
    expectedValue:null,recommendation:"SIN +EV VALIDADO: modelo experimental pendiente de backtesting",
    note:"Modelo Poisson preliminar con goles a favor/en contra en casa y fuera, ajustados al promedio de liga y reducidos hacia la media. No está calibrado ni validado históricamente.",
    source:"SoccerSTATS",league,updatedAt:new Date(stats.at).toISOString()
  };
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

export async function analyzeGame({ sport, game, market, league }) {
  if (!game || !market) return { status: "NO_BET", message: "Faltan datos del partido o mercado." };
  if (sport === "nba") return analyzeNba(game, market);
  if (sport === "soccer") return analyzeSoccer(game, market, league || "eng.1");
  const sources = { soccer: "SoccerSTATS", nfl: "NFL.com", nhl: "NHL.com" };
  return {
    status: "NO_BET",
    message: "El motor estadístico de " + sport.toUpperCase() + " todavía no está integrado. No se genera un pick basado únicamente en las cuotas.",
    source: sources[sport] || "Sin fuente validada"
  };
}
