// AI bidding brain. Pure functions over room state so it's easy to test and tune.
const { RULES, maxBid, hasRoomFor, increment, snapUp, overseasCount } = require('./rules');

const TARGET = { BAT: 5, WK: 2, AR: 5, PACE: 5, SPIN: 3 };
// react = AI response delay range (ms) once bidding is live; jump = chance of a multi-step jump bid.
const DIFFICULTY = {
  easy:   { value: 0.92, noise: 0.14, push: 0.10, snipe: 0.05, jump: 0.05, react: [650, 1700] },
  normal: { value: 1.03, noise: 0.10, push: 0.35, snipe: 0.18, jump: 0.15, react: [420, 1300] },
  hard:   { value: 1.12, noise: 0.07, push: 0.55, snipe: 0.30, jump: 0.25, react: [300, 1000] },
};

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const diffOf = (room) => DIFFICULTY[room.settings.difficulty] || DIFFICULTY.normal;
const formOf = (room, p) => (room && room.form && room.form[p.id]) || 1;

function weightedPick(items) {
  let r = Math.random() * items.reduce((s, x) => s + x.w, 0);
  for (const x of items) { r -= x.w; if (r <= 0) return x; }
  return items[items.length - 1];
}

/** Fair market value in lakhs, before team-specific adjustments. `form` = per-game hype/form factor. */
function marketValue(p, mode, form = 1) {
  let v = 30 * Math.exp((p.rating - 55) * 0.125); // r90 ≈ ₹24 Cr, r80 ≈ ₹7 Cr, r70 ≈ ₹2 Cr
  if (mode === 'mega') v *= p.overseas ? 0.72 : p.capped ? 1.2 : 1; // Indian capped stars are scarce; overseas depth is huge
  if (mode === 'mini') v *= p.overseas ? 1.3 : 1.15;               // thin pool, purses concentrated
  if (!p.capped && p.age <= 23 && p.rating >= 66) v *= 1.25;       // young uncapped hype
  return Math.max(p.base, v * form);
}

function roleCounts(team, players) {
  const c = { BAT: 0, WK: 0, AR: 0, PACE: 0, SPIN: 0 };
  for (const s of team.squad) c[players[s.pid].role]++;
  return c;
}

