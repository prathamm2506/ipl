// AI bidding brain. Pure functions over room state so it's easy to test and tune.
const { RULES, maxBid, hasRoomFor, increment, snapUp, overseasCount } = require('./rules');

const TARGET = { BAT: 5, WK: 2, AR: 5, PACE: 5, SPIN: 3 };
const PLAN_SQUAD = 22; // squad size the AI budgets for

// react = AI response delay range (ms) once bidding is live; jump = chance of a multi-step jump bid.
// `value` is now close to 1 so difficulty changes bidding *style* (push/snipe/jump), not raw overspending.
const DIFFICULTY = {
  easy:   { value: 0.90, noise: 0.12, push: 0.10, snipe: 0.05, jump: 0.05, react: [650, 1700] },
  normal: { value: 0.97, noise: 0.08, push: 0.30, snipe: 0.18, jump: 0.15, react: [420, 1300] },
  hard:   { value: 1.03, noise: 0.06, push: 0.45, snipe: 0.30, jump: 0.25, react: [300, 1000] },
};

// ---------- Spending discipline knobs ----------
// Premium = how far above fair market value a team will go. Stacked multipliers are compressed
// along a soft curve (no hard ceiling — it just gets much harder to push past `cap`).
const PREMIUM  = { knee: 1.12, slope: 0.45, cap: 1.40, tail: 0.15 }; // normal players
const CRITICAL = { knee: 1.20, slope: 0.55, cap: 1.60, tail: 0.20 }; // last of a role the team badly needs
const MARQUEE  = { knee: 1.35, slope: 0.75, cap: 2.00, tail: 0.30 }; // the rare "must have" exception
const MARQUEE_WISH = 1.3;    // wishlist weight at/above this marks a marquee target
const MARQUEE_CHANCE = 0.35; // chance a franchise gets ONE marquee target this game
const PLAN_TAIL = 0.25;      // how much of the value above the budget plan survives (soft cap)
const SLOT_REF = 400;        // reference spend per open slot (lakhs) for "rich vs poor" purse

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
  let m = deficit > 0 ? 1 + 0.1 * Math.min(deficit, 3) : deficit >= -1 ? 0.82 : 0.55;
  if (p.role === 'WK' && have.WK === 0) m *= 1.15;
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

// ---------- Budget planning ----------

/** Soft-compress a stacked premium multiplier: linear up to the knee, damped after, heavily damped past cap. */
function compressPremium(raw, curve) {
  if (raw <= curve.knee) return raw;
  let x = curve.knee + (raw - curve.knee) * curve.slope;
  if (x > curve.cap) x = curve.cap + (x - curve.cap) * curve.tail;
  return x;
}

/** How many "slot shares" of the remaining purse a player of this calibre deserves. */
function tierWeight(p) {
  return p.rating >= 88 ? 6 : p.rating >= 84 ? 4.5 : p.rating >= 80 ? 3.2 : p.rating >= 76 ? 2.2 : p.rating >= 72 ? 1.5 : 1;
}

/** Remaining-purse plan: what this player is "allowed" to cost if every open slot gets its fair share. */
function budgetPlan(team, p) {
  const slotsWanted = Math.max(1, PLAN_SQUAD - team.squad.length);
  const tw = tierWeight(p);
  const perSlot = team.purse / slotsWanted;
  return {
    slotsWanted,
    perSlot,
    cap: team.purse * tw / (tw + slotsWanted - 1),
    richness: clamp(perSlot / SLOT_REF, 0.6, 1.8),
  };
}

