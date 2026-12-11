// Pre-auction trade window: rules, the "league office" fairness check and the AI trade brain.
// All money is in LAKHS. A traded player keeps his current salary (it moves with him to the new team),
// and cash can be added on top in either direction. Pure functions over room state, like ai.js.
const R = require('./rules');
const AI = require('./ai');

const TRADE = {
  MAX_TRADES: 3,        // completed trades per franchise per window
  MAX_PER_SIDE: 3,      // players per side of one deal
  MAX_OPEN_OFFERS: 2,   // pending outgoing offers per franchise
  MAX_CASH: 1500,       // ₹15 Cr cash cap per deal (either direction)
  CASH_STEP: 5,         // cash moves in ₹5 L steps
  FAIR_PCT: 0.35,       // league office: one side may gain at most 35% of the value moved...
  FAIR_ABS: 250,        // ...or ₹2.5 Cr, whichever is larger
  ICON_RATING: 85,      // an AI franchise never trades away its best player if he is rated this high
  AI_AI_MAX: 6,         // AI-vs-AI trades per window (keeps the window from turning into chaos)
  AI_TO_HUMAN_MAX: 3,   // AI offers each human may receive per window
  HUMAN_FLOOR: -40,     // AI offers to humans are never worse than this for the human on neutral value
  MIN_AI_SURPLUS: 20,   // AI only bothers proposing when it gains at least this much over its threshold
};
const TARGET = { BAT: 5, WK: 2, AR: 5, PACE: 5, SPIN: 3 };
// How much an AI franchise wants to "win" a trade before saying yes (by difficulty).
const EDGE = {
  easy:   { min: 0,  pct: 0.02, propose: 0.35 },
  normal: { min: 40, pct: 0.06, propose: 0.55 },
  hard:   { min: 80, pct: 0.10, propose: 0.70 },
};
const ROLE_LABEL = { BAT: 'batter', WK: 'wicketkeeper', AR: 'all-rounder', PACE: 'fast bowler', SPIN: 'spinner' };
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const snap = (x) => Math.round(x / TRADE.CASH_STEP) * TRADE.CASH_STEP;
const snapUp = (x) => Math.ceil(x / TRADE.CASH_STEP) * TRADE.CASH_STEP;
const edgeOf = (room) => EDGE[room.settings.difficulty] || EDGE.normal;

function emptyState() {
  return { open: false, offers: [], history: [], seq: 0, taste: {}, aiAi: 0, aiToHuman: {} };
}
function entryOf(team, pid) { return team.squad.find((s) => s.pid === pid) || null; }
function priceOf(team, pid) { const e = entryOf(team, pid); return e ? e.price : 0; }
function mv(room, p) { return AI.marketValue(p, room.settings.mode, (room.form && room.form[p.id]) || 1); }
const reserveFor = (size) => Math.max(0, R.RULES.MIN_SQUAD - size) * R.RULES.MIN_SLOT_RESERVE;

/** Clean up a client payload: { to, give: [pids from proposer], get: [pids from partner], cash: lakhs proposer pays (negative = receives) }. */
function normalize(payload = {}) {
  const ids = (a) => [...new Set((Array.isArray(a) ? a : []).map(Number).filter(Number.isInteger))];
  const cash = Math.round(Number(payload.cash) || 0);
  return { to: String(payload.to || '').toUpperCase().trim(), give: ids(payload.give), get: ids(payload.get), cash };
}
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
function sameDeal(o, d) { return o.to === d.to && o.cash === d.cash && sameSet(o.give, d.give) && sameSet(o.get, d.get); }

/**
 * Neutral "league office" view: each player is worth his market value minus the salary that comes with him.
 * gain = what the proposer (A) wins on paper. Trades where one side wins too much are vetoed.
 */
function fairness(room, A, B, give, get, cash) {
  const P = room.players;
  const nv = (team, pid) => mv(room, P[pid]) - priceOf(team, pid);
  const gain = get.reduce((s, id) => s + nv(B, id), 0) - give.reduce((s, id) => s + nv(A, id), 0) - cash;
  const moved = [...give, ...get].reduce((s, id) => s + mv(room, P[id]), 0) + Math.abs(cash);
  const limit = Math.max(TRADE.FAIR_ABS, moved * TRADE.FAIR_PCT);
  return { gain: Math.round(gain), limit: Math.round(limit), score: Math.round(clamp(gain / limit, -1.5, 1.5) * 100) / 100, ok: Math.abs(gain) <= limit };
}

