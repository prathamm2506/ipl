// Server-authoritative auction room. One instance per game; all state lives in memory.
const crypto = require('crypto');
const { PLAYERS } = require('../data/players');
const TEAMS = require('../data/teams');
const R = require('./rules');
const AI = require('./ai');
const XI = require('./xi');
const TR = require('./trade');
const C = require('./coaches');
const { computeResults } = require('./season');
const ROLES = ['BAT', 'AR', 'WK', 'PACE', 'SPIN'];
const ROLE_NAMES = { BAT: 'Batters', AR: 'All-rounders', WK: 'Wicketkeepers', PACE: 'Fast bowlers', SPIN: 'Spinners' };
const DEFAULT_SETTINGS = {
  mode: 'mega',          // 'mega' (IPL 2025 replica, retentions + RTM) | 'mini' (IPL 2026, keep/release)
  lotSeconds: 12,        // countdown per lot, resets on every bid
  difficulty: 'normal',  // easy | normal | hard
  onDisconnect: 'ai',    // 'ai' = AI runs your team while you're away | 'pass' = your team auto-passes
  nominationSeconds: 60,
  coachSeconds: 120,     // time to hire the 4-man coaching staff after the auction
  xiSeconds: 180,        // time to pick the Playing XI after the coaching staff is set
  trades: true,          // pre-auction trade window (players for players / cash, max 3 trades per team)
  tradeSeconds: 150,     // length of the trade window
};
const CHAT_MIN_GAP_MS = 400;     // light flood guard for chat (quick-chat buttons make spamming easy)
const rand = (a, b) => a + Math.random() * (b - a);
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
class Room {
  constructor(code, { onChange = () => {}, onEvent = () => {}, timeScale = 1 } = {}) {
    this.code = code;
    this.players = PLAYERS;
    this.onChange = onChange;
    this.onEvent = onEvent;
    this.ts = timeScale;              // <1 speeds everything up (used by tests)
    this.settings = { ...DEFAULT_SETTINGS };
    this.phase = 'lobby';             // lobby | retention (+ trade window) | auction | nomination | coaches | xi | complete
    this.round = 'main';              // main | accelerated | final
    this.paused = false;
    this.seats = new Map();           // token -> seat
    this.teams = {};
    for (const t of TEAMS) {
      this.teams[t.id] = { id: t.id, name: t.name, color: t.color, ink: t.ink, persona: { ...t.persona }, purse26: t.purse26,
        owner: null, controlledBy: 'ai', purse: R.RULES.PURSE, squad: [], rtm: { total: 0, capped: 0, uncapped: 0 },
        retentionSubmitted: false, nominations: [], nominationSubmitted: false, released: [], wishlist: {},
        coaches: C.emptyStaff(), coachBudget: C.COACH_BUDGET, coachDone: false,
        xi: null, xiSubmitted: false, xiAuto: false, xiReq: null, xiSuggested: null,
        trades: 0, tradeDone: false };
    }
    this.queue = [];
    this.unsold = [];
    this.nominationPool = [];
    this.initialLots = 0;
    this.form = {};                   // per-game player form/hype (variety between games)
    this.results = null;
    this.lot = null;
    this.sales = [];
    this.log = [];
    this.chat = [];
    this.chatSeq = 0;
    this.trade = TR.emptyState();     // pre-auction trade window (opens after retention)
    this.tradeTimers = new Set();     // pending AI replies to trade offers
    this.deadline = null;             // { at, fn }
    this.pausedRemaining = null;
    this.timers = { main: null, ai: null, trade: null, coach: null };
    this.aiPending = false;
    this.lastActivity = Date.now();
    this.createdAt = Date.now();
  }
  // ---------------------------------------------------------------- helpers
  ms(x) { return Math.max(0, Math.round(x * this.ts)); }
  changed() { this.lastActivity = Date.now(); this.onChange(this); }
  addLog(text, kind = 'info') {
    this.log.push({ t: Date.now(), text, kind });
    if (this.log.length > 80) this.log.shift();
  }
  seatById(id) { for (const s of this.seats.values()) if (s.id === id) return s; return null; }
  humanTeams() { return Object.values(this.teams).filter((t) => t.owner); }
  setDeadline(delayMs, fn) {
    clearTimeout(this.timers.main);
    const d = this.ms(delayMs);
    this.deadline = { at: Date.now() + d, fn, total: d };
    this.timers.main = setTimeout(() => { this.deadline = null; fn(); }, d);
  }
  clearDeadline() { clearTimeout(this.timers.main); this.deadline = null; }
  clearAI() { clearTimeout(this.timers.ai); this.aiPending = false; }
  clearCoachTimer() { clearTimeout(this.timers.coach); this.timers.coach = null; }
  stopAllTimers() { this.clearDeadline(); this.clearAI(); this.clearTradeTimers(); this.clearCoachTimer(); }
  refreshControl() {
    for (const t of Object.values(this.teams)) {
      if (!t.owner) { t.controlledBy = 'ai'; continue; }
      const seat = this.seats.get(t.owner);
      if (seat && seat.connected) t.controlledBy = 'human';
      else t.controlledBy = this.settings.onDisconnect === 'ai' ? 'ai' : 'away';
    }
  }
  // ---------------------------------------------------------------- seats & lobby
  addSeat(name) {
    const token = crypto.randomBytes(16).toString('hex');
    const seat = { token, id: crypto.randomBytes(4).toString('hex'), name: String(name || 'Player').slice(0, 20).trim() || 'Player',
      teamId: null, connected: true, sockets: new Set(), isHost: this.seats.size === 0, autoPass: false };
    this.seats.set(token, seat);
    this.addLog(`${seat.name} joined the room`);
    this.changed();
    return seat;
  }
  connect(token, socketId) {
    const seat = this.seats.get(token);
    if (!seat) return null;
    seat.sockets.add(socketId);
    const wasAway = !seat.connected;
    seat.connected = true;
    if (!this.hostSeat()) seat.isHost = true;
    if (wasAway) {
      this.addLog(`${seat.name} reconnected`);
      this.refreshControl();
      this.reactToControlChange();
    }
    this.changed();
    return seat;
  }
  disconnect(token, socketId) {
    const seat = this.seats.get(token);
    if (!seat) return;
    seat.sockets.delete(socketId);
    if (seat.sockets.size > 0) return;
    seat.connected = false;
    this.addLog(`${seat.name} disconnected${seat.teamId && this.phase !== 'lobby' ? (this.settings.onDisconnect === 'ai' ? ' — AI is running their team' : ' — their team will auto-pass') : ''}`, 'warn');
    if (seat.isHost) {
      const next = [...this.seats.values()].find((s) => s.connected);
      if (next) { seat.isHost = false; next.isHost = true; this.addLog(`${next.name} is now the host`); }
    }
    if (this.phase === 'lobby' && seat.teamId) { /* keep the claim; they may come back */ }
    this.refreshControl();
    this.reactToControlChange();
    this.changed();
  }
  hostSeat() { for (const s of this.seats.values()) if (s.isHost && s.connected) return s; return null; }
  isHost(token) { const s = this.seats.get(token); return !!(s && s.isHost); }
  hasConnected() { for (const s of this.seats.values()) if (s.connected) return true; return false; }
  claimTeam(token, teamId) {
    const seat = this.seats.get(token);
    if (!seat) return { error: 'Unknown player' };
    if (this.phase !== 'lobby') return { error: 'Teams can only be picked in the lobby' };
    const team = this.teams[teamId];
    if (!team) return { error: 'Unknown team' };
    if (team.owner && team.owner !== token) return { error: `${team.id} is already taken` };
    if (seat.teamId && this.teams[seat.teamId]) this.teams[seat.teamId].owner = null;
    team.owner = token;
    seat.teamId = teamId;
    this.refreshControl();
    this.addLog(`${seat.name} picked ${team.id}`);
    this.changed();
    return { ok: true };
  }
  releaseTeam(token) {
    const seat = this.seats.get(token);
    if (!seat || this.phase !== 'lobby' || !seat.teamId) return { error: 'Nothing to release' };
    this.teams[seat.teamId].owner = null;
    seat.teamId = null;
    this.refreshControl();
    this.changed();
    return { ok: true };
  }
  kick(token, seatId) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'lobby') return { error: 'Players can only be removed in the lobby' };
    const seat = this.seatById(seatId);
    if (!seat || seat.token === token) return { error: 'Cannot remove that player' };
    if (seat.teamId) this.teams[seat.teamId].owner = null;
    this.seats.delete(seat.token);
    this.refreshControl();
    this.addLog(`${seat.name} was removed by the host`, 'warn');
    this.changed();
    return { ok: true, removedToken: seat.token };
  }
  updateSettings(token, patch = {}) {
    if (!this.isHost(token)) return { error: 'Only the host can change settings' };
    if (this.phase !== 'lobby') return { error: 'Settings are locked once the game starts' };
    const s = this.settings;
    if (['mega', 'mini'].includes(patch.mode)) s.mode = patch.mode;
    if (['easy', 'normal', 'hard'].includes(patch.difficulty)) s.difficulty = patch.difficulty;
    if (['ai', 'pass'].includes(patch.onDisconnect)) s.onDisconnect = patch.onDisconnect;
    if (Number.isFinite(+patch.lotSeconds)) s.lotSeconds = Math.min(30, Math.max(5, Math.round(+patch.lotSeconds)));
    if (Number.isFinite(+patch.nominationSeconds)) s.nominationSeconds = Math.min(180, Math.max(20, Math.round(+patch.nominationSeconds)));
    if (patch.coachSeconds != null && Number.isFinite(+patch.coachSeconds)) s.coachSeconds = Math.min(600, Math.max(30, Math.round(+patch.coachSeconds)));
    if (patch.xiSeconds != null && Number.isFinite(+patch.xiSeconds)) s.xiSeconds = Math.min(600, Math.max(60, Math.round(+patch.xiSeconds)));
    if (typeof patch.trades === 'boolean') s.trades = patch.trades;
    if (patch.tradeSeconds != null && Number.isFinite(+patch.tradeSeconds)) s.tradeSeconds = Math.min(600, Math.max(30, Math.round(+patch.tradeSeconds)));
    this.changed();
    return { ok: true };
  }
  setAutoPass(token, on) {
    const seat = this.seats.get(token);
    if (!seat) return { error: 'Unknown player' };
    seat.autoPass = !!on;
    if (on && this.lot && this.lot.status === 'bidding' && seat.teamId && this.lot.leader !== seat.teamId) {
      this.lot.passed.add(seat.teamId);
      this.checkEarlyClose();
    }
    this.changed();
    return { ok: true };
  }
  // ---------------------------------------------------------------- game start & retention
  startGame(token) {
    if (!this.isHost(token)) return { error: 'Only the host can start' };
    if (this.phase !== 'lobby') return { error: 'Already started' };
    if (this.humanTeams().length === 0) return { error: 'At least one player must pick a team' };
    const mega = this.settings.mode === 'mega';
    // Fresh randomness every game: player form/hype and slightly different AI personalities.
    this.form = {};
    for (const p of PLAYERS) this.form[p.id] = rand(0.88, 1.12);
    this.trade = TR.emptyState();
    for (const t of Object.values(this.teams)) {
      const base = TEAMS.find((x) => x.id === t.id).persona;
      t.persona = AI.jitterPersona(base);
      t.squad = []; t.released = []; t.retentionSubmitted = false; t.wishlist = {};
      t.trades = 0; t.tradeDone = false;
      t.coaches = C.emptyStaff(); t.coachBudget = C.COACH_BUDGET; t.coachDone = false;
      if (mega) {
        t.purse = R.RULES.PURSE;
        t.rtm = { total: 6, capped: 5, uncapped: 2 };
        if (!t.owner) {
          // AI makes its own retention call every game (falls back to official list if something is off).
          let ids = AI.chooseMegaRetention(this, t);
          if (this.validateMegaRetention(t.id, ids)) ids = this.officialRetentions(t.id);
          this.applyMegaRetention(t, ids, false);
        }
      } else {
        t.rtm = { total: 0, capped: 0, uncapped: 0 };
        if (!t.owner) {
          this.applyMiniRelease(t, AI.chooseMiniReleases(this, t));
          t.retentionSubmitted = true;
        } else {
          this.applyMiniRelease(t, []);
        }
      }
    }
    this.phase = 'retention';
    this.addLog(mega ? 'Retention window open — pick up to 6 players to keep' : 'Retention window open — keep or release players from your 2026 squad');
    for (const t of Object.values(this.teams)) {
      if (t.owner) continue;
      this.addLog(mega ? `${t.id} (AI) retained ${t.squad.length} player${t.squad.length === 1 ? '' : 's'}` : `${t.id} (AI) released ${t.released.length} player${t.released.length === 1 ? '' : 's'}`);
    }
    this.changed();
    return { ok: true };
  }
  officialRetentions(teamId) {
    return PLAYERS.filter((p) => p.t25 === teamId && p.r25).sort((a, b) => b.p25 - a.p25).map((p) => p.id);
  }
  /** Mega: ids in pick order. Official = real 2025 retention (actual salaries, BCCI slab deduction). */
  validateMegaRetention(teamId, ids) {
    if (!Array.isArray(ids)) return 'Invalid retention list';
    const uniq = [...new Set(ids.map(Number))];
    if (uniq.length > R.RULES.MAX_RETAIN_TOTAL) return 'You can retain at most 6 players';
    for (const id of uniq) {
      const p = PLAYERS[id];
      if (!p || p.t24 !== teamId || p.notInMega) return `${p ? p.name : 'Player'} is not eligible for ${teamId}`;
    }
    const capped = uniq.filter((id) => PLAYERS[id].capped).length;
    if (capped > R.RULES.MAX_RETAIN_CAPPED) return 'At most 5 capped players';
    if (uniq.length - capped > R.RULES.MAX_RETAIN_UNCAPPED) return 'At most 2 uncapped players';
    return null;
  }
  applyMegaRetention(team, ids, official = false) {
    const uniq = [...new Set(ids.map(Number))];
    const capped = uniq.filter((id) => PLAYERS[id].capped);
    const uncapped = uniq.filter((id) => !PLAYERS[id].capped);
    const slabs = R.RULES.RETAIN_CAPPED_SLABS;
    const slabSum = capped.reduce((s, _, i) => s + slabs[i], 0);
    let cost;
    team.squad = [];
    if (official) {
      const actualCapped = capped.reduce((s, id) => s + PLAYERS[id].p25, 0);
      cost = Math.max(slabSum, actualCapped) + uncapped.reduce((s, id) => s + Math.max(R.RULES.RETAIN_UNCAPPED, PLAYERS[id].p25), 0);
      for (const id of uniq) team.squad.push({ pid: id, price: PLAYERS[id].p25, salary: PLAYERS[id].p25, how: 'retained' });
    } else {
      cost = slabSum + uncapped.length * R.RULES.RETAIN_UNCAPPED;
      capped.forEach((id, i) => team.squad.push({ pid: id, price: slabs[i], salary: slabs[i], how: 'retained' }));
      uncapped.forEach((id) => team.squad.push({ pid: id, price: R.RULES.RETAIN_UNCAPPED, salary: R.RULES.RETAIN_UNCAPPED, how: 'retained' }));
    }
    team.purse = R.RULES.PURSE - cost;
    team.rtm = { total: 6 - uniq.length, capped: 5 - capped.length, uncapped: 2 - uncapped.length };
    team.retentionSubmitted = true;
  }
  applyMiniRelease(team, releaseIds) {
    const rel = new Set((releaseIds || []).map(Number));
    const base = PLAYERS.filter((p) => p.t26 === team.id);
    team.squad = base.filter((p) => !rel.has(p.id)).map((p) => ({ pid: p.id, price: p.p26, salary: p.p26, how: 'retained' }));
    team.released = base.filter((p) => rel.has(p.id)).map((p) => p.id);
    team.purse = team.purse26 + team.released.reduce((s, id) => s + PLAYERS[id].p26, 0);
  }
  submitRetention(token, payload = {}) {
    const seat = this.seats.get(token);
    if (!seat || !seat.teamId) return { error: 'You do not control a team' };
    if (this.phase !== 'retention') return { error: 'Retention window is closed' };
    if (this.trade.open) return { error: 'Retentions are locked — the trade window is open' };
    const team = this.teams[seat.teamId];
    if (this.settings.mode === 'mega') {
      const err = this.validateMegaRetention(team.id, payload.retain || []);
      if (err) return { error: err };
      this.applyMegaRetention(team, payload.retain || [], false);
      this.addLog(`${team.id} locked in ${team.squad.length} retention${team.squad.length === 1 ? '' : 's'}`);
    } else {
      const release = (payload.release || []).map(Number);
      for (const id of release) if (!PLAYERS[id] || PLAYERS[id].t26 !== team.id) return { error: 'Invalid release list' };
      this.applyMiniRelease(team, release);
      team.retentionSubmitted = true;
      this.addLog(`${team.id} confirmed squad (${team.released.length} released)`);
    }
    this.changed();
    if (this.humanTeams().every((t) => t.retentionSubmitted)) this.afterRetention();
    return { ok: true };
  }
  forceStart(token) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'retention') return { error: 'Not in retention' };
    if (this.trade.open) { this.closeTradeWindow('host'); return { ok: true }; }
    for (const t of this.humanTeams()) {
      if (t.retentionSubmitted) continue;
      if (this.settings.mode === 'mega') this.applyMegaRetention(t, this.officialRetentions(t.id), true);
      else { this.applyMiniRelease(t, []); t.retentionSubmitted = true; }
      this.addLog(`${t.id} did not submit — official retentions applied`, 'warn');
    }
    this.afterRetention();
    return { ok: true };
  }
  // ---------------------------------------------------------------- trade window (after retention, before the auction)
  /** Retentions are done: open the trade window (if enabled), otherwise go straight to the auction. */
  afterRetention() {
    if (this.settings.trades === false) return this.startAuction();
    this.openTradeWindow();
  }
  openTradeWindow() {
    this.trade = TR.emptyState();
    this.trade.open = true;
    for (const t of Object.values(this.teams)) { t.trades = 0; t.tradeDone = false; }
    this.addLog(`🔁 Trade window open — swap players or buy/sell them for cash (max ${TR.TRADE.MAX_TRADES} trades per team)`, 'big');
    this.setDeadline(this.settings.tradeSeconds * 1000, () => this.closeTradeWindow('time'));
    this.scheduleAITrades(rand(2500, 5000));
    this.changed();
  }
  clearTradeTimers() {
    clearTimeout(this.timers.trade);
    this.timers.trade = null;
    for (const h of this.tradeTimers) clearTimeout(h);
    this.tradeTimers.clear();
  }
  tradeLater(delayMs, fn) {
    const h = setTimeout(() => { this.tradeTimers.delete(h); fn(); }, this.ms(delayMs));
    this.tradeTimers.add(h);
  }
  closeTradeWindow(reason = 'time') {
    if (this.phase !== 'retention' || !this.trade.open) return;
    this.clearTradeTimers();
    this.clearDeadline();
    this.trade.open = false;
    for (const o of this.trade.offers) if (o.status === 'pending') { o.status = 'expired'; o.note = 'Trade window closed'; o.resolvedAt = Date.now(); }
    const n = this.trade.history.length;
    const why = reason === 'host' ? 'closed by the host' : reason === 'ready' ? 'everyone is done' : 'time is up';
    this.addLog(`Trade window closed (${why}) — ${n} trade${n === 1 ? '' : 's'} completed`, 'big');
    this.startAuction();
  }
  endTradeWindow(token) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'retention' || !this.trade.open) return { error: 'The trade window is not open' };
    this.closeTradeWindow('host');
    return { ok: true };
  }
  setTradeDone(teamId, done = true) {
    const t = this.teams[teamId];
    if (!t) return { error: 'Unknown team' };
    if (this.phase !== 'retention' || !this.trade.open) return { error: 'The trade window is not open' };
    t.tradeDone = !!done;
    if (done) this.addLog(`${t.id} are done trading`);
    this.changed();
    this.checkTradeDone();
    return { ok: true };
  }
  /** Close early once every connected manager has pressed "Done". */
  checkTradeDone() {
    if (this.phase !== 'retention' || !this.trade.open) return;
    const humans = Object.values(this.teams).filter((t) => t.controlledBy === 'human');
    if (humans.length && humans.every((t) => t.tradeDone)) this.closeTradeWindow('ready');
  }
  /** Rule + fairness check without sending anything (powers the live preview in the trade builder). */
  previewTrade(teamId, payload) {
    const d = TR.normalize(payload);
    const v = TR.validate(this, teamId, d);
    return { ok: true, valid: !v.error, error: v.error || null, fair: v.fair || null, after: v.after || null };
  }
  pushOffer(o) {
    this.trade.offers.push(o);
    if (this.trade.offers.length > 80) {
      const i = this.trade.offers.findIndex((x) => x.status !== 'pending');
      if (i >= 0) this.trade.offers.splice(i, 1);
    }
  }
  proposeTrade(teamId, payload, by = 'human') {
    if (this.phase !== 'retention' || !this.trade.open) return { error: 'The trade window is closed' };
    const A = this.teams[teamId];
    if (!A) return { error: 'Unknown team' };
    const d = TR.normalize(payload);
    const pendingOut = this.trade.offers.filter((o) => o.status === 'pending' && o.from === teamId);
    if (pendingOut.some((o) => TR.sameDeal(o, d))) return { error: 'You already made this offer' };
    if (pendingOut.length >= TR.TRADE.MAX_OPEN_OFFERS) return { error: `You can have at most ${TR.TRADE.MAX_OPEN_OFFERS} open offers — cancel one first` };
    const v = TR.validate(this, teamId, d);
    if (v.error) return { error: v.error };
    const offer = TR.makeOffer(this, teamId, d, v.fair, by);
    this.pushOffer(offer);
    A.tradeDone = false;
    const B = this.teams[d.to];
    this.addLog(`${A.id} sent a trade offer to ${B.id}`);
    if (!B.owner) this.tradeLater(rand(1400, 3200), () => this.aiAnswer(offer.id));
    this.changed();
    return { ok: true, id: offer.id };
  }
  /** An AI franchise answers an offer it received. */
  aiAnswer(id) {
    const o = this.trade.offers.find((x) => x.id === id);
    if (!o || o.status !== 'pending' || !this.trade.open) return;
    const v = TR.validate(this, o.from, o);
    if (v.error) { o.status = 'void'; o.note = v.error; o.resolvedAt = Date.now(); return this.changed(); }
    const res = TR.aiRespond(this, this.teams[o.to], o);
    if (res.accept) { o.note = res.reason; this.executeTrade(o); return; }
    o.status = 'rejected';
    o.note = res.reason;
    o.counter = res.counterCash;
    o.resolvedAt = Date.now();
    this.addLog(`${o.to} turned down ${o.from}'s trade offer`);
    this.changed();
  }
  respondTrade(teamId, id, accept) {
    if (this.phase !== 'retention' || !this.trade.open) return { error: 'The trade window is closed' };
    const o = this.trade.offers.find((x) => x.id === Number(id));
    if (!o || o.to !== teamId) return { error: 'Offer not found' };
    if (o.status !== 'pending') return { error: 'That offer is no longer open' };
    if (!accept) {
      o.status = 'rejected';
      o.note = `${teamId} declined`;
      o.resolvedAt = Date.now();
      this.addLog(`${teamId} turned down ${o.from}'s trade offer`);
      this.changed();
      return { ok: true };
    }
    const v = TR.validate(this, o.from, o);
    if (v.error) { o.status = 'void'; o.note = v.error; o.resolvedAt = Date.now(); this.changed(); return { error: v.error }; }
    const from = this.teams[o.from];
    if (!from.owner && !TR.aiStillWants(this, from, o)) {
      o.status = 'void';
      o.note = `${o.from} pulled the offer — their plans changed`;
      o.resolvedAt = Date.now();
      this.changed();
      return { error: o.note };
    }
    this.executeTrade(o);
    return { ok: true };
  }
  cancelTrade(teamId, id) {
    const o = this.trade.offers.find((x) => x.id === Number(id));
    if (!o || o.from !== teamId) return { error: 'Offer not found' };
    if (o.status !== 'pending') return { error: 'That offer is no longer open' };
    o.status = 'cancelled';
    o.resolvedAt = Date.now();
    this.changed();
    return { ok: true };
  }
  /** Move the players (salaries go with them) and the cash, then void offers that no longer work. */
  executeTrade(o) {
    const A = this.teams[o.from];
    const B = this.teams[o.to];
    const take = (team, ids) => ids.map((id) => team.squad.splice(team.squad.findIndex((s) => s.pid === id), 1)[0]);
    const outA = take(A, o.give);
    const outB = take(B, o.get);
    const priceA = outA.reduce((s, e) => s + e.price, 0);
    const priceB = outB.reduce((s, e) => s + e.price, 0);
    for (const e of outA) B.squad.push({ ...e, traded: true, tradedFrom: A.id });
    for (const e of outB) A.squad.push({ ...e, traded: true, tradedFrom: B.id });
    A.purse += priceA - priceB - o.cash;
    B.purse += priceB - priceA + o.cash;
    A.trades = (A.trades || 0) + 1;
    B.trades = (B.trades || 0) + 1;
    o.status = 'accepted';
    o.resolvedAt = Date.now();
    const rec = { id: o.id, t: Date.now(), from: A.id, to: B.id, give: o.give.slice(), get: o.get.slice(), cash: o.cash, by: o.by };
    this.trade.history.push(rec);
    this.addLog(`🤝 TRADE: ${TR.describe(this, rec)}`, 'big');
    this.onEvent('trade', { from: A.id, to: B.id, id: o.id });
    for (const x of this.trade.offers) {
      if (x.status !== 'pending') continue;
      const v = TR.validate(this, x.from, x);
      if (v.error) { x.status = 'void'; x.note = v.error; x.resolvedAt = Date.now(); }
    }
    this.changed();
  }
  scheduleAITrades(delay) {
    clearTimeout(this.timers.trade);
    this.timers.trade = setTimeout(() => { this.timers.trade = null; this.aiTradeTick(); }, this.ms(delay));
  }
  /** Every few seconds one AI franchise may go shopping: AI-vs-AI deals close at once, offers to humans wait for an answer. */
  aiTradeTick() {
    if (this.phase !== 'retention' || !this.trade.open) return;
    const chance = TR.EDGE[this.settings.difficulty] ? TR.EDGE[this.settings.difficulty].propose : 0.55;
    const ais = shuffle(Object.values(this.teams).filter((t) => !t.owner && (t.trades || 0) < TR.TRADE.MAX_TRADES));
    for (const A of ais) {
      if (Math.random() > chance) continue;
      if (this.trade.offers.some((o) => o.status === 'pending' && o.from === A.id)) continue;
      const deal = TR.aiFindDeal(this, A);
      if (!deal) continue;
      const offer = TR.makeOffer(this, A.id, deal, deal.fair, 'ai');
      this.pushOffer(offer);
      if (deal.human) {
        this.trade.aiToHuman[deal.to] = (this.trade.aiToHuman[deal.to] || 0) + 1;
        offer.note = deal.pitch;
        this.addLog(`${A.id} (AI) sent a trade offer to ${deal.to}`);
        this.changed();
      } else {
        this.trade.aiAi += 1;
        this.executeTrade(offer);
      }
      break; // at most one AI move per tick
    }
    this.scheduleAITrades(rand(6000, 12000));
  }
  // ---------------------------------------------------------------- auction setup
  startAuction() {
    const inSquad = new Set();
    const released = new Set();
    for (const t of Object.values(this.teams)) { t.squad.forEach((s) => inSquad.add(s.pid)); t.released.forEach((id) => released.add(id)); }
    const mega = this.settings.mode === 'mega';
    const pool = PLAYERS.filter((p) => !inSquad.has(p.id) && (mega ? !p.notInMega : !p.notIn26 && (p.t26 === '' || released.has(p.id))));
    this.queue = this.buildQueue(pool, mega);
    this.initialLots = this.queue.length;
    for (const t of Object.values(this.teams)) t.wishlist = AI.buildWishlist(this, t, pool);
    this.unsold = [];
    this.round = 'main';
    this.phase = 'auction';
    this.refreshControl();
    this.addLog(`Auction started — ${this.queue.length} players in the pool`, 'big');
    this.changed();
    this.setDeadline(1500, () => this.nextLot());
  }
  buildQueue(pool, mega) {
    const sorted = pool.slice().sort((a, b) => b.rating - a.rating);
    const sets = [];
    let rest = sorted;
    if (mega) {
      const marquee = sorted.filter((p) => p.capped).slice(0, 12);
      const ids = new Set(marquee.map((p) => p.id));
      rest = sorted.filter((p) => !ids.has(p.id));
      chunk(marquee, 6).forEach((c, i) => sets.push({ name: `Marquee ${i + 1}`, list: c, fast: false }));
    }
    for (const capped of [true, false]) {
      const byRole = {};
      for (const r of ROLES) byRole[r] = chunk(rest.filter((p) => p.capped === capped && p.role === r), capped ? 8 : 10);
      const rounds = Math.max(...ROLES.map((r) => byRole[r].length));
      for (let i = 0; i < rounds; i++) {
        for (const r of ROLES) {
          const c = byRole[r][i];
          if (!c) continue;
          const avg = c.reduce((s, p) => s + p.rating, 0) / c.length;
          sets.push({ name: `${capped ? 'Capped' : 'Uncapped'} ${ROLE_NAMES[r]} ${i + 1}`, list: c, fast: !capped || avg < 66 });
        }
      }
    }
    return sets.flatMap((s) => shuffle(s.list).map((p) => ({ pid: p.id, set: s.name, fast: s.fast })));
  }
  remainingLots() { return this.queue.length + (this.lot && this.lot.status === 'bidding' ? 1 : 0); }
  upcomingSameRoleBetter(p) {
    for (let i = 0; i < Math.min(this.queue.length, 40); i++) {
      const q = PLAYERS[this.queue[i].pid];
      if (q.role === p.role && q.rating >= p.rating + 4) return q;
    }
    return null;
  }
  /** How many comparable players of the same role are still queued (used by the AI to sense scarcity). */
  scarcity(p) {
    let n = 0;
    for (const q of this.queue) { const x = PLAYERS[q.pid]; if (x.role === p.role && x.rating >= p.rating - 3) n++; }
    return n;
  }
  /** 0 at the start of the main round → 1 at its end (and during accelerated/final rounds). */
  progress() {
    if (this.round !== 'main') return 1;
    if (!this.initialLots) return 0;
    return clamp(1 - this.queue.length / this.initialLots, 0, 1);
  }
  anyTeamCanBuy(p) {
    return Object.values(this.teams).some((t) => R.hasRoomFor(t, p, PLAYERS) && R.maxBid(t) >= p.base);
  }
  // ---------------------------------------------------------------- lots
  nextLot() {
    this.clearAI();
    if (this.phase !== 'auction') return;
    if (this.round === 'final' && Object.values(this.teams).every((t) => t.squad.length >= R.RULES.MIN_SQUAD)) return this.finishRound();
    let item;
    while ((item = this.queue.shift())) {
      if (this.anyTeamCanBuy(PLAYERS[item.pid])) break;
      this.unsold.push(item.pid);
    }
    if (!item) return this.finishRound();
    const p = PLAYERS[item.pid];
    const lotMs = this.settings.lotSeconds * 1000 * (item.fast ? 0.6 : 1);
    this.lot = { pid: p.id, set: item.set, base: p.base, bid: null, leader: null, history: [], passed: new Set(),
      status: 'bidding', lotMs, fast: item.fast, ai: AI.lotContext(this), rtm: null, result: null, closing: false,
      skipped: new Set(), fastForwarded: false };
    for (const s of this.seats.values()) if (s.autoPass && s.teamId) this.lot.passed.add(s.teamId);
    this.setDeadline(lotMs, () => this.closeLot());
    this.planAI();
    this.checkEarlyClose();
    this.changed();
  }
  canTeamBidNow(team) {
    const lot = this.lot;
    if (!lot || lot.status !== 'bidding' || lot.leader === team.id) return false;
    const p = PLAYERS[lot.pid];
    return R.canBid(team, p, PLAYERS, R.nextBid(lot));
  }
  bid(teamId, amount, by = 'human') {
    const lot = this.lot;
    if (this.phase !== 'auction' || !lot || lot.status !== 'bidding') return { error: 'No lot open for bidding' };
    if (this.paused) return { error: 'Auction is paused' };
    const team = this.teams[teamId];
    if (!team) return { error: 'Unknown team' };
    if (lot.leader === teamId) return { error: 'You already hold the highest bid' };
    const p = PLAYERS[lot.pid];
    const min = R.nextBid(lot);
    let amt = amount == null ? min : Math.round(Number(amount));
    if (!Number.isFinite(amt) || amt < min) amt = min;
    amt = R.snapUp(amt, min);
    if (!R.hasRoomFor(team, p, PLAYERS)) return { error: team.squad.length >= R.RULES.MAX_SQUAD ? 'Squad is full (25)' : 'Overseas limit reached (8)' };
    if (amt > R.maxBid(team)) return { error: `Max bid is ${R.fmt(R.maxBid(team))} (₹30 L kept per empty slot below 18)` };
    const prevLeader = lot.leader;
    if (by === 'human') lot.skipped.delete(teamId); // bidding again cancels a skip
    lot.bid = amt;
    lot.leader = teamId;
    lot.closing = false;
    lot.passed.delete(teamId);
    lot.history.push({ team: teamId, amount: amt, t: Date.now(), by });
    this.setDeadline(lot.lotMs, () => this.closeLot());
    this.onEvent('bid', { team: teamId, amount: amt, outbid: prevLeader });
    this.planAI();
    this.checkEarlyClose();
    this.changed();
    return { ok: true, amount: amt };
  }
  pass(teamId) {
    const lot = this.lot;
    if (!lot || lot.status !== 'bidding') return { error: 'No lot open' };
    if (lot.leader === teamId) return { error: 'You hold the highest bid' };
    lot.passed.add(teamId);
    this.checkEarlyClose();
    this.changed();
    return { ok: true };
  }
  planAI() {
    this.clearAI();
    const lot = this.lot;
    if (this.paused || !lot || lot.status !== 'bidding') return;
    const diff = AI.DIFFICULTY[this.settings.difficulty] || AI.DIFFICULTY.normal;
    const next = R.nextBid(lot);
    const cands = [];
    for (const t of Object.values(this.teams)) {
      if (t.controlledBy !== 'ai' || !this.canTeamBidNow(t)) continue;
      const w = AI.willingness(this, t, lot);
      if (w >= next) cands.push({ t, w, weight: (w - next + 10) * t.persona.aggression });
    }
    if (!cands.length) return;
    let r = Math.random() * cands.reduce((s, c) => s + c.weight, 0);
    let pick = cands[0];
    for (const c of cands) { r -= c.weight; if (r <= 0) { pick = c; break; } }
    const timeLeft = (this.deadline ? this.deadline.at - Date.now() : 0) / Math.max(this.ts, 1e-6);
    const leader = lot.leader && this.teams[lot.leader];
    let delay = lot.bid == null ? rand(600, 1800) : rand(diff.react[0], diff.react[1]);
    if (leader && leader.controlledBy === 'human') delay *= 0.85;                               // quick counter vs humans
    if (lot.ai[pick.t.id].snipe && leader && leader.owner) delay = timeLeft - rand(700, 1400); // late "sniping" bid against a human
    delay = Math.max(80, Math.min(delay, timeLeft - 350));
    // Occasional jump bid to scare rivals off (only when still within this team's own limit).
    let amount = null;
    if (lot.bid != null && Math.random() < diff.jump) {
      const jump = R.stepsAbove(lot.bid, Math.random() < 0.35 ? 3 : 2);
      if (jump <= pick.w) amount = jump;
    }
    this.aiPending = true;
    const teamId = pick.t.id;
    this.timers.ai = setTimeout(() => {
      this.aiPending = false;
      const res = this.bid(teamId, amount, 'ai');
      if (res.error) { this.planAI(); this.checkEarlyClose(); }
    }, this.ms(delay));
  }
  // ---------------------------------------------------------------- skip / fast-forward
  /** Human teams whose skip is still needed before the lot can be fast-forwarded. */
  skipBlockers() {
    const lot = this.lot;
    if (!lot || lot.status !== 'bidding') return [];
    return Object.values(this.teams).filter((t) => t.controlledBy === 'human' && !lot.skipped.has(t.id) &&
      (lot.leader === t.id || this.canTeamBidNow(t)));
  }
  skip(teamId) {
    const lot = this.lot;
    if (this.phase !== 'auction' || !lot || lot.status !== 'bidding') return { error: 'No player to skip right now' };
    if (this.paused) return { error: 'Auction is paused' };
    if (!this.teams[teamId]) return { error: 'Unknown team' };
    if (lot.skipped.has(teamId)) return { ok: true };
    lot.skipped.add(teamId);
    if (lot.leader !== teamId) lot.passed.add(teamId);
    if (this.checkSkip()) return { ok: true, fastForwarded: true };
    this.checkEarlyClose();
    this.changed();
    return { ok: true };
  }
  /** Every human still involved in the lot has skipped → resolve it instantly. */
  checkSkip() {
    const lot = this.lot;
    if (this.paused || !lot || lot.status !== 'bidding' || !lot.skipped.size) return false;
    if (this.skipBlockers().length) return false;
    this.fastForward();
    return true;
  }
  /** Play out the remaining AI-vs-AI bidding instantly, then close the lot as normal (RTM still applies). */
  fastForward() {
    const lot = this.lot;
    this.clearAI();
    this.clearDeadline();
    lot.fastForwarded = true;
    for (let guard = 0; guard < 400; guard++) {
      const next = R.nextBid(lot);
      const cands = [];
      for (const t of Object.values(this.teams)) {
        if (t.controlledBy !== 'ai' || !this.canTeamBidNow(t)) continue;
        const w = AI.willingness(this, t, lot);
        if (w >= next) cands.push({ t, weight: (w - next + 10) * t.persona.aggression });
      }
      if (!cands.length) break;
      let r = Math.random() * cands.reduce((s, c) => s + c.weight, 0);
      let pick = cands[0];
      for (const c of cands) { r -= c.weight; if (r <= 0) { pick = c; break; } }
      lot.bid = next;
      lot.leader = pick.t.id;
      lot.history.push({ team: pick.t.id, amount: next, t: Date.now(), by: 'ai' });
    }
    this.addLog(`${PLAYERS[lot.pid].name}: every manager skipped — fast-forwarded`, 'info');
    this.onEvent('skip', { pid: lot.pid });
    this.closeLot();
  }
  /** If nobody else can or will bid, bring the hammer down quickly. */
  checkEarlyClose() {
    const lot = this.lot;
    if (!lot || lot.status !== 'bidding' || this.aiPending || this.paused) return;
    const waiting = Object.values(this.teams).filter((t) => t.controlledBy === 'human' && !lot.passed.has(t.id) && this.canTeamBidNow(t));
    if (waiting.length) return;
    const ms = lot.leader ? 2200 : 1400;
    if (!this.deadline || this.deadline.at - Date.now() > this.ms(ms)) {
      lot.closing = true;
      this.setDeadline(ms, () => this.closeLot());
      this.changed();
    }
  }
  closeLot() {
    const lot = this.lot;
    if (!lot || lot.status !== 'bidding') return;
    this.clearAI();
    const p = PLAYERS[lot.pid];
    if (!lot.leader) {
      this.unsold.push(p.id);
      lot.status = 'result';
      lot.result = { type: 'unsold' };
      this.addLog(`${p.name} — UNSOLD`, 'unsold');
      this.onEvent('unsold', { pid: p.id });
      this.setDeadline(1600, () => this.nextLot());
      return this.changed();
    }
    const former = this.teams[p.t24];
    if (this.settings.mode === 'mega' && former && former.id !== lot.leader && former.rtm.total > 0 &&
        (p.capped ? former.rtm.capped > 0 : former.rtm.uncapped > 0) && R.hasRoomFor(former, p, PLAYERS) && lot.bid <= R.maxBid(former)) {
      return this.startRTM(former);
    }
    this.sell(lot.leader, lot.bid, 'auction');
  }
  // ---------------------------------------------------------------- Right to Match (mega only)
  startRTM(former) {
    const lot = this.lot;
    lot.status = 'rtm';
    lot.rtm = { team: former.id, winner: lot.leader, price: lot.bid, stage: 'offer', raised: false };
    this.addLog(`${PLAYERS[lot.pid].name}: highest bid ${lot.leader} ${R.fmt(lot.bid)} — ${former.id} can use RTM`, 'rtm');
    this.setDeadline(15000, () => this.rtmTimeout());
    this.rtmTurn();
    this.changed();
  }
  rtmActor() {
    const rt = this.lot && this.lot.rtm;
    if (!rt) return null;
    return this.teams[rt.stage === 'raise' ? rt.winner : rt.team];
  }
  /** Let AI / away teams act when it's their RTM decision. */
  rtmTurn() {
    this.clearAI();
    const rt = this.lot && this.lot.rtm;
    if (!rt || this.paused) return;
    const actor = this.rtmActor();
    if (actor.controlledBy === 'human') return;
    const p = PLAYERS[this.lot.pid];
    const act = () => {
      if (actor.controlledBy === 'away') return this.rtmTimeout();
      if (rt.stage === 'offer') this.rtmDecide(actor.id, AI.shouldUseRTM(this, actor, p, rt.price));
      else if (rt.stage === 'raise') this.rtmRaise(actor.id, AI.rtmRaise(this, actor, p, rt.price));
      else this.rtmMatch(actor.id, AI.shouldMatch(this, actor, p, rt.price));
    };
    this.aiPending = true;
    const d = this.lot.fastForwarded ? rand(250, 500) : rand(1200, 2200);
    this.timers.ai = setTimeout(() => { this.aiPending = false; act(); }, this.ms(d));
  }
  rtmTimeout() {
    const rt = this.lot && this.lot.rtm;
    if (!rt) return;
    if (rt.stage === 'offer') this.rtmDecide(rt.team, false);
    else if (rt.stage === 'raise') this.rtmRaise(rt.winner, null);
    else this.rtmMatch(rt.team, false);
  }
  rtmDecide(teamId, use) {
    const rt = this.lot && this.lot.rtm;
    if (!rt || rt.stage !== 'offer' || rt.team !== teamId) return { error: 'Not your RTM decision' };
    if (!use) {
      this.addLog(`${teamId} declined RTM`, 'rtm');
      this.sell(rt.winner, rt.price, 'auction');
      return { ok: true };
    }
    rt.stage = 'raise';
    this.addLog(`${teamId} raised the RTM card! ${rt.winner} gets one final raise`, 'rtm');
    this.setDeadline(15000, () => this.rtmTimeout());
    this.rtmTurn();
    this.changed();
    return { ok: true };
  }
  rtmRaise(teamId, amount) {
    const rt = this.lot && this.lot.rtm;
    if (!rt || rt.stage !== 'raise' || rt.winner !== teamId) return { error: 'Not your decision' };
    const winner = this.teams[teamId];
    if (amount == null) {
      this.addLog(`${teamId} did not raise — ${rt.team} gets ${PLAYERS[this.lot.pid].name} via RTM at ${R.fmt(rt.price)}`, 'rtm');
      this.sell(rt.team, rt.price, 'rtm');
      return { ok: true };
    }
    const min = rt.price + R.increment(rt.price);
    const amt = R.snapUp(Math.max(min, Math.round(Number(amount)) || min), min);
    if (amt > R.maxBid(winner)) return { error: `Max you can raise to is ${R.fmt(R.maxBid(winner))}` };
    rt.price = amt;
    rt.raised = true;
    rt.stage = 'match';
    this.addLog(`${teamId} raised to ${R.fmt(amt)} — will ${rt.team} match?`, 'rtm');
    this.setDeadline(15000, () => this.rtmTimeout());
    this.rtmTurn();
    this.changed();
    return { ok: true };
  }
  rtmMatch(teamId, match) {
    const rt = this.lot && this.lot.rtm;
    if (!rt || rt.stage !== 'match' || rt.team !== teamId) return { error: 'Not your decision' };
    const former = this.teams[teamId];
    if (match && rt.price <= R.maxBid(former)) {
      this.addLog(`${teamId} matched ${R.fmt(rt.price)}!`, 'rtm');
      this.sell(teamId, rt.price, 'rtm');
    } else {
      this.addLog(`${teamId} did not match`, 'rtm');
      this.sell(rt.winner, rt.price, 'auction');
    }
    return { ok: true };
  }
  // ---------------------------------------------------------------- sale
  sell(teamId, price, how) {
    const lot = this.lot;
    const team = this.teams[teamId];
    const p = PLAYERS[lot.pid];
    const salary = this.settings.mode === 'mini' && p.overseas ? Math.min(price, R.RULES.MINI_OVERSEAS_SALARY_CAP) : price;
    team.purse -= price;
    team.squad.push({ pid: p.id, price, salary, how });
    if (how === 'rtm') { team.rtm.total--; if (p.capped) team.rtm.capped--; else team.rtm.uncapped--; }
    lot.status = 'result';
    lot.result = { type: 'sold', team: teamId, price, how, bcci: price - salary };
    this.sales.push({ pid: p.id, team: teamId, price, how, round: this.round });
    this.addLog(`${p.name} SOLD to ${teamId} for ${R.fmt(price)}${how === 'rtm' ? ' (RTM)' : ''}${price > salary ? ` — ${R.fmt(price - salary)} goes to BCCI` : ''}`, 'sold');
    this.onEvent('sold', { pid: p.id, team: teamId, price });
    this.setDeadline(2400, () => this.nextLot());
    this.changed();
  }
  // ---------------------------------------------------------------- rounds
  finishRound() {
    this.clearAI();
    this.lot = null;
    const anyRoom = Object.values(this.teams).some((t) => t.squad.length < R.RULES.MAX_SQUAD && R.maxBid(t) >= 30);
    const buyable = this.unsold.filter((id) => this.anyTeamCanBuy(PLAYERS[id]));
    if (this.round === 'main' && buyable.length && anyRoom) return this.startNomination(buyable);
    if (this.round !== 'final' && buyable.length && Object.values(this.teams).some((t) => t.squad.length < R.RULES.MIN_SQUAD)) {
      this.round = 'final';
      this.queue = buyable.sort((a, b) => PLAYERS[b].rating - PLAYERS[a].rating).map((pid) => ({ pid, set: 'Final call — fill to 18', fast: true }));
      this.unsold = this.unsold.filter((id) => !buyable.includes(id));
      this.addLog('Final call: remaining players return until every squad has 18', 'big');
      this.changed();
      return this.setDeadline(1500, () => this.nextLot());
    }
    this.startCoaches();
  }
  startNomination(buyable) {
    this.phase = 'nomination';
    this.nominationPool = buyable;
    for (const t of Object.values(this.teams)) {
      t.nominations = [];
      t.nominationSubmitted = false;
      if (t.controlledBy !== 'human') { t.nominations = AI.nominate(this, t, buyable, 6); t.nominationSubmitted = true; }
    }
    this.addLog('Accelerated round: each team nominates up to 8 unsold players to bring back', 'big');
    this.setDeadline(this.settings.nominationSeconds * 1000, () => this.startAccelerated());
    this.changed();
    if (this.humanTeams().every((t) => t.nominationSubmitted)) this.startAccelerated();
  }
  submitNominations(token, ids) {
    const seat = this.seats.get(token);
    if (!seat || !seat.teamId) return { error: 'You do not control a team' };
    if (this.phase !== 'nomination') return { error: 'Nominations are closed' };
    const pool = new Set(this.nominationPool);
    const list = [...new Set((ids || []).map(Number))].filter((id) => pool.has(id)).slice(0, 8);
    const t = this.teams[seat.teamId];
    t.nominations = list;
    t.nominationSubmitted = true;
    this.changed();
    if (this.humanTeams().filter((x) => x.controlledBy === 'human').every((x) => x.nominationSubmitted)) this.startAccelerated();
    return { ok: true };
  }
  startAccelerated() {
    if (this.phase !== 'nomination') return;
    this.clearDeadline();
    const picked = new Set();
    for (const t of Object.values(this.teams)) t.nominations.forEach((id) => picked.add(id));
    const list = [...picked].sort((a, b) => PLAYERS[b].rating - PLAYERS[a].rating);
    this.unsold = this.unsold.filter((id) => !picked.has(id));
    this.queue = list.map((pid) => ({ pid, set: 'Accelerated round', fast: true }));
    this.round = 'accelerated';
    this.phase = 'auction';
    this.addLog(`Accelerated round — ${list.length} players nominated`, 'big');
    this.changed();
    this.setDeadline(1500, () => this.nextLot());
  }
  // ---------------------------------------------------------------- coaching staff (after the auction, before the Playing XI)
  /** Every franchise hires 4 coaches (head, batting, bowling, fielding) from a pool of retired players, on a separate ₹20 Cr budget. */
  startCoaches() {
    this.stopAllTimers();
    this.lot = null;
    this.phase = 'coaches';
    for (const t of Object.values(this.teams)) { t.coaches = C.emptyStaff(); t.coachBudget = C.COACH_BUDGET; t.coachDone = false; }
    this.addLog(`Auction complete! 🧢 Hire your coaching staff — head, batting, bowling and fielding coach from a pool of retired legends (separate ${R.fmt(C.COACH_BUDGET)} budget)`, 'big');
    this.setDeadline(this.settings.coachSeconds * 1000, () => this.finalizeCoaches());
    this.scheduleAICoach(rand(1500, 3000));
    this.changed();
  }
  coachTeamFor(token) {
    const seat = this.seats.get(token);
    if (!seat || !seat.teamId) return { error: 'You do not control a team' };
    if (this.phase !== 'coaches') return { error: 'Coaches are hired after the auction' };
    if (this.paused) return { error: 'Paused by the host' };
    const t = this.teams[seat.teamId];
    if (t.coachDone) return { error: 'Your staff is locked in — unlock it to make changes' };
    return t;
  }
  hireCoach(token, coachId) {
    const t = this.coachTeamFor(token);
    if (t.error) return t;
    const res = C.hire(this, t, coachId);
    if (res.error) return res;
    this.addLog(`${t.id} hired ${res.coach.name} as ${C.ROLE_INFO[res.coach.role].label.toLowerCase()} (${R.fmt(res.coach.fee)})`);
    this.onEvent('coach', { team: t.id, coach: res.coach.id });
    this.changed();
    return { ok: true };
  }
  releaseCoach(token, role) {
    const t = this.coachTeamFor(token);
    if (t.error) return t;
    const res = C.release(this, t, String(role || '').toUpperCase());
    if (res.error) return res;
    this.addLog(`${t.id} released ${res.coach.name}`);
    this.changed();
    return { ok: true };
  }
  /** "Auto-fill" button: the AI picks the remaining coaches for a human manager. */
  autoCoaches(token) {
    const t = this.coachTeamFor(token);
    if (t.error) return t;
    const hired = C.autoFill(this, t, 1);
    if (hired.length) this.addLog(`${t.id} auto-filled their staff: ${hired.map((c) => c.name).join(', ')}`);
    this.changed();
    return { ok: true, hired: hired.length };
  }
  lockCoaches(token, done = true) {
    const seat = this.seats.get(token);
    if (!seat || !seat.teamId) return { error: 'You do not control a team' };
    if (this.phase !== 'coaches') return { error: 'Coaches are hired after the auction' };
    const t = this.teams[seat.teamId];
    if (done && C.emptyRoles(t).length) return { error: `Hire all 4 coaches first (or use auto-fill) — missing: ${C.emptyRoles(t).map((r) => C.ROLE_INFO[r].label.toLowerCase()).join(', ')}` };
    t.coachDone = !!done;
    if (done) this.addLog(`${t.id} locked in their coaching staff`);
    this.changed();
    this.checkCoachesDone();
    return { ok: true };
  }
  checkCoachesDone() {
    if (this.phase === 'coaches' && this.humanTeams().every((t) => t.coachDone)) this.finalizeCoaches();
  }
  forceCoaches(token) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'coaches') return { error: 'Not hiring coaches right now' };
    this.finalizeCoaches();
    return { ok: true };
  }
  scheduleAICoach(delay) {
    this.clearCoachTimer();
    this.timers.coach = setTimeout(() => { this.timers.coach = null; this.aiCoachTick(); }, this.ms(delay));
  }
  /** AI franchises hire one coach at a time while the window is open (so humans compete for the big names). */
  aiCoachTick() {
    if (this.phase !== 'coaches' || this.paused) return;
    const ais = Object.values(this.teams).filter((t) => !t.owner && C.emptyRoles(t).length);
    if (!ais.length) return;
    const t = ais[Math.floor(Math.random() * ais.length)];
    const c = C.autoHireOne(this, t, 2);
    if (c) {
      this.addLog(`${t.id} (AI) hired ${c.name} as ${C.ROLE_INFO[c.role].label.toLowerCase()}`);
      this.changed();
    }
    this.scheduleAICoach(rand(900, 2200));
  }
  /** Time is up / everyone locked in: fill every empty role (AI picks), then move on to the Playing XI. */
  finalizeCoaches() {
    if (this.phase !== 'coaches') return;
    this.stopAllTimers();
    for (const t of Object.values(this.teams)) {
      const hired = C.autoFill(this, t, 1);
      if (t.owner && hired.length) this.addLog(`${t.id} did not complete their staff — auto-hired ${hired.map((c) => c.name).join(', ')}`, 'warn');
      t.coachDone = true;
    }
    this.startXI();
  }
  // ---------------------------------------------------------------- Playing XI + results
  startXI() {
    this.stopAllTimers();
    this.lot = null;
    this.phase = 'xi';
    this.results = null;
    for (const t of Object.values(this.teams)) {
      const auto = XI.autoXI(t.squad.map((s) => s.pid), PLAYERS);
      t.xiReq = auto.req;
      t.xiSuggested = auto.ids;
      t.xi = null;
      t.xiSubmitted = false;
      t.xiAuto = false;
      if (!t.owner) this.autoPickXI(t); // AI franchises pick instantly; human-owned teams wait for their manager
    }
    this.addLog('Coaching staffs are set! Managers are picking their Playing XIs (the rest of the top 18 become the reserves)', 'big');
    this.setDeadline(this.settings.xiSeconds * 1000, () => this.finalizeXI());
    this.changed();
    this.checkXIDone();
  }
  autoPickXI(t) {
    t.xi = (t.xiSuggested || []).slice();
    t.xiSubmitted = true;
    t.xiAuto = true;
  }
  checkXIDone() {
    if (this.phase === 'xi' && Object.values(this.teams).every((t) => t.xiSubmitted)) this.finalizeXI();
  }
  submitXI(token, ids) {
    const seat = this.seats.get(token);
    if (!seat || !seat.teamId) return { error: 'You do not control a team' };
    if (this.phase !== 'xi') return { error: 'Playing XI selection is closed' };
    const t = this.teams[seat.teamId];
    const list = Array.isArray(ids) ? ids.map(Number) : [];
    const errs = XI.validateXI(list, t.squad.map((s) => s.pid), PLAYERS, t.xiReq);
    if (errs.length) return { error: errs[0] };
    t.xi = list;
    t.xiSubmitted = true;
    t.xiAuto = false;
    this.addLog(`${t.id} locked in their Playing XI`);
    this.changed();
    this.checkXIDone();
    return { ok: true };
  }
  forceXI(token) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'xi') return { error: 'Not picking XIs right now' };
    this.finalizeXI();
    return { ok: true };
  }
  finalizeXI() {
    if (this.phase !== 'xi') return;
    this.stopAllTimers();
    for (const t of Object.values(this.teams)) {
      if (t.xiSubmitted) continue;
      this.autoPickXI(t);
      this.addLog(`${t.id} did not lock in — best XI auto-picked`, 'warn');
    }
    this.results = computeResults(this);
    this.phase = 'complete';
    this.paused = false;
    this.pausedRemaining = null;
    const champ = this.results.season.champion;
    if (champ) this.addLog(`🏆 ${this.teams[champ].name} win the simulated season!`, 'big');
    this.onEvent('results', { champion: champ });
    this.changed();
  }
  resimulate(token) {
    if (!this.isHost(token)) return { error: 'Only the host can do that' };
    if (this.phase !== 'complete') return { error: 'Results are not ready yet' };
    this.results = computeResults(this);
    const champ = this.results.season.champion;
    this.addLog(`Season re-simulated — ${champ ? this.teams[champ].name : 'nobody'} take the title`, 'big');
    this.onEvent('results', { champion: champ });
    this.changed();
    return { ok: true };
  }
  // ---------------------------------------------------------------- host controls
  pause(token) {
    if (!this.isHost(token)) return { error: 'Only the host can pause' };
    if (this.paused || !['auction', 'nomination', 'coaches', 'xi'].includes(this.phase)) return { error: 'Nothing to pause' };
    this.paused = true;
    if (this.deadline) { this.pausedRemaining = { ms: Math.max(0, this.deadline.at - Date.now()), fn: this.deadline.fn }; }
    this.stopAllTimers();
    this.addLog('Auction paused by host', 'warn');
    this.changed();
    return { ok: true };
  }
  resume(token) {
    if (!this.isHost(token)) return { error: 'Only the host can resume' };
    if (!this.paused) return { error: 'Not paused' };
    this.paused = false;
    const pr = this.pausedRemaining;
    this.pausedRemaining = null;
    if (pr) this.setDeadline(Math.max(1500, pr.ms / this.ts), pr.fn);
    this.reactToControlChange();
    this.addLog('Auction resumed', 'warn');
    this.changed();
    return { ok: true };
  }
  reactToControlChange() {
    if (this.paused) return;
    const lot = this.lot;
    if (this.phase === 'auction' && lot) {
      if (lot.status === 'bidding') { if (this.checkSkip()) return; this.planAI(); this.checkEarlyClose(); }
      else if (lot.status === 'rtm') this.rtmTurn();
    }
    if (this.phase === 'nomination') {
      for (const t of Object.values(this.teams)) {
        if (!t.nominationSubmitted && t.controlledBy !== 'human') { t.nominations = AI.nominate(this, t, this.nominationPool, 6); t.nominationSubmitted = true; }
      }
      if (Object.values(this.teams).every((t) => t.nominationSubmitted)) this.startAccelerated();
    }
    if (this.phase === 'retention' && this.trade.open) this.checkTradeDone();
    if (this.phase === 'coaches' && !this.timers.coach) this.scheduleAICoach(rand(800, 1600));
  }
  // ---------------------------------------------------------------- chat
  addChat(token, text) {
    const seat = this.seats.get(token);
    const msg = String(text || '').trim().slice(0, 200);
    if (!seat || !msg) return { error: 'Empty message' };
    const now = Date.now();
    if (seat.lastChatAt && now - seat.lastChatAt < CHAT_MIN_GAP_MS) return { error: 'Slow down a little 🙂' };
    seat.lastChatAt = now;
    this.chatSeq += 1;
    this.chat.push({ id: this.chatSeq, t: now, from: seat.name, seat: seat.id, team: seat.teamId, text: msg });
    if (this.chat.length > 60) this.chat.shift();
    this.changed();
    return { ok: true };
  }
  // ---------------------------------------------------------------- views
  publicState() {
    const lot = this.lot;
    const seatsById = {};
    for (const s of this.seats.values()) seatsById[s.token] = s;
    const hiring = this.phase === 'coaches';
    return {
      code: this.code,
      phase: this.phase,
      round: this.round,
      paused: this.paused,
      settings: this.settings,
      serverNow: Date.now(),
      deadline: this.deadline ? this.deadline.at : null,
      deadlineTotal: this.deadline ? this.deadline.total : null,
      pausedRemaining: this.pausedRemaining ? this.pausedRemaining.ms : null,
      seats: [...this.seats.values()].map((s) => ({ id: s.id, name: s.name, teamId: s.teamId, connected: s.connected, isHost: s.isHost, autoPass: s.autoPass })),
      teams: Object.values(this.teams).map((t) => ({
        id: t.id, name: t.name, color: t.color, ink: t.ink, persona: t.persona.label,
        ownerId: t.owner ? seatsById[t.owner]?.id : null, ownerName: t.owner ? seatsById[t.owner]?.name : null,
        controlledBy: t.controlledBy, purse: t.purse, maxBid: R.maxBid(t), squad: t.squad, released: t.released,
        overseas: R.overseasCount(t, PLAYERS), rtm: t.rtm, retentionSubmitted: t.retentionSubmitted,
        nominations: t.nominations, nominationSubmitted: t.nominationSubmitted,
        trades: t.trades || 0, tradeDone: !!t.tradeDone,
        coaches: t.coaches, coachBudget: t.coachBudget, coachDone: !!t.coachDone,
        coachMax: hiring ? C.maxSpendAll(this, t) : null, coachEffect: C.effectOf(t.coaches),
        xiSubmitted: t.xiSubmitted, xiAuto: t.xiAuto, xiReq: t.xiReq,
        xiSuggested: this.phase === 'xi' ? t.xiSuggested : null,
        xi: this.phase === 'complete' ? t.xi : null, // line-ups stay secret until everyone has locked in
      })),
      lot: lot && {
        pid: lot.pid, set: lot.set, base: lot.base, bid: lot.bid, leader: lot.leader, next: R.nextBid(lot),
        history: lot.history.slice(-14), passed: [...lot.passed], status: lot.status, rtm: lot.rtm, result: lot.result,
        closing: lot.closing, fast: lot.fast,
        skipped: [...lot.skipped], skipNeed: this.skipBlockers().map((t) => t.id), fastForwarded: lot.fastForwarded,
      },
      upcoming: this.queue.slice(0, 6).map((q) => q.pid),
      remaining: this.queue.length,
      nominationPool: this.phase === 'nomination' ? this.nominationPool : [],
      unsoldCount: this.unsold.length,
      sales: this.sales.slice(-200),
      log: this.log.slice(-40),
      chat: this.chat.slice(-50),
      trade: TR.publicView(this),
      results: this.phase === 'complete' ? this.results : null,
    };
  }
  destroy() { this.stopAllTimers(); }
}
module.exports = { Room, DEFAULT_SETTINGS };
