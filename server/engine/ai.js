// AI bidding brain. Pure functions over room state so it's easy to test and tune.
// v2: squad-aware. The AI builds its Playing XI first (batting order + bowling phases), then an 18-man core,
// and only then fills depth to 25 — so it pays for what the TEAM needs, not for every good player.
const { RULES, maxBid, hasRoomFor, increment, snapUp, overseasCount } = require('./rules');
const SP = require('./squadplan');

const PLAN_SQUAD = 22; // squad size the AI budgets for
// react = AI response delay range (ms) once bidding is live; jump = chance of a multi-step jump bid.
// `value` is close to 1 so difficulty changes bidding *style* (push/snipe/jump), not raw overspending.
const DIFFICULTY = {
  easy:   { value: 0.90, noise: 0.12, push: 0.10, snipe: 0.05, jump: 0.05, react: [650, 1700] },
  normal: { value: 0.97, noise: 0.08, push: 0.30, snipe: 0.18, jump: 0.15, react: [420, 1300] },
  hard:   { value: 1.03, noise: 0.06, push: 0.45, snipe: 0.30, jump: 0.25, react: [300, 1000] },
};

// ---------- Spending discipline knobs ----------
const PREMIUM  = { knee: 1.12, slope: 0.45, cap: 1.40, tail: 0.15 }; // normal players
const CRITICAL = { knee: 1.20, slope: 0.55, cap: 1.60, tail: 0.20 }; // last of a slot the XI badly needs
const MARQUEE  = { knee: 1.35, slope: 0.75, cap: 2.00, tail: 0.30 }; // the rare "must have" exception
const MARQUEE_WISH = 1.3;    // wishlist weight at/above this marks a marquee target
const MARQUEE_CHANCE = 0.35; // chance a franchise gets ONE marquee target this game
const PLAN_TAIL = 0.25;      // how much of the value above the budget plan survives (soft cap)
const SLOT_REF = 400;        // reference spend per open slot (lakhs) for "rich vs poor" purse

// ---------- Squad-building knobs (XI -> 18 -> 25) ----------
const SLOT_WEIGHT = { XI: 1.6, BENCH: 0.6, DEPTH: 0.25 }; // purse shares reserved per open slot of each tier
const SAVE_FOR_XI = 0.8;      // while the XI has holes, bench/depth buys are discounted by this
const DEPTH_PURSE_SHARE = 0.08; // once 18 are in, a non-XI player may cost at most this share of the purse...
const DEPTH_BASE_MULT = 2;      // ...or this many times his base price, whichever is higher

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const diffOf = (room) => DIFFICULTY[room.settings.difficulty] || DIFFICULTY.normal;
const formOf = (room, p) => (room && room.form && room.form[p.id]) || 1;
const wishOf = (team, p) => (team.wishlist && team.wishlist[p.id]) || 1;
const isMarquee = (team, p) => wishOf(team, p) >= MARQUEE_WISH;

function weightedPick(items) {
  let r = Math.random() * items.reduce((s, x) => s + x.w, 0);
  for (const x of items) { r -= x.w; if (r <= 0) return x; }
  return items[items.length - 1];
}

/** Fair market value in lakhs, before team-specific adjustments. `form` = per-game hype/form factor. */
function marketValue(p, mode, form = 1) {
  let v = 30 * Math.exp((p.rating - 55) * 0.125); // r90 ≈ ₹24 Cr, r80 ≈ ₹7 Cr, r70 ≈ ₹2 Cr
  if (mode === 'mega') v *= p.overseas ? 0.72 : p.capped ? 1.2 : 1;
  if (mode === 'mini') v *= p.overseas ? 1.3 : 1.15;
  if (!p.capped && p.age <= 23 && p.rating >= 66) v *= 1.25;
  return Math.max(p.base, v * form);
}

function roleCounts(team, players) {
  const c = { BAT: 0, WK: 0, AR: 0, PACE: 0, SPIN: 0 };
  for (const s of team.squad) c[players[s.pid].role]++;
  return c;
}

/** Team-fit multiplier (replaces the old role-count "need" multiplier). */
function fitOf(room, team, p) {
  const players = room.players;
  const fit = SP.evaluate(team, p, players);
  let m = fit.mult;
  if (p.overseas && overseasCount(team, players) >= 6) m *= 0.8;
  return { ...fit, m };
}

function personaMultiplier(persona, p) {
  let m = persona.aggression;
  if (p.rating >= 85) m += persona.star;
  if (p.age <= 24) m += persona.youth;
  if (p.age >= 31) m += persona.experience;
  if (p.overseas) m += persona.overseas;
  if (p.rating < 75) m += persona.bargain;
  if (p.role === 'SPIN') m += persona.spin;
  return m;
}