/** Squad size, overseas count and purse of both teams if the deal went through. */
function afterState(room, A, B, give, get, cash) {
  const P = room.players;
  const os = (ids) => ids.filter((id) => P[id].overseas).length;
  const pGive = give.reduce((s, id) => s + priceOf(A, id), 0);
  const pGet = get.reduce((s, id) => s + priceOf(B, id), 0);
  const sizeA = A.squad.length - give.length + get.length;
  const sizeB = B.squad.length - get.length + give.length;
  return {
    from: { size: sizeA, os: R.overseasCount(A, P) - os(give) + os(get), purse: A.purse + pGive - pGet - cash, reserve: reserveFor(sizeA) },
    to: { size: sizeB, os: R.overseasCount(B, P) - os(get) + os(give), purse: B.purse + pGet - pGive + cash, reserve: reserveFor(sizeB) },
  };
}

/** Full rule check. Returns { error } or { ok, after, fair } (after/fair are also returned on late-stage errors for previews). */
function validate(room, fromId, d) {
  const T = room.trade;
  if (!T || !T.open) return { error: 'The trade window is closed' };
  const P = room.players;
  const A = room.teams[fromId];
  const B = room.teams[d.to];
  if (!A) return { error: 'Unknown team' };
  if (!B || B.id === A.id) return { error: 'Pick another franchise to trade with' };
  if ((A.trades || 0) >= TRADE.MAX_TRADES) return { error: `${A.id} have used all ${TRADE.MAX_TRADES} trades` };
  if ((B.trades || 0) >= TRADE.MAX_TRADES) return { error: `${B.id} have used all ${TRADE.MAX_TRADES} trades` };
  if (!d.give.length && !d.get.length) return { error: 'Add at least one player to the deal' };
  if (d.give.length > TRADE.MAX_PER_SIDE || d.get.length > TRADE.MAX_PER_SIDE) return { error: `At most ${TRADE.MAX_PER_SIDE} players per side` };
  if (!Number.isFinite(d.cash) || Math.abs(d.cash) > TRADE.MAX_CASH) return { error: `Cash can be at most ${R.fmt(TRADE.MAX_CASH)} either way` };
  if (d.cash % TRADE.CASH_STEP) return { error: 'Cash must be in steps of ₹5 L' };
  for (const [team, ids] of [[A, d.give], [B, d.get]]) {
    for (const id of ids) {
      const e = entryOf(team, id);
      const name = P[id] ? P[id].name : 'That player';
      if (!e) return { error: `${name} is not in ${team.id}'s squad` };
      if (e.traded) return { error: `${name} was already traded in this window — no flipping` };
    }
  }
  const after = afterState(room, A, B, d.give, d.get, d.cash);
  const fair = fairness(room, A, B, d.give, d.get, d.cash);
  const fail = (error) => ({ error, after, fair });
  for (const [side, team] of [['from', A], ['to', B]]) {
    const s = after[side];
    if (s.size > R.RULES.MAX_SQUAD) return fail(`${team.id} would have more than ${R.RULES.MAX_SQUAD} players`);
    if (s.os > R.RULES.MAX_OVERSEAS) return fail(`${team.id} would have more than ${R.RULES.MAX_OVERSEAS} overseas players`);
    if (s.purse < s.reserve) return fail(`${team.id} can't afford this — ₹30 L must stay in the purse for every empty slot below ${R.RULES.MIN_SQUAD}`);
  }
  if (!fair.ok) {
    return fail(`League office veto: too one-sided — ${fair.gain > 0 ? A.id : B.id} would gain ≈ ${R.fmt(Math.abs(fair.gain))} in value (limit ${R.fmt(fair.limit)})`);
  }
  return { ok: true, after, fair };
}

