// Playing XI rules, rating model and auto-picker.
// NOTE: server/engine/xi.js and client/src/xi.js are generated from the SAME code — keep them identical.
const XI_SIZE = 11;
const XI_MAX_OVERSEAS = 4;
const XI_MIN_BOWLING = 5;
const BOWLING_ROLES = { AR: true, PACE: true, SPIN: true };
const BAT_WEIGHTS = [1, 1, 1, 0.92, 0.85, 0.75, 0.6];   // top 7 batting contributions
const BOWL_WEIGHTS = [1, 1, 1, 0.92, 0.85, 0.35];        // 5 main bowlers + a 6th option

// ---------- Grounds: normal (typical) conditions at each venue — tweak to taste ----------
// bat:   run-friendliness, -2 (low-scoring) … +2 (road). Shifts how much batting vs bowling decides a match.
// pace:  multiplier on pace bowling at this venue (1 = neutral).
// spin:  multiplier on spin bowling at this venue (1 = neutral). All-rounders get the average of both.
const GROUNDS = [
  { id: 'WANKHEDE', name: 'Wankhede Stadium', city: 'Mumbai', home: 'MI', bat: 1, pace: 1.03, spin: 0.97, note: 'True bounce, short boundaries and evening dew; seamers get early swing' },
  { id: 'CHEPAUK', name: 'MA Chidambaram Stadium', city: 'Chennai', home: 'CSK', bat: -1, pace: 0.97, spin: 1.06, note: 'Slow, dry and turning; spinners rule and totals stay modest' },
  { id: 'CHINNASWAMY', name: 'M. Chinnaswamy Stadium', city: 'Bengaluru', home: 'RCB', bat: 2, pace: 0.98, spin: 0.97, note: 'Tiny boundaries and altitude; 200 is par and bowlers suffer' },
  { id: 'EDEN', name: 'Eden Gardens', city: 'Kolkata', home: 'KKR', bat: 1, pace: 1, spin: 1.02, note: 'Good batting deck, fast outfield, some help for wrist-spin' },
  { id: 'UPPAL', name: 'Rajiv Gandhi Intl. Stadium', city: 'Hyderabad', home: 'SRH', bat: 2, pace: 1, spin: 0.97, note: 'Flat and hard; big hitters cash in' },
  { id: 'KOTLA', name: 'Arun Jaitley Stadium', city: 'Delhi', home: 'DC', bat: 1, pace: 0.98, spin: 1.02, note: 'Small ground on a flat deck that slows up; spinners matter' },
  { id: 'MULLANPUR', name: 'Maharaja Yadavindra Singh Stadium', city: 'Mullanpur', home: 'PBKS', bat: 0, pace: 1.05, spin: 0.97, note: 'Pace and bounce; quicks enjoy it' },
  { id: 'AHMEDABAD', name: 'Narendra Modi Stadium', city: 'Ahmedabad', home: 'GT', bat: 1, pace: 1.03, spin: 0.99, note: 'Huge ground, good batting surface, rewards hit-the-deck pace' },
  { id: 'EKANA', name: 'Ekana Stadium', city: 'Lucknow', home: 'LSG', bat: -1, pace: 0.99, spin: 1.04, note: 'Slow and grippy; cutters and spin keep scores down' },
  { id: 'SMS', name: 'Sawai Mansingh Stadium', city: 'Jaipur', home: 'RR', bat: 0, pace: 1, spin: 1.03, note: 'Big boundaries, balanced; spin bites in the middle overs' },
  { id: 'DHARAMSALA', name: 'HPCA Stadium', city: 'Dharamsala', home: null, bat: 0, pace: 1.06, spin: 0.95, note: 'Mountain air: swing and seam movement for the quicks' },
  { id: 'GUWAHATI', name: 'Barsapara Stadium', city: 'Guwahati', home: null, bat: 1, pace: 1.01, spin: 0.99, note: 'Batting-friendly with heavy dew at night' },
];
const NEUTRAL_GROUND = { id: 'NEUTRAL', name: 'Neutral venue', city: '', home: null, bat: 0, pace: 1, spin: 1, note: 'Balanced conditions' };
const HOME_ADVANTAGE = 1;        // crowd + familiarity for the hosting side (≈55% win chance between equal teams)
const NO_CAPTAIN_PENALTY = -1.5;

