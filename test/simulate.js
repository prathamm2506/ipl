// Headless end-to-end simulation: 2 "human" bot players + 8 AI teams, trade window, full auction, rule checks.
const { Room } = require('../server/engine/Room');
const R = require('../server/engine/rules');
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
  console.log(`\n=== ${label} ===  trades:${room.trade.history.length} sales:${room.sales.length} unsold:${room.unsold.length} rtm:${room.sales.filter(s=>s.how==='rtm').length}`);
  for (const t of Object.values(room.teams)) {
    console.log(`${t.id.padEnd(5)} ${t.controlledBy.padEnd(6)} squad ${String(t.squad.length).padStart(2)} os ${R.overseasCount(t, PLAYERS)} purse ${R.fmt(t.purse).padEnd(11)} rtmLeft ${t.rtm.total} trades ${t.trades || 0}`);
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
    const odds = room.results.teams.reduce((a, r) => a + r.titleOdds, 0);
    if (Math.abs(odds - 1) > 0.001) errs.push('title odds do not sum to 1');
    console.log('Ratings:', room.results.teams.map((r) => `${r.id} ${r.overall} (${Math.round(r.titleOdds * 100)}%)`).join(' | '));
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