/** Slightly different AI personality every game. */
function jitterPersona(base) {
  const out = { ...base, aggression: base.aggression * rand(0.93, 1.07) };
  for (const k of ['star', 'youth', 'experience', 'overseas', 'bargain', 'spin']) out[k] = Math.max(0, (base[k] || 0) + rand(-0.05, 0.05));
  return out;
}

// ---------- Budget planning ----------
function compressPremium(raw, curve) {
  if (raw <= curve.knee) return raw;
  let x = curve.knee + (raw - curve.knee) * curve.slope;
  if (x > curve.cap) x = curve.cap + (x - curve.cap) * curve.tail;
  return x;
}

function tierWeight(p) {
  return p.rating >= 88 ? 6 : p.rating >= 84 ? 4.5 : p.rating >= 80 ? 3.2 : p.rating >= 76 ? 2.2 : p.rating >= 72 ? 1.5 : 1;
}

/**
 * Remaining-purse plan. Open slots are split into XI holes, missing bench cover and depth,
 * each reserving a different share of the purse — so money is kept for the XI first.
 * (Called without `fit` it behaves like the old flat plan, for backwards compatibility.)
 */
function budgetPlan(team, p, fit) {
  const slotsWanted = Math.max(1, PLAN_SQUAD - team.squad.length);
  const perSlot = team.purse / slotsWanted;
  const richness = clamp(perSlot / SLOT_REF, 0.6, 1.8);
  const tw = tierWeight(p);
  if (!fit) return { slotsWanted, perSlot, cap: team.purse * tw / (tw + slotsWanted - 1), richness };

  const openXI = Math.max(0, fit.holes);
  const openBench = fit.benchOpen;
  const openDepth = Math.max(0, slotsWanted - openXI - openBench);
  const self = fit.tier === 'XI' ? tw : fit.tier === 'BENCH' ? SLOT_WEIGHT.BENCH : SLOT_WEIGHT.DEPTH;
  // Everyone else still to buy (minus the slot this player would take).
  let others = openXI * SLOT_WEIGHT.XI + openBench * SLOT_WEIGHT.BENCH + openDepth * SLOT_WEIGHT.DEPTH;
  others -= fit.tier === 'XI' && openXI > 0 ? SLOT_WEIGHT.XI : fit.tier === 'BENCH' ? SLOT_WEIGHT.BENCH : SLOT_WEIGHT.DEPTH;
  others = Math.max(0, others);
  return { slotsWanted, perSlot, cap: team.purse * self / (self + others), richness, openXI, openBench, openDepth };
}

/** How much this team truly values the player (no tricks). */
function teamValue(room, team, p, opts = {}) {
  const players = room.players;
  if (!hasRoomFor(team, p, players)) return 0;
  const diff = diffOf(room);
  const noise = opts.noise ?? 1;
  const mode = room.settings.mode;
  const fair = marketValue(p, mode, formOf(room, p));
  const fit = fitOf(room, team, p);
  const marquee = isMarquee(team, p) && fit.tier === 'XI'; // no overpaying for a "star" who'd sit on the bench

  let raw = fit.m * personaMultiplier(team.persona, p) * noise * diff.value * wishOf(team, p);

  // Scarcity: few comparable players for this SLOT left → pay a bit more now (only if he'd start).
  let critical = false;
  if (typeof room.scarcity === 'function' && p.rating >= 72 && fit.tier === 'XI') {
    const left = room.scarcity(p);
    raw *= left === 0 ? 1.1 : left <= 2 ? 1.04 : 1;
    critical = left === 0 && fit.holesAfter < fit.holes;
  }

  // Saving for a better player for the same slot still to come.
  const better = typeof room.upcomingSameRoleBetter === 'function' ? room.upcomingSameRoleBetter(p) : null;
  if (better && team.purse < marketValue(better, mode, formOf(room, better)) * 2) raw *= 0.88;

  const progress = typeof room.progress === 'function' ? room.progress() : 0;
  const plan = budgetPlan(team, p, fit);
  raw *= 1 + (plan.richness - 1) * 0.08 * progress;

  const curve = marquee ? MARQUEE : critical ? CRITICAL : PREMIUM;
  let v = fair * compressPremium(raw, curve);

  const planCap = plan.cap * (marquee ? 1.6 : critical ? 1.25 : 1);
  if (v > planCap) v = planCap + (v - planCap) * PLAN_TAIL;

  const slotsNeeded = Math.max(0, RULES.MIN_SQUAD - team.squad.length);
  const endgame = slotsNeeded > 0 && room.remainingLots() <= slotsNeeded * 2.5;

  // Build order: XI first, then the core 18, then depth to 25.
  if (fit.stage === 'XI' && fit.tier !== 'XI' && !endgame) v *= SAVE_FOR_XI;
  if (fit.stage === 'DEPTH' && fit.tier !== 'XI') v = Math.min(v, Math.max(p.base * DEPTH_BASE_MULT, team.purse * DEPTH_PURSE_SHARE));

  const early = slotsNeeded > 6;
  let share = p.rating >= 88 ? (early ? 0.38 : 0.6)
    : p.rating >= 80 ? (early ? 0.26 : 0.45)
    : (early ? 0.15 : 0.3);
  if (marquee) share += 0.12;
  v = Math.min(v, team.purse * share);

  v = Math.min(v, team.purse - Math.max(0, slotsNeeded - 1) * 50);
  if (endgame) v = Math.max(v, Math.min(p.base * 2, maxBid(team)));
  return Math.max(0, Math.min(v, maxBid(team)));
}

