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

const FOOTBALL_DATA_COMPETITIONS = {
  "eng.1": "PL",
  "esp.1": "PD",
  "ita.1": "SA",
  "ger.1": "BL1",
  "fra.1": "FL1",
  "ned.1": "DED",
  "por.1": "PPL",
  "uefa.champions": "CL"
};
const footballDataCache = new Map();

function normalizeClub(name = "") {
  return String(name)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(football club|fc|cf|afc|sc|club)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}
function matchSoccerTeam(table, name) {
  const target = normalizeClub(name);
  if (!target) return null;
  const aliases = {
    "nottinghamforest": ["nottinghamforest"],
    "fulham": ["fulham"],
    "manchesterunited": ["manutd","manchesterunited"],
    "manchestercity": ["mancity","manchestercity"],
    "tottenhamhotspur": ["tottenham","spurs","tottenhamhotspur"],
    "wolverhamptonwanderers": ["wolves","wolverhampton","wolverhamptonwanderers"],
    "newcastleunited": ["newcastle","newcastleunited"],
    "westhamunited": ["westham","westhamunited"],
    "brightonandhovealbion": ["brighton","brightonandhovealbion"]
  };
  const targetKeys = [target, ...Object.entries(aliases).filter(([canonical, values]) => canonical === target || values.includes(target)).flatMap(([canonical, values]) => [canonical, ...values])];
  let best = null, score = 0;
  for (const team of Object.values(table)) {
    const candidate = normalizeClub(team.name);
    const keys = [candidate, normalizeClub(team.shortName), normalizeClub(team.tla)];
    let s = 0;
    for (const a of targetKeys) for (const b of keys) {
      if (a && b && a === b) s = Math.max(s, 100);
      else if (a && b && (a.includes(b) || b.includes(a))) s = Math.max(s, Math.min(a.length,b.length));
    }
    if (s > score) { best = team; score = s; }
  }
  return score >= 5 ? best : null;
}
async function getFootballDataStats(league) {
  const token = process.env.FOOTBALL_DATA_API_KEY;
  if (!token) throw new Error("Falta FOOTBALL_DATA_API_KEY en Render.");
  const competition = FOOTBALL_DATA_COMPETITIONS[league];
  if (!competition) throw new Error("Football-Data.org no está configurado para esta competición.");
  const cached = footballDataCache.get(league);
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached;

  // Build home/away splits directly from finished fixtures. This avoids relying
  // on the provider's HOME/AWAY standings arrays, which were absent in this response.
  const now = new Date();
  const season = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  const params = new URLSearchParams({ season: String(season), status: "FINISHED" });
  const response = await fetch("https://api.football-data.org/v4/competitions/" + competition + "/matches?" + params, {
    headers: { "X-Auth-Token": token, "Accept": "application/json" },
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.message || data.error || ("HTTP " + response.status);
    throw new Error("Football-Data.org rechazó la consulta: " + detail);
  }
  const matches = Array.isArray(data.matches) ? data.matches : [];
  const home = {}, away = {};
  let leagueHomeGoals = 0, leagueAwayGoals = 0, finished = 0;
  for (const match of matches) {
    if (match.status !== "FINISHED") continue;
    const hg = match.score?.fullTime?.home;
    const ag = match.score?.fullTime?.away;
    const hn = match.homeTeam?.name;
    const an = match.awayTeam?.name;
    if (!hn || !an || !Number.isFinite(hg) || !Number.isFinite(ag)) continue;
    const hk = normalizeClub(hn), ak = normalizeClub(an);
    if (!home[hk]) home[hk] = { name: hn, gp: 0, gf: 0, ga: 0 };
    if (!away[ak]) away[ak] = { name: an, gp: 0, gf: 0, ga: 0 };
    home[hk].gp++; home[hk].gf += hg; home[hk].ga += ag;
    away[ak].gp++; away[ak].gf += ag; away[ak].ga += hg;
    leagueHomeGoals += hg; leagueAwayGoals += ag; finished++;
  }
  if (finished < 20 || Object.keys(home).length < 8 || Object.keys(away).length < 8) {
    throw new Error("Football-Data.org solo devolvió " + finished + " partidos finalizados utilizables para " + league + " en la temporada " + season + ". Se necesitan al menos 20; no se genera pronóstico.");
  }
  const avgHome = leagueHomeGoals / finished;
  const avgAway = leagueAwayGoals / finished;
  if (!(avgHome > 0 && avgAway > 0)) throw new Error("Football-Data.org devolvió promedios de goles inválidos.");
  const result = { at: Date.now(), home, away, avgHome, avgAway, competition: data.competition?.name || competition, season, finishedMatches: finished };
  footballDataCache.set(league, result);
  return result;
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
  return game.odds?.data || game.odds || game.bettingOdds || {};
}
async function analyzeSoccer(game, market, league) {
  const stats=await getFootballDataStats(league);
  const homeName=game.homeTeam?.name||game.teams?.home?.name||game.home?.name;
  const awayName=game.awayTeam?.name||game.teams?.visitors?.name||game.teams?.away?.name||game.away?.name;
  const home=matchSoccerTeam(stats.home,homeName), away=matchSoccerTeam(stats.away,awayName);
  if(!home||!away) {
    const availableHome = Object.values(stats.home).map(t=>t.name);
    const availableAway = Object.values(stats.away).map(t=>t.name);
    return {status:"NO_BET",message:"No se pudo emparejar "+(!home?"el local "+(homeName||"sin nombre"):"") + (!home&&!away?" y ":"") + (!away?"el visitante "+(awayName||"sin nombre"):"") + " con los equipos de Football-Data.org. Equipos locales disponibles: "+availableHome.slice(0,12).join(", ")+". Equipos visitantes disponibles: "+availableAway.slice(0,12).join(", ")+".",source:"Football-Data.org",league};
  }
  if(home.gp<4||away.gp<4) return {status:"NO_BET",message:"Muestra insuficiente: cada equipo necesita al menos 4 partidos como local/visitante.",source:"Football-Data.org",league};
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
    const raw=options.map(x=>Number.isFinite(x.odd)&&x.odd!==0?(x.odd>0?100/(x.odd+100):-x.odd/(-x.odd+100)):null);
    if(raw.every(x=>x!==null)) marketProbabilityNoVig=raw[options.indexOf(best)]/raw.reduce((a,b)=>a+b,0);
    if(Number.isFinite(best.odd)&&best.odd!==0)americanOdds=(best.odd>0?"+":"")+best.odd;
  } else if(market==="Double Chance"){
    const dc=odds.doubleChance||odds.double_chance||odds.doublechance||odds.dc||{};
    const price=value=>{const n=Number(String(value??"").replace("+",""));return Number.isFinite(n)&&n!==0?n:null;};
    const options=[{name:"1X",p:probs.home+probs.draw,odd:price(dc["1X"]??dc.homeDraw??dc.home_draw)},{name:"12",p:probs.home+probs.away,odd:price(dc["12"]??dc.homeAway??dc.home_away)},{name:"X2",p:probs.draw+probs.away,odd:price(dc["X2"]??dc.drawAway??dc.draw_away)}];
    const best=options.reduce((a,b)=>b.p>a.p?b:a);pick=best.name;probability=best.p;
    const raw=options.map(x=>americanProbability(x.odd));
    if(raw.every(x=>x!==null)){const total=raw.reduce((a,b)=>a+b,0);marketProbabilityNoVig=raw[options.indexOf(best)]/total;}
    if(best.odd!==null)americanOdds=(best.odd>0?"+":"")+best.odd;
  } else if(market==="Both Teams To Score"){
    const btts=odds.bothTeamsToScore||odds.both_teams_to_score||odds.btts||odds.bothTeamsScore||{};
    const yes=Number(String(btts.yes??btts.yesOdds??btts.yesPrice??btts["Sí"]??"").replace("+",""));
    const no=Number(String(btts.no??btts.noOdds??btts.noPrice??"").replace("+",""));
    pick=probs.btts>=0.5?"Sí":"No";probability=probs.btts>=0.5?probs.btts:1-probs.btts;
    const yp=americanProbability(yes),np=americanProbability(no);
    if(yp!==null&&np!==null)marketProbabilityNoVig=(pick==="Sí"?yp:np)/(yp+np);
    const chosen=pick==="Sí"?yes:no;
    if(Number.isFinite(chosen)&&chosen!==0)americanOdds=(chosen>0?"+":"")+chosen;
  } else if(market==="Spread (Asian Handicap)") {
    const spread=odds.spread||odds.handicap||{};
    const line=Number(spread.line??spread.homeLine??spread.handicap);
    if(!Number.isFinite(line)) return {status:"NO_BET",message:"No se recibió una línea Asian Handicap válida del proveedor. No se genera pronóstico.",source:"Football-Data.org",league};
    let cover=0, push=0;
    for(let h=0;h<10;h++) for(let a=0;a<10;a++) {
      const diff=h-a+line;
      const prob=poisson(lambdaHome,h)*poisson(lambdaAway,a);
      if(diff>0) cover+=prob; else if(Math.abs(diff)<1e-9) push+=prob;
    }
    const homePrice=Number(spread.home??spread.homeOdds),awayPrice=Number(spread.away??spread.awayOdds);
    const homeProb=cover/(1-push);
    const chooseHome=homeProb>=0.5;
    pick=(chooseHome?homeName:awayName)+" "+(chooseHome?(line>0?"+"+line:line):((line>0?"-":"+")+Math.abs(line)));
    probability=chooseHome?homeProb:1-homeProb;
    const price=chooseHome?homePrice:awayPrice;
    if(Number.isFinite(price)&&price!==0) americanOdds=(price>0?"+":"")+price;
  } else if(market==="Corners Over / Under") {
    const corner=odds.corners||odds.cornerKicks||odds.corner_kicks||{};
    return {status:"NO_BET",message:"El proveedor estadístico gratuito conectado no ofrece estadísticas históricas de córners por equipo. El mercado está disponible, pero no se inventa una probabilidad. Necesitamos una fuente gratuita autorizada de córners antes de generar picks.",source:"Football-Data.org",league,diagnostic:{cornerOddsAvailable:Object.keys(corner).length>0}};
  } else if(market==="Over / Under Goals"){
    const total=odds.overUnder||odds.over_under||odds.totals||odds.total||{};
    const lineValue=typeof total==="number"?total:(total.total??total.line??total.points??total.handicap??odds.totalLine??odds.overUnderLine);
    const line=Number(lineValue);
    if(!Number.isFinite(line)) return {status:"NO_BET",message:"Hay estadísticas de los equipos, pero el proveedor no entregó una línea Over/Under reconocible (total/line/points).",projection:{home:+lambdaHome.toFixed(2),away:+lambdaAway.toFixed(2),total:+(lambdaHome+lambdaAway).toFixed(2)},source:"Football-Data.org",league,diagnostic:{availableOddsKeys:Object.keys(odds),totalMarketKeys:total&&typeof total==="object"?Object.keys(total):[]}};
    const overProb=Math.abs(line-1.5)<0.01?probs.over15:Math.abs(line-2.5)<0.01?probs.over25:Math.abs(line-3.5)<0.01?probs.over35:null;
    if(overProb===null) return {status:"NO_BET",message:"La línea "+line+" no está cubierta por el modelo (solo 1.5, 2.5 y 3.5).",source:"Football-Data.org",league};
    pick=overProb>=0.5?"OVER "+line:"UNDER "+line;probability=overProb>=0.5?overProb:1-overProb;
    const overValue=total.over??total.overOdds??total.overPrice;
    const underValue=total.under??total.underOdds??total.underPrice;
    const chosen=Number(overProb>=0.5?overValue:underValue);
    if(Number.isFinite(chosen)&&chosen!==0)americanOdds=(chosen>0?"+":"")+chosen;
  } else return {status:"NO_BET",message:"Mercado de soccer no reconocido.",source:"Football-Data.org",league};
  return {
    status:"EXPERIMENTAL",pick,probability:+(probability*100).toFixed(1),americanOdds,
    projection:{home:+lambdaHome.toFixed(2),away:+lambdaAway.toFixed(2),total:+(lambdaHome+lambdaAway).toFixed(2)},
    marketProbabilityNoVig:marketProbabilityNoVig===null?null:+(marketProbabilityNoVig*100).toFixed(1),
    expectedValue:null,recommendation:"SIN +EV VALIDADO: modelo experimental pendiente de backtesting",
    note:"Modelo Poisson preliminar con goles a favor y en contra en tablas HOME/AWAY oficiales de Football-Data.org, ajustados al promedio de liga. No está calibrado ni validado históricamente; no declara apuestas de valor. "+(market==="Double Chance"&&marketProbabilityNoVig===null?"El proveedor no entregó cuotas Double Chance completas; no se reutilizaron cuotas 1X2. ":market==="Both Teams To Score"&&marketProbabilityNoVig===null?"El proveedor no entregó cuotas Sí/No completas para BTTS; no se reutilizaron cuotas de otro mercado. ":""),
    source:"Football-Data.org",league,competition:stats.competition,updatedAt:new Date(stats.at).toISOString()
  };
}


