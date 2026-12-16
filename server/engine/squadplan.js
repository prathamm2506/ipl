// Squad planning brain.
// Turns a squad into a projected Playing XI (batting order slots + bowling phases), then measures how much
// a new player would ACTUALLY improve that team. The AI then pays for team fit, not just for rating.
//
// Build order the AI follows:  Playing XI (11)  ->  Core squad (18, one backup per key slot)  ->  Depth (25).

let OVERRIDES = {};
try { OVERRIDES = require('../data/profiles'); } catch (e) { OVERRIDES = {}; }

// ---------- Slots ----------
const BAT = ['OPEN', 'TOP', 'MID', 'FIN'];              // 1-2, 3, 4-5, 6-7
const BOWL = ['PP', 'MID', 'DEATH'];                    // powerplay, middle overs, death overs
const XI_BAT = { OPEN: 2, TOP: 1, MID: 2, FIN: 2 };     // 7 batting slots
const XI_BOWL = { PP: 2, MID: 2, DEATH: 2 };            // 5 front-line bowlers + a 6th option
const BENCH = { OPEN: 1, MIDBAT: 1, FIN: 1, PP: 1, SPIN: 1, DEATH: 1, WK: 1 }; // backups the top 18 should cover
const CORE_SIZE = 18;
const MAX_OS_XI = 4;

// ---------- Tuning knobs ----------
const REPLACEMENT = 40;  // value of an empty slot (emergency fill-in)
const HOLE = 62;         // a slot filled below this still counts as a hole in the XI
const WK_PENALTY = 18;   // XI without a keeper
const SPIN_PENALTY = 6;  // XI without a spinner in the middle overs
const COVER_MIN = 58;    // minimum skill for a bench player to count as cover

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------- Player profiles ----------
const PROFILE_CACHE = new Map();

function listOf(x) {
  if (!x) return null;
  const arr = Array.isArray(x) ? x : String(x).split(/[,/| ]+/);
  const out = arr.map((s) => String(s).toUpperCase().trim()).filter(Boolean);
  return out.length ? out : null;
}

/** Sensible defaults by role when the data has no batting position / bowling phase. */
function defaultProfile(p) {
  const r = p.rating;
  switch (p.role) {
    case 'WK':   return { bat: ['MID', 'TOP'], bowl: [], bs: r, ws: 0, spin: false };
    case 'BAT':  return { bat: ['TOP', 'MID'], bowl: [], bs: r, ws: 0, spin: false };
    case 'AR':   return { bat: ['FIN', 'MID'], bowl: ['MID'], bs: r - 3, ws: r - 5, spin: false };
    case 'SPIN': return { bat: ['FIN'], bowl: ['MID'], bs: 32, ws: r, spin: true };
    case 'PACE': return { bat: ['FIN'], bowl: ['PP', 'DEATH'], bs: 30, ws: r, spin: false };
    default:     return { bat: ['MID'], bowl: [], bs: r, ws: 0, spin: false };
  }
}

/**
 * Profile = { bat: [primary, secondary...], bowl: [phases...], bs: batting skill, ws: bowling skill, spin }.
 * Priority: data/profiles.js (by id or name)  >  fields on the player (batPos, bowlPhase, batSkill, bowlSkill, spin)  >  role defaults.
 */
function profileOf(p) {
  if (PROFILE_CACHE.has(p.id)) return PROFILE_CACHE.get(p.id);
  const d = defaultProfile(p);
  const o = OVERRIDES[p.id] || OVERRIDES[p.name] || {};
  const prof = {
    id: p.id,
    role: p.role,
    overseas: !!p.overseas,
    wk: p.role === 'WK' || !!o.wk,
    bat: listOf(o.bat) || listOf(p.batPos) || d.bat,
    bowl: listOf(o.bowl) || listOf(p.bowlPhase) || d.bowl,
    bs: o.bs ?? p.batSkill ?? d.bs,
    ws: o.ws ?? p.bowlSkill ?? d.ws,
    spin: o.spin ?? p.spin ?? d.spin,
  };
  if (!prof.bowl.length) prof.ws = 0;
  PROFILE_CACHE.set(p.id, prof);
  return prof;
}

/** Main "slot tag" of a player — used for scarcity and "better one still to come" checks. */
function primarySlot(p) {
  const pr = profileOf(p);
  if (pr.wk) return 'WK';
  if (p.role === 'BAT') return pr.bat[0];
  if (p.role === 'AR') return pr.spin ? 'AR-SPIN' : 'AR-PACE';
  if (pr.spin) return 'SPIN';
  return pr.bowl[0] === 'DEATH' ? 'DEATH' : 'PP';
}