// ---------------------------------------------------------------- AI valuation
function roleCountsAfter(room, team, out = [], inn = []) {
  const c = { BAT: 0, WK: 0, AR: 0, PACE: 0, SPIN: 0 };
  for (const s of team.squad) if (!out.includes(s.pid)) c[room.players[s.pid].role]++;
  for (const id of inn) c[room.players[id].role]++;
  return c;
}
/** Small per-game, per-franchise "scouting opinion" so AI teams disagree a little about the same player. */
function taste(room, team, pid) {
  const T = room.trade;
  const k = `${team.id}:${pid}`;
  if (T.taste[k] == null) T.taste[k] = rand(0.92, 1.08);
  return T.taste[k];
}
/** What a player is worth to this franchise, given the role counts of the rest of its squad. */
function worthTo(room, team, p, countsWithout, osWithout) {
  const deficit = TARGET[p.role] - countsWithout[p.role];
  let need = deficit > 0 ? 1 + 0.1 * Math.min(deficit, 3) : deficit === 0 ? 0.9 : 0.75;
  if (p.role === 'WK' && countsWithout.WK === 0) need *= 1.15;
  if (p.overseas && osWithout >= R.RULES.MAX_OVERSEAS - 1) need *= 0.85;
  return mv(room, p) * need * AI.personaMultiplier(team.persona, p) * taste(room, team, p.id);
}
/** Net value of a deal to `team`: players in − players out (each worth minus salary) − cash it pays. */
function teamGain(room, team, out, inn, cashPaid, other) {
  const P = room.players;
  const after = roleCountsAfter(room, team, out, inn);
  const osAfter = team.squad.filter((s) => !out.includes(s.pid) && P[s.pid].overseas).length + inn.filter((id) => P[id].overseas).length;
  let gain = -cashPaid;
  let worth = 0;
  for (const id of inn) {
    const p = P[id];
    const c = { ...after };
    c[p.role]--;
    const w = worthTo(room, team, p, c, osAfter - (p.overseas ? 1 : 0));
    gain += w - priceOf(other, id);
    worth += w;
  }
  for (const id of out) {
    const p = P[id];
    const w = worthTo(room, team, p, after, osAfter);
    gain -= w - priceOf(team, id);
    worth += w;
  }
  return { gain, worth };
}
/** Minimum win an AI franchise needs before it says yes. */
function threshold(room, worthMoved) {
  const e = edgeOf(room);
  return Math.max(e.min, (e.pct * worthMoved) / 2);
}
/** An AI franchise's untouchable star (its best player, if he is rated 85+). */
function iconOf(room, team) {
  if (team.owner) return null;
  let best = null;
  for (const s of team.squad) { const p = room.players[s.pid]; if (!best || p.rating > best.rating) best = p; }
  return best && best.rating >= TRADE.ICON_RATING ? best.id : null;
}

/** AI franchise `B` answers offer `o` (o.to === B.id). Returns { accept, reason, counterCash }. */
function aiRespond(room, B, o) {
  const P = room.players;
  const A = room.teams[o.from];
  const icon = iconOf(room, B);
  if (icon != null && o.get.includes(icon)) return { accept: false, reason: `${B.id}: "${P[icon].name} is our franchise icon — not available."`, counterCash: null };
  const { gain, worth } = teamGain(room, B, o.get, o.give, -o.cash, A);
  const thr = threshold(room, worth);
  if (gain >= thr) return { accept: true, reason: `${B.id} accepted` };
  const short = thr - gain;
  let counterCash = null;
  if (short <= TRADE.MAX_CASH) {
    const c = o.cash + snapUp(short);
    if (Math.abs(c) <= TRADE.MAX_CASH && !validate(room, o.from, { ...o, cash: c }).error) counterCash = c;
  }
  const reason = counterCash != null
    ? `${B.id}: "Close — we'd do it for ${R.fmt(counterCash - o.cash)} more."`
    : `${B.id}: "Not interested in that one."`;
  return { accept: false, reason, counterCash };
}
/** Does an AI proposer still like its own (pending) offer? Squads may have changed since it was made. */
function aiStillWants(room, A, o) {
  const B = room.teams[o.to];
  const { gain, worth } = teamGain(room, A, o.give, o.get, o.cash, B);
  return gain >= threshold(room, worth) * 0.5;
}

/**
 * Search for the best deal AI franchise `A` can make right now: 1-for-1 swaps, buying a player for cash,
 * or selling one for cash — with cash used to balance the books. AI-vs-AI deals must suit both AIs;
 * offers to humans must look at least roughly fair to the human on neutral value.
 */
