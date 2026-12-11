import React, { useEffect, useMemo, useState } from 'react';
import { useGame, TopBar, TeamChip, RoleTag, Countdown, SquadStats } from './ui.jsx';
import { send } from '../socket.js';
import { fmt, cls } from '../util.js';
import '../trade.css';

// Pre-auction trade window. Shown inside the retention phase once every manager has locked in.
// Rules live on the server (server/engine/trade.js); this screen only builds offers and shows results.

const STATUS = { pending: 'Pending', accepted: 'Completed', rejected: 'Rejected', cancelled: 'Cancelled', void: 'Void', expired: 'Expired' };
const names = (ids, P) => ids.map((id) => P[id]?.name).filter(Boolean).join(', ');
const money = (l) => (l < 0 ? `−${fmt(-l)}` : fmt(l));

/** + = good for "me". fair.gain is always from the proposer's point of view. */
function FairMeter({ fair, mine = true }) {
  if (!fair) return null;
  const score = mine ? fair.score : -fair.score;
  const gain = mine ? fair.gain : -fair.gain;
  const pos = Math.max(2, Math.min(98, 50 + score * 32));
  const label = !fair.ok ? 'Too one-sided — the league office will veto it'
    : Math.abs(score) < 0.25 ? 'Fair deal' : score > 0 ? 'Leans your way' : 'Leans their way';
  return (
    <div className={cls('fair', !fair.ok && 'fair-bad')}>
      <div className="fair-bar" aria-hidden><i style={{ left: `${pos}%` }} /></div>
      <div className="fair-text"><b>{label}</b> <span className="muted">· value for you {gain >= 0 ? '+' : '−'}{fmt(Math.abs(gain))}</span></div>
    </div>
  );
}