const nflCache = { at: 0, teams: null, schedules: null };
const NFL_CACHE_MS = 30 * 60 * 1000;

export function nflSeasonForDate(date = new Date()) {
  return date.getUTCMonth() <= 1 ? date.getUTCFullYear() - 1 : date.getUTCFullYear();
}
export function nflverseHomeSpreadToHandicap(value) {
  const line = nval(value);
  return line === null ? null : -line;
}
const NFL_TEAM_STATS_URL = "https://github.com/nflverse/nflverse-data/releases/download/stats_team/stats_team_week_";
const NFL_SCHEDULES_URL = "https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv";

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); if (row.some(v => v !== "")) rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift();
  return rows.map(values => Object.fromEntries(headers.map((h, i) => [h, values[i] ?? ""])));
}
const nval = value => value === "" || value == null ? null : Number(value);
function nflTeamCode(name = "") {
  const raw = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  const aliases = {
    arizona:"ARI",arizonacardinals:"ARI",atlanta:"ATL",atlantafalcons:"ATL",
    baltimore:"BAL",baltimoreravens:"BAL",buffalo:"BUF",buffalobills:"BUF",
    carolina:"CAR",carolinapanthers:"CAR",chicago:"CHI",chicagobears:"CHI",
    cincinnati:"CIN",cincinnatibengals:"CIN",cleveland:"CLE",clevelandbrowns:"CLE",
    dallas:"DAL",dallascowboys:"DAL",denver:"DEN",denverbroncos:"DEN",
    detroit:"DET",detroitlions:"DET",greenbay:"GB",greenbaypackers:"GB",
    houston:"HOU",houstontexans:"HOU",indianapolis:"IND",indianapoliscolts:"IND",
    jacksonville:"JAX",jacksonvillejaguars:"JAX",kansascity:"KC",kansascitychiefs:"KC",
    lasvegas:"LV",lasvegasraiders:"LV",raiders:"LV",losangeleschargers:"LAC",
    chargers:"LAC",losangelesrams:"LA",rams:"LA",miami:"MIA",miamidolphins:"MIA",
    minnesota:"MIN",minnesotavikings:"MIN",newengland:"NE",newenglandpatriots:"NE",
    neworleans:"NO",neworleanssaints:"NO",newyorkgiants:"NYG",giants:"NYG",
    newyorkjets:"NYJ",jets:"NYJ",philadelphia:"PHI",philadelphiaeagles:"PHI",
    pittsburgh:"PIT",pittsburghsteelers:"PIT",sanfrancisco:"SF",sanfrancisco49ers:"SF",
    seattle:"SEA",seattleseahawks:"SEA",tampabay:"TB",tampabaybuccaneers:"TB",
    tennessee:"TEN",tennesseetitans:"TEN",washington:"WAS",washingtoncommanders:"WAS"
  };
  if (aliases[raw]) return aliases[raw];
  const code = String(name).toUpperCase().replace(/[^A-Z]/g, "");
  const valid = new Set(["ARI","ATL","BAL","BUF","CAR","CHI","CIN","CLE","DAL","DEN","DET","GB","HOU","IND","JAX","KC","LV","LAC","LA","MIA","MIN","NE","NO","NYG","NYJ","PHI","PIT","SF","SEA","TB","TEN","WAS"]);
  return valid.has(code) ? code : null;
}
async function fetchCsv(url) {
  const response = await fetch(url, { headers: { "User-Agent": "SportsPickLab/1.0", "Accept": "text/csv" }, signal: AbortSignal.timeout(25000) });
  if (!response.ok) throw new Error("nflverse respondió HTTP " + response.status + " al descargar los datos.");
  return parseCsv(await response.text());
}
async function getNflData() {
  if (nflCache.teams && nflCache.schedules && Date.now() - nflCache.at < NFL_CACHE_MS) return nflCache;
  const season = nflSeasonForDate();
  const [teamRows, scheduleRows] = await Promise.all([
    fetchCsv(NFL_TEAM_STATS_URL + season + ".csv"),
    fetchCsv(NFL_SCHEDULES_URL)
  ]);
  const completed = scheduleRows.filter(g => Number(g.season) === season && ["REG","POST"].includes(g.game_type) &&
    nval(g.home_score) !== null && nval(g.away_score) !== null && g.home_team && g.away_team);
  const byTeam = {};
  for (const g of completed) {
    const hs = nval(g.home_score), as = nval(g.away_score);
    for (const [team, scored, allowed, opponent] of [[g.home_team,hs,as,g.away_team],[g.away_team,as,hs,g.home_team]]) {
      if (!byTeam[team]) byTeam[team] = { code:team, games:0, pf:0, pa:0, recent:[] };
      const t = byTeam[team]; t.games++; t.pf += scored; t.pa += allowed;
      t.recent.push({ scored, allowed, date:g.gameday });
    }
  }
  const epa = {};
  for (const r of teamRows) {
    if (Number(r.season) !== season || !["REG","POST"].includes(r.season_type)) continue;
    const team = r.team;
    const pe = nval(r.passing_epa), re = nval(r.rushing_epa);
    const plays = (nval(r.attempts) || 0) + (nval(r.carries) || 0);
    if (!team || pe === null || re === null || plays <= 0) continue;
    if (!epa[team]) epa[team] = { total:0, plays:0, weeks:0 };
    epa[team].total += pe + re; epa[team].plays += plays; epa[team].weeks++;
  }
  for (const [team, stats] of Object.entries(byTeam)) {
    const e = epa[team];
    stats.ppg = stats.pf / stats.games;
    stats.papg = stats.pa / stats.games;
    stats.epaPerPlay = e && e.plays ? e.total / e.plays : null;
    stats.games = stats.games;
  }
  const teams = Object.fromEntries(Object.entries(byTeam).filter(([,t]) => t.games >= 3 && Number.isFinite(t.ppg) && Number.isFinite(t.papg)));
  if (Object.keys(teams).length < 20) throw new Error("nflverse solo tiene estadísticas suficientes de " + Object.keys(teams).length + " equipos. Se requieren al menos 20; no se genera un pick.");
  nflCache.at = Date.now(); nflCache.teams = teams; nflCache.schedules = scheduleRows;
  return nflCache;
}
function findNflMarket(root, keys) {
  const queue = [root], seen = new Set();
  while (queue.length) {
    const value = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    for (const key of keys) if (value[key] && typeof value[key] === "object") return value[key];
    for (const child of Object.values(value)) if (child && typeof child === "object") queue.push(child);
  }
  return {};
}
function nflOddsValue(value) {
  const n = Number(String(value ?? "").replace("+",""));
  return Number.isFinite(n) && n !== 0 ? n : null;
}
function analyzeNfl(game, market) {
  return getNflData().then(data => {
    const homeName = game.homeTeam?.name || game.teams?.home?.name || game.home?.name || game.homeTeam;
    const awayName = game.awayTeam?.name || game.teams?.visitors?.name || game.teams?.away?.name || game.away?.name || game.awayTeam;
    const homeCode = nflTeamCode(homeName), awayCode = nflTeamCode(awayName);
    const home = homeCode && data.teams[homeCode], away = awayCode && data.teams[awayCode];
    if (!home || !away) return { status:"NO_BET", message:"No se pudieron emparejar ambos equipos con los datos de nflverse. No se genera pronóstico.", source:"nflverse", diagnostic:{homeName,awayName,homeCode,awayCode} };
    const homeDefense = home.papg, awayDefense = away.papg;
    const projectedHome = (home.ppg + awayDefense) / 2 + 1.3;
    const projectedAway = (away.ppg + homeDefense) / 2;
    const margin = projectedHome - projectedAway, total = projectedHome + projectedAway;
    const oddsRoot = game.odds?.data || game.odds || game.bettingOdds || {};
    const ml = findNflMarket(oddsRoot,["moneyline","moneyLine","h2h","money_line"]);
    const spread = findNflMarket(oddsRoot,["spread","spreads","pointSpread","handicap"]);
    const totals = findNflMarket(oddsRoot,["overUnder","over_under","total","totals"]);
    const schedule = data.schedules.find(g => g.home_team === homeCode && g.away_team === awayCode &&
      (String(g.gameday || "").slice(0,10) === String(game.date || game.startTime || game.date?.date || "").slice(0,10) ||
       !game.date && !game.startTime));
    const homeMl = nflOddsValue(ml.home ?? ml.homeOdds ?? ml.host ?? schedule?.home_moneyline);
    const awayMl = nflOddsValue(ml.away ?? ml.awayOdds ?? ml.visitor ?? schedule?.away_moneyline);
    const homeSpreadOdds = nflOddsValue(spread.home ?? spread.homeOdds ?? schedule?.home_spread_odds);
    const awaySpreadOdds = nflOddsValue(spread.away ?? spread.awayOdds ?? schedule?.away_spread_odds);
    const providerSpreadLine = nval(spread.line ?? spread.homeLine ?? spread.handicap);
    const spreadLine = providerSpreadLine !== null ? providerSpreadLine : nflverseHomeSpreadToHandicap(schedule?.spread_line);
    const totalLine = nval(totals.total ?? totals.line ?? totals.points ?? schedule?.total_line);
    const american = n => n === null ? null : (n > 0 ? "+" : "") + n;
    const sigmoidNfl = x => 1 / (1 + Math.exp(-x));
    let pick = null, probability = null, odds = null, projection = { home:+projectedHome.toFixed(1), away:+projectedAway.toFixed(1), total:+total.toFixed(1), marginHome:+margin.toFixed(1) };
    if (market === "Moneyline") {
      const pHome = sigmoidNfl(margin / 13.5);
      pick = pHome >= 0.5 ? homeName : awayName;
      probability = Math.max(pHome,1-pHome);
      odds = pHome >= 0.5 ? homeMl : awayMl;
    } else if (market === "Spread") {
      if (spreadLine === null) return { status:"NO_BET", message:"La proyección NFL está lista, pero no hay una línea Spread disponible y verificable para este partido.", projection, source:"nflverse" };
      const homeCover = sigmoidNfl((margin + spreadLine) / 13.5);
      const chooseHome = homeCover >= 0.5;
      pick = (chooseHome ? homeName : awayName) + " " + (chooseHome ? (spreadLine > 0 ? "+" : "") + spreadLine : (spreadLine > 0 ? "-" : "+") + Math.abs(spreadLine));
      probability = chooseHome ? homeCover : 1-homeCover;
      odds = chooseHome ? homeSpreadOdds : awaySpreadOdds;
    } else if (market === "Over / Under Points") {
      if (totalLine === null) return { status:"NO_BET", message:"La proyección NFL está lista, pero no hay una línea total Over/Under verificable para este partido.", projection, source:"nflverse" };
      const overP = sigmoidNfl((total-totalLine)/7.5);
      const over = overP >= 0.5;
      pick = (over ? "OVER " : "UNDER ") + totalLine;
      probability = over ? overP : 1-overP;
      odds = nflOddsValue(over ? (totals.over ?? totals.overOdds ?? schedule?.over_odds) : (totals.under ?? totals.underOdds ?? schedule?.under_odds));
    } else return { status:"NO_BET", message:"Mercado NFL no implementado.", source:"nflverse" };
    let selectedMarketProbability = null;
    if (market === "Moneyline") {
      const hp = americanProbability(homeMl), ap = americanProbability(awayMl);
      if (hp !== null && ap !== null) selectedMarketProbability = (pick === homeName ? hp : ap) / (hp + ap);
    } else if (market === "Spread") {
      const hp = americanProbability(homeSpreadOdds), ap = americanProbability(awaySpreadOdds);
      if (hp !== null && ap !== null) selectedMarketProbability = (pick.startsWith(homeName + " ") ? hp : ap) / (hp + ap);
    } else if (market === "Over / Under Points") {
      const overOdds = nflOddsValue(totals.over ?? totals.overOdds ?? schedule?.over_odds);
      const underOdds = nflOddsValue(totals.under ?? totals.underOdds ?? schedule?.under_odds);
      const op = americanProbability(overOdds), up = americanProbability(underOdds);
      if (op !== null && up !== null) selectedMarketProbability = (pick.startsWith("OVER ") ? op : up) / (op + up);
    }
    return {
      status:"EXPERIMENTAL", pick, probability:+(probability*100).toFixed(1), americanOdds:american(odds),
      projection, marketProbabilityNoVig:selectedMarketProbability===null?null:+(selectedMarketProbability*100).toFixed(1),
      expectedValue:null, recommendation:"NO DECLARAR +EV: modelo experimental pendiente de backtesting",
      note:"Modelo preliminar basado en puntos anotados/permitidos por partido y ventaja local. Se utiliza EPA por jugada como dato de diagnóstico cuando está disponible. No está calibrado ni validado históricamente.",
      source:"nflverse (team stats + schedules)", gamesSample:{home:home.games,away:away.games}, updatedAt:new Date(data.at).toISOString()
    };
  });
}

