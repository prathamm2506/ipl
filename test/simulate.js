// Headless end-to-end simulation: 2 "human" bot players + 8 AI teams, trade window, full auction,
// coaching staff, Playing XI, season + player leaderboards, rule checks.
const { Room } = require('../server/engine/Room');
const R = require('../server/engine/rules');
const C = require('../server/engine/coaches');
const { PLAYERS } = require('../server/data/players');
function run(mode, difficulty) {
  return new Promise((resolve) => {
    let room;
    let botBusy = false;
    const bots = [];
    room = new Room('TEST', { timeScale: 0.004, onEvent: (type) => { if (type === 'skip') room.ffCount = (room.ffCount || 0) + 1; }, onChange: () => {
      if (room.phase === 'complete' && !room._done) { room._done = true; resolve(room); }
      if (botBusy) return; botBusy = true;
      setImmediate(() => { botBusy = false; for (const b of bots) b.act(); });
    }});
    room.settings.mode = mode; room.settings.difficulty = difficulty;
    const a = room.addSeat('Pratham'); room.connect(a.token, 's1');
    const b = room.addSeat('Friend'); room.connect(b.token, 's2');
    room.claimTeam(a.token, 'MI'); room.claimTeam(b.token, 'CSK');
    const mkBot = (seat, style) => ({ seat, act() {
      const t = room.teams[seat.teamId];
      if (room.phase === 'retention' && !t.retentionSubmitted) {
        if (mode === 'mega') {
          const opts = PLAYERS.filter(p => p.t24 === t.id && !p.notInMega).sort((x, y) => y.rating - x.rating);
          const capped = opts.filter(p => p.capped).slice(0, 3).map(p => p.id);
          const unc = opts.filter(p => !p.capped).slice(0, 1).map(p => p.id);
          const r = room.submitRetention(seat.token, { retain: [...capped, ...unc] }); if (r.error) throw new Error(r.error);
        } else {
          const rel = PLAYERS.filter(p => p.t26 === t.id).sort((x, y) => x.rating - y.rating).slice(0, 2).map(p => p.id);
          const r = room.submitRetention(seat.token, { release: rel }); if (r.error) throw new Error(r.error);
        }
      }
      if (room.phase === 'retention' && room.trade.open && t.controlledBy === 'human') {
        // Answer incoming offers (mostly accept AI offers, they're usually decent), make one offer, then finish.
        for (const o of room.trade.offers) if (o.status === 'pending' && o.to === t.id) room.respondTrade(t.id, o.id, Math.random() < 0.6);
        if (!seat.tradeTried && t.squad.length) {
          seat.tradeTried = true;
          const partner = style === 'greedy' ? room.teams.RCB : room.teams.MI;
          const mine = t.squad.filter((s) => !s.traded).sort((x, y) => PLAYERS[x.pid].rating - PLAYERS[y.pid].rating)[0];
          const theirs = partner.squad.filter((s) => !s.traded).sort((x, y) => PLAYERS[x.pid].rating - PLAYERS[y.pid].rating)[0];
          if (mine && theirs) {
            const pv = room.previewTrade(t.id, { to: partner.id, give: [mine.pid], get: [theirs.pid] });
            const cash = pv.fair ? Math.max(-1500, Math.min(1500, Math.round(pv.fair.gain / 5) * 5)) : 0; // pay for the value you get
            room.proposeTrade(t.id, { to: partner.id, give: [mine.pid], get: [theirs.pid], cash });
          }
        }
        if (!t.tradeDone && Math.random() < 0.15) room.setTradeDone(t.id, true);
      }
      if (room.phase === 'nomination' && !t.nominationSubmitted) room.submitNominations(seat.token, room.nominationPool.slice(0, 5));
      if (room.phase === 'coaches' && !t.coachDone && !room.paused) {
        if (!seat.coachTried) {
          seat.coachTried = true;
          if (!room.hireCoach(seat.token, 99999).error) throw new Error('Unknown coach should be rejected');
          if (!room.lockCoaches(seat.token).error) throw new Error('Locking an incomplete staff should be rejected');
          const taken = C.takenMap(room);
          const other = [...taken.entries()].find(([, team]) => team !== t.id);
          if (other && !room.hireCoach(seat.token, other[0]).error) throw new Error('Hiring a coach of another team should be rejected');
          if (style === 'greedy') {
            // Go for the most expensive head coach still free, then try to stack a second big name (may be refused by the budget rule).
            const head = C.available(room, 'HEAD').sort((x, y) => y.fee - x.fee)[0];
            const r1 = room.hireCoach(seat.token, head.id); if (r1.error) throw new Error('Greedy head coach: ' + r1.error);
            const r2 = room.hireCoach(seat.token, C.available(room, 'HEAD')[0].id);
            if (!r2.error) throw new Error('Second head coach should be rejected');
            const bat = C.available(room, 'BAT').sort((x, y) => y.fee - x.fee)[0];
            const r3 = room.hireCoach(seat.token, bat.id);
            if (!r3.error && t.coachBudget < 0) throw new Error('Staff budget went negative');
            const rel = room.releaseCoach(seat.token, 'HEAD'); if (rel.error) throw new Error('Release: ' + rel.error);
            if (t.coaches.HEAD != null) throw new Error('Released head coach still on staff');
            const again = room.hireCoach(seat.token, C.available(room, 'HEAD').sort((x, y) => y.rating - x.rating)[0].id);
            if (again.error) throw new Error('Re-hire head coach: ' + again.error);
          }
          const auto = room.autoCoaches(seat.token); if (auto.error) throw new Error('Auto-fill: ' + auto.error);
          if (C.emptyRoles(t).length) throw new Error('Auto-fill left an empty role');
          const lk = room.lockCoaches(seat.token); if (lk.error) throw new Error('Lock: ' + lk.error);
          return;
        }
      }
      if (room.phase === 'xi' && !t.xiSubmitted) {
        const bad = room.submitXI(seat.token, []);
        if (!bad.error) throw new Error('Empty XI should be rejected');
        const r = room.submitXI(seat.token, t.xiSuggested); if (r.error) throw new Error('XI: ' + r.error);
      }
      const lot = room.lot;
      if (room.phase !== 'auction' || !lot || room.paused) return;
      if (lot.status === 'rtm') {
        const rt = lot.rtm;
        if (rt.stage === 'offer' && rt.team === t.id) room.rtmDecide(seat.token ? t.id : t.id, Math.random() < 0.6);
        else if (rt.stage === 'raise' && rt.winner === t.id) room.rtmRaise(t.id, Math.random() < 0.5 ? rt.price + 100 : null);
        else if (rt.stage === 'match' && rt.team === t.id) room.rtmMatch(t.id, Math.random() < 0.5);
        return;
      }
      if (lot.status !== 'bidding' || lot.leader === t.id || lot.passed.has(t.id) || t.controlledBy !== 'human') return;
      const p = PLAYERS[lot.pid];
      const want = style === 'greedy' ? p.rating >= 80 && Math.random() < 0.9 : p.rating >= 72 && Math.random() < 0.5;
      const cap = style === 'greedy' ? 2500 : 900;
      if (want && R.nextBid(lot) <= cap && room.canTeamBidNow(t)) room.bid(t.id, null);
      else if (style === 'value' && Math.random() < 0.4) room.skip(t.id); // exercise skip / fast-forward
      else room.pass(t.id);
    }});
    bots.push(mkBot(a, 'greedy'), mkBot(b, 'value'));
    room.updateSettings(a.token, { mode, difficulty });
    const st = room.startGame(a.token); if (st.error) throw new Error(st.error);
    // Disconnect friend mid-way, reconnect later (AI takeover test)
    setTimeout(() => room.disconnect(b.token, 's2'), 300);
    setTimeout(() => room.connect(b.token, 's3'), 900);
    // Pause / resume test
    setTimeout(() => { room.pause(a.token); setTimeout(() => room.resume(a.token), 50); }, 500);
    for (const bt of bots) bt.act();
  });
}
function check(room, label) {
  const errs = [];
  const seen = new Set();
  for (const t of Object.values(room.teams)) {
    if (t.purse < 0) errs.push(`${t.id} purse negative`);
    if (t.squad.length > 25) errs.push(`${t.id} squad > 25`);
    const os = R.overseasCount(t, PLAYERS); if (os > 8) errs.push(`${t.id} overseas ${os}`);
    if (t.rtm.total < 0 || t.rtm.capped < 0 || t.rtm.uncapped < 0) errs.push(`${t.id} rtm negative`);
    if ((t.trades || 0) > 3) errs.push(`${t.id} made ${t.trades} trades (max 3)`);
    for (const s of t.squad) { if (seen.has(s.pid)) errs.push(`dup ${PLAYERS[s.pid].name}`); seen.add(s.pid); }
  }
  const perTeam = {};
  for (const h of room.trade.history) { perTeam[h.from] = (perTeam[h.from] || 0) + 1; perTeam[h.to] = (perTeam[h.to] || 0) + 1; }
  for (const [id, n] of Object.entries(perTeam)) if (n > 3 || n !== room.teams[id].trades) errs.push(`${id} trade count mismatch (${n})`);
  // Coaching staff: 4 retired players per team, one per role, nobody hired twice, within the ₹20 Cr budget.
  const coachSeen = new Set();
  for (const t of Object.values(room.teams)) {
    if (C.emptyRoles(t).length) errs.push(`${t.id} staff incomplete (${C.emptyRoles(t).join(',')})`);
    for (const r of C.STAFF_ROLES) {
      const c = C.coachById(t.coaches[r]);
      if (!c) continue;
      if (c.role !== r) errs.push(`${t.id} ${c.name} hired in the wrong role`);
      if (!c.retired) errs.push(`${t.id} ${c.name} is not a retired player`);
      if (coachSeen.has(c.id)) errs.push(`coach ${c.name} hired twice`);
      coachSeen.add(c.id);
    }
    if (t.coachBudget < 0) errs.push(`${t.id} staff budget negative`);
    if (C.staffSpent(t) + t.coachBudget !== C.COACH_BUDGET) errs.push(`${t.id} staff budget does not add up`);
  }
  console.log(`\n=== ${label} ===  trades:${room.trade.history.length} sales:${room.sales.length} unsold:${room.unsold.length} rtm:${room.sales.filter(s=>s.how==='rtm').length}`);
  for (const t of Object.values(room.teams)) {
    console.log(`${t.id.padEnd(5)} ${t.controlledBy.padEnd(6)} squad ${String(t.squad.length).padStart(2)} os ${R.overseasCount(t, PLAYERS)} purse ${R.fmt(t.purse).padEnd(11)} rtmLeft ${t.rtm.total} trades ${t.trades || 0} staff ${R.fmt(C.staffSpent(t)).padEnd(9)} ${C.STAFF_ROLES.map((r) => C.coachById(t.coaches[r])?.name || '-').join(' / ')}`);
  }
  const top = room.sales.slice().sort((a, b) => b.price - a.price).slice(0, 8);
  console.log('Top buys:', top.map(s => `${PLAYERS[s.pid].name} ${s.team} ${R.fmt(s.price)}`).join(' | '));
  const XI = require('../server/engine/xi');
  if (!room.results) errs.push('no results');
  else {
    for (const t of Object.values(room.teams)) {
      const e = XI.validateXI(t.xi, t.squad.map((s) => s.pid), PLAYERS, t.xiReq);
      if (e.length) errs.push(`${t.id} XI invalid: ${e[0]}`);
      if (t.owner && t.xiAuto) errs.push(`${t.id} human XI was not submitted`);
    }
    for (const r of room.results.teams) {
      const t = room.teams[r.id];
      const want = Math.min(XI.SEASON_SQUAD, t.squad.length) - t.xi.length;
      if (r.reserves.length !== want) errs.push(`${r.id} has ${r.reserves.length} reserves, expected ${want}`);
      if (r.reserves.some((id) => t.xi.includes(id) || !t.squad.some((s) => s.pid === id))) errs.push(`${r.id} reserve list invalid`);
      const ev = XI.withCoaching(XI.evaluateSquad(t.xi, t.squad.map((s) => s.pid), PLAYERS), C.effectOf(t.coaches));
      if (ev.overall !== r.overall) errs.push(`${r.id} rating mismatch ${ev.overall} vs ${r.overall}`);
      if (!(r.coach > 0)) errs.push(`${r.id} coaching boost missing`);
    }
    const odds = room.results.teams.reduce((a, r) => a + r.titleOdds, 0);
    if (Math.abs(odds - 1) > 0.001) errs.push('title odds do not sum to 1');
    // Player leaderboards
    const L = room.results.leaders;
    const inTeam = (pid, team) => room.teams[team] && room.teams[team].squad.some((s) => s.pid === pid);
    for (const key of ['runs', 'wickets', 'dots', 'catches', 'emerging', 'striker']) {
      const list = L && L[key];
      if (!Array.isArray(list) || !list.length) { errs.push(`leaderboard ${key} empty`); continue; }
      if (list.length > 5) errs.push(`leaderboard ${key} too long`);
      for (let i = 1; i < list.length; i++) if (list[i].value > list[i - 1].value) errs.push(`leaderboard ${key} not sorted`);
      for (const row of list) if (!inTeam(row.pid, row.team)) errs.push(`leaderboard ${key}: ${PLAYERS[row.pid]?.name} not in ${row.team}`);
    }
    if (L) {
      for (const row of L.emerging || []) if (PLAYERS[row.pid].age > L.rules.emergingMaxAge) errs.push(`emerging player too old: ${PLAYERS[row.pid].name}`);
      for (const row of L.striker || []) if (row.balls < L.rules.strikerMinBalls) errs.push(`super striker below min balls: ${PLAYERS[row.pid].name}`);
      if (L.matches !== 94) errs.push(`expected 94 matches with scorecards, got ${L.matches}`);
      const show = (k, unit) => `${PLAYERS[L[k][0].pid].name} (${L[k][0].team}) ${L[k][0].value}${unit}`;
      console.log(`Leaders: 🟧 ${show('runs', ' runs')} | 🟪 ${show('wickets', ' wkts')} | ⚫ ${show('dots', ' dots')} | 🧤 ${show('catches', ' ct')} | 🌱 ${show('emerging', ' pts')} | 💥 ${show('striker', ' SR')}`);
    }
    console.log('Ratings:', room.results.teams.map((r) => `${r.id} ${r.overall} (XI ${r.xiOverall}, bench ${r.bench}, staff +${r.coach}, ${Math.round(r.titleOdds * 100)}%)`).join(' | '));
    console.log('Champion:', room.results.season.champion, '· runner-up:', room.results.season.runnerUp, '· fast-forwarded lots:', room.ffCount || 0);
    console.log('Awards:', room.results.awards.map((a) => `${a.icon} ${a.title}: ${a.team}`).join(' | '));
  }
  console.log(errs.length ? 'ERRORS: ' + errs.join('; ') : 'All rule checks passed');
  return errs.length;
}
(async () => {
  let bad = 0;
  for (const [m, d] of [['mega', 'normal'], ['mega', 'hard'], ['mini', 'normal'], ['mini', 'easy']]) {
    const t0 = Date.now();
    const room = await run(m, d);
    bad += check(room, `${m}/${d} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    room.destroy();
  }
  process.exit(bad ? 1 : 0);
})();
