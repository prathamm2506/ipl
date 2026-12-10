// Post-auction: rate every Playing XI, Monte-Carlo the title odds and play one "official" simulated season.
// Each XI is rated with its captain and Impact Player; league games are played at the host's chosen home ground
// (normal conditions for that venue + home advantage). Playoffs are at a neutral venue.
const XI = require('./xi');
const R = require('./rules');
const AI = require('./ai');
const SIMS = 3000;
const winP = (a, b) => 1 / (1 + Math.exp(-(a - b) / 5)); // 5-point rating gap ≈ 73% win chance
const round1 = (x) => Math.round(x * 10) / 10;
const round3 = (x) => Math.round(x * 1000) / 1000;
function ko(a, b, str) {
  const winner = Math.random() < winP(str[a], str[b]) ? a : b;
  return { a, b, winner, loser: winner === a ? b : a };
}
/** Strength of `team` at ground `gid` (+ home advantage if it is hosting). Falls back to the neutral rating. */
function strengthAt(str, venues, team, gid, hosting) {
  if (!venues || !gid) return str[team];
  const at = venues.at[team];
  const s = at && at[gid] != null ? at[gid] : str[team];
  return s + (hosting ? XI.HOME_ADVANTAGE : 0);
}
/**
 * Double round-robin league + IPL playoffs (Q1, Eliminator, Q2, Final).
 * venues (optional) = { home: { teamId: groundId }, at: { teamId: { groundId: rating } } } — each pair plays once at each home.
 */
function playSeason(ids, str, venues = null) {
  const rec = {};
  for (const id of ids) rec[id] = { id, p: 0, w: 0, l: 0, pts: 0, nrr: 0, hw: 0 };
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      for (let leg = 0; leg < 2; leg++) {
        const a = ids[i];
        const b = ids[j];
        const host = leg === 0 ? a : b;
        const gid = venues ? venues.home[host] : null;
        const aWins = Math.random() < winP(strengthAt(str, venues, a, gid, host === a), strengthAt(str, venues, b, gid, host === b));
        const w = aWins ? a : b;
        const l = aWins ? b : a;
        const margin = 0.1 + Math.random() * 0.9;
        rec[a].p++; rec[b].p++;
        rec[w].w++; rec[w].pts += 2; rec[w].nrr += margin;
        if (w === host) rec[w].hw++;
        rec[l].l++; rec[l].nrr -= margin;
      }
    }
  }
  const table = Object.values(rec)
    .map((r) => ({ ...r, nrr: r.p ? round3(r.nrr / r.p) : 0 }))
    .sort((x, y) => y.pts - x.pts || y.nrr - x.nrr);
  const order = table.map((r) => r.id);
  if (order.length >= 4) {
    const q1 = ko(order[0], order[1], str);
    const el = ko(order[2], order[3], str);
    const q2 = ko(q1.loser, el.winner, str);
    const final = ko(q1.winner, q2.winner, str);
    return { table, top4: order.slice(0, 4), q1, el, q2, final, champion: final.winner, runnerUp: final.loser };
  }
  if (order.length >= 2) {
    const final = ko(order[0], order[1], str);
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
  const deep = by('depth');
  out.push({ key: 'depth', icon: '🧱', title: 'Deepest bench', team: deep.id, text: `Bench bonus +${deep.depth}` });
  const last = season.table[season.table.length - 1];
  if (last) out.push({ key: 'spoon', icon: '🥄', title: 'Wooden spoon', team: last.id, text: `Bottom of the table on ${last.pts} pts` });
  return out;
}
function computeResults(room) {
  const P = room.players;
  const teams = Object.values(room.teams);
  const ids = teams.map((t) => t.id);
  const sheets = {};
  const base = teams.map((t) => {
    const squadIds = t.squad.map((s) => s.pid);
    const xi = Array.isArray(t.xi) ? t.xi : [];
    // Captain / Impact Player / home ground as picked by the manager — anything missing is filled with the best option.
    const ground = XI.isGround(t.xiGround) ? t.xiGround : XI.homeGroundOf(t.id);
    const fill = XI.autoExtras(xi, squadIds, P, ground);
    const captain = t.xiCaptain != null && xi.includes(t.xiCaptain) ? t.xiCaptain : fill.captain;
    const impact = t.xiImpact != null && !xi.includes(t.xiImpact) ? t.xiImpact : fill.impact;
    const extras = { captain, impact };
    sheets[t.id] = { xi, squadIds, extras };
    const ev = XI.evaluateXI(xi, squadIds, P, extras);
    const atHome = XI.evaluateXI(xi, squadIds, P, { ...extras, ground });
    const spent = t.squad.filter((s) => s.how !== 'retained').reduce((a, s) => a + s.price, 0);
    return { id: t.id, ...ev, xi: XI.battingOrder(xi, P), auto: !!t.xiAuto, spent, purseLeft: t.purse, size: t.squad.length,
      captain, impact, homeGround: ground, homeRating: round1(atHome.overall + XI.HOME_ADVANTAGE), homeEdge: 0 };
  });
  const str = Object.fromEntries(base.map((b) => [b.id, b.overall]));
  // Every team's rating at every home ground in use (normal conditions at that venue).
  const grounds = [...new Set(base.map((b) => b.homeGround))];
  const venues = { home: {}, at: {} };
  for (const b of base) {
    const sh = sheets[b.id];
    venues.home[b.id] = b.homeGround;
    venues.at[b.id] = Object.fromEntries(grounds.map((gid) => [gid, XI.evaluateXI(sh.xi, sh.squadIds, P, { ...sh.extras, ground: gid }).overall]));
  }
  // Home edge = how much better this XI suits its own ground than the average visitor does, + home advantage.
  const shift = Object.fromEntries(grounds.map((gid) => [gid, base.reduce((a, b) => a + venues.at[b.id][gid] - b.overall, 0) / base.length]));
  for (const b of base) b.homeEdge = round1(venues.at[b.id][b.homeGround] - b.overall - shift[b.homeGround] + XI.HOME_ADVANTAGE);
  const acc = Object.fromEntries(ids.map((id) => [id, { title: 0, final: 0, playoff: 0, pts: 0 }]));
  for (let n = 0; n < SIMS; n++) {
    const s = playSeason(ids, str, venues);
    if (s.champion) acc[s.champion].title++;
    if (s.final) { acc[s.final.a].final++; acc[s.final.b].final++; }
    for (const id of s.top4) acc[id].playoff++;
    for (const r of s.table) acc[r.id].pts += r.pts;
  }
  const season = playSeason(ids, str, venues);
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
  return { sims: SIMS, generatedAt: Date.now(), teams: rows, season, awards: buildAwards(room, rows, season) };
}
module.exports = { computeResults, playSeason, winP, SIMS };