function willingness(room, team, lot) {
  const p = room.players[lot.pid];
  const ctx = lot.ai[team.id] || { noise: 1, push: 1, quit: 1, heat: 1 };
  let w = teamValue(room, team, p, { noise: ctx.noise });
  if (w <= 0) return 0;
  const fair = marketValue(p, room.settings.mode, formOf(room, p));
  const fit = fitOf(room, team, p);
  const marquee = isMarquee(team, p) && fit.tier === 'XI';
  const leader = lot.leader && room.teams[lot.leader];
  const diff = diffOf(room);

  // Price-push the human only on players the AI would genuinely use (XI tier) and values near market.
  if (leader && leader.controlledBy === 'human' && p.rating >= 74 && ctx.push < diff.push && fit.tier === 'XI'
      && w >= fair * 0.9 && team.purse > (lot.bid || 0) * 3) {
    w = Math.max(w, Math.min(w * 1.08, fair * 1.3, maxBid(team)));
  }
  // Bidding-war adrenaline: only for players who'd start, while the price is still sensible.
  if (leader && leader.id !== team.id && lot.history.length >= 6 && ctx.heat > 1 && fit.tier === 'XI'
      && (marquee || (lot.bid || 0) <= fair * 1.25)) {
    w = Math.min(maxBid(team), w * ctx.heat);
  }
  const quit = marquee ? Math.max(ctx.quit, 0.96) : ctx.quit;
  return Math.floor(w * quit);
}

function lotContext(room) {
  const diff = diffOf(room);
  const ctx = {};
  for (const t of Object.values(room.teams)) {
    ctx[t.id] = {
      noise: 1 + (Math.random() * 2 - 1) * diff.noise,
      push: Math.random(),
      quit: 0.86 + Math.random() * 0.14,
      snipe: Math.random() < diff.snipe,
      heat: 1 + Math.random() * 0.04,
    };
  }
  return ctx;
}

/**
 * 5–9 personal targets per franchise, different every game — now chosen for the holes in the team's XI.
 * At most ONE of them (and only for some teams) is a marquee target the team may overpay for.
 */
function buildWishlist(room, team, pool) {
  const top = pool.slice().sort((a, b) => b.rating - a.rating).slice(0, 70);
  const scored = top.map((p) => {
    const fit = fitOf(room, team, p);
    return { p, fit, s: personaMultiplier(team.persona, p) * fit.m * (0.6 + Math.random() * 0.8) };
  }).filter((x) => x.fit.tier === 'XI').sort((a, b) => b.s - a.s);
  const k = 5 + Math.floor(Math.random() * 5);
  const out = {};
  const perSlot = {};
  let marqueeLeft = Math.random() < MARQUEE_CHANCE ? 1 : 0;
  for (const { p } of scored) {
    if (Object.keys(out).length >= k) break;
    const slot = SP.primarySlot(p);
    if ((perSlot[slot] || 0) >= 2) continue; // don't wishlist five openers
    perSlot[slot] = (perSlot[slot] || 0) + 1;
    if (marqueeLeft > 0 && p.rating >= 82) {
      out[p.id] = MARQUEE_WISH + Math.random() * 0.12;
      marqueeLeft--;
    } else {
      out[p.id] = 1.04 + Math.random() * 0.1;
    }
  }
  return out;
}

