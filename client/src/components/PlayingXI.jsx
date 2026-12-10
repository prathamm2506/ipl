import React, { useEffect, useMemo, useState } from 'react';
import { useGame, TopBar, TeamChip, RoleTag, Countdown } from './ui.jsx';
import { cls, FLAGS, ROLE_SHORT } from '../util.js';
import { validateXI, evaluateXI, battingOrder, gradeOf, isBowlingOption, GROUNDS, HOME_ADVANTAGE, groundOf, groundLabel, isGround, homeGroundOf, impactOptions, validateExtras, autoExtras } from '../xi.js';
import '../chat-xi.css';
const ROLE_ORDER = ['WK', 'BAT', 'AR', 'PACE', 'SPIN'];
const ROLE_TITLE = { WK: 'Wicketkeepers', BAT: 'Batters', AR: 'All-rounders', PACE: 'Fast bowlers', SPIN: 'Spinners' };
const storeKey = (code, teamId) => `ipl-xi-${code}-${teamId}`;
const extrasKey = (code, teamId) => `ipl-xi-extras-${code}-${teamId}`;
const signed = (x) => `${x > 0 ? '+' : ''}${(Number.isFinite(x) ? x : 0).toFixed(1)}`;
function loadPicks(code, teamId, squadIds) {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey(code, teamId)) || '[]');
    const inSquad = new Set(squadIds);
    return Array.isArray(saved) ? saved.filter((id) => inSquad.has(id)) : [];
  } catch { return []; }
}
/** Captain / Impact Player / home ground saved for this room + team. */
function loadExtras(code, teamId, defaultGround) {
  try {
    const x = JSON.parse(localStorage.getItem(extrasKey(code, teamId)) || '{}') || {};
    return { captain: x.captain ?? null, impact: x.impact ?? null, ground: isGround(x.ground) ? x.ground : defaultGround };
  } catch { return { captain: null, impact: null, ground: defaultGround }; }
}
export function Meter({ label, value, max = 95, min = 50 }) {
  const v = Number.isFinite(value) ? value : 0;
  const pct = Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
  return (
    <div className="meter">
      <span>{label}</span>
      <div className="rbar"><i style={{ width: `${pct}%` }} /></div>
      <b>{v.toFixed(1)}</b>
    </div>
  );
}
function Rule({ ok, children }) {
  return <li className={cls('rule', ok ? 'rule-ok' : 'rule-bad')}>{ok ? '✅' : '⬜'} {children}</li>;
}
function XIList({ ids, players, captain, impact, onCaptain }) {
  return (
    <>
      <ol className={cls('xi-order', onCaptain && 'xi-order-pick')}>
        {battingOrder(ids, players).map((id) => {
          const p = players[id];
          const isC = captain === id;
          return (
            <li key={id} className={cls(isC && 'is-captain')}>
              <RoleTag role={p.role} /> <span className="xi-name">{p.name}</span>
              {isC && <em className="tag tag-c" title="Captain">C</em>}
              {p.overseas && <span className="xi-os" title="Overseas">✈</span>}
              <span className="prating">{p.rating}</span>
              {onCaptain && (
                <button type="button" className={cls('cap-btn', isC && 'on')} onClick={() => onCaptain(id)} aria-pressed={isC} title={`Make ${p.name} captain`}>
                  {isC ? '★ Captain' : 'Make C'}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {impact != null && players[impact] && (
        <div className="xi-impact">
          <em className="tag tag-ip">IP</em> Impact Player: <RoleTag role={players[impact].role} /> <b>{players[impact].name}</b>
          {players[impact].overseas && <span className="xi-os" title="Overseas">✈</span>} <span className="prating">{players[impact].rating}</span>
        </div>
      )}
    </>
  );
}
/** Captain / Impact Player / ground bonus chips. */
function BonusChips({ ev, homeEdge, ground }) {
  return (
    <div className="bonus-chips">
      <span className={cls('bonus-chip', ev.captainBonus < 0 && 'neg')} title="Captaincy: class, experience, international pedigree">🧢 Captain {signed(ev.captainBonus)}</span>
      <span className="bonus-chip" title="Impact Player: extra batter or bowler for one innings">⚡ Impact {signed(ev.impactBonus)}</span>
      <span className={cls('bonus-chip', homeEdge < 0 && 'neg')} title={`Normal conditions at ${ground.name} + home advantage`}>🏟️ At home {signed(homeEdge)}</span>
    </div>
  );
}
function Picker({ team, players, code, onLocked }) {
  const { act } = useGame();
  const squadIds = useMemo(() => team.squad.map((s) => s.pid), [team.squad]);
  const req = team.xiReq || { size: 11, maxOverseas: 4, wk: true, bowl: 5 };
  const defaultGround = team.xiSuggestedExtras?.ground || homeGroundOf(team.id);
  const [picks, setPicks] = useState(() => loadPicks(code, team.id, squadIds));
  const [extra, setExtra] = useState(() => loadExtras(code, team.id, defaultGround));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(storeKey(code, team.id), JSON.stringify(picks)); } catch { /* storage unavailable */ }
  }, [picks, code, team.id]);
  useEffect(() => {
    try { localStorage.setItem(extrasKey(code, team.id), JSON.stringify(extra)); } catch { /* storage unavailable */ }
  }, [extra, code, team.id]);
  const ground = groundOf(isGround(extra.ground) ? extra.ground : defaultGround);
  const benchOpts = useMemo(() => impactOptions(picks, squadIds, players), [picks, squadIds, players]);
  // A captain must be in the XI and the Impact Player must be on the (eligible) bench — otherwise treat as not picked.
  const captain = picks.includes(extra.captain) ? extra.captain : null;
  const impact = benchOpts.includes(extra.impact) ? extra.impact : null;
  const choices = useMemo(() => (picks.length ? benchOpts : [])
    .map((id) => ({ id, p: players[id], gain: evaluateXI(picks, squadIds, players, { ground: ground.id, impact: id }).impactBonus }))
    .sort((a, b) => b.gain - a.gain || b.p.rating - a.p.rating), [picks, benchOpts, squadIds, players, ground.id]);
  const errors = [...validateXI(picks, squadIds, players, req), ...validateExtras(picks, squadIds, players, { captain, impact, ground: ground.id })];
  const ev = evaluateXI(picks, squadIds, players, { captain, impact });
  const evHome = evaluateXI(picks, squadIds, players, { captain, impact, ground: ground.id });
  const homeRating = evHome.overall + HOME_ADVANTAGE;
  const os = picks.filter((id) => players[id]?.overseas).length;
  const bowl = picks.filter((id) => isBowlingOption(players[id])).length;
  const hasWK = picks.some((id) => players[id]?.role === 'WK');
  const full = picks.length >= req.size;
  const toggle = (id) => setPicks((cur) => {
    if (cur.includes(id)) return cur.filter((x) => x !== id);
    if (cur.length >= req.size) return cur;
    if (players[id].overseas && cur.filter((x) => players[x].overseas).length >= req.maxOverseas) return cur;
    return [...cur, id];
  });
  const setCaptain = (id) => setExtra((x) => ({ ...x, captain: x.captain === id ? null : id }));
  const suggestExtras = (ids) => {
    const s = autoExtras(ids, squadIds, players, ground.id);
    setExtra((x) => ({ ...x, captain: s.captain, impact: s.impact }));
  };
  const autoPick = () => {
    const ids = (team.xiSuggested || []).slice();
    setPicks(ids);
    suggestExtras(ids);
  };
  const groups = ROLE_ORDER.map((r) => [r, squadIds.map((id) => players[id]).filter((p) => p && p.role === r).sort((a, b) => b.rating - a.rating)]);
  const lock = async () => {
    setBusy(true);
    const res = await act('xi:submit', { ids: picks, captain, impact, ground: ground.id });
    setBusy(false);
    if (res?.ok) onLocked();
  };
  return (
    <div className="xi-grid">
      <section className="card">
        <h2>Pick your Playing XI</h2>
        <p className="sub">Exactly {req.size} players · max {req.maxOverseas} overseas{req.wk ? ' · at least 1 wicketkeeper' : ''} · at least {req.bowl} bowling options (AR / pace / spin). Then name a captain, an Impact Player and your home ground.</p>
        <div className="row gap wrap">
          <button type="button" className="btn btn-sm btn-primary" onClick={autoPick}>⚡ Auto-pick best XI</button>
          <button type="button" className="btn btn-sm" onClick={() => suggestExtras(picks)} disabled={!picks.length}>🧢 Suggest captain & Impact Player</button>
          <button type="button" className="btn btn-sm" onClick={() => setPicks([])} disabled={!picks.length}>Clear</button>
        </div>
        {groups.map(([role, list]) => list.length > 0 && (
          <div key={role} className="xi-group">
            <h4>{ROLE_TITLE[role]} <small>({list.length})</small></h4>
            {list.map((p) => {
              const on = picks.includes(p.id);
              const blocked = !on && (full || (p.overseas && os >= req.maxOverseas));
              return (
                <button type="button" key={p.id} className={cls('xi-row', on && 'on', blocked && 'blocked')}
                  onClick={() => toggle(p.id)} disabled={blocked} aria-pressed={on}>
                  <span className="xi-check" aria-hidden>{on ? '✓' : ''}</span>
                  <RoleTag role={p.role} />
                  <span className="xi-name">
                    {p.name}
                    {p.id === captain && <em className="tag tag-c" title="Captain">C</em>}
                    {p.id === impact && <em className="tag tag-ip" title="Impact Player">IP</em>}
                  </span>
                  <span className="xi-meta">{FLAGS[p.nat] || p.nat}{p.overseas ? ' ✈ overseas' : ''} · {p.age}y</span>
                  <span className="prating">{p.rating}</span>
                </button>
              );
            })}
          </div>
        ))}
      </section>
      <aside className="card sticky xi-summary">
        <h3><TeamChip team={team} /> Your XI <span className="mono">({picks.length}/{req.size})</span></h3>
        <ul className="rules">
          <Rule ok={picks.length === req.size}>{picks.length}/{req.size} players</Rule>
          <Rule ok={os <= req.maxOverseas}>{os}/{req.maxOverseas} overseas</Rule>
          {req.wk && <Rule ok={hasWK}>Wicketkeeper</Rule>}
          <Rule ok={bowl >= req.bowl}>{bowl}/{req.bowl} bowling options</Rule>
          <Rule ok={captain != null}>Captain</Rule>
          <Rule ok={impact != null || (picks.length > 0 && !benchOpts.length)}>Impact Player</Rule>
        </ul>
        <div className="xi-extras">
          <label className="xi-field">
            <span>🏟️ Home ground</span>
            <select value={ground.id} onChange={(e) => setExtra((x) => ({ ...x, ground: e.target.value }))}>
              {GROUNDS.map((g) => (
                <option key={g.id} value={g.id}>{g.name}, {g.city}{g.home === team.id ? ' — your home' : g.home ? ` (${g.home})` : ''}</option>
              ))}
            </select>
            <small><b>{groundLabel(ground)}</b> — {ground.note}. Your league home games are played here.</small>
          </label>
          <div className="xi-field">
            <span>🧢 Captain</span>
            {captain != null
              ? <div className="xi-pick-line"><b>{players[captain].name}</b> <em className="tag tag-c">C</em> <span className="mono">{signed(ev.captainBonus)}</span><button type="button" className="link-btn" onClick={() => setCaptain(captain)}>clear</button></div>
              : <small className="muted">{picks.length ? 'Tap “Make C” next to a player in your XI below.' : 'Pick your XI first.'}</small>}
          </div>
          <label className="xi-field">
            <span>⚡ Impact Player <small className="muted">(from your bench)</small></span>
            <select value={impact ?? ''} disabled={!picks.length || !choices.length}
              onChange={(e) => setExtra((x) => ({ ...x, impact: e.target.value === '' ? null : Number(e.target.value) }))}>
              <option value="">{!picks.length ? 'Pick your XI first' : choices.length ? '— choose a substitute —' : 'No eligible bench players'}</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>{c.p.name} · {ROLE_SHORT[c.p.role]} {c.p.rating}{c.p.overseas ? ' ✈' : ''} · {signed(c.gain)}</option>
              ))}
            </select>
            <small>Comes in for one innings — an extra batter or bowler. Max 4 overseas across XI + Impact Player.</small>
          </label>
        </div>
        <div className="xi-preview">
          <div className="grade" title="Projected team grade">{picks.length ? gradeOf(ev.overall) : '–'}</div>
          <div className="meters">
            <Meter label="Batting" value={ev.bat} />
            <Meter label="Bowling" value={ev.bowl} />
            <Meter label="Overall" value={ev.overall} />
            <Meter label="At home" value={picks.length ? homeRating : 0} />
          </div>
        </div>
        {picks.length > 0 && <BonusChips ev={ev} homeEdge={homeRating - ev.overall} ground={ground} />}
        {picks.length > 0 && ev.notes.length > 0 && <div className="notes">{ev.notes.map((n) => <span key={n} className="note-chip">{n}</span>)}</div>}
        {picks.length > 0 ? <XIList ids={picks} players={players} captain={captain} impact={impact} onCaptain={setCaptain} /> : <p className="empty">Tap players to add them, or use auto-pick.</p>}
        {errors.length > 0 && picks.length > 0 && (
          <ul className="xi-errors" aria-live="polite">{errors.map((e) => <li key={e}>⚠️ {e}</li>)}</ul>
        )}
        <button type="button" className="btn btn-primary btn-block" disabled={errors.length > 0 || busy} onClick={lock}>
          {busy ? 'Locking…' : '🔒 Lock in XI'}
        </button>
        <small className="muted">Line-ups, captains, Impact Players and grounds stay hidden from rivals until everyone has locked in.</small>
      </aside>
    </div>
  );
}
function LockedCard({ team, players, code, onEdit }) {
  const squadIds = team.squad.map((s) => s.pid);
  const defaultGround = team.xiSuggestedExtras?.ground || homeGroundOf(team.id);
  const saved = team.xiAuto ? (team.xiSuggested || []) : loadPicks(code, team.id, squadIds);
  const ex = team.xiAuto ? { ...(team.xiSuggestedExtras || {}), ground: defaultGround } : loadExtras(code, team.id, defaultGround);
  const captain = saved.includes(ex.captain) ? ex.captain : null;
  const impact = ex.impact != null && !saved.includes(ex.impact) ? ex.impact : null;
  const ground = groundOf(ex.ground);
  const ev = evaluateXI(saved, squadIds, players, { captain, impact });
  const homeRating = evaluateXI(saved, squadIds, players, { captain, impact, ground: ground.id }).overall + HOME_ADVANTAGE;
  return (
    <section className="card done-card xi-locked">
      <h2><TeamChip team={team} /> XI locked in {team.xiAuto ? '(auto-picked)' : '✅'}</h2>
      {saved.length > 0 && (
        <div className="xi-preview">
          <div className="grade">{gradeOf(ev.overall)}</div>
          <div className="meters">
            <Meter label="Batting" value={ev.bat} />
            <Meter label="Bowling" value={ev.bowl} />
            <Meter label="Overall" value={ev.overall} />
            <Meter label="At home" value={homeRating} />
          </div>
        </div>
      )}
      {saved.length > 0 && <p className="xi-ground-line">🏟️ Home: <b>{ground.name}, {ground.city}</b> · {groundLabel(ground)}</p>}
      {saved.length > 0 && <BonusChips ev={ev} homeEdge={homeRating - ev.overall} ground={ground} />}
      {saved.length > 0 && <XIList ids={saved} players={players} captain={captain} impact={impact} />}
      <p className="sub">Waiting for the other managers… You can still change your XI, captain, Impact Player and ground until the results are revealed.</p>
      <button type="button" className="btn" onClick={onEdit}>✏️ Edit XI</button>
    </section>
  );
}
function StatusBoard() {
  const { game } = useGame();
  const humans = game.teams.filter((t) => t.ownerId);
  const ai = game.teams.filter((t) => !t.ownerId);
  return (
    <section className="card status-board">
      <h3>Team sheets</h3>
      <ul>
        {humans.map((t) => (
          <li key={t.id}><TeamChip team={t} size="sm" /> {t.ownerName} — {t.xiSubmitted ? (t.xiAuto ? '🤖 auto-picked' : '✅ locked in') : '⏳ picking'}</li>
        ))}
        {ai.map((t) => <li key={t.id} className="muted"><TeamChip team={t} size="sm" /> AI — ✅ locked in</li>)}
      </ul>
    </section>
  );
}
export default function PlayingXI() {
  const { game, catalog, myTeam, me, act } = useGame();
  const [editing, setEditing] = useState(false);
  const players = catalog.players;
  const showPicker = myTeam && (!myTeam.xiSubmitted || editing);
  return (
    <div className="page">
      <TopBar>
        <span className="phase-pill">PLAYING XI</span>
        {me?.isHost && (game.paused
          ? <button type="button" className="btn btn-sm btn-primary" onClick={() => act('host:resume')}>▶ Resume</button>
          : <button type="button" className="btn btn-sm" onClick={() => act('host:pause')}>⏸ Pause</button>)}
        {me?.isHost && (
          <button type="button" className="btn btn-sm" onClick={() => { if (confirm('Reveal results now? Anyone who has not locked in gets their best XI auto-picked.')) act('xi:force'); }}>
            🏁 Reveal results now
          </button>
        )}
      </TopBar>
      <main className="xi-page">
        <section className="card xi-banner">
          <div>
            <h2>🏏 Auction over — name your Playing XI</h2>
            <p className="sub">Every XI is rated on batting, bowling, bench depth, captaincy and the Impact Player. League home games are played at the ground you choose (normal conditions for that venue), then playoffs at a neutral venue crown the champion.</p>
          </div>
          <Countdown deadline={game.deadline} total={game.deadlineTotal} paused={game.paused} pausedRemaining={game.pausedRemaining} label="Team sheets due in" />
        </section>
        {!myTeam && <section className="card"><h2>You're spectating</h2><p>Waiting for the managers to submit their team sheets…</p></section>}
        {showPicker && <Picker key={myTeam.id} team={myTeam} players={players} code={game.code} onLocked={() => setEditing(false)} />}
        {myTeam && !showPicker && <LockedCard team={myTeam} players={players} code={game.code} onEdit={() => setEditing(true)} />}
        <StatusBoard />
      </main>
    </div>
  );
}