function isGround(id) { return GROUNDS.some((g) => g.id === id); }
function groundOf(id) { return GROUNDS.find((g) => g.id === id) || NEUTRAL_GROUND; }
function homeGroundOf(teamId) { return (GROUNDS.find((g) => g.home === teamId) || GROUNDS[0]).id; }
/** Short human description of a ground's normal conditions. */
function groundLabel(g) {
  const bat = g.bat >= 2 ? 'Batting paradise' : g.bat === 1 ? 'Batting-friendly' : g.bat === 0 ? 'Balanced' : g.bat === -1 ? 'Bowler-friendly' : 'Bowlers’ paradise';
  const extra = [];
  if (g.pace >= 1.03) extra.push('helps pace');
  if (g.spin >= 1.03) extra.push('helps spin');
  return extra.length ? `${bat} · ${extra.join(' · ')}` : bat;
}

function isBowlingOption(p) { return !!p && !!BOWLING_ROLES[p.role]; }
/** Batting / bowling skill derived from role + overall rating (bowling adjusted for the ground, if given). */
function skills(p, g) {
  const r = p.rating;
  let s;
  switch (p.role) {
    case 'BAT': s = { bat: r, bowl: r * 0.3 }; break;
    case 'WK': s = { bat: r * 0.98, bowl: 0 }; break;
    case 'AR': s = { bat: r * 0.9, bowl: r * 0.9 }; break;
    case 'PACE': s = { bat: r * 0.4, bowl: r }; break;
    case 'SPIN': s = { bat: r * 0.42, bowl: r }; break;
    default: s = { bat: r * 0.5, bowl: r * 0.5 };
  }
  if (g) s.bowl *= p.role === 'PACE' ? g.pace : p.role === 'SPIN' ? g.spin : (g.pace + g.spin) / 2;
  return s;
}
function weightedTop(values, weights) {
  const v = values.slice().sort((a, b) => b - a);
  let s = 0;
  let w = 0;
  for (let i = 0; i < weights.length; i++) { s += (v[i] || 0) * weights[i]; w += weights[i]; }
  return s / w;
}
const round1 = (x) => Math.round(x * 10) / 10;
/** What a legal XI must look like for this squad (relaxed only when the squad itself can't satisfy a rule). */
function requirements(squadIds, players) {
  const ps = squadIds.map((id) => players[id]).filter(Boolean);
  const ind = ps.filter((p) => !p.overseas);
  const os = ps.filter((p) => p.overseas);
  const size = Math.min(XI_SIZE, ind.length + Math.min(XI_MAX_OVERSEAS, os.length));
  const wk = ps.some((p) => p.role === 'WK');
  const bowlAvail = ind.filter(isBowlingOption).length + Math.min(XI_MAX_OVERSEAS, os.filter(isBowlingOption).length);
  const bowl = Math.min(XI_MIN_BOWLING, bowlAvail, size);
  return { size, maxOverseas: XI_MAX_OVERSEAS, wk, bowl };
}
function validateXI(ids, squadIds, players, req) {
  const errs = [];
  const list = Array.isArray(ids) ? ids : [];
  const inSquad = new Set(squadIds);
  if (new Set(list).size !== list.length) errs.push('Duplicate players in the XI');
  if (list.some((id) => !inSquad.has(id) || !players[id])) errs.push('XI contains a player who is not in the squad');
  const ps = list.map((id) => players[id]).filter(Boolean);
  if (ps.length !== req.size) errs.push(`Pick exactly ${req.size} players (${ps.length} selected)`);
  const os = ps.filter((p) => p.overseas).length;
  if (os > req.maxOverseas) errs.push(`Max ${req.maxOverseas} overseas players (${os} selected)`);
  if (req.wk && !ps.some((p) => p.role === 'WK')) errs.push('Need at least 1 wicketkeeper');
  const b = ps.filter(isBowlingOption).length;
  if (b < req.bowl) errs.push(`Need at least ${req.bowl} bowling options — AR, pace or spin (${b} selected)`);
  return errs;
}

