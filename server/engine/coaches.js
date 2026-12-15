// Support staff: after the auction every franchise hires 4 coaches — head, batting, bowling and fielding —
// from a pool of retired players (server/data/coaches.js). Coaches are paid from a separate ₹20 Cr staff
// budget (the auction purse is not touched) and lift the team's season rating.
// Pure functions over room state, like ai.js / trade.js. All money is in LAKHS.
const { COACHES } = require('../data/coaches');
const TEAMS = require('../data/teams');
const COACH_BUDGET = 2000;                          // ₹20 Cr per franchise, on top of the auction purse
const STAFF_ROLES = ['HEAD', 'BAT', 'BOWL', 'FIELD'];
const ROLE_INFO = {
  HEAD: { label: 'Head coach', icon: '🧢', effect: 'Overall rating' },
  BAT: { label: 'Batting coach', icon: '🏏', effect: 'Batting rating' },
  BOWL: { label: 'Bowling coach', icon: '🎯', effect: 'Bowling rating' },
  FIELD: { label: 'Fielding coach', icon: '🧤', effect: 'Overall rating' },
};
// Rating boost per coach-rating point above BOOST_FLOOR. A 95-rated coach is worth:
// head +1.5 overall · batting +2.0 batting (+1.0 overall) · bowling +2.0 bowling (+1.0 overall) · fielding +0.75 overall.
const BOOST = { HEAD: 0.06, BAT: 0.08, BOWL: 0.08, FIELD: 0.03 };
const BOOST_FLOOR = 70;
const COST_WEIGHT = 0.012;                          // AI: rating points it gives up per lakh of fee (₹1 Cr ≈ 1.2 points)
const round1 = (x) => Math.round(x * 10) / 10;
const fmt = (l) => (l >= 100 ? `₹${(l / 100).toFixed(2).replace(/\.?0+$/, '')} Cr` : `₹${l} L`);
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const BY_ID = new Map(COACHES.map((c) => [c.id, c]));
function coachById(id) { return id == null ? null : BY_ID.get(Number(id)) || null; }
function emptyStaff() { return { HEAD: null, BAT: null, BOWL: null, FIELD: null }; }
function emptyRoles(team) { const s = team.coaches || {}; return STAFF_ROLES.filter((r) => s[r] == null); }
function staffIds(team) { const s = team.coaches || {}; return STAFF_ROLES.map((r) => s[r]).filter((id) => id != null); }
function staffSpent(team) { return staffIds(team).reduce((sum, id) => sum + (coachById(id)?.fee || 0), 0); }
/** coachId -> teamId for every coach already hired in this room. */
function takenMap(room) {
  const m = new Map();
  for (const t of Object.values(room.teams)) for (const id of staffIds(t)) m.set(Number(id), t.id);
  return m;
}
/** Coaches of a role nobody has hired yet, cheapest first. */
function available(room, role, taken = takenMap(room)) {
  return COACHES.filter((c) => c.role === role && !taken.has(c.id)).sort((a, b) => a.fee - b.fee || b.rating - a.rating);
}
/**
 * Worst-case fee a franchise must keep aside to still fill `role`: if k franchises (itself included) still need
 * that role, the other k−1 can at most take the k−1 cheapest coaches, so the k-th cheapest is always left.
 */
