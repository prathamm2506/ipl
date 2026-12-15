// Post-auction: rate every 18-man season squad (Playing XI + 7 reserves) with its coaching staff,
// Monte-Carlo the title odds, play one "official" simulated season and build the player leaderboards.
const XI = require('./xi');
const R = require('./rules');
const AI = require('./ai');
const C = require('./coaches');
const { seasonStats } = require('./stats');
const SIMS = 3000;
const winP = (a, b) => 1 / (1 + Math.exp(-(a - b) / 5)); // 5-point rating gap ≈ 73% win chance
const round1 = (x) => Math.round(x * 10) / 10;
const round3 = (x) => Math.round(x * 1000) / 1000;
function ko(a, b, str) {
  const winner = Math.random() < winP(str[a], str[b]) ? a : b;
  return { a, b, winner, loser: winner === a ? b : a };
}
/** Double round-robin league + IPL playoffs (Q1, Eliminator, Q2, Final). Pass an array as `fixtures` to record every match. */
function playSeason(ids, str, fixtures = null) {
  const rec = {};
  for (const id of ids) rec[id] = { id, p: 0, w: 0, l: 0, pts: 0, nrr: 0 };
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      for (let leg = 0; leg < 2; leg++) {
        const a = ids[i];
        const b = ids[j];
        const aWins = Math.random() < winP(str[a], str[b]);
        const w = aWins ? a : b;
        const l = aWins ? b : a;
        const margin = 0.1 + Math.random() * 0.9;
        rec[a].p++; rec[b].p++;
        rec[w].w++; rec[w].pts += 2; rec[w].nrr += margin;
        rec[l].l++; rec[l].nrr -= margin;
        if (fixtures) fixtures.push({ a, b, winner: w, stage: 'league' });
      }
    }
  }
  const table = Object.values(rec)
    .map((r) => ({ ...r, nrr: r.p ? round3(r.nrr / r.p) : 0 }))
    .sort((x, y) => y.pts - x.pts || y.nrr - x.nrr);
  const order = table.map((r) => r.id);
  const log = (stage, m) => { if (fixtures && m) fixtures.push({ a: m.a, b: m.b, winner: m.winner, stage }); return m; };
  if (order.length >= 4) {
    const q1 = log('q1', ko(order[0], order[1], str));
    const el = log('eliminator', ko(order[2], order[3], str));
    const q2 = log('q2', ko(q1.loser, el.winner, str));
    const final = log('final', ko(q1.winner, q2.winner, str));
    return { table, top4: order.slice(0, 4), q1, el, q2, final, champion: final.winner, runnerUp: final.loser };
  }
  if (order.length >= 2) {
    const final = log('final', ko(order[0], order[1], str));
    return { table, top4: order.slice(0, 2), q1: null, el: null, q2: null, final, champion: final.winner, runnerUp: final.loser };
  }
  return { table, top4: order.slice(), q1: null, el: null, q2: null, final: null, champion: order[0] || null, runnerUp: null };
}
function buildAwards(room, rows, season) {
  const P = room.players;
  const name = (id) => (room.teams[id] ? room.teams[id].name : id);
  const by = (k) => rows.reduce((best, r) => (r[k] > best[k] ? r : best), rows[0]);
  const out = [];
  if (season.champion) out.push({ key: 'champion', icon: '🏆', title: 'Champions', team: season.champion, text: season.runnerUp ? `Beat ${name(season.runnerUp)} in the final` : 'Top of the table' });
  if (season.runnerUp) out.push({ key: 'runner', icon: '🥈', title: 'Runners-up', team: season.runnerUp, text: 'So close — lost the final' });
  const fav = by('titleOdds');
  out.push({ key: 'favourite', icon: '📈', title: 'Title favourite', team: fav.id, text: `${Math.round(fav.titleOdds * 100)}% title odds over ${SIMS.toLocaleString('en-IN')} sims` });
  const bat = by('bat');
  out.push({ key: 'bat', icon: '🏏', title: 'Best batting unit', team: bat.id, text: `Batting rating ${bat.bat}` });
  const bowl = by('bowl');
  out.push({ key: 'bowl', icon: '🎯', title: 'Best bowling attack', team: bowl.id, text: `Bowling rating ${bowl.bowl}` });
  const sales = room.sales.filter((s) => P[s.pid] && s.price > 0);
  if (sales.length) {
    const priciest = sales.reduce((a, s) => (s.price > a.price ? s : a), sales[0]);
    out.push({ key: 'priciest', icon: '💸', title: 'Most expensive buy', team: priciest.team, pid: priciest.pid, text: `${P[priciest.pid].name} — ${R.fmt(priciest.price)}` });
    const steals = sales.filter((s) => P[s.pid].rating >= 72)
      .map((s) => ({ s, ratio: AI.marketValue(P[s.pid], room.settings.mode) / s.price }))
      .sort((a, b) => b.ratio - a.ratio);
    if (steals.length) {
      const st = steals[0].s;
      out.push({ key: 'steal', icon: '💎', title: 'Steal of the auction', team: st.team, pid: st.pid, text: `${P[st.pid].name} (rated ${P[st.pid].rating}) for just ${R.fmt(st.price)}` });
    }
  }
  const spender = by('spent');
  if (spender.spent > 0) out.push({ key: 'spender', icon: '🛒', title: 'Biggest spender', team: spender.id, text: `${R.fmt(spender.spent)} spent at the auction` });
  const deep = by('bench');
  out.push({ key: 'depth', icon: '🧱', title: 'Deepest 18-man squad', team: deep.id, text: `Reserves rated ${deep.bench}` });
  const last = season.table[season.table.length - 1];
  if (last) out.push({ key: 'spoon', icon: '🥄', title: 'Wooden spoon', team: last.id, text: `Bottom of the table on ${last.pts} pts` });
  return out;
}
function computeResults(room) {
  const P = room.players;
  const teams = Object.values(room.teams);
  const ids = teams.map((t) => t.id);
  const sides = {};
  const base = teams.map((t) => {
    const squadIds = t.squad.map((s) => s.pid);
    const xi = Array.isArray(t.xi) ? t.xi : [];
    const coachEffect = C.effectOf(t.coaches);
    const ev = XI.withCoaching(XI.evaluateSquad(xi, squadIds, P), coachEffect);
    sides[t.id] = { xi: xi.filter((id) => P[id]), reserves: ev.reserves, boost: { bat: coachEffect.bat + coachEffect.head, bowl: coachEffect.bowl + coachEffect.head } };
    const spent = t.squad.filter((s) => s.how !== 'retained').reduce((a, s) => a + s.price, 0);
    return {
      id: t.id, ...ev, xi: XI.battingOrder(xi, P), reserves: XI.battingOrder(ev.reserves, P), auto: !!t.xiAuto,
      spent, purseLeft: t.purse, size: t.squad.length,
      staff: C.staffSummary(t.coaches), coachEffect, staffSpent: C.staffSpent(t), staffLeft: t.coachBudget,
    };
  });
  const str = Object.fromEntries(base.map((b) => [b.id, b.overall]));
  const acc = Object.fromEntries(ids.map((id) => [id, { title: 0, final: 0, playoff: 0, pts: 0 }]));
  for (let n = 0; n < SIMS; n++) {
    const s = playSeason(ids, str);
    if (s.champion) acc[s.champion].title++;
    if (s.final) { acc[s.final.a].final++; acc[s.final.b].final++; }
    for (const id of s.top4) acc[id].playoff++;
    for (const r of s.table) acc[r.id].pts += r.pts;
  }
  const fixtures = [];
  const season = playSeason(ids, str, fixtures);
  const leaders = seasonStats(sides, fixtures, P);
  const rows = base
    .map((b) => ({
      ...b,
      titleOdds: acc[b.id].title / SIMS,
      finalOdds: acc[b.id].final / SIMS,
      playoffOdds: acc[b.id].playoff / SIMS,
      expPts: round1(acc[b.id].pts / SIMS),
    }))
    .sort((a, b) => b.overall - a.overall || b.titleOdds - a.titleOdds)
    .map((r, i) => ({ ...r, rank: i + 1 }));
  return { sims: SIMS, generatedAt: Date.now(), teams: rows, season, leaders, awards: buildAwards(room, rows, season) };
}
module.exports = { computeResults, playSeason, winP, SIMS };
