import React, { useEffect, useMemo, useState } from 'react';
import { useGame, TopBar, TeamChip, RoleTag, Countdown } from './ui.jsx';
import { cls, FLAGS } from '../util.js';
import { validateXI, evaluateSquad, withCoaching, battingOrder, gradeOf, isBowlingOption } from '../xi.js';
const ROLE_ORDER = ['WK', 'BAT', 'AR', 'PACE', 'SPIN'];
const ROLE_TITLE = { WK: 'Wicketkeepers', BAT: 'Batters', AR: 'All-rounders', PACE: 'Fast bowlers', SPIN: 'Spinners' };
const storeKey = (code, teamId) => `ipl-xi-${code}-${teamId}`;
function loadPicks(code, teamId, squadIds) {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey(code, teamId)) || '[]');
    const inSquad = new Set(squadIds);
    return Array.isArray(saved) ? saved.filter((id) => inSquad.has(id)) : [];
  } catch { return []; }
}
/** Season rating of an XI: all 18 players of the season squad (XI + 7 reserves) plus the coaching staff. */
function seasonRating(ids, squadIds, players, team) {
  const ev = evaluateSquad(ids, squadIds, players);
  return ids.length ? withCoaching(ev, team.coachEffect) : { ...ev, coach: 0 };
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
function XIList({ ids, players }) {
  return (
    <ol className="xi-order">
      {battingOrder(ids, players).map((id) => {
        const p = players[id];
        return (
          <li key={id}>
            <RoleTag role={p.role} /> <span className="xi-name">{p.name}</span>
            {p.overseas && <span className="xi-os" title="Overseas">✈</span>}
            <span className="prating">{p.rating}</span>
          </li>
        );
      })}
    </ol>
  );
}
/** XI vs reserves vs coaching split of the season rating. */
function Breakdown({ ev }) {
  return (
    <p className="xi-breakdown mono">
      XI {ev.xiOverall} · reserves {ev.bench} · staff +{ev.coach ?? 0}
    </p>
  );
}
function Picker({ team, players, code, onLocked }) {
  const { act } = useGame();
  const squadIds = useMemo(() => team.squad.map((s) => s.pid), [team.squad]);
  const req = team.xiReq || { size: 11, maxOverseas: 4, wk: true, bowl: 5 };
  const [picks, setPicks] = useState(() => loadPicks(code, team.id, squadIds));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(storeKey(code, team.id), JSON.stringify(picks)); } catch { /* storage unavailable */ }
  }, [picks, code, team.id]);
  const errors = validateXI(picks, squadIds, players, req);
  const ev = seasonRating(picks, squadIds, players, team);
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
  const groups = ROLE_ORDER.map((r) => [r, squadIds.map((id) => players[id]).filter((p) => p && p.role === r).sort((a, b) => b.rating - a.rating)]);
  const lock = async () => {
    setBusy(true);
    const res = await act('xi:submit', { ids: picks });
    setBusy(false);
    if (res?.ok) onLocked();
  };
  return (
    <div className="xi-grid">
      <section className="card">
        <h2>Pick your Playing XI</h2>
        <p className="sub">Exactly {req.size} players · max {req.maxOverseas} overseas{req.wk ? ' · at least 1 wicketkeeper' : ''} · at least {req.bowl} bowling options (AR / pace / spin).
          The 7 best players you leave out become your reserves — all 18 count towards the season rating.</p>
        <div className="row gap wrap">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => setPicks((team.xiSuggested || []).slice())}>⚡ Auto-pick best XI</button>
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
                  <span className="xi-name">{p.name}</span>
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
        </ul>
        <div className="xi-preview">
          <div className="grade" title="Projected season grade (18-man squad + coaching staff)">{picks.length ? gradeOf(ev.overall) : '–'}</div>
          <div className="meters">
            <Meter label="Batting" value={ev.bat} />
            <Meter label="Bowling" value={ev.bowl} />
            <Meter label="Overall" value={ev.overall} />
          </div>
        </div>
        {picks.length > 0 && <Breakdown ev={ev} />}
        {picks.length > 0 && ev.notes.length > 0 && <div className="notes">{ev.notes.map((n) => <span key={n} className="note-chip">{n}</span>)}</div>}
        {picks.length > 0 ? <XIList ids={picks} players={players} /> : <p className="empty">Tap players to add them, or use auto-pick.</p>}
        {full && ev.reserves.length > 0 && (
          <>
            <h4 className="xi-reserves-title">Reserves — rest of your 18</h4>
            <XIList ids={ev.reserves} players={players} />
          </>
        )}
        {errors.length > 0 && picks.length > 0 && (
          <ul className="xi-errors" aria-live="polite">{errors.map((e) => <li key={e}>⚠️ {e}</li>)}</ul>
        )}
        <button type="button" className="btn btn-primary btn-block" disabled={errors.length > 0 || busy} onClick={lock}>
          {busy ? 'Locking…' : '🔒 Lock in XI'}
        </button>
        <small className="muted">Line-ups stay hidden from rivals until everyone has locked in.</small>
      </aside>
    </div>
  );
}
function LockedCard({ team, players, code, onEdit }) {
  const squadIds = team.squad.map((s) => s.pid);
  const saved = team.xiAuto ? (team.xiSuggested || []) : loadPicks(code, team.id, squadIds);
  const ev = seasonRating(saved, squadIds, players, team);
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
          </div>
        </div>
      )}
      {saved.length > 0 && <Breakdown ev={ev} />}
      {saved.length > 0 && <XIList ids={saved} players={players} />}
      {saved.length > 0 && ev.reserves.length > 0 && (
        <>
          <h4 className="xi-reserves-title">Reserves — rest of your 18</h4>
          <XIList ids={ev.reserves} players={players} />
        </>
      )}
      <p className="sub">Waiting for the other managers… You can still change your XI until the results are revealed.</p>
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
            <h2>🏏 Coaching staff set — name your Playing XI</h2>
            <p className="sub">Your season rating uses all 18 players of your season squad — the Playing XI (80%) plus the 7 best reserves (20%) —
              and your coaching staff. Then a full season (league + playoffs) is simulated to crown the champion and the player award winners.</p>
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