function PickList({ title, team, picked, onToggle, max, players }) {
  const rows = useMemo(() => (team?.squad || []).map((s) => ({ ...s, p: players[s.pid] })).filter((s) => s.p)
    .sort((a, b) => b.p.rating - a.p.rating), [team, players]);
  return (
    <div className="trade-pick">
      <h4>{title} <small className="muted">{picked.length}/{max}</small></h4>
      {!rows.length && <p className="empty">No players.</p>}
      <div className="trade-list">
        {rows.map((s) => {
          const on = picked.includes(s.pid);
          const blocked = !on && (s.traded || picked.length >= max);
          return (
            <button type="button" key={s.pid} className={cls('trade-row', on && 'on', blocked && 'dim')} disabled={blocked}
              onClick={() => onToggle(s.pid)} title={s.traded ? 'Already traded in this window' : s.p.name}>
              <RoleTag role={s.p.role} />
              <span className="tr-name">{s.p.name}{s.p.overseas ? ' ✈' : ''}</span>
              <span className="prating">{s.p.rating}</span>
              <span className="tr-price">{fmt(s.price)}</span>
              {s.traded && <em className="tag">TRD</em>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Builder({ preset }) {
  const { game, catalog, myTeam } = useGame();
  const P = catalog.players;
  const T = game.trade;
  const others = game.teams.filter((t) => t.id !== myTeam.id);
  const [to, setTo] = useState(null);
  const [give, setGive] = useState([]);
  const [get, setGet] = useState([]);
  const [cashAmt, setCashAmt] = useState(0);   // lakhs, always >= 0
  const [payer, setPayer] = useState('me');    // who pays the cash
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const partner = others.find((t) => t.id === to) || null;
  const cash = payer === 'me' ? cashAmt : -cashAmt;
  const myLeft = T.maxTrades - (myTeam.trades || 0);

  useEffect(() => {
    if (!preset) return;
    setTo(preset.to); setGive(preset.give); setGet(preset.get);
    setPayer(preset.cash >= 0 ? 'me' : 'them'); setCashAmt(Math.abs(preset.cash)); setMsg(null);
  }, [preset]);
  // Drop picks that are no longer in the squads (another trade went through).
  const mineKey = myTeam.squad.map((s) => s.pid).join(',');
  const theirKey = (partner?.squad || []).map((s) => s.pid).join(',');
  useEffect(() => { setGive((g) => g.filter((id) => myTeam.squad.some((s) => s.pid === id))); }, [mineKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setGet((g) => g.filter((id) => partner?.squad.some((s) => s.pid === id))); }, [theirKey, to]); // eslint-disable-line react-hooks/exhaustive-deps
  // Live rule + fairness check from the server.
  const key = `${to}|${give.join(',')}|${get.join(',')}|${cash}|${T.history.length}`;
  useEffect(() => {
    if (!to || (!give.length && !get.length)) { setPreview(null); return undefined; }
    let live = true;
    const h = setTimeout(async () => { const r = await send('trade:preview', { to, give, get, cash }); if (live) setPreview(r); }, 220);
    return () => { live = false; clearTimeout(h); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (setter, max) => (id) => setter((l) => (l.includes(id) ? l.filter((x) => x !== id) : l.length >= max ? l : [...l, id]));
  const pickPartner = (id) => { setTo(id); setGet([]); setMsg(null); };
  const reset = () => { setGive([]); setGet([]); setCashAmt(0); setPayer('me'); setPreview(null); };
  const propose = async () => {
    setBusy(true);
    const r = await send('trade:propose', { to, give, get, cash });
    setBusy(false);
    if (r.error) { setMsg({ bad: true, text: r.error }); return; }
    setMsg({ bad: false, text: partner?.ownerId ? `Offer sent to ${to} — waiting for ${partner.ownerName}.` : `Offer sent — ${to}'s AI is thinking…` });
    reset();
  };
  const setCash = (v) => {
    const n = Math.round((Number(v) || 0) / 5) * 5;
    setCashAmt(Math.max(0, Math.min(T.maxCash, n)));
  };
  const after = preview?.after;
  const canSend = !!to && (give.length || get.length) && preview?.valid && !busy && myLeft > 0;

  return (
    <section className="card trade-builder">
      <h2>🔁 Build a trade</h2>
      {myLeft <= 0 && <p className="error">You have used all {T.maxTrades} trades.</p>}
      <div className="trade-partners" role="group" aria-label="Trade partner">
        {others.map((t) => {
          const full = (t.trades || 0) >= T.maxTrades;
          return (
            <button type="button" key={t.id} className={cls('partner', to === t.id && 'on', full && 'dim')} disabled={full}
              onClick={() => pickPartner(t.id)} title={`${t.name} · ${t.ownerName ? `👤 ${t.ownerName}` : '🤖 AI'} · trades ${t.trades || 0}/${T.maxTrades}`}>
              <TeamChip team={t} size="sm" />
              <small>{t.ownerName ? '👤' : '🤖'} {t.trades || 0}/{T.maxTrades}</small>
            </button>
          );
        })}
      </div>
      {!partner && <p className="sub">Pick a franchise to trade with. Swap up to {T.maxPerSide} players each way, buy or sell players for cash, or mix both.</p>}
      {partner && (
        <>
          <div className="trade-cols">
            <PickList title={`You give (${myTeam.id})`} team={myTeam} picked={give} onToggle={toggle(setGive, T.maxPerSide)} max={T.maxPerSide} players={P} />
            <PickList title={`You get (${partner.id})`} team={partner} picked={get} onToggle={toggle(setGet, T.maxPerSide)} max={T.maxPerSide} players={P} />
          </div>
          <div className="trade-cash">
            <span className="tc-label">Cash</span>
            <div className="seg" role="group" aria-label="Who pays">
              <button type="button" className={cls('btn btn-sm', payer === 'me' && 'btn-primary')} onClick={() => setPayer('me')}>You pay</button>
              <button type="button" className={cls('btn btn-sm', payer === 'them' && 'btn-primary')} onClick={() => setPayer('them')}>{partner.id} pays</button>
            </div>
            <input type="range" min="0" max={T.maxCash} step="25" value={cashAmt} onChange={(e) => setCash(e.target.value)} aria-label="Cash amount" />
            <input type="number" className="tc-num" min="0" max={T.maxCash} step="5" value={cashAmt} onChange={(e) => setCash(e.target.value)} aria-label="Cash in lakhs" />
            <b className="mono">{fmt(cashAmt)}</b>
          </div>
          {preview && (
            <div className="trade-preview">
              <FairMeter fair={preview.fair} />
              {after && (
                <dl className="kv trade-after">
                  <dt>Your purse after</dt><dd>{money(after.from.purse)}</dd>
                  <dt>Your squad after</dt><dd>{after.from.size} · ✈ {after.from.os}/8</dd>
                  <dt>{partner.id} purse after</dt><dd>{money(after.to.purse)}</dd>
                </dl>
              )}
              {preview.error && <p className="error">{preview.error}</p>}
            </div>
          )}
          <div className="row gap">
            <button type="button" className="btn btn-primary" disabled={!canSend} onClick={propose}>{busy ? 'Sending…' : `Send offer to ${partner.id}`}</button>
            <button type="button" className="btn" onClick={reset}>Clear</button>
          </div>
        </>
      )}
      {msg && <p className={msg.bad ? 'error' : 'trade-ok'} aria-live="polite">{msg.text}</p>}
    </section>
  );
}

function OfferCard({ o, onCounter }) {
  const { game, catalog, myTeam } = useGame();
  const P = catalog.players;
  const teams = Object.fromEntries(game.teams.map((t) => [t.id, t]));
  const mineIsFrom = o.from === myTeam.id;
  const other = teams[mineIsFrom ? o.to : o.from];
  const iGive = mineIsFrom ? o.give : o.get;
  const iGet = mineIsFrom ? o.get : o.give;
  const iPay = mineIsFrom ? o.cash : -o.cash;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const run = async (ev, payload) => { setBusy(true); setErr(null); const r = await send(ev, payload); setBusy(false); if (r.error) setErr(r.error); };
  return (
    <div className={cls('offer', `offer-${o.status}`)}>
      <div className="offer-head">
        <span>{mineIsFrom ? 'To' : 'From'}</span> <TeamChip team={other} size="sm" />
        <small className="muted">{other?.ownerName ? `👤 ${other.ownerName}` : '🤖 AI'}</small>
        <em className={cls('tag', `st-${o.status}`)}>{STATUS[o.status]}</em>
      </div>
      <div className="offer-body">
        <div><small>You give</small><b>{names(iGive, P) || '—'}</b>{iPay > 0 && <span className="cash">+ {fmt(iPay)}</span>}</div>
        <div><small>You get</small><b>{names(iGet, P) || '—'}</b>{iPay < 0 && <span className="cash">+ {fmt(-iPay)}</span>}</div>
      </div>
      {o.status === 'pending' && <FairMeter fair={o.fair} mine={mineIsFrom} />}
      {o.note && <p className="offer-note">{o.note}</p>}
      {err && <p className="error">{err}</p>}
      <div className="row gap">
        {o.status === 'pending' && !mineIsFrom && (
          <>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => run('trade:respond', { id: o.id, accept: true })}>Accept</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run('trade:respond', { id: o.id, accept: false })}>Reject</button>
            <button type="button" className="btn btn-sm" disabled={busy}
              onClick={() => onCounter({ to: o.from, give: o.get.slice(), get: o.give.slice(), cash: -o.cash })}>Counter…</button>
          </>
        )}
        {o.status === 'pending' && mineIsFrom && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run('trade:cancel', { id: o.id })}>Cancel offer</button>
        )}
        {o.status === 'rejected' && mineIsFrom && o.counter != null && (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => onCounter({ to: o.to, give: o.give.slice(), get: o.get.slice(), cash: o.counter })}>
            Re-offer with {o.counter >= 0 ? `you paying ${fmt(o.counter)}` : `them paying ${fmt(-o.counter)}`}
          </button>
        )}
      </div>
    </div>
  );
}

function Inbox({ onCounter }) {
  const { game, myTeam } = useGame();
  const mine = (game.trade.offers || []).filter((o) => o.from === myTeam.id || o.to === myTeam.id).slice().reverse();
  const incoming = mine.filter((o) => o.status === 'pending' && o.to === myTeam.id);
  const outgoing = mine.filter((o) => o.status === 'pending' && o.from === myTeam.id);
  const recent = mine.filter((o) => o.status !== 'pending').slice(0, 8);
  return (
    <aside className="card trade-inbox">
      <h3>📥 Offers for you {incoming.length > 0 && <span className="badge">{incoming.length}</span>}</h3>
      {!incoming.length && <p className="empty">No offers yet — AI franchises may come knocking.</p>}
      {incoming.map((o) => <OfferCard key={o.id} o={o} onCounter={onCounter} />)}
      <h3>📤 Your open offers <small className="muted">{outgoing.length}/{game.trade.maxOpen}</small></h3>
      {!outgoing.length && <p className="empty">None.</p>}
      {outgoing.map((o) => <OfferCard key={o.id} o={o} onCounter={onCounter} />)}
      {recent.length > 0 && (
        <>
          <h3>🗂 Recent</h3>
          {recent.map((o) => <OfferCard key={o.id} o={o} onCounter={onCounter} />)}
        </>
      )}
    </aside>
  );
}

function Ticker() {
  const { game, catalog } = useGame();
  const P = catalog.players;
  const teams = Object.fromEntries(game.teams.map((t) => [t.id, t]));
  const list = (game.trade.history || []).slice().reverse();
  const side = (ids, cash) => [ids.length ? names(ids, P) : null, cash > 0 ? fmt(cash) : null].filter(Boolean).join(' + ') || 'nothing';
  return (
    <section className="card trade-ticker">
      <h3>🤝 Completed trades <small className="muted">{list.length}</small></h3>
      {!list.length && <p className="empty">No trades yet.</p>}
      <ul>
        {list.map((h) => (
          <li key={h.id}>
            <TeamChip team={teams[h.from]} size="sm" /> <span>{side(h.give, h.cash)}</span>
            <span className="arrow" aria-hidden>⇄</span>
            <TeamChip team={teams[h.to]} size="sm" /> <span>{side(h.get, -h.cash)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function TradeDesk() {
  const { game, myTeam, me } = useGame();
  const [preset, setPreset] = useState(null);
  const [busy, setBusy] = useState(false);
  const T = game.trade;
  const mega = game.settings.mode === 'mega';
  const humans = game.teams.filter((t) => t.ownerId);
  const toggleDone = async () => { setBusy(true); await send('trade:done', { done: !myTeam.tradeDone }); setBusy(false); };
  const endNow = async () => { if (confirm('Close the trade window and start the auction now?')) await send('trade:end'); };
  const counter = (deal) => { setPreset({ ...deal, n: Date.now() }); window.scrollTo?.({ top: 0, behavior: 'smooth' }); };
  return (
    <div className="page">
      <TopBar>
        <span className="phase-pill">TRADE WINDOW · {mega ? 'MEGA 2025' : 'MINI 2026'}</span>
        <Countdown deadline={game.deadline} total={game.deadlineTotal} paused={game.paused} pausedRemaining={game.pausedRemaining} label="Trades close" />
      </TopBar>
      <main className="trade-page">
        <section className="card trade-head">
          <div>
            <h2>Trade window — before the auction</h2>
            <p className="sub">Swap players, or buy and sell them for cash. Salaries move with the players. Max {T.maxTrades} trades per team, max {fmt(T.maxCash)} cash per deal,
              and a player can only be traded once. The league office vetoes one-sided deals. AI franchises trade too — with you and with each other.</p>
            <div className="trade-ready">
              {humans.map((t) => (
                <span key={t.id} className="ready-chip"><TeamChip team={t} size="sm" /> {t.ownerName} · {t.trades || 0}/{T.maxTrades} {t.tradeDone ? '✅' : '⏳'}</span>
              ))}
            </div>
          </div>
          <div className="trade-actions">
            {myTeam && <SquadStats team={myTeam} />}
            {myTeam && <p className="mono">Purse {fmt(myTeam.purse)} · trades {myTeam.trades || 0}/{T.maxTrades}</p>}
            {myTeam && (
              <button type="button" className={cls('btn btn-block', !myTeam.tradeDone && 'btn-primary')} disabled={busy} onClick={toggleDone}>
                {myTeam.tradeDone ? 'Waiting for others… (undo)' : "I'm done trading"}
              </button>
            )}
            {me?.isHost && <button type="button" className="btn btn-block" onClick={endNow}>Host: end window & start auction</button>}
          </div>
        </section>
        {myTeam ? (
          <>
            <Builder preset={preset} />
            <Inbox onCounter={counter} />
          </>
        ) : (
          <section className="card"><h2>You're spectating</h2><p>Managers are trading — the auction starts when the window closes.</p></section>
        )}
        <Ticker />
      </main>
    </div>
  );
}