// ---------- Captain & Impact Player ----------
/** Leadership value of a captain in rating points: class + experience + international pedigree. */
function captainScore(p) {
  if (!p) return NO_CAPTAIN_PENALTY;
  let s = 0.06 * (p.rating - 78);
  if (p.age >= 30) s += 0.4;
  if (p.age >= 34) s += 0.2;
  if (p.age <= 23) s -= 0.3;
  s += p.capped ? 0.3 : -0.3;
  if (p.role === 'AR' || p.role === 'WK') s += 0.2;   // in the game every ball
  return Math.max(-1.5, Math.min(2, s));
}
/** Bench players who may come on as the Impact Player (IPL rule: max 4 overseas across XI + Impact Player). */
function impactOptions(ids, squadIds, players) {
  const list = Array.isArray(ids) ? ids : [];
  const xi = new Set(list);
  const os = list.filter((id) => players[id] && players[id].overseas).length;
  return squadIds.filter((id) => !xi.has(id) && players[id] && (!players[id].overseas || os < XI_MAX_OVERSEAS));
}
function validateExtras(ids, squadIds, players, ex = {}) {
  const errs = [];
  const list = Array.isArray(ids) ? ids.map(Number) : [];
  const cap = ex.captain == null || ex.captain === '' ? null : Number(ex.captain);
  if (cap == null) errs.push('Pick a captain from your XI');
  else if (!list.includes(cap)) errs.push('Your captain must be in the Playing XI');
  const opts = impactOptions(list, squadIds, players);
  const imp = ex.impact == null || ex.impact === '' ? null : Number(ex.impact);
  if (imp == null) { if (opts.length) errs.push('Pick an Impact Player from your bench'); }
  else if (list.includes(imp)) errs.push('The Impact Player must come from outside the XI');
  else if (!squadIds.includes(imp) || !players[imp]) errs.push('The Impact Player is not in your squad');
  else if (!opts.includes(imp)) errs.push(`Your XI already has ${XI_MAX_OVERSEAS} overseas players — the Impact Player must be Indian`);
  if (!isGround(ex.ground)) errs.push('Pick a home ground');
  return errs;
}

/** Batting / bowling unit scores (with balance penalties) for a group of players at a ground. */
function unitScores(ps, g) {
  const sk = ps.map((p) => skills(p, g));
  let bat = weightedTop(sk.map((s) => s.bat), BAT_WEIGHTS);
  let bowl = weightedTop(sk.map((s) => s.bowl), BOWL_WEIGHTS);
  const notes = [];
  const pace = ps.filter((p) => p.role === 'PACE').length;
  const spin = ps.filter((p) => p.role === 'SPIN').length;
  const opts = ps.filter(isBowlingOption).length;
  const realBats = sk.filter((s) => s.bat >= 62).length;
  if (spin === 0) { bowl -= 2 + Math.max(0, (g.spin - 1) * 40); notes.push('No specialist spinner'); }
  if (pace < 2) { bowl -= 2 + Math.max(0, (g.pace - 1) * 40); notes.push('Thin pace attack'); }
  if (opts < 5) { bowl -= 3 * (5 - opts); notes.push(`Only ${opts} bowling option${opts === 1 ? '' : 's'}`); }
  if (realBats < 6) { bat -= 2; notes.push('Long tail'); }
  return { bat, bowl, opts, notes };
}

/**
 * Team strength from the chosen XI (+ a small bench-depth bonus).
 * opts.captain → captaincy bonus (pass the key with null to apply the "no captain" penalty)
 * opts.impact  → Impact Player from the bench (boosts whichever innings he helps most)
 * opts.ground  → conditions at that venue (omit for a neutral venue)
 */