// ---------- Retention / release decisions (different every game) ----------
/** Mega: AI retains a BALANCED core — a second player for the same slot needs a higher score. */
function chooseMegaRetention(room, team) {
  const strat = weightedPick([
    { k: 'core', w: 0.3, thr: 0.75 },
    { k: 'balanced', w: 0.45, thr: 1.0 },
    { k: 'reset', w: 0.25, thr: 1.45 },
  ]);
  const opts = room.players.filter((p) => p.t24 === team.id && !p.notInMega);
  const scored = opts.map((p) => ({
    p,
    s: marketValue(p, 'mega', formOf(room, p)) * personaMultiplier(team.persona, p) * (p.r25 ? 1.1 : 1) * rand(0.7, 1.35),
  })).sort((a, b) => b.s - a.s);
  const thr = strat.thr * rand(0.85, 1.2);
  const slabs = RULES.RETAIN_CAPPED_SLABS;
  const capped = [];
  const uncapped = [];
  const slotKept = {};
  for (const { p, s: s0 } of scored) {
    if (capped.length + uncapped.length >= RULES.MAX_RETAIN_TOTAL) break;
    const slot = SP.primarySlot(p);
    const s = s0 / (1 + 0.35 * (slotKept[slot] || 0));
    let kept = false;
    if (p.capped) {
      if (capped.length >= RULES.MAX_RETAIN_CAPPED) continue;
      if (s >= slabs[capped.length] * thr) { capped.push(p.id); kept = true; }
    } else {
      if (uncapped.length >= RULES.MAX_RETAIN_UNCAPPED) continue;
      if (s >= RULES.RETAIN_UNCAPPED * thr) { uncapped.push(p.id); kept = true; }
    }
    if (kept) slotKept[slot] = (slotKept[slot] || 0) + 1;
  }
  return [...capped, ...uncapped];
}

/** Mini: AI releases poor-value / fringe players — and redundant ones who don't make its XI. */
function chooseMiniReleases(room, team) {
  const squad = room.players.filter((p) => p.t26 === team.id);
  const strat = weightedPick([
    { k: 'conservative', w: 0.3, m: 0.6 },
    { k: 'normal', w: 0.45, m: 1 },
    { k: 'shake-up', w: 0.25, m: 1.5 },
  ]);
  const maxRel = 2 + Math.floor(Math.random() * 6);
  const canRelease = Math.max(0, squad.length - 9);
  const xi = new Set(SP.bestXI(squad.map((p) => p.id), room.players).ids);
  const slotCount = {};
  for (const p of squad) { const s = SP.primarySlot(p); slotCount[s] = (slotCount[s] || 0) + 1; }
  const cands = squad.map((p) => {
    const value = marketValue(p, 'mini', formOf(room, p)) * personaMultiplier(team.persona, p) * rand(0.8, 1.25);
    const ratio = p.p26 > 0 ? value / p.p26 : 9;
    let prob = ratio < 0.5 ? 0.6 : ratio < 0.8 ? 0.35 : ratio < 1.1 ? 0.14 : 0.05;
    if (p.rating < 64) prob += 0.3;
    else if (p.rating < 70) prob += 0.15;
    if (!xi.has(p.id) && slotCount[SP.primarySlot(p)] >= 3) prob += 0.15; // surplus for that slot
    if (xi.has(p.id)) prob *= 0.6;                                         // starters are safer
    if (p.rating >= 85) prob *= 0.35;
    prob = Math.min(0.9, prob * strat.m);
    return { p, prob, roll: Math.random() };
  }).filter((c) => c.roll < c.prob).sort((a, b) => (b.prob - b.roll) - (a.prob - a.roll));
  return cands.slice(0, Math.min(maxRel, canRelease)).map((c) => c.p.id);
}

// ---------- RTM decisions ----------
function shouldUseRTM(room, team, p, price) {
  const v = teamValue(room, team, p);
  return v >= price * 0.95 && price <= maxBid(team);
}

function rtmRaise(room, team, p, price) {
  const v = teamValue(room, team, p);
  if (v <= price + increment(price)) return null;
  const target = Math.min(v, price * 1.2);
  const amt = snapUp(target, price + increment(price));
  return amt <= maxBid(team) ? amt : null;
}

function shouldMatch(room, team, p, price) {
  return price <= maxBid(team) && teamValue(room, team, p) >= price * 0.95;
}

// ---------- Nomination helper ----------
function nominate(room, team, unsoldIds, max = 8) {
  return unsoldIds
    .map((id) => ({ id, v: teamValue(room, team, room.players[id]) }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, max)
    .map((x) => x.id);
}

module.exports = {
  marketValue, teamValue, willingness, lotContext, shouldUseRTM, rtmRaise, shouldMatch, nominate,
  DIFFICULTY, roleCounts, jitterPersona, buildWishlist, chooseMegaRetention, chooseMiniReleases, personaMultiplier,
  budgetPlan, compressPremium, fitOf,
  primarySlot: SP.primarySlot, squadReport: (room, team) => SP.report(team, room.players),
};
