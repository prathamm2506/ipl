import React, { useMemo, useState } from 'react';
import { useGame, TopBar, TeamChip, Countdown } from './ui.jsx';
import { fmt, cls, FLAGS } from '../util.js';
import '../staff.css';
// Coaching-staff window: after the auction, before the Playing XI. Every franchise hires 4 coaches
// (head, batting, bowling, fielding) from a pool of retired players, paid from a separate ₹20 Cr budget.
// Rules live on the server (server/engine/coaches.js); this screen only sends hire / release / lock requests.
const BOOST_FLOOR = 70;
const boostText = (c, role) => {
  if (!role) return '';
  const v = Math.max(0, c.rating - BOOST_FLOOR) * role.boost;
  return `+${v.toFixed(1)} ${role.key === 'BAT' ? 'batting' : role.key === 'BOWL' ? 'bowling' : 'overall'}`;
};
function StaffCard({ team, coachCat, byId, busy, run }) {
  const roles = coachCat.roles;
  const locked = !!team.coachDone;
  const filled = roles.filter((r) => team.coaches?.[r.key] != null).length;
  const spent = coachCat.budget - team.coachBudget;
  const eff = team.coachEffect || { total: 0, bat: 0, bowl: 0, head: 0, field: 0 };
  return (
    <aside className="card sticky staff-card">
      <h3><TeamChip team={team} /> Your coaching staff <span className="mono">({filled}/{roles.length})</span></h3>
      <div className="staff-budget">
        <div className="sb-bar" aria-hidden><i style={{ width: `${Math.min(100, (spent / coachCat.budget) * 100)}%` }} /></div>
        <p className="mono">Spent {fmt(spent)} · left <b>{fmt(team.coachBudget)}</b> of {fmt(coachCat.budget)}</p>
        <small className="muted">Separate staff budget — your auction purse is not touched.</small>
      </div>
      <ul className="staff-slots">
        {roles.map((r) => {
          const c = byId[team.coaches?.[r.key]];
          const max = team.coachMax?.[r.key];
          return (
            <li key={r.key} className={cls('staff-slot', c ? 'filled' : 'vacant')}>
              <span className="ss-icon" aria-hidden>{r.icon}</span>
              <div className="ss-main">
                <small>{r.label}</small>
                {c ? (
                  <b>{c.name} <span className="ss-flag">{FLAGS[c.nat] || c.nat}</span></b>
                ) : (
                  <b className="muted">Vacant{max != null ? ` — you can spend up to ${fmt(max)}` : ''}</b>
                )}
                {c && <span className="ss-meta">Rated {c.rating} · {fmt(c.fee)} · {boostText(c, r)}</span>}
              </div>
              {c && !locked && (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => run('coach:release', { role: r.key })}>Release</button>
              )}
            </li>
          );
        })}
      </ul>
      <dl className="kv">
        <dt>Season boost</dt><dd><b>+{eff.total}</b> overall</dd>
        <dt>Batting / bowling</dt><dd>+{eff.bat} / +{eff.bowl}</dd>
      </dl>
      {!locked && filled < roles.length && (
        <button type="button" className="btn btn-block" disabled={busy} onClick={() => run('coach:auto')}>⚡ Auto-fill the rest</button>
      )}
      {!locked ? (
        <button type="button" className="btn btn-primary btn-block" disabled={busy || filled < roles.length} onClick={() => run('coach:lock', { done: true })}>
          🔒 Lock in staff
        </button>
      ) : (
        <button type="button" className="btn btn-block" disabled={busy} onClick={() => run('coach:lock', { done: false })}>✏️ Unlock to change</button>
      )}
      <small className="muted">
        You must always keep enough to fill your remaining roles, so a big name may only become affordable once other franchises have hired.
        Anything left empty when time runs out is auto-filled.
      </small>
    </aside>
  );
}
function StatusBoard({ coachCat }) {
  const { game } = useGame();
  const total = coachCat.roles.length;
  const count = (t) => coachCat.roles.filter((r) => t.coaches?.[r.key] != null).length;
  return (
    <section className="card status-board">
      <h3>Staff rooms</h3>
      <ul>
        {game.teams.map((t) => (
          <li key={t.id} className={cls(!t.ownerId && 'muted')}>
            <TeamChip team={t} size="sm" /> {t.ownerId ? t.ownerName : 'AI'} — {count(t)}/{total} hired
            {t.ownerId && (t.coachDone ? ' · ✅ locked in' : ' · ⏳ hiring')}
          </li>
        ))}
      </ul>
    </section>
  );
}
export default function Coaches() {
  const { game, catalog, myTeam, me, act } = useGame();
  const coachCat = catalog.coaches || { budget: 2000, roles: [], pool: [] };
  const [tab, setTab] = useState(coachCat.roles[0]?.key || 'HEAD');
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => Object.fromEntries(coachCat.pool.map((c) => [c.id, c])), [coachCat.pool]);
  const roleOf = useMemo(() => Object.fromEntries(coachCat.roles.map((r) => [r.key, r])), [coachCat.roles]);
  const takenBy = useMemo(() => {
    const m = {};
    for (const t of game.teams) for (const id of Object.values(t.coaches || {})) if (id != null) m[id] = t;
    return m;
  }, [game.teams]);
  const run = async (event, payload) => { setBusy(true); await act(event, payload); setBusy(false); };
  const list = coachCat.pool.filter((c) => c.role === tab).slice().sort((a, b) => b.rating - a.rating || b.fee - a.fee);
  const role = roleOf[tab];
  const whyNot = (c) => {
    if (!myTeam) return 'Spectating';
    if (game.paused) return 'Paused';
    if (myTeam.coachDone) return 'Staff locked in';
    if (myTeam.coaches?.[c.role] != null) return `You already have a ${roleOf[c.role]?.label.toLowerCase()}`;
    if (c.fee > myTeam.coachBudget) return 'Not enough staff budget';
    const max = myTeam.coachMax?.[c.role];
    if (max != null && c.fee > max) return `Keep enough for your other roles — max ${fmt(max)} right now`;
    return null;
  };
  return (
    <div className="page">
      <TopBar>
        <span className="phase-pill">COACHING STAFF</span>
        {me?.isHost && (game.paused
          ? <button type="button" className="btn btn-sm btn-primary" onClick={() => act('host:resume')}>▶ Resume</button>
          : <button type="button" className="btn btn-sm" onClick={() => act('host:pause')}>⏸ Pause</button>)}
        {me?.isHost && (
          <button type="button" className="btn btn-sm" onClick={() => { if (confirm('Move on to the Playing XI now? Empty coaching roles are auto-filled.')) act('coach:force'); }}>
            ⏭ Go to Playing XI
          </button>
        )}
      </TopBar>
      <main className="staff-page">
        <section className="card staff-banner">
          <div>
            <h2>🧢 Hire your coaching staff</h2>
            <p className="sub">
              Pick a head coach, batting coach, bowling coach and fielding coach from a pool of retired legends — {fmt(coachCat.budget)} extra budget per franchise.
              Each coach can join only one franchise. Better coaches lift your season rating: head &amp; fielding coach boost the overall rating,
              the batting and bowling coach boost batting and bowling.
            </p>
          </div>
          <Countdown deadline={game.deadline} total={game.deadlineTotal} paused={game.paused} pausedRemaining={game.pausedRemaining} label="Staff deadline" />
        </section>
        <section className="card staff-pool">
          <div className="coach-tabs" role="tablist" aria-label="Coaching role">
            {coachCat.roles.map((r) => {
              const mine = myTeam?.coaches?.[r.key] != null;
              return (
                <button type="button" role="tab" key={r.key} aria-selected={tab === r.key} className={cls('btn btn-sm', tab === r.key && 'btn-primary')} onClick={() => setTab(r.key)}>
                  {r.icon} {r.label} {mine && '✓'}
                </button>
              );
            })}
          </div>
          {role && <p className="sub">{role.label}: boosts your {role.effect.toLowerCase()}. Coaches are rated on coaching value; fees are for one season.</p>}
          <div className="coach-list">
            {list.map((c) => {
              const owner = takenBy[c.id];
              const reason = owner ? null : whyNot(c);
              const mine = owner && myTeam && owner.id === myTeam.id;
              return (
                <div key={c.id} className={cls('coach-row', owner && 'taken', mine && 'mine')}>
                  <span className="cr-name"><b>{c.name}</b> <span className="ss-flag">{FLAGS[c.nat] || c.nat}</span><small className="muted">Retired player</small></span>
                  <span className="prating" title="Coaching rating">{c.rating}</span>
                  <span className="cr-boost mono">{boostText(c, roleOf[c.role])}</span>
                  <span className="cr-fee mono">{fmt(c.fee)}</span>
                  <span className="cr-act">
                    {owner ? (
                      <><TeamChip team={owner} size="sm" />{mine && <em className="tag">YOURS</em>}</>
                    ) : (
                      <button type="button" className="btn btn-sm btn-primary" disabled={busy || !!reason} title={reason || `Hire ${c.name}`}
                        onClick={() => run('coach:hire', { coachId: c.id })}>Hire</button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
        {myTeam ? (
          <StaffCard team={myTeam} coachCat={coachCat} byId={byId} busy={busy} run={run} />
        ) : (
          <section className="card"><h2>You're spectating</h2><p>Franchises are hiring their coaching staff…</p></section>
        )}
        <StatusBoard coachCat={coachCat} />
      </main>
    </div>
  );
}
