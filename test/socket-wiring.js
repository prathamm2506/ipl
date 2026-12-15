// Exercises server/index.js event wiring with in-process fakes for express + socket.io (no network needed).
const Module = require('module');
const EventEmitter = require('events');
const roomsAdapter = new Map();
const sockets = new Map();
let ioInstance;
class FakeSocket extends EventEmitter {
  constructor(id) { super(); this.id = id; this.data = {}; this.inbox = []; sockets.set(id, this); }
  emit(ev, payload) { this.inbox.push([ev, payload]); return true; }
  join(r) { if (!roomsAdapter.has(r)) roomsAdapter.set(r, new Set()); roomsAdapter.get(r).add(this.id); }
  leave(r) { roomsAdapter.get(r)?.delete(this.id); }
  call(ev, payload) { return new Promise((res) => EventEmitter.prototype.emit.call(this, ev, payload, res)); }
  last(ev) { for (let i = this.inbox.length - 1; i >= 0; i--) if (this.inbox[i][0] === ev) return this.inbox[i][1]; }
}
class FakeServer extends EventEmitter {
  constructor() { super(); ioInstance = this; this.sockets = { adapter: { rooms: roomsAdapter }, sockets }; }
  to(r) { return { emit: (ev, p) => { for (const id of roomsAdapter.get(r) || []) sockets.get(id).emit(ev, p); } }; }
}
const fakeExpress = () => { const app = (req, res) => res.end(); app.get = () => {}; app.use = () => {}; return app; };
fakeExpress.static = () => () => {};
const orig = Module._load;
Module._load = function (req, ...rest) {
  if (req === 'express') return fakeExpress;
  if (req === 'socket.io') return { Server: FakeServer };
  return orig.call(this, req, ...rest);
};
process.env.PORT = 0;
require('../server/index.js');
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };
(async () => {
  const connect = (id) => { const s = new FakeSocket(id); ioInstance.emit('connection', s); return s; };
  const a = connect('a1');
  const r1 = await a.call('room:create', { name: 'Pratham' });
  assert(r1.ok && r1.code && r1.token, 'host creates room');
  assert(a.last('catalog')?.players.length > 200, 'catalog sent');
  const cat = a.last('catalog')?.coaches;
  assert(cat && cat.budget === 2000 && cat.roles.length === 4 && cat.pool.length >= 40 && cat.pool.every((c) => c.retired), 'coach pool (retired players) + ₹20 Cr staff budget in catalog');
  const b = connect('b1');
  const r2 = await b.call('room:join', { code: r1.code.toLowerCase(), name: 'Rohan' });
  assert(r2.ok && r2.seatId !== r1.seatId, 'friend joins with lower-case code');
  assert((await b.call('room:join', { code: 'ZZZZZ', name: 'x' })).error, 'bad code rejected');
  assert((await b.call('settings:update', { mode: 'mini' })).error, 'non-host cannot change settings');
  assert((await a.call('settings:update', { mode: 'mini', lotSeconds: 99, coachSeconds: 5 })).ok, 'host changes settings');
  await a.call('team:claim', { teamId: 'MI' });
  assert((await b.call('team:claim', { teamId: 'MI' })).error, 'cannot steal a claimed team');
  await b.call('team:claim', { teamId: 'CSK' });
  await tick();
  let st = b.last('state');
  assert(st.settings.lotSeconds === 30 && st.settings.mode === 'mini' && st.settings.coachSeconds === 30, 'settings clamped + broadcast');
  assert(st.teams.find((t) => t.id === 'MI').ownerName === 'Pratham', 'claims visible to everyone');
  assert(st.teams.every((t) => t.coachBudget === 2000 && Object.values(t.coaches).every((c) => c == null)), 'every team starts with an empty staff and ₹20 Cr');
  assert((await b.call('game:start')).error, 'only host can start');
  assert((await a.call('game:start')).ok, 'host starts');
  await a.call('retention:submit', { release: [] });
  await b.call('retention:submit', { release: [] });
  await tick();
  // Trade window between retention and the auction
  st = a.last('state');
  assert(st.phase === 'retention' && st.trade && st.trade.open, 'trade window opens after retention');
  const mi = st.teams.find((t) => t.id === 'MI');
  const csk = st.teams.find((t) => t.id === 'CSK');
  const pv = await a.call('trade:preview', { to: 'CSK', give: [mi.squad[0].pid], get: [csk.squad[0].pid], cash: 0 });
  assert(pv.ok && (pv.fair || pv.error), 'trade preview works');
  assert((await a.call('trade:propose', { to: 'MI', give: [mi.squad[0].pid] })).error, 'cannot trade with yourself');
  assert((await a.call('trade:propose', { to: 'CSK', give: [], get: [] })).error, 'empty trade rejected');
  assert((await b.call('trade:end')).error, 'only the host can end the trade window');
  assert((await a.call('retention:submit', { release: [] })).error, 'retentions locked during the trade window');
  // MI sells its cheapest player to CSK for a cash price the league office accepts.
  const cheap = mi.squad.slice().sort((x, y) => x.price - y.price)[0];
  const pv2 = await a.call('trade:preview', { to: 'CSK', give: [cheap.pid], get: [], cash: 0 });
  const cash = pv2.fair ? -Math.max(0, Math.round(-pv2.fair.gain / 5) * 5) : 0;
  const prop = await a.call('trade:propose', { to: 'CSK', give: [cheap.pid], get: [], cash });
  if (prop.ok) {
    assert((await a.call('trade:respond', { id: prop.id, accept: true })).error, 'proposer cannot accept own offer');
    const acc = await b.call('trade:respond', { id: prop.id, accept: true });
    await tick();
    st = a.last('state');
    if (acc.ok) {
      assert(st.teams.find((t) => t.id === 'CSK').squad.some((s) => s.pid === cheap.pid && s.traded), 'traded player moved to CSK');
      assert(st.teams.find((t) => t.id === 'MI').trades === 1, 'trade counted');
    } else console.log('note - trade not accepted:', acc.error);
  } else console.log('note - proposal rejected by rules:', prop.error);
  assert((await a.call('trade:done', {})).ok, 'MI done trading');
  assert((await b.call('trade:done', {})).ok, 'CSK done trading');
  await tick(1700);
  st = a.last('state');
  assert(st.phase === 'auction' && st.lot && !st.trade.open, 'auction running with a lot after the trade window');
  // Bid as the friend
  const bidRes = await b.call('bid', {});
  assert(bidRes.ok || /already|afford|Squad|Overseas/.test(bidRes.error), `friend bid handled (${bidRes.ok ? 'ok' : bidRes.error})`);
  const skipRes = await a.call('lot:skip', {});
  assert(skipRes.ok || /No player|paused/.test(skipRes.error), `skip handled (${skipRes.ok ? (skipRes.fastForwarded ? 'fast-forwarded' : 'ok') : skipRes.error})`);
  assert((await b.call('trade:propose', { to: 'MI', give: [] })).error, 'no trading once the auction has started');
  assert((await b.call('coach:hire', { coachId: cat.pool[0].id })).error, 'coaches cannot be hired during the auction');
  assert((await b.call('coach:lock', {})).error, 'coach lock rejected outside the coaching phase');
  assert((await a.call('coach:force')).error, 'coach force rejected outside the coaching phase');
  assert((await b.call('xi:submit', { ids: [] })).error, 'XI submit rejected outside the XI phase');
  assert((await b.call('results:resim')).error, 'results cannot be re-simulated mid-auction');
  // Disconnect + reconnect with token keeps the seat
  b.emit = FakeSocket.prototype.emit; EventEmitter.prototype.emit.call(b, 'disconnect');
  await tick();
  st = a.last('state');
  assert(st.teams.find((t) => t.id === 'CSK').controlledBy === 'ai', 'AI takes over disconnected team');
  const b2 = connect('b2');
  const r3 = await b2.call('room:join', { code: r1.code, token: r2.token, name: 'Rohan' });
  assert(r3.seatId === r2.seatId, 'rejoin restores the same seat');
  await tick();
  st = a.last('state');
  assert(st.teams.find((t) => t.id === 'CSK').controlledBy === 'human', 'control returns on reconnect');
  assert((await b2.call('host:pause')).error, 'non-host cannot pause');
  assert((await a.call('host:pause')).ok, 'host pauses');
  await tick(); assert(a.last('state').paused, 'paused state broadcast');
  assert((await a.call('host:resume')).ok, 'host resumes');
  await a.call('react', { emoji: '🔥' });
  assert(b2.inbox.some(([e, p]) => e === 'event' && p.type === 'reaction'), 'reactions broadcast');
  await a.call('chat', { text: 'gg' });
  await tick(); assert(b2.last('state').chat.at(-1).text === 'gg', 'chat works');
  console.log('\nSocket wiring checks passed');
  process.exit(0);
})();
