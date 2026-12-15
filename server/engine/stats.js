// Player stats for the "official" simulated season: every fixture (league + playoffs) gets a ball-by-ball
// scorecard so we can build the player leaderboards (runs, wickets, dot balls, catches, emerging player, super striker).
// Match RESULTS still come from season.js (team ratings); these scorecards only produce the individual numbers.
// Each match a team fields 11 from its 18-man season squad: an XI player sometimes misses out (rest / niggle)
// and the best-suited reserve comes in.
const XI = require('./xi');
const OVERS = 20;
const MAX_OVERS_PER_BOWLER = 4;
const REST_CHANCE = 0.08;          // chance an XI player misses a given match → a reserve plays
const EMERGING_MAX_AGE = 23;       // Emerging Player of the Season: 23 or younger
const EMERGING_MIN_MATCHES = 3;
const STRIKER_MIN_BALLS = [100, 60, 30]; // Super Striker: minimum balls faced (relaxed only if nobody qualifies)
const TOP = 5;                     // rows per leaderboard
// Base outcome of a ball between two average players, tuned to ~155 for 6 in a first innings.
const BASE = [[0, 0.35], [1, 0.36], [2, 0.07], [3, 0.005], [4, 0.12], [6, 0.06], ['W', 0.048]];
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;
function weighted(items) {
  let r = Math.random() * items.reduce((s, x) => s + x[1], 0);
  for (const x of items) { r -= x[1]; if (r <= 0) return x[0]; }
  return items[items.length - 1][0];
}
/** Probabilities for one ball. d = (batter skill − bowler skill) / 10; phase = 'pp' | 'mid' | 'death'. */
function ballOutcome(d, phase) {
  const items = BASE.map(([k, p]) => {
    let w = p;
    if (k === 'W') w *= Math.exp(-0.30 * d);
    else if (k === 0) w *= Math.exp(-0.12 * d);
    else if (k === 4) w *= Math.exp(0.22 * d);
    else if (k === 6) w *= Math.exp(0.30 * d);
    if (phase === 'pp' && k === 4) w *= 1.15;
    if (phase === 'pp' && k === 'W') w *= 0.9;
    if (phase === 'death') {
      if (k === 4) w *= 1.2;
      else if (k === 6) w *= 1.35;
      else if (k === 'W') w *= 1.3;
      else if (k === 0) w *= 0.9;
    }
    return [k, w];
  });
  return weighted(items);
}
/** Same job in the side: keeper for keeper, bowling option for bowling option, batter for batter. */
function canCover(out, inn) {
  if (out.role === 'WK') return inn.role === 'WK';
  if (XI.isBowlingOption(out)) return XI.isBowlingOption(inn);
  return inn.role === 'BAT' || inn.role === 'WK' || inn.role === 'AR';
}
/** The 11 for one match: the Playing XI, with the odd change from the 7 reserves of the 18-man squad. */
function matchLineup(side, P) {
  const out = side.xi.slice();
  const used = new Set(out);
  for (let i = 0; i < out.length; i++) {
    if (Math.random() >= REST_CHANCE) continue;
    const cur = P[out[i]];
    const os = out.filter((id) => P[id].overseas).length;
    const key = XI.isBowlingOption(cur) ? (id) => XI.skills(P[id]).bowl : (id) => XI.skills(P[id]).bat;
    const cands = side.reserves.filter((id) => !used.has(id) && canCover(cur, P[id])
      && !(P[id].overseas && !cur.overseas && os >= XI.XI_MAX_OVERSEAS)).sort((a, b) => key(b) - key(a));
    if (!cands.length) continue;
    used.add(cands[0]);
    out[i] = cands[0];
  }
  return out;
}
function blank() {
  return { m: 0, inns: 0, runs: 0, balls: 0, fours: 0, sixes: 0, outs: 0, hs: 0, hsNotOut: false, fifties: 0, hundreds: 0,
    bBalls: 0, conceded: 0, wkts: 0, dots: 0, bestW: 0, bestR: 0, catches: 0, stumpings: 0 };
}
/** Pick who takes a catch: the keeper, the bowler (c&b) or one of the other fielders (younger = livelier). */
function catcher(field, keeper, bowler, P) {
  const bw = P[bowler];
  const kShare = keeper == null ? 0 : bw.role === 'SPIN' ? 0.08 : 0.16;
  const r = Math.random();
  if (r < kShare) return keeper;
  if (r < kShare + 0.05) return bowler;
  const others = field.filter((id) => id !== keeper && id !== bowler);
  if (!others.length) return bowler;
  const w = others.map((id) => [id, (P[id].age <= 25 ? 1.25 : P[id].age >= 34 ? 0.7 : 1) * (P[id].role === 'PACE' || P[id].role === 'SPIN' ? 0.85 : 1)]);
  return weighted(w);
}
/** Bowling plan: the best bowlers (by bowling skill) bowl 4 overs each, never two overs in a row when avoidable. */
function bowlingPlan(lineup, P, bowlBoost) {
  const cands = lineup.filter((id) => P[id].role !== 'WK').map((id) => ({ id, skill: XI.skills(P[id]).bowl + bowlBoost }))
    .sort((a, b) => b.skill - a.skill).slice(0, 6);
  if (!cands.length) cands.push(...lineup.map((id) => ({ id, skill: XI.skills(P[id]).bowl + bowlBoost })));
  const left = new Map(cands.map((c) => [c.id, MAX_OVERS_PER_BOWLER]));
  const plan = [];
  let last = null;
  for (let o = 0; o < OVERS; o++) {
    let pool = cands.filter((c) => left.get(c.id) > 0 && c.id !== last);
    if (!pool.length) pool = cands.filter((c) => left.get(c.id) > 0);
    if (!pool.length) pool = cands.filter((c) => c.id !== last).length ? cands.filter((c) => c.id !== last) : cands;
    let best = pool[0];
    let bestScore = -Infinity;
    for (const c of pool) {
      const s = c.skill + Math.random() * 8;
      if (s > bestScore) { bestScore = s; best = c; }
    }
    left.set(best.id, left.get(best.id) - 1);
    plan.push(best);
    last = best.id;
  }
  return plan;
}
/** One innings, ball by ball. Updates `S` (season stats) and `M` (this match's per-player figures). Returns runs. */
function innings(bat, bowl, P, S, M, target) {
  const order = XI.battingOrder(bat.lineup, P);
  const plan = bowlingPlan(bowl.lineup, P, bowl.boost.bowl);
  const keeper = bowl.lineup.find((id) => P[id].role === 'WK') ?? null;
  const batSkill = (id) => XI.skills(P[id]).bat + bat.boost.bat;
  let striker = 0;
  let non = 1;
  let next = 2;
  let runs = 0;
  let wkts = 0;
  const maxWkts = Math.max(1, order.length - 1);
  const bInn = new Map();
  const touch = (id) => { if (!bInn.has(id)) bInn.set(id, { r: 0, out: false }); return bInn.get(id); };
  touch(order[0]);
  if (order[1] != null) touch(order[1]);
  outer:
  for (let o = 0; o < OVERS; o++) {
    const bw = plan[o];
    const phase = o < 6 ? 'pp' : o >= 16 ? 'death' : 'mid';
    for (let b = 0; b < 6; b++) {
      const sid = order[striker];
      const st = S[sid];
      const bs = S[bw.id];
      const mb = M[bw.id];
      const res = ballOutcome((batSkill(sid) - bw.skill) / 10, phase);
      st.balls++;
      bs.bBalls++;
      if (res === 'W') {
        bs.dots++;
        const roll = Math.random();
        const spin = P[bw.id].role === 'SPIN';
        if (roll < 0.05) {
          // run out — no credit to the bowler
        } else {
          bs.wkts++;
          mb.w++;
          if (roll < 0.10 && spin && keeper != null) S[keeper].stumpings++;
          else if (roll >= 0.40) S[catcher(bowl.lineup, keeper, bw.id, P)].catches++;
          // otherwise bowled / lbw
        }
        st.outs++;
        touch(sid).out = true;
        wkts++;
        if (wkts >= maxWkts || next >= order.length) break outer;
        striker = next++;
        touch(order[striker]);
      } else {
        const r = res;
        runs += r;
        st.runs += r;
        touch(sid).r += r;
        bs.conceded += r;
        mb.r += r;
        if (r === 0) bs.dots++;
        if (r === 4) st.fours++;
        if (r === 6) st.sixes++;
        if (r % 2 === 1) [striker, non] = [non, striker];
        if (target != null && runs >= target) break outer;
      }
    }
    [striker, non] = [non, striker];
  }
  for (const [id, x] of bInn) {
    const s = S[id];
    s.inns++;
    if (x.r >= 100) s.hundreds++;
    else if (x.r >= 50) s.fifties++;
    if (x.r > s.hs || (x.r === s.hs && !x.out)) { s.hs = x.r; s.hsNotOut = !x.out; }
  }
  return runs;
}
function playMatch(a, b, P, S) {
  const la = matchLineup(a, P);
  const lb = matchLineup(b, P);
  const M = {};
  for (const id of [...la, ...lb]) { S[id].m++; M[id] = { w: 0, r: 0 }; }
  const [first, second] = Math.random() < 0.5 ? [{ ...a, lineup: la }, { ...b, lineup: lb }] : [{ ...b, lineup: lb }, { ...a, lineup: la }];
  const t = innings(first, second, P, S, M, null);
  innings(second, first, P, S, M, t + 1);
  for (const [id, f] of Object.entries(M)) {
    const s = S[id];
    if (f.w > s.bestW || (f.w === s.bestW && f.w > 0 && f.r < s.bestR)) { s.bestW = f.w; s.bestR = f.r; }
  }
}
const oversOf = (balls) => `${Math.floor(balls / 6)}${balls % 6 ? `.${balls % 6}` : ''}`;
/**
 * Simulate scorecards for every fixture of the official season and build the leaderboards.
 * sides: { [teamId]: { xi: [pids], reserves: [pids], boost: { bat, bowl } } }, fixtures: [{ a, b }].
 */