/** How much this team truly values the player (no tricks). */
function teamValue(room, team, p, opts = {}) {
  const players = room.players;
  if (!hasRoomFor(team, p, players)) return 0;
  const diff = diffOf(room);
  const noise = opts.noise ?? 1;
  const mode = room.settings.mode;
  const fair = marketValue(p, mode, formOf(room, p));
  const marquee = isMarquee(team, p);
  const need = needMultiplier(team, p, players);

  // Stack all team-specific premiums into ONE multiplier, then compress it (prevents runaway compounding).
  let raw = need * personaMultiplier(team.persona, p) * noise * diff.value * wishOf(team, p);

  // Scarcity: few comparable players of this role left → pay a bit more now.
  let critical = false;
  if (typeof room.scarcity === 'function' && p.rating >= 72) {
    const left = room.scarcity(p);
    raw *= left === 0 ? 1.1 : left <= 2 ? 1.04 : 1;
    critical = left === 0 && need > 1;
  }

  // Saving for a better target of the same role still to come.
  const better = typeof room.upcomingSameRoleBetter === 'function' ? room.upcomingSameRoleBetter(p) : null;
  if (better && team.purse < marketValue(better, mode, formOf(room, better)) * 2) raw *= 0.88;

  // Purse pressure: teams sitting on surplus loosen slightly late on, cash-strapped teams tighten.
  const progress = typeof room.progress === 'function' ? room.progress() : 0;
  const plan = budgetPlan(team, p);
  raw *= 1 + (plan.richness - 1) * 0.08 * progress;

  const curve = marquee ? MARQUEE : critical ? CRITICAL : PREMIUM;
  let v = fair * compressPremium(raw, curve);

  // Budget plan (soft): beyond the planned spend only a fraction of the extra value survives.
  const planCap = plan.cap * (marquee ? 1.6 : critical ? 1.25 : 1);
  if (v > planCap) v = planCap + (v - planCap) * PLAN_TAIL;

  // Budget discipline: never let one player eat too much of the purse while many slots are empty.
  const slotsNeeded = Math.max(0, RULES.MIN_SQUAD - team.squad.length);
  const early = slotsNeeded > 6;
  let share = p.rating >= 88 ? (early ? 0.38 : 0.6)
    : p.rating >= 80 ? (early ? 0.26 : 0.45)
    : (early ? 0.15 : 0.3);
  if (marquee) share += 0.12;
  v = Math.min(v, team.purse * share);

  // AI keeps a safety margin (₹50 L per empty slot below 18) on top of the official ₹30 L rule.
  v = Math.min(v, team.purse - Math.max(0, slotsNeeded - 1) * 50);

  // Must still fill the squad to 18 when lots are running out.
  if (slotsNeeded > 0 && room.remainingLots() <= slotsNeeded * 2.5) v = Math.max(v, Math.min(p.base * 2, maxBid(team)));

  return Math.max(0, Math.min(v, maxBid(team)));
}

/**
 * Highest bid the AI is prepared to make on this lot right now, including auction tricks:
 *  - price-pushing a human rival on a player they clearly want (only when genuinely interested)
 *  - mild AI-vs-AI bidding heat once a lot gets going
 *  - a per-lot "walk-away" point so the AI doesn't always bid exactly to its limit
 */
function willingness(room, team, lot) {
  const p = room.players[lot.pid];
  const ctx = lot.ai[team.id] || { noise: 1, push: 1, quit: 1, heat: 1 };
  let w = teamValue(room, team, p, { noise: ctx.noise });
  if (w <= 0) return 0;

  const fair = marketValue(p, room.settings.mode, formOf(room, p));
  const marquee = isMarquee(team, p);
  const leader = lot.leader && room.teams[lot.leader];
  const diff = diffOf(room);

  // Price-push the human only on players the AI actually values near market, and only modestly.
  if (leader && leader.controlledBy === 'human' && p.rating >= 74 && ctx.push < diff.push
      && w >= fair * 0.9 && team.purse > (lot.bid || 0) * 3) {
    w = Math.max(w, Math.min(w * 1.08, fair * 1.3, maxBid(team)));
  }

  // Bidding-war adrenaline: small, and only while the price is still sensible (or it's a marquee target).
  if (leader && leader.id !== team.id && lot.history.length >= 6 && ctx.heat > 1
      && (marquee || (lot.bid || 0) <= fair * 1.25)) {
    w = Math.min(maxBid(team), w * ctx.heat);
  }

  const quit = marquee ? Math.max(ctx.quit, 0.96) : ctx.quit;
  return Math.floor(w * quit);
}

/** Per-lot random context so each team behaves consistently within one lot. */
function lotContext(room) {
  const diff = diffOf(room);
  const ctx = {};
  for (const t of Object.values(room.teams)) {
    ctx[t.id] = {
      noise: 1 + (Math.random() * 2 - 1) * diff.noise,
      push: Math.random(),
      quit: 0.86 + Math.random() * 0.14, // walk away somewhere between 86% and 100% of valuation
      snipe: Math.random() < diff.snipe,
      heat: 1 + Math.random() * 0.04,
    };
  }
  return ctx;
}

/**
 * 5–9 personal targets per franchise, different every game.
 * At most ONE of them (and only for some teams) is a marquee target the team may overpay for.
 */
function buildWishlist(room, team, pool) {
  const top = pool.slice().sort((a, b) => b.rating - a.rating).slice(0, 70);
  const scored = top.map((p) => ({ p, s: personaMultiplier(team.persona, p) * (0.6 + Math.random() * 0.8) })).sort((a, b) => b.s - a.s);
  const k = 5 + Math.floor(Math.random() * 5);
  const out = {};
  let marqueeLeft = Math.random() < MARQUEE_CHANCE ? 1 : 0;
  for (const { p } of scored.slice(0, k)) {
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
  budgetPlan, compressPremium,
};