export function normalizeNbaTeamName(name = "") {
  const key = String(name).toLowerCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  const aliases = {
    laclippers: "losangelesclippers",
    clippers: "losangelesclippers",
    lalakers: "losangeleslakers",
    lakers: "losangeleslakers",
    sixers: "philadelphia76ers",
    76ers: "philadelphia76ers",
    blazers: "portlandtrailblazers",
    dubs: "goldenstatewarriors"
  };
  return aliases[key] || key;
}
function findTeam(teams, name) {
  const target = normalizeNbaTeamName(name);
  if (!target) return null;
  let best = null, bestScore = 0;
  for (const team of Object.values(teams)) {
    const key = normalizeNbaTeamName(team.name);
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
    const homeWin = sigmoid(margin / 7.2);
    const marketData = game.odds?.data || game.odds || game.bettingOdds || {};
    const findMarket = keys => {
      const queue = [marketData];
      const seen = new Set();
      while (queue.length) {
        const value = queue.shift();
        if (!value || typeof value !== "object" || seen.has(value)) continue;
        seen.add(value);
        for (const key of keys) if (value[key] && typeof value[key] === "object") return value[key];
        for (const child of Object.values(value)) if (child && typeof child === "object") queue.push(child);
      }
      return {};
    };
    const ml = findMarket(["moneyline","moneyLine","h2h","money_line"]);
    const spreadMarket = findMarket(["spread","spreads","pointSpread","handicap"]);
    const totalMarket = findMarket(["overUnder","over_under","total","totals"]);
    const numberOrNull = value => {
      if (value === undefined || value === null || value === "") return null;
      const n = Number(String(value).replace("+",""));
      return Number.isFinite(n) && n !== 0 ? n : null;
    };
    const homeOdds = numberOrNull(ml.home ?? ml.homeOdds ?? ml.host);
    const awayOdds = numberOrNull(ml.away ?? ml.awayOdds ?? ml.visitor);
    const pHomeMarket = americanProbability(homeOdds), pAwayMarket = americanProbability(awayOdds);
    let pick = null, probability = null, odds = null, note = "", line = null;
    if (market === "Moneyline") {
      pick = homeWin >= 0.5 ? homeName : awayName;
      probability = Math.max(homeWin, 1 - homeWin);
      odds = homeWin >= 0.5 ? homeOdds : awayOdds;
      note = "Estimación preliminar independiente basada en ratings ofensivos/defensivos y ritmo de BasketballStats. La cuota se muestra solo si el proveedor la entrega; el modelo no la inventa.";
    } else if (market === "Spread") {
      line = Number(spreadMarket.line ?? spreadMarket.homeLine ?? spreadMarket.handicap ?? spreadMarket.points);
      if (!Number.isFinite(line)) return { status: "NO_BET", message: "La proyección NBA está disponible, pero el proveedor no entregó una línea de Spread reconocible. No se inventa el hándicap.", projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1), marginHome: +margin.toFixed(1) }, source: "BasketballStats.net", diagnostic: { oddsKeys: Object.keys(marketData), spreadKeys: Object.keys(spreadMarket) } };
      const homeCover = sigmoid((margin + line) / 11.5);
      const homeSide = homeCover >= 0.5;
      pick = (homeSide ? homeName : awayName) + " " + (homeSide ? (line > 0 ? "+" : "") + line : (line > 0 ? "-" : "+") + Math.abs(line));
      probability = homeSide ? homeCover : 1 - homeCover;
      odds = numberOrNull(homeSide ? (spreadMarket.home ?? spreadMarket.homeOdds) : (spreadMarket.away ?? spreadMarket.awayOdds));
      note = "Estimación preliminar de cobertura basada en margen proyectado y línea recibida. No está calibrada ni validada históricamente.";
    } else if (market === "Over / Under Points") {
      line = Number(totalMarket.total ?? totalMarket.line ?? totalMarket.points);
      if (!Number.isFinite(line)) return { status: "NO_BET", message: "La proyección de puntos está disponible, pero el proveedor no entregó una línea Over/Under reconocible. No se inventa la línea.", projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1) }, source: "BasketballStats.net", diagnostic: { oddsKeys: Object.keys(marketData), totalKeys: Object.keys(totalMarket) } };
      return { status: "NO_BET", message: "Hay una proyección de puntos, pero el modelo no tiene una distribución estadística validada para convertir la diferencia con la línea en probabilidad. Se muestra SIN APUESTA hasta completar calibración y backtesting.", projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1) }, source: "BasketballStats.net" };
    } else {
      return { status: "NO_BET", message: "Mercado NBA no implementado.", source: "BasketballStats.net" };
    }
    let selectedMarketProbability = null;
    if (market === "Moneyline" && pHomeMarket !== null && pAwayMarket !== null) {
      selectedMarketProbability = (pick === homeName ? pHomeMarket : pAwayMarket) / (pHomeMarket + pAwayMarket);
    } else if (market === "Spread") {
      const hp = americanProbability(numberOrNull(spreadMarket.home ?? spreadMarket.homeOdds));
      const ap = americanProbability(numberOrNull(spreadMarket.away ?? spreadMarket.awayOdds));
      if (hp !== null && ap !== null) selectedMarketProbability = (pick.startsWith(homeName + " ") ? hp : ap) / (hp + ap);
    }
    return {
      status: "EXPERIMENTAL",
      pick,
      probability: +((probability || 0) * 100).toFixed(1),
      americanOdds: odds === null ? null : (odds > 0 ? "+" : "") + odds,
      projection: { home: +projectedHome.toFixed(1), away: +projectedAway.toFixed(1), total: +total.toFixed(1), marginHome: +margin.toFixed(1) },
      marketProbabilityNoVig: selectedMarketProbability === null ? null : +(selectedMarketProbability * 100).toFixed(1),
      expectedValue: null,
      recommendation: "NO DECLARAR +EV: modelo experimental pendiente de backtesting",
      note,
      source: "BasketballStats.net",
      updatedAt: new Date(nbaCache.at).toISOString()
    };
  });
}
function evaluateBetThreshold(result) {
  if (!result || result.status !== "EXPERIMENTAL" || !result.pick) return result;
  const american = Number(String(result.americanOdds ?? "").replace("+", ""));
  const probability = Number(result.probability) / 100;
  if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) {
    return { ...result, betStatus: "NO_BET", recommendation: "SIN APUESTA: probabilidad del modelo inválida." };
  }
  if (!Number.isFinite(american) || american === 0) {
    return {
      ...result,
      betStatus: "NO_BET",
      breakEvenProbability: null,
      expectedValuePer100: null,
      recommendation: "SIN APUESTA: falta una cuota americana verificable para calcular el punto de equilibrio."
    };
  }
  const breakEven = american > 0 ? 100 / (american + 100) : (-american) / ((-american) + 100);
  const profitPer100 = american > 0 ? american : 10000 / (-american);
  const expectedValuePer100 = probability * profitPer100 - (1 - probability) * 100;
  const passes = probability > breakEven;
  return {
    ...result,
    betStatus: passes ? "MODEL_EDGE_UNVALIDATED" : "NO_BET",
    breakEvenProbability: +(breakEven * 100).toFixed(1),
    expectedValuePer100: +expectedValuePer100.toFixed(2),
    recommendation: passes
      ? "PASA EL FILTRO MATEMÁTICO DE CUOTA, PERO NO ES RECOMENDACIÓN: modelo experimental sin calibración ni backtesting."
      : "SIN APUESTA: la probabilidad estimada no alcanza el punto de equilibrio de la cuota."
  };
}

export async function analyzeGame({ sport, game, market, league }) {
  if (!game || !market) return { status: "NO_BET", message: "Faltan datos del partido o mercado." };
  let result;
  if (sport === "nba") result = await analyzeNba(game, market);
  else if (sport === "soccer") result = await analyzeSoccer(game, market, league || "eng.1");
  else if (sport === "nfl") result = await analyzeNfl(game, market);
  else {
    const sources = { nhl: "NHL.com" };
    return {
      status: "NO_BET",
      message: "El motor estadístico de " + sport.toUpperCase() + " todavía no está integrado. No se genera un pick basado únicamente en las cuotas.",
      source: sources[sport] || "Sin fuente validada"
    };
  }
  return evaluateBetThreshold(result);
}