function needMultiplier(team, p, players) {
  const have = roleCounts(team, players);
  const deficit = TARGET[p.role] - have[p.role];
  let m = deficit > 0 ? 1 + 0.14 * Math.min(deficit, 3) : deficit >= -1 ? 0.82 : 0.55;
  if (p.role === 'WK' && have.WK === 0) m *= 1.25;
  if (p.overseas) {
    const os = overseasCount(team, players);
    if (os >= 6) m *= 0.8;
  }
  return m;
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

/** How much this team truly values the player (no tricks). */
function teamValue(room, team, p, opts = {}) {
  const players = room.players;
  if (!hasRoomFor(team, p, players)) return 0;
  const diff = diffOf(room);
  const noise = opts.noise ?? 1;
  const mode = room.settings.mode;
  let v = marketValue(p, mode, formOf(room, p)) * needMultiplier(team, p, players) * personaMultiplier(team.persona, p) * noise * diff.value;

  // Per-game wishlist: every AI franchise has a handful of targets it really wants.
  const wish = team.wishlist && team.wishlist[p.id];
  if (wish) v *= wish;

  // Scarcity: few comparable players of this role left → pay up now.
  if (typeof room.scarcity === 'function' && p.rating >= 72) {
    const left = room.scarcity(p);
    v *= left === 0 ? 1.15 : left <= 2 ? 1.08 : 1;
  }

  // Saving for a better target of the same role still to come.
  const better = room.upcomingSameRoleBetter(p);
  if (better && team.purse < marketValue(better, mode, formOf(room, better)) * 2) v *= 0.9;

  // Purse pressure: rich teams spend harder as the auction goes on, poor teams tighten up.
  const progress = typeof room.progress === 'function' ? room.progress() : 0;
  const slotsWanted = Math.max(1, 22 - team.squad.length);
  const rich = clamp(team.purse / slotsWanted / 250, 0.5, 3);
  v *= 1 + (rich - 1) * 0.1 * progress;

  // Budget discipline: don't blow the purse on one player while many slots are empty.
  const slotsNeeded = Math.max(0, RULES.MIN_SQUAD - team.squad.length);
  const share = p.rating >= 88 ? (slotsNeeded > 6 ? 0.55 : 0.8)
    : p.rating >= 80 ? (slotsNeeded > 6 ? 0.42 : 0.65)
    : (slotsNeeded > 6 ? 0.3 : 0.5);
  v = Math.min(v, team.purse * share);
  // AI keeps a safety margin (₹50 L per empty slot below 18) on top of the official ₹30 L rule.
  v = Math.min(v, team.purse - Math.max(0, slotsNeeded - 1) * 50);
  // Must still fill the squad to 18 when lots are running out.
  if (slotsNeeded > 0 && room.remainingLots() <= slotsNeeded * 2.5) v = Math.max(v, Math.min(p.base * 2, maxBid(team)));
  return Math.max(0, Math.min(v, maxBid(team)));
}

/**
 * Highest bid the AI is prepared to make on this lot right now, including auction tricks:
 *  - price-pushing a human rival on a player they clearly want
 *  - heated AI-vs-AI bidding wars once a lot gets going
 *  - a per-lot "walk-away" point so the AI doesn't always bid exactly to its limit
 */
function willingness(room, team, lot) {
  const p = room.players[lot.pid];
  const ctx = lot.ai[team.id] || { noise: 1, push: 1, quit: 1, heat: 1 };
  let w = teamValue(room, team, p, { noise: ctx.noise });
  if (w <= 0) return 0;
  const leader = lot.leader && room.teams[lot.leader];
  const diff = diffOf(room);
  if (leader && leader.controlledBy === 'human' && p.rating >= 74 && ctx.push < diff.push && team.purse > (lot.bid || 0) * 3) {
    w = Math.max(w, Math.min(w * 1.2, maxBid(team))); // push the human to pay more
  }
  if (leader && leader.id !== team.id && lot.history.length >= 6 && ctx.heat > 1) {
    w = Math.min(maxBid(team), w * ctx.heat); // bidding-war adrenaline
  }
  return Math.floor(w * ctx.quit);
}

/** Per-lot random context so each team behaves consistently within one lot. */
function lotContext(room) {
  const diff = diffOf(room);
  const ctx = {};
  for (const t of Object.values(room.teams)) {
    ctx[t.id] = {
      noise: 1 + (Math.random() * 2 - 1) * diff.noise,
      push: Math.random(),
      quit: 0.93 + Math.random() * 0.07,
      snipe: Math.random() < diff.snipe,
      heat: 1 + Math.random() * 0.06,
    };
  }
  return ctx;
}

/** 5–9 personal targets per franchise, different every game. */
function buildWishlist(room, team, pool) {
  const top = pool.slice().sort((a, b) => b.rating - a.rating).slice(0, 70);
  const scored = top.map((p) => ({ p, s: personaMultiplier(team.persona, p) * (0.6 + Math.random() * 0.8) })).sort((a, b) => b.s - a.s);
  const k = 5 + Math.floor(Math.random() * 5);
  const out = {};
  for (const { p } of scored.slice(0, k)) out[p.id] = 1.1 + Math.random() * 0.18;
  return out;
}

// ---------- Retention / release decisions (different every game) ----------
/** Mega: AI decides whom to retain from its 2024 squad using a random strategy + noisy valuations. */
function chooseMegaRetention(room, team) {
  const strat = weightedPick([
    { k: 'core', w: 0.3, thr: 0.75 },     // keep a big core
    { k: 'balanced', w: 0.45, thr: 1.0 },
    { k: 'reset', w: 0.25, thr: 1.45 },   // blow it up, go big at the auction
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
  for (const { p, s } of scored) {
    if (capped.length + uncapped.length >= RULES.MAX_RETAIN_TOTAL) break;
    if (p.capped) {
      if (capped.length >= RULES.MAX_RETAIN_CAPPED) continue;
      if (s >= slabs[capped.length] * thr) capped.push(p.id);
    } else {
      if (uncapped.length >= RULES.MAX_RETAIN_UNCAPPED) continue;
      if (s >= RULES.RETAIN_UNCAPPED * thr) uncapped.push(p.id);
    }
  }
  return [...capped, ...uncapped];
}

/** Mini: AI releases poor-value / fringe players, with a random appetite for change. */
function chooseMiniReleases(room, team) {
  const squad = room.players.filter((p) => p.t26 === team.id);
  const strat = weightedPick([
    { k: 'conservative', w: 0.3, m: 0.6 },
    { k: 'normal', w: 0.45, m: 1 },
    { k: 'shake-up', w: 0.25, m: 1.5 },
  ]);
  const maxRel = 2 + Math.floor(Math.random() * 6); // 2–7
  const canRelease = Math.max(0, squad.length - 9);   // always keep a core of 9
  const cands = squad.map((p) => {
    const value = marketValue(p, 'mini', formOf(room, p)) * personaMultiplier(team.persona, p) * rand(0.8, 1.25);
    const ratio = p.p26 > 0 ? value / p.p26 : 9;
    let prob = ratio < 0.5 ? 0.6 : ratio < 0.8 ? 0.35 : ratio < 1.1 ? 0.14 : 0.05;
    if (p.rating < 64) prob += 0.3;
    else if (p.rating < 70) prob += 0.15;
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
  const target = Math.min(v, price * 1.3);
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
};