function aiFindDeal(room, A) {
  const P = room.players;
  const T = room.trade;
  const byRating = (a, b) => P[b].rating - P[a].rating;
  const icon = iconOf(room, A);
  const mine = A.squad.filter((s) => !s.traded && s.pid !== icon).map((s) => s.pid).sort(byRating).slice(0, 14);
  const cands = [];
  for (const X of Object.values(room.teams)) {
    if (X.id === A.id || (X.trades || 0) >= TRADE.MAX_TRADES) continue;
    const human = !!X.owner;
    if (human) {
      if ((T.aiToHuman[X.id] || 0) >= TRADE.AI_TO_HUMAN_MAX) continue;
      if (T.offers.some((o) => o.status === 'pending' && o.to === X.id && o.by === 'ai')) continue; // one AI offer at a time
    } else if (T.aiAi >= TRADE.AI_AI_MAX) continue;
    const xIcon = iconOf(room, X);
    const theirs = X.squad.filter((s) => !s.traded && s.pid !== xIcon).map((s) => s.pid).sort(byRating).slice(0, 14);
    const deals = [];
    for (const p of mine) for (const q of theirs) deals.push({ give: [p], get: [q] });
    for (const q of theirs) deals.push({ give: [], get: [q] });
    for (const p of mine) deals.push({ give: [p], get: [] });
    for (const d of deals) {
      const a = teamGain(room, A, d.give, d.get, 0, X);
      const hi = a.gain - threshold(room, a.worth);          // most cash A can pay and still be happy
      let lo;                                                // least cash that keeps X happy
      if (human) lo = fairness(room, A, X, d.give, d.get, 0).gain + TRADE.HUMAN_FLOOR;
      else { const x = teamGain(room, X, d.get, d.give, 0, A); lo = threshold(room, x.worth) - x.gain; }
      if (lo > hi) continue;
      let c = human ? lo + (hi - lo) * 0.3 : (lo + hi) / 2;  // vs humans the AI keeps more of the surplus
      c = snapUp(c);
      if (c > hi || Math.abs(c) > TRADE.MAX_CASH) continue;
      const score = hi - c;
      if (score < TRADE.MIN_AI_SURPLUS) continue;
      cands.push({ to: X.id, human, give: d.give, get: d.get, cash: c, score });
    }
  }
  cands.sort((x, y) => y.score - x.score);
  const valid = [];
  for (const c of cands.slice(0, 30)) {
    const v = validate(room, A.id, c);
    if (!v.error) valid.push({ ...c, fair: v.fair });
    if (valid.length >= 3) break;
  }
  if (!valid.length) return null;
  const deal = valid[Math.floor(Math.random() * valid.length)];
  deal.pitch = pitchFor(room, A, deal);
  return deal;
}
function pitchFor(room, A, d) {
  const P = room.players;
  if (d.get.length && d.give.length) return `${A.id}: "We need a ${ROLE_LABEL[P[d.get[0]].role]} — ${P[d.give[0]].name} could suit you."`;
  if (d.get.length) return `${A.id}: "We'd like ${P[d.get[0]].name}. Cash on the table."`;
  return `${A.id}: "${P[d.give[0]].name} is available if you want him."`;
}

function makeOffer(room, from, d, fair, by) {
  room.trade.seq += 1;
  return { id: room.trade.seq, t: Date.now(), from, to: d.to, give: d.give.slice(), get: d.get.slice(), cash: d.cash,
    by, status: 'pending', fair: fair || null, note: null, counter: null, resolvedAt: null };
}
/** "MI trade Rohit Sharma + ₹2 Cr to CSK for Ruturaj Gaikwad" */
function describe(room, rec) {
  const P = room.players;
  const names = (ids) => ids.map((id) => (P[id] ? P[id].name : '?')).join(', ');
  const left = [rec.give.length ? names(rec.give) : null, rec.cash > 0 ? R.fmt(rec.cash) : null].filter(Boolean).join(' + ') || 'nothing';
  const right = [rec.get.length ? names(rec.get) : null, rec.cash < 0 ? R.fmt(-rec.cash) : null].filter(Boolean).join(' + ') || 'nothing';
  return `${rec.from} trade ${left} to ${rec.to} for ${right}`;
}
function publicView(room) {
  const T = room.trade;
  return {
    open: T.open,
    maxTrades: TRADE.MAX_TRADES, maxPerSide: TRADE.MAX_PER_SIDE, maxCash: TRADE.MAX_CASH, maxOpen: TRADE.MAX_OPEN_OFFERS,
    offers: T.offers.filter((o) => room.teams[o.from].owner || room.teams[o.to].owner).slice(-40),
    history: T.history.slice(-40),
  };
}

module.exports = {
  TRADE, EDGE, emptyState, normalize, sameDeal, validate, fairness, afterState, teamGain, threshold, iconOf,
  aiRespond, aiStillWants, aiFindDeal, makeOffer, describe, publicView, rand,
};