// ---------- Slot fit ----------
function batFit(pr, slot) {
  if (!pr.bat.length) return pr.bs * 0.6;
  const i = pr.bat.indexOf(slot);
  if (i === 0) return pr.bs;
  if (i > 0) return pr.bs * 0.95;
  const si = BAT.indexOf(slot);
  const dist = Math.min(...pr.bat.map((b) => Math.abs(BAT.indexOf(b) - si)));
  return pr.bs * (dist === 1 ? 0.84 : dist === 2 ? 0.72 : 0.62);
}

function bowlFit(pr, phase) {
  if (pr.ws <= 0) return 0;
  const i = pr.bowl.indexOf(phase);
  if (i === 0) return pr.ws;
  if (i > 0) return pr.ws * 0.95;
  if (pr.spin) return pr.ws * (phase === 'PP' ? 0.82 : 0.75);   // spinner outside the middle overs
  return pr.ws * (phase === 'MID' ? 0.9 : 0.86);               // pacer out of his preferred phase
}

function bestSlotValue(pr) {
  const b = Math.max(...BAT.map((s) => batFit(pr, s)));
  const w = pr.ws > 0 ? Math.max(...BOWL.map((s) => bowlFit(pr, s))) : 0;
  // An all-rounder can fill one batting AND one bowling slot.
  return Math.max(b, w) + (pr.ws > 0 && pr.bs >= 55 ? Math.min(b, w) * 0.5 : 0);
}

/** Greedy slot assignment for up to 11 profiles. Each player: max one batting slot + one bowling slot. */
function assign(profs) {
  const fill = (slots, fitFn, eligible) => {
    const pairs = [];
    for (const pr of profs) {
      if (!eligible(pr)) continue;
      for (const s of Object.keys(slots)) pairs.push({ pr, s, v: fitFn(pr, s) });
    }
    pairs.sort((a, b) => b.v - a.v);
    const cap = { ...slots };
    const used = new Set();
    const out = {};
    for (const k of Object.keys(slots)) out[k] = [];
    for (const x of pairs) {
      if (cap[x.s] <= 0 || used.has(x.pr.id) || x.v <= 0) continue;
      cap[x.s]--; used.add(x.pr.id); out[x.s].push({ id: x.pr.id, v: x.v, spin: x.pr.spin });
    }
    return out;
  };
  const bat = fill(XI_BAT, batFit, () => true);
  const bowl = fill(XI_BOWL, bowlFit, (pr) => pr.ws > 0);
  let score = 0;
  let holes = 0;
  const tally = (slots, got) => {
    for (const [s, n] of Object.entries(slots)) {
      for (let i = 0; i < n; i++) {
        const v = got[s][i] ? got[s][i].v : REPLACEMENT;
        score += v;
        if (v < HOLE) holes++;
      }
    }
  };
  tally(XI_BAT, bat);
  tally(XI_BOWL, bowl);
  if (!profs.some((pr) => pr.wk)) { score -= WK_PENALTY; holes++; }
  if (!bowl.MID.some((x) => x.spin)) score -= SPIN_PENALTY;
  return { score, holes, bat, bowl };
}

/** Best XI from a list of player ids (greedy build + one swap-improvement pass), max 4 overseas. */
function bestXI(pids, players) {
  const pool = pids.map((id) => profileOf(players[id]));
  const osOk = (list) => list.filter((x) => x.overseas).length <= MAX_OS_XI;
  let chosen = [];
  while (chosen.length < 11) {
    let best = null;
    for (const c of pool) {
      if (chosen.includes(c)) continue;
      const next = [...chosen, c];
      if (!osOk(next)) continue;
      const s = assign(next).score;
      if (!best || s > best.s) best = { c, s };
    }
    if (!best) break;
    chosen.push(best.c);
  }
  // One improvement pass: try swapping each bench player in.
  let cur = assign(chosen);
  for (const c of pool) {
    if (chosen.includes(c)) continue;
    for (let i = 0; i < chosen.length; i++) {
      const next = chosen.slice(); next[i] = c;
      if (!osOk(next)) continue;
      const a = assign(next);
      if (a.score > cur.score + 0.5) { chosen = next; cur = a; break; }
    }
  }
  return { ids: chosen.map((x) => x.id), ...cur };
}

/** XI if player p were added — cheap: add him, or try him in place of each current XI member. */
function xiWith(base, p, players) {
  const np = profileOf(p);
  const cur = base.ids.map((id) => profileOf(players[id]));
  const osOk = (list) => list.filter((x) => x.overseas).length <= MAX_OS_XI;
  let best = { ids: base.ids, score: base.score, holes: base.holes, bat: base.bat, bowl: base.bowl, out: null };
  const tryList = (list, out) => {
    if (!osOk(list)) return;
    const a = assign(list);
    if (a.score > best.score) best = { ids: list.map((x) => x.id), ...a, out };
  };
  if (cur.length < 11) tryList([...cur, np], null);
  else for (let i = 0; i < cur.length; i++) { const l = cur.slice(); l[i] = np; tryList(l, cur[i].id); }
  return best;
}