function reserveFor(room, role, taken = takenMap(room)) {
  const need = Object.values(room.teams).filter((t) => (t.coaches || {})[role] == null).length;
  if (need <= 0) return 0;
  const av = available(room, role, taken);
  if (!av.length) return 0;
  return av[Math.min(need, av.length) - 1].fee;
}
/** Most this team may pay for `role` right now and still be sure to complete its staff. */
function maxSpend(room, team, role, taken = takenMap(room)) {
  let other = 0;
  for (const r of emptyRoles(team)) if (r !== role) other += reserveFor(room, r, taken);
  return Math.min(team.coachBudget, team.coachBudget - other);
}
function feasible(room, team, taken = takenMap(room)) {
  return team.coachBudget >= emptyRoles(team).reduce((s, r) => s + reserveFor(room, r, taken), 0);
}
function allFeasible(room) {
  const taken = takenMap(room);
  return Object.values(room.teams).every((t) => feasible(room, t, taken));
}
/** Hire a coach for `team`. Returns { ok, coach } or { error }. */
function hire(room, team, coachId) {
  const c = coachById(coachId);
  if (!c) return { error: 'Unknown coach' };
  const info = ROLE_INFO[c.role];
  if (!team.coaches) team.coaches = emptyStaff();
  if (team.coaches[c.role] != null) {
    return { error: `You already have a ${info.label.toLowerCase()} (${coachById(team.coaches[c.role]).name}) — release him first` };
  }
  const taken = takenMap(room);
  if (taken.has(c.id)) return { error: `${c.name} has already joined ${taken.get(c.id)}` };
  if (c.fee > team.coachBudget) return { error: `Not enough staff budget — ${fmt(team.coachBudget)} left` };
  const max = maxSpend(room, team, c.role, taken);
  if (c.fee > max) return { error: `Too expensive right now — you must keep enough to fill your other coaching roles (max ${fmt(Math.max(0, max))} for a ${info.label.toLowerCase()})` };
  team.coaches[c.role] = c.id;
  team.coachBudget -= c.fee;
  if (!allFeasible(room)) {
    team.coaches[c.role] = null;
    team.coachBudget += c.fee;
    return { error: `Hiring ${c.name} now would leave another franchise unable to complete its staff — pick another coach` };
  }
  return { ok: true, coach: c };
}
/** Release the coach in `role` (fee refunded). Returns { ok, coach } or { error }. */
function release(room, team, role) {
  if (!STAFF_ROLES.includes(role)) return { error: 'Unknown coaching role' };
  const c = coachById((team.coaches || {})[role]);
  if (!c) return { error: 'Nobody to release in that role' };
  team.coaches[role] = null;
  team.coachBudget += c.fee;
  if (!allFeasible(room)) {
    team.coaches[role] = c.id;
    team.coachBudget -= c.fee;
    return { error: `Releasing ${c.name} now would leave another franchise unable to complete its staff` };
  }
  return { ok: true, coach: c };
}
/** AI choice for one role: best rating for the money among the coaches it can safely afford. */
function pickFor(room, team, role, noise = 2) {
  const taken = takenMap(room);
  const max = maxSpend(room, team, role, taken);
  let best = null;
  let bestScore = -Infinity;
  for (const c of available(room, role, taken)) {
    if (c.fee > max) continue;
    const s = c.rating - c.fee * COST_WEIGHT + (Math.random() * 2 - 1) * noise;
    if (s > bestScore) { bestScore = s; best = c; }
  }
  return best;
}
/** Hire one coach for an empty role (head coach first). Returns the coach or null. */
function autoHireOne(room, team, noise = 2) {
  const roles = emptyRoles(team);
  if (!roles.length) return null;
  const order = roles.includes('HEAD') ? ['HEAD', ...shuffle(roles.filter((r) => r !== 'HEAD'))] : shuffle(roles);
  for (const role of order) {
    const c = pickFor(room, team, role, noise);
    if (c && hire(room, team, c.id).ok) return c;
  }
  return null;
}
/** Fill every empty role. The reserve rule guarantees this always succeeds within the budget. */
function autoFill(room, team, noise = 1) {
  const hired = [];
  for (let guard = 0; guard < STAFF_ROLES.length; guard++) {
    const c = autoHireOne(room, team, noise);
    if (!c) break;
    hired.push(c);
  }
  // Safety net (never expected to run): cheapest affordable coach left for any role still empty.
  for (const role of emptyRoles(team)) {
    const c = available(room, role).find((x) => x.fee <= team.coachBudget);
    if (c) { team.coaches[role] = c.id; team.coachBudget -= c.fee; hired.push(c); }
  }
  return hired;
}
/** Rating boosts from a staff map { HEAD, BAT, BOWL, FIELD } → { bat, bowl, head, field, total }. */
function effectOf(staff) {
  const e = { bat: 0, bowl: 0, head: 0, field: 0 };
  for (const r of STAFF_ROLES) {
    const c = coachById(staff ? staff[r] : null);
    if (!c) continue;
    const v = Math.max(0, c.rating - BOOST_FLOOR) * BOOST[r];
    if (r === 'HEAD') e.head += v;
    else if (r === 'BAT') e.bat += v;
    else if (r === 'BOWL') e.bowl += v;
    else e.field += v;
  }
  const total = 0.5 * e.bat + 0.5 * e.bowl + e.head + e.field;
  return { bat: round1(e.bat), bowl: round1(e.bowl), head: round1(e.head), field: round1(e.field), total: round1(total) };
}
/** [{ role, id, name, nat, rating, fee }] in role order (id null = vacant). */
function staffSummary(staff) {
  return STAFF_ROLES.map((r) => {
    const c = coachById(staff ? staff[r] : null);
    return c ? { role: r, id: c.id, name: c.name, nat: c.nat, rating: c.rating, fee: c.fee } : { role: r, id: null };
  });
}
/** Most the team can pay per empty role right now (null for roles already filled). */
function maxSpendAll(room, team) {
  const taken = takenMap(room);
  const out = {};
  for (const r of STAFF_ROLES) out[r] = (team.coaches || {})[r] != null ? null : Math.max(0, maxSpend(room, team, r, taken));
  return out;
}
function publicCatalog() {
  return { budget: COACH_BUDGET, roles: STAFF_ROLES.map((key) => ({ key, ...ROLE_INFO[key], boost: BOOST[key] })), pool: COACHES };
}
// Start-up sanity check: every franchise must always be able to hire one coach per role within the budget.
(function checkPool() {
  let reserve = 0;
  for (const r of STAFF_ROLES) {
    const fees = COACHES.filter((c) => c.role === r).map((c) => c.fee).sort((a, b) => a - b);
    if (fees.length < TEAMS.length) throw new Error(`Coach pool: need at least ${TEAMS.length} ${r} coaches, found ${fees.length}`);
    reserve += fees[TEAMS.length - 1];
  }
  if (reserve > COACH_BUDGET) throw new Error(`Coach pool: the ${TEAMS.length}th-cheapest fees add up to ${fmt(reserve)}, more than the ${fmt(COACH_BUDGET)} staff budget`);
})();
module.exports = {
  COACH_BUDGET, STAFF_ROLES, ROLE_INFO, BOOST, coachById, emptyStaff, emptyRoles, staffSpent, takenMap, available,
  reserveFor, maxSpend, maxSpendAll, allFeasible, hire, release, pickFor, autoHireOne, autoFill, effectOf, staffSummary, publicCatalog,
};
