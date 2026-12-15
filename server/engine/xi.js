// Playing XI rules, rating model and auto-picker.
// NOTE: server/engine/xi.js and client/src/xi.js are generated from the SAME code — keep them identical.
const XI_SIZE = 11;
const XI_MAX_OVERSEAS = 4;
const XI_MIN_BOWLING = 5;
const SEASON_SQUAD = 18;                                  // a season is played with an 18-man squad: Playing XI + 7 reserves
const XI_SHARE = 0.8;                                     // the Playing XI carries 80% of the season rating...
const BENCH_SHARE = 0.2;                                  // ...the 7 reserves 20% (rotation, injuries, Impact Player)
const BOWLING_ROLES = { AR: true, PACE: true, SPIN: true };
const BAT_WEIGHTS = [1, 1, 1, 0.92, 0.85, 0.75, 0.6];   // top 7 batting contributions
const BOWL_WEIGHTS = [1, 1, 1, 0.92, 0.85, 0.35];        // 5 main bowlers + a 6th option
const BENCH_WEIGHTS = [1, 0.85, 0.7, 0.55];              // best 4 batting / best 4 bowling options among the reserves
const REPLACEMENT_SKILL = 50;                            // an empty reserve slot is filled by a replacement-level call-up
function isBowlingOption(p) { return !!p && !!BOWLING_ROLES[p.role]; }
/** Batting / bowling skill derived from role + overall rating. */
function skills(p) {
  const r = p.rating;
  switch (p.role) {
    case 'BAT': return { bat: r, bowl: r * 0.3 };
    case 'WK': return { bat: r * 0.98, bowl: 0 };
    case 'AR': return { bat: r * 0.9, bowl: r * 0.9 };
    case 'PACE': return { bat: r * 0.4, bowl: r };
    case 'SPIN': return { bat: r * 0.42, bowl: r };
    default: return { bat: r * 0.5, bowl: r * 0.5 };
  }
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
/** Batting, bowling and balance adjustment of one line-up (player objects). */
function rateLineup(ps) {
  const sk = ps.map(skills);
  let bat = weightedTop(sk.map((s) => s.bat), BAT_WEIGHTS);
  let bowl = weightedTop(sk.map((s) => s.bowl), BOWL_WEIGHTS);
  let adj = 0;
  const notes = [];
  const pace = ps.filter((p) => p.role === 'PACE').length;
  const spin = ps.filter((p) => p.role === 'SPIN').length;
  const opts = ps.filter(isBowlingOption).length;
  const realBats = sk.filter((s) => s.bat >= 62).length;
  if (!ps.some((p) => p.role === 'WK')) { adj -= 4; notes.push('No specialist keeper'); }
  if (spin === 0) { bowl -= 2; notes.push('No specialist spinner'); }
  if (pace < 2) { bowl -= 2; notes.push('Thin pace attack'); }
  if (opts < 5) { bowl -= 3 * (5 - opts); notes.push(`Only ${opts} bowling option${opts === 1 ? '' : 's'}`); }
  if (realBats < 6) { bat -= 2; notes.push('Long tail'); }
  if (bat >= 84) notes.push('Explosive batting line-up');
  if (bowl >= 84) notes.push('Lethal bowling attack');
  if (opts >= 7) notes.push('Loads of bowling options');
  return { bat, bowl, adj, notes };
}
/** Team strength from the chosen XI (+ a small bench-depth bonus). */
function evaluateXI(ids, squadIds, players) {
  const list = Array.isArray(ids) ? ids : [];
  const ps = list.map((id) => players[id]).filter(Boolean);
  if (!ps.length) return { bat: 0, bowl: 0, depth: 0, overall: 0, notes: [] };
  const { bat, bowl, adj, notes } = rateLineup(ps);
  const xiSet = new Set(list);
  const bench = squadIds.filter((id) => !xiSet.has(id)).map((id) => players[id]).filter(Boolean)
    .map((p) => p.rating).sort((a, b) => b - a).slice(0, 4);
  const benchAvg = bench.length ? bench.reduce((a, b) => a + b, 0) / bench.length : 0;
  const depth = Math.max(0, Math.min(1.5, (benchAvg - 60) * 0.075));
  const overall = 0.5 * bat + 0.5 * bowl + adj + depth;
  return { bat: round1(bat), bowl: round1(bowl), depth: round1(depth), overall: round1(overall), notes };
}
/** The 7 reserves that complete the 18-man season squad: the best-rated squad players outside the XI. */
function reservesOf(ids, squadIds, players) {
  const xiSet = new Set(Array.isArray(ids) ? ids : []);
  return (Array.isArray(squadIds) ? squadIds : []).filter((id) => !xiSet.has(id) && players[id])
    .sort((a, b) => players[b].rating - players[a].rating || a - b)
    .slice(0, SEASON_SQUAD - XI_SIZE);
}
/**
 * Season strength from ALL 18 players of the season squad: batting and bowling are 80% Playing XI and
 * 20% the 7 reserves (best 4 batting + best 4 bowling options among them; an empty slot counts as a
 * replacement-level call-up), plus the XI balance adjustments.
 */
function evaluateSquad(ids, squadIds, players) {
  const list = Array.isArray(ids) ? ids : [];
  const ps = list.map((id) => players[id]).filter(Boolean);
  const reserves = reservesOf(list, squadIds, players);
  if (!ps.length) {
    return { bat: 0, bowl: 0, overall: 0, xiBat: 0, xiBowl: 0, xiOverall: 0, benchBat: 0, benchBowl: 0, bench: 0, depth: 0, reserves, notes: [] };
  }
  const xi = rateLineup(ps);
  const rsk = reserves.map((id) => skills(players[id]));
  while (rsk.length < SEASON_SQUAD - XI_SIZE) rsk.push({ bat: REPLACEMENT_SKILL, bowl: REPLACEMENT_SKILL });
  const benchBat = weightedTop(rsk.map((s) => s.bat), BENCH_WEIGHTS);
  const benchBowl = weightedTop(rsk.map((s) => s.bowl), BENCH_WEIGHTS);
  const bench = (benchBat + benchBowl) / 2;
  const bat = XI_SHARE * xi.bat + BENCH_SHARE * benchBat;
  const bowl = XI_SHARE * xi.bowl + BENCH_SHARE * benchBowl;
  const overall = 0.5 * bat + 0.5 * bowl + xi.adj;
  const notes = xi.notes.slice();
  const want = SEASON_SQUAD - XI_SIZE;
  if (reserves.length < want) notes.push(`Thin season squad — only ${reserves.length} reserve${reserves.length === 1 ? '' : 's'}`);
  else if (bench >= 68) notes.push('Deep 18-man squad');
  else if (bench < 58) notes.push('Weak reserves');
  return {
    bat: round1(bat), bowl: round1(bowl), overall: round1(overall),
    xiBat: round1(xi.bat), xiBowl: round1(xi.bowl), xiOverall: round1(0.5 * xi.bat + 0.5 * xi.bowl + xi.adj),
    benchBat: round1(benchBat), benchBowl: round1(benchBowl), bench: round1(bench), depth: round1(bench),
    reserves, notes,
  };
}
/** Add the coaching-staff boosts ({ bat, bowl, head, field } from the server) to a season rating. */
function withCoaching(ev, effect) {
  const e = effect || {};
  const bat = Number(e.bat) || 0;
  const bowl = Number(e.bowl) || 0;
  const head = Number(e.head) || 0;
  const field = Number(e.field) || 0;
  const coach = 0.5 * bat + 0.5 * bowl + head + field;
  return { ...ev, bat: round1(ev.bat + bat), bowl: round1(ev.bowl + bowl), overall: round1(ev.overall + coach), coach: round1(coach) };
}
/** Best legal XI for a squad (judged on the full 18-man season rating): greedy seed + swap-based local search. Returns { ids, req }. */
function autoXI(squadIds, players) {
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
  const objective = (ids) => evaluateSquad(ids, squadIds, players).overall - 100 * validateXI(ids, squadIds, players, req).length;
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
module.exports = {
  XI_SIZE, XI_MAX_OVERSEAS, XI_MIN_BOWLING, SEASON_SQUAD, XI_SHARE, BENCH_SHARE, isBowlingOption, skills, requirements, validateXI,
  evaluateXI, reservesOf, evaluateSquad, withCoaching, autoXI, battingOrder, gradeOf,
};