// ---------- Bench (players 12-18) ----------
function covers(pr, g) {
  switch (g) {
    case 'OPEN':   return pr.bat.includes('OPEN') && pr.bs >= COVER_MIN;
    case 'MIDBAT': return (pr.bat.includes('TOP') || pr.bat.includes('MID')) && pr.bs >= COVER_MIN;
    case 'FIN':    return pr.bat.includes('FIN') && pr.bs >= COVER_MIN;
    case 'PP':     return !pr.spin && pr.bowl.includes('PP') && pr.ws >= COVER_MIN;
    case 'DEATH':  return pr.bowl.includes('DEATH') && pr.ws >= COVER_MIN;
    case 'SPIN':   return pr.spin && pr.ws >= COVER_MIN;
    case 'WK':     return pr.wk;
    default:       return false;
  }
}

function benchOf(allIds, xiIds, players) {
  const inXI = new Set(xiIds);
  const bench = allIds.filter((id) => !inXI.has(id)).map((id) => profileOf(players[id]));
  let score = 0;
  const open = [];
  for (const [g, need] of Object.entries(BENCH)) {
    const n = bench.filter((pr) => covers(pr, g)).length;
    score += Math.min(n, need);
    if (n < need) open.push(g);
  }
  return { score, open };
}

// ---------- Per-team plan (cached until the squad changes) ----------
const PLAN_CACHE = new WeakMap();

function planOf(team, players) {
  const ids = team.squad.map((s) => s.pid);
  const sig = ids.join(',');
  const hit = PLAN_CACHE.get(team);
  if (hit && hit.sig === sig) return hit;
  const xi = bestXI(ids, players);
  const bench = benchOf(ids, xi.ids, players);
  const size = ids.length;
  const stage = xi.holes > 0 || size < 11 ? 'XI' : size < CORE_SIZE ? 'CORE' : 'DEPTH';
  const plan = { sig, ids, xi, bench, stage, evals: new Map() };
  PLAN_CACHE.set(team, plan);
  return plan;
}

/**
 * How well does player p fit THIS team right now?
 *  tier  : 'XI' (starts / clear upgrade), 'BENCH' (fills a missing backup), 'DEPTH' (nice-to-have)
 *  mult  : value multiplier that replaces the old role-count "need" multiplier
 */
function evaluate(team, p, players) {
  const plan = planOf(team, players);
  if (plan.evals.has(p.id)) return plan.evals.get(p.id);
  const pr = profileOf(p);
  const withP = xiWith(plan.xi, p, players);
  const xiGain = Math.max(0, withP.score - plan.xi.score);
  const solo = Math.max(10, bestSlotValue(pr) - REPLACEMENT);
  const share = clamp(xiGain / solo, 0, 1.25);
  const benchAfter = benchOf([...plan.ids, p.id], withP.ids, players);
  const benchGain = Math.max(0, benchAfter.score - plan.bench.score);
  const young = !p.capped && p.age <= 23 && p.rating >= 66;

  let tier, mult;
  if (share >= 0.2) {
    tier = 'XI';
    mult = 0.6 + 0.65 * share;                                       // ~0.73 .. 1.41
    if (plan.xi.holes > withP.holes) mult += 0.06 * Math.min(2, plan.xi.holes - withP.holes); // plugs a real hole
  } else if (benchGain > 0 && plan.ids.length < CORE_SIZE + 2) {
    tier = 'BENCH';
    mult = 0.58 + 0.1 * Math.min(benchGain, 2) + 0.5 * share;        // ~0.68 .. 0.88
  } else {
    tier = 'DEPTH';
    mult = 0.42 + 0.5 * share + (young ? 0.12 : 0);                  // ~0.42 .. 0.64
  }

  const res = {
    tier, mult, share, xiGain, benchGain, stage: plan.stage,
    holes: plan.xi.holes, holesAfter: withP.holes, benchOpen: plan.bench.open.length,
    replaces: withP.out, slot: primarySlot(p),
  };
  plan.evals.set(p.id, res);
  return res;
}

/** Human-readable plan for logs / a "squad planner" panel. */
function report(team, players) {
  const plan = planOf(team, players);
  const name = (id) => (players[id] ? players[id].name : `#${id}`);
  const order = [];
  for (const s of BAT) for (const x of plan.xi.bat[s]) order.push(`${s}: ${name(x.id)}`);
  const bowling = {};
  for (const s of BOWL) bowling[s] = plan.xi.bowl[s].map((x) => name(x.id));
  return {
    stage: plan.stage, xiScore: Math.round(plan.xi.score), holes: plan.xi.holes,
    battingOrder: order, bowling, benchGaps: plan.bench.open,
  };
}

module.exports = {
  profileOf, primarySlot, evaluate, planOf, bestXI, report,
  XI_BAT, XI_BOWL, BENCH, CORE_SIZE,
};