function evaluateXI(ids, squadIds, players, opts = {}) {
  const list = Array.isArray(ids) ? ids : [];
  const ps = list.map((id) => players[id]).filter(Boolean);
  if (!ps.length) return { bat: 0, bowl: 0, depth: 0, captainBonus: 0, impactBonus: 0, impactRole: null, overall: 0, notes: [] };
  const g = groundOf(opts.ground);
  const u = unitScores(ps, g);
  const bat = u.bat;
  const bowl = u.bowl;
  let adj = 0;
  const notes = [];
  if (!ps.some((p) => p.role === 'WK')) { adj -= 4; notes.push('No specialist keeper'); }
  notes.push(...u.notes);
  if (bat >= 84) notes.push('Explosive batting line-up');
  if (bowl >= 84) notes.push('Lethal bowling attack');
  if (u.opts >= 7) notes.push('Loads of bowling options');
  const wBat = 0.5 + 0.03 * g.bat;
  const wBowl = 1 - wBat;
  const xiSet = new Set(list.map(Number));
  const bench = squadIds.filter((id) => !xiSet.has(Number(id))).map((id) => players[id]).filter(Boolean)
    .map((p) => p.rating).sort((a, b) => b - a).slice(0, 4);
  const benchAvg = bench.length ? bench.reduce((a, b) => a + b, 0) / bench.length : 0;
  const depth = Math.max(0, Math.min(1.5, (benchAvg - 60) * 0.075));
  // Captain
  let captainBonus = 0;
  if (Object.prototype.hasOwnProperty.call(opts, 'captain')) {
    const cid = opts.captain == null || opts.captain === '' ? null : Number(opts.captain);
    const c = cid != null && xiSet.has(cid) ? players[cid] : null;
    captainBonus = captainScore(c);
    if (!c) notes.push('No captain named');
    else if (captainBonus >= 1.2) notes.push('Proven leader at the helm');
    else if (captainBonus < 0) notes.push('Inexperienced captain');
  }
  // Impact Player: comes in for one innings — either deepens the batting or adds a bowler, whichever helps more.
  let impactBonus = 0;
  let impactRole = null;
  if (opts.impact != null && opts.impact !== '') {
    const iid = Number(opts.impact);
    const ip = players[iid];
    if (ip && squadIds.map(Number).includes(iid) && !xiSet.has(iid)) {
      const w = unitScores([...ps, ip], g);
      const sk = skills(ip, g);
      // upgrade over the current XI + value of the extra (12th) contributor in that innings
      const gBat = wBat * (w.bat - bat) + 2 * wBat * 0.05 * Math.max(0, sk.bat - 60);
      const gBowl = wBowl * (w.bowl - bowl) + 2 * wBowl * 0.05 * Math.max(0, sk.bowl - 60);
      impactBonus = Math.min(3, Math.max(0, gBat, gBowl));
      impactRole = gBowl >= gBat ? 'bowl' : 'bat';
      if (impactBonus >= 1.5) notes.push(impactRole === 'bat' ? 'Impact sub deepens the batting' : 'Impact sub sharpens the attack');
    }
  }
  const overall = wBat * bat + wBowl * bowl + adj + depth + captainBonus + impactBonus;
  return { bat: round1(bat), bowl: round1(bowl), depth: round1(depth), captainBonus: round1(captainBonus),
    impactBonus: round1(impactBonus), impactRole, overall: round1(overall), notes };
}
/** Best captain in an XI (leadership score, then rating). */
function autoCaptain(ids, players) {
  const ps = (Array.isArray(ids) ? ids : []).map((id) => players[id]).filter(Boolean);
  if (!ps.length) return null;
  return ps.slice().sort((a, b) => captainScore(b) - captainScore(a) || b.rating - a.rating)[0].id;
}
/** Bench player who adds the most as Impact Player at the given ground. */
function autoImpact(ids, squadIds, players, ground) {
  const opts = impactOptions(ids, squadIds, players);
  let best = null;
  let bestVal = -1;
  for (const id of opts) {
    const v = evaluateXI(ids, squadIds, players, { ground, impact: id }).impactBonus + players[id].rating / 1000;
    if (v > bestVal) { bestVal = v; best = id; }
  }
  return best;
}
/** Captain + Impact Player + ground suggestion for an XI. */
function autoExtras(ids, squadIds, players, ground) {
  const gid = isGround(ground) ? ground : null;
  return { captain: autoCaptain(ids, players), impact: autoImpact(ids, squadIds, players, gid), ground: gid };
}
/** Best legal XI for a squad: greedy seed + swap-based local search. Returns { ids, req }. opts.ground → also suit that venue. */
function autoXI(squadIds, players, opts = {}) {
  let req = requirements(squadIds, players);
  const ps = squadIds.map((id) => players[id]).filter(Boolean).sort((a, b) => b.rating - a.rating);
  const pick = [];
  let os = 0;
  const can = (p) => !pick.includes(p.id) && (!p.overseas || os < req.maxOverseas) && pick.length < req.size;
  const add = (p) => { pick.push(p.id); if (p.overseas) os++; };
  if (req.wk) { const w = ps.find((p) => p.role === 'WK' && can(p)); if (w) add(w); }
  for (const p of ps) {
    if (pick.filter((id) => isBowlingOption(players[id])).length >= req.bowl) break;
    if (isBowlingOption(p) && can(p)) add(p);
  }
  for (const p of ps) if (can(p)) add(p);
  const home = isGround(opts.ground) ? opts.ground : null;
  // Half the league is played at home, half away → value the XI on both.
  const score = (ids) => {
    const neutral = evaluateXI(ids, squadIds, players).overall;
    return home ? (neutral + evaluateXI(ids, squadIds, players, { ground: home }).overall) / 2 : neutral;
  };
  const objective = (ids) => score(ids) - 100 * validateXI(ids, squadIds, players, req).length;
  let cur = pick.slice();
  let curVal = objective(cur);
  for (let iter = 0; iter < 60; iter++) {
    const inXI = new Set(cur);
    const out = squadIds.filter((id) => !inXI.has(id) && players[id]);
    let best = null;
    let bestVal = curVal;
    for (let i = 0; i < cur.length; i++) {
      for (const o of out) {
        const cand = cur.slice();
        cand[i] = o;
        const v = objective(cand);
        if (v > bestVal + 1e-9) { bestVal = v; best = cand; }
      }
    }
    if (!best) break;
    cur = best;
    curVal = bestVal;
  }
  if (validateXI(cur, squadIds, players, req).length) {
    // Squad can't meet the standard rules — relax them to what is actually achievable.
    const cps = cur.map((id) => players[id]);
    req = { ...req, size: cur.length, wk: req.wk && cps.some((p) => p.role === 'WK'), bowl: Math.min(req.bowl, cps.filter(isBowlingOption).length) };
  }
  return { ids: cur, req };
}
/** Display order: best batters first. */
function battingOrder(ids, players) {
  return (Array.isArray(ids) ? ids : []).filter((id) => players[id])
    .slice().sort((a, b) => skills(players[b]).bat - skills(players[a]).bat);
}
function gradeOf(overall) {
  if (overall >= 84) return 'A+';
  if (overall >= 81) return 'A';
  if (overall >= 78) return 'B+';
  if (overall >= 75) return 'B';
  if (overall >= 72) return 'C+';
  if (overall >= 69) return 'C';
  return 'D';
}
module.exports = { XI_SIZE, XI_MAX_OVERSEAS, XI_MIN_BOWLING, GROUNDS, NEUTRAL_GROUND, HOME_ADVANTAGE, isBowlingOption, skills, requirements, validateXI, evaluateXI, autoXI, battingOrder, gradeOf, isGround, groundOf, homeGroundOf, groundLabel, captainScore, impactOptions, validateExtras, autoCaptain, autoImpact, autoExtras };