function seasonStats(sides, fixtures, P) {
  const S = {};
  const teamOf = {};
  for (const [tid, s] of Object.entries(sides)) for (const id of [...s.xi, ...s.reserves]) { S[id] = blank(); teamOf[id] = tid; }
  for (const f of fixtures) if (sides[f.a] && sides[f.b] && sides[f.a].xi.length && sides[f.b].xi.length) playMatch(sides[f.a], sides[f.b], P, S);
  const all = Object.entries(S).map(([id, s]) => ({ pid: Number(id), team: teamOf[id], s }));
  const sr = (s) => (s.balls ? (s.runs / s.balls) * 100 : 0);
  const econ = (s) => (s.bBalls ? (s.conceded / s.bBalls) * 6 : 0);
  const impact = (s) => s.runs + s.fours + 2 * s.sixes + 25 * s.wkts + s.dots + 10 * (s.catches + s.stumpings);
  const hs = (s) => `${s.hs}${s.hsNotOut ? '*' : ''}`;
  const row = (x, value, extra) => ({ pid: x.pid, team: x.team, value, m: x.s.m, ...extra });
  const top = (list, cmp, map) => list.slice().sort(cmp).slice(0, TOP).map(map);
  const runs = top(all.filter((x) => x.s.runs > 0), (a, b) => b.s.runs - a.s.runs || sr(b.s) - sr(a.s),
    (x) => row(x, x.s.runs, { inns: x.s.inns, avg: x.s.outs ? round2(x.s.runs / x.s.outs) : null, sr: round2(sr(x.s)), hs: hs(x.s), fifties: x.s.fifties, hundreds: x.s.hundreds }));
  const wickets = top(all.filter((x) => x.s.wkts > 0), (a, b) => b.s.wkts - a.s.wkts || econ(a.s) - econ(b.s),
    (x) => row(x, x.s.wkts, { overs: oversOf(x.s.bBalls), econ: round2(econ(x.s)), avg: round2(x.s.conceded / x.s.wkts), best: `${x.s.bestW}/${x.s.bestR}` }));
  const dots = top(all.filter((x) => x.s.dots > 0), (a, b) => b.s.dots - a.s.dots || econ(a.s) - econ(b.s),
    (x) => row(x, x.s.dots, { overs: oversOf(x.s.bBalls), econ: round2(econ(x.s)), pct: round1((x.s.dots / x.s.bBalls) * 100) }));
  const catches = top(all.filter((x) => x.s.catches > 0), (a, b) => b.s.catches - a.s.catches || b.s.stumpings - a.s.stumpings,
    (x) => row(x, x.s.catches, { stumpings: x.s.stumpings, keeper: P[x.pid].role === 'WK' }));
  const young = all.filter((x) => P[x.pid].age <= EMERGING_MAX_AGE && x.s.m >= EMERGING_MIN_MATCHES);
  const emerging = top(young, (a, b) => impact(b.s) - impact(a.s),
    (x) => row(x, Math.round(impact(x.s)), { age: P[x.pid].age, runs: x.s.runs, wkts: x.s.wkts, catches: x.s.catches, sr: round2(sr(x.s)) }));
  let minBalls = STRIKER_MIN_BALLS[0];
  let qualified = [];
  for (const mb of STRIKER_MIN_BALLS) {
    minBalls = mb;
    qualified = all.filter((x) => x.s.balls >= mb);
    if (qualified.length) break;
  }
  const striker = top(qualified, (a, b) => sr(b.s) - sr(a.s) || b.s.runs - a.s.runs,
    (x) => row(x, round2(sr(x.s)), { runs: x.s.runs, balls: x.s.balls, fours: x.s.fours, sixes: x.s.sixes }));
  return {
    runs, wickets, dots, catches, emerging, striker,
    rules: { emergingMaxAge: EMERGING_MAX_AGE, emergingMinMatches: EMERGING_MIN_MATCHES, strikerMinBalls: minBalls,
      impact: 'runs + 1 per four + 2 per six + 25 per wicket + 1 per dot ball + 10 per catch/stumping' },
    matches: fixtures.length,
  };
}
module.exports = { seasonStats, matchLineup, ballOutcome, EMERGING_MAX_AGE, STRIKER_MIN_BALLS, REST_CHANCE };
