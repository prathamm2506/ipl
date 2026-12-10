import React, { useMemo, useState } from 'react';
import { useGame, TopBar, TeamChip, RoleTag, SquadList, SquadStats, PlayerLine } from './ui.jsx';
import { Meter } from './PlayingXI.jsx';
import { fmt, cls } from '../util.js';
import { gradeOf, groundOf, groundLabel } from '../xi.js';
import '../chat-xi.css';
const pct = (x) => (x <= 0 ? '0%' : x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);
const signed = (x) => `${x > 0 ? '+' : ''}${Number.isFinite(x) ? x : 0}`;
const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function finishOf(id, season) {
  if (season.champion === id) return { icon: '🏆', text: 'Champions!' };
  if (season.runnerUp === id) return { icon: '🥈', text: 'Runners-up' };
  if (season.q2 && season.q2.loser === id) return { icon: '🥉', text: 'Lost in Qualifier 2 (3rd)' };
  if (season.el && season.el.loser === id) return { icon: '4️⃣', text: 'Lost in the Eliminator (4th)' };
  const pos = season.table.findIndex((r) => r.id === id) + 1;
  return { icon: pos === season.table.length ? '🥄' : '📉', text: `Finished ${ordinal(pos)} in the league` };
}
function Match({ title, m, teams }) {
  if (!m) return null;
  return (
    <div className="po-match">
      <span className="po-title">{title}</span>
      {[m.a, m.b].map((id) => (
        <div key={id} className={cls('po-team', m.winner === id ? 'won' : 'lost')}>
          <TeamChip team={teams[id]} size="sm" /> <span>{teams[id]?.name}</span>{m.winner === id && <b>✓</b>}
        </div>
      ))}
    </div>
  );
}
export default function Results() {
  const { game, catalog } = useGame();
  if (!game?.results || !catalog) {
    return (
      <div className="page">
        <TopBar><span className="phase-pill">RESULTS</span></TopBar>
        <main className="results-page"><section className="card"><h2>Crunching the numbers…</h2><p>Simulating the season.</p></section></main>
      </div>
    );
  }
  return <ResultsView />;
}
function ResultsView() {
  const { game, catalog, myTeam, me, act, leave } = useGame();
  const players = catalog.players;
  const R = game.results;
  const season = R.season;
  const teams = useMemo(() => Object.fromEntries(game.teams.map((t) => [t.id, t])), [game.teams]);
  const rows = R.teams.filter((r) => teams[r.id]);
  const [sel, setSel] = useState(myTeam?.id || season.champion || rows[0]?.id);
  const selRow = rows.find((r) => r.id === sel) || rows[0];
  const selTeam = selRow && teams[selRow.id];
  const selGround = selRow && groundOf(selRow.homeGround);
  const champ = teams[season.champion];
  const runner = teams[season.runnerUp];
  const maxTitle = Math.max(0.0001, ...rows.map((r) => r.titleOdds));
  const top = (game.sales || []).filter((s) => players[s.pid]).slice().sort((a, b) => b.price - a.price).slice(0, 10);
  const mine = myTeam && rows.find((r) => r.id === myTeam.id);
  const myFinish = mine && finishOf(mine.id, season);
  const rowOf = (id) => rows.find((r) => r.id === id);
  const exportCSV = () => {
    const out = [['Team', 'Player', 'Role', 'Nationality', 'Price (L)', 'How', 'In XI']];
    game.teams.forEach((t) => {
      const xi = new Set(t.xi || []);
      const r = rowOf(t.id);
      t.squad.forEach((s) => {
        const p = players[s.pid];
        if (!p) return;
        const tag = xi.has(s.pid) ? (r && r.captain === s.pid ? 'Y (C)' : 'Y') : r && r.impact === s.pid ? 'Impact Player' : '';
        out.push([t.id, p.name, p.role, p.nat, s.price, s.how, tag]);
      });
    });
    download(`auction-${game.code}.csv`, out.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
  };
  const exportJSON = () => download(`auction-${game.code}.json`, JSON.stringify({
    code: game.code,
    mode: game.settings.mode,
    champion: season.champion,
    runnerUp: season.runnerUp,
    pointsTable: season.table,
    rankings: rows.map((r) => ({ team: r.id, rank: r.rank, overall: r.overall, batting: r.bat, bowling: r.bowl,
      captain: players[r.captain]?.name || null, captainBonus: r.captainBonus, impactPlayer: players[r.impact]?.name || null, impactBonus: r.impactBonus,
      homeGround: groundOf(r.homeGround).name, homeRating: r.homeRating, homeEdge: r.homeEdge, titleOdds: r.titleOdds, playoffOdds: r.playoffOdds })),
    teams: game.teams.map((t) => ({
      id: t.id, owner: t.ownerName, purse: t.purse,
      playingXI: (t.xi || []).map((id) => players[id]?.name),
      squad: t.squad.map((s) => ({ ...s, name: players[s.pid]?.name })),
    })),
  }, null, 2), 'application/json');
  return (
    <div className="page">
      <TopBar>
        <span className="phase-pill">SEASON RESULTS</span>
        {me?.isHost && <button type="button" className="btn btn-sm" onClick={() => act('results:resim')}>🎲 Re-simulate season</button>}
      </TopBar>
      <main className="results-page">
        {champ && (
          <section className="card champion-hero" style={{ '--tc': champ.color, '--ti': champ.ink }}>
            <div className="confetti" aria-hidden>{['🎉', '🏆', '🎊', '✨', '🏏', '🎉', '🎊', '✨', '🏆', '🎉'].map((c, i) => <span key={i} style={{ left: `${(i * 13 + 5) % 95}%`, animationDelay: `${(i % 5) * 0.35}s` }}>{c}</span>)}</div>
            <span className="hero-badge">SIMULATED SEASON · ODDS FROM {R.sims.toLocaleString('en-IN')} RUNS</span>
            <div className="champ-row">
              <TeamChip team={champ} size="lg" />
              <div>
                <h1>🏆 {champ.name}</h1>
                <p className="lead">{champ.ownerName ? `👤 ${champ.ownerName}'s` : '🤖 The AI-run'} side are the champions{runner ? <> — beat <b>{runner.name}</b> in the final</> : ''}!</p>
              </div>
            </div>
            {myFinish && <p className="my-finish">{myFinish.icon} <b>Your season ({myTeam.id}):</b> {myFinish.text} · XI rated {mine.overall} ({gradeOf(mine.overall)}) · ranked #{mine.rank} on paper</p>}
          </section>
        )}
        <section className="awards">
          {R.awards.map((a) => (
            <div key={a.key} className={cls('award card', a.key === 'champion' && 'award-gold')} onClick={() => setSel(a.team)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSel(a.team)}>
              <span className="award-icon" aria-hidden>{a.icon}</span>
              <div>
                <small>{a.title}</small>
                <div className="award-team"><TeamChip team={teams[a.team]} size="sm" /> {teams[a.team]?.ownerName ? `👤 ${teams[a.team].ownerName}` : ''}</div>
                <span className="award-text">{a.text}</span>
              </div>
            </div>
          ))}
        </section>
        <section className="card wide">
          <h2>📊 Power rankings & title odds</h2>
          <div className="table-wrap">
            <table className="rank">
              <thead>
                <tr><th>#</th><th>Team</th><th>Manager</th><th>Grade</th><th>XI</th><th>Bat</th><th>Bowl</th><th>Depth</th><th title="Captaincy bonus">Capt</th><th title="Impact Player bonus">Impact</th><th title="Home ground fit + home advantage">Home</th><th>Playoffs</th><th>Title odds</th><th>Season</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const f = finishOf(r.id, season);
                  const g = groundOf(r.homeGround);
                  return (
                    <tr key={r.id} className={cls(sel === r.id && 'selected', teams[r.id].ownerId && 'human')} onClick={() => setSel(r.id)}>
                      <td>{r.rank}</td>
                      <td><TeamChip team={teams[r.id]} size="sm" /></td>
                      <td className="owner">{teams[r.id].ownerName ? `👤 ${teams[r.id].ownerName}` : '🤖 AI'}{r.auto && teams[r.id].ownerId && <em className="tag">auto XI</em>}</td>
                      <td><span className={cls('grade-pill', `g-${gradeOf(r.overall).replace('+', 'p')}`)}>{gradeOf(r.overall)}</span></td>
                      <td className="mono"><b>{r.overall}</b></td>
                      <td className="mono">{r.bat}</td>
                      <td className="mono">{r.bowl}</td>
                      <td className="mono">+{r.depth}</td>
                      <td className="mono" title={players[r.captain] ? `Captain: ${players[r.captain].name}` : ''}>{signed(r.captainBonus)}</td>
                      <td className="mono" title={players[r.impact] ? `Impact Player: ${players[r.impact].name}` : ''}>{signed(r.impactBonus)}</td>
                      <td className="mono" title={`${g.name}, ${g.city} — ${groundLabel(g)}`}>{signed(r.homeEdge)}</td>
                      <td className="mono">{pct(r.playoffOdds)}</td>
                      <td className="odds-cell"><div className="odds-bar"><i style={{ width: `${(r.titleOdds / maxTitle) * 100}%`, background: teams[r.id].color }} /></div><span className="mono">{pct(r.titleOdds)}</span></td>
                      <td title={f.text}>{f.icon}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <small className="muted">Rating = batting (top 7) + bowling (top 5 + 6th option) + balance adjustments + bench depth + captaincy + Impact Player. League games are played at the host's chosen ground (normal conditions there + home advantage); playoffs at a neutral venue. A 5-point gap ≈ 73% win chance per match.</small>
        </section>
        <section className="card">
          <h2>📋 Points table</h2>
          <div className="table-wrap">
            <table className="rank points">
              <thead><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>L</th><th>Pts</th><th>NRR</th></tr></thead>
              <tbody>
                {season.table.map((r, i) => (
                  <tr key={r.id} className={cls(i < 4 && 'qualified', sel === r.id && 'selected')} onClick={() => setSel(r.id)}>
                    <td>{i + 1}</td><td><TeamChip team={teams[r.id]} size="sm" /> {i < 4 && <em className="tag tag-q">Q</em>}</td>
                    <td className="mono">{r.p}</td><td className="mono">{r.w}</td><td className="mono">{r.l}</td>
                    <td className="mono"><b>{r.pts}</b></td><td className="mono">{r.nrr > 0 ? '+' : ''}{r.nrr.toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="card">
          <h2>🏟️ Playoffs</h2>
          <div className="playoffs">
            <Match title="Qualifier 1" m={season.q1} teams={teams} />
            <Match title="Eliminator" m={season.el} teams={teams} />
            <Match title="Qualifier 2" m={season.q2} teams={teams} />
            <Match title="🏆 Final" m={season.final} teams={teams} />
          </div>
        </section>
        {selRow && selTeam && (
          <section className="card wide team-detail">
            <div className="row gap wrap">
              <h2 style={{ margin: 0 }}><TeamChip team={selTeam} /> {selTeam.name}</h2>
              <span className="muted">{selTeam.ownerName ? `👤 ${selTeam.ownerName}` : '🤖 AI'} · {finishOf(selRow.id, season).text}</span>
            </div>
            <div className="grid-2">
              <div>
                <div className="xi-preview">
                  <div className="grade">{gradeOf(selRow.overall)}</div>
                  <div className="meters">
                    <Meter label="Batting" value={selRow.bat} />
                    <Meter label="Bowling" value={selRow.bowl} />
                    <Meter label="Overall" value={selRow.overall} />
                    {selRow.homeRating != null && <Meter label="At home" value={selRow.homeRating} />}
                  </div>
                </div>
                {selRow.notes.length > 0 && <div className="notes">{selRow.notes.map((n) => <span key={n} className="note-chip">{n}</span>)}</div>}
                <h3>Playing XI {selRow.auto && <em className="tag">auto-picked</em>}</h3>
                <ol className="xi-order">
                  {selRow.xi.map((id) => players[id] && (
                    <li key={id}><RoleTag role={players[id].role} /> <span className="xi-name">{players[id].name}</span>{selRow.captain === id && <em className="tag tag-c" title="Captain">C</em>}{players[id].overseas && <span className="xi-os">✈</span>}<span className="prating">{players[id].rating}</span></li>
                  ))}
                </ol>
                {players[selRow.impact] && (
                  <div className="xi-impact">
                    <em className="tag tag-ip">IP</em> Impact Player: <RoleTag role={players[selRow.impact].role} /> <b>{players[selRow.impact].name}</b> <span className="prating">{players[selRow.impact].rating}</span>
                  </div>
                )}
                <dl className="kv">
                  <dt>Captain</dt><dd>{players[selRow.captain]?.name || '—'} ({signed(selRow.captainBonus)})</dd>
                  <dt>Impact Player</dt><dd>{players[selRow.impact]?.name || '—'} ({signed(selRow.impactBonus)})</dd>
                  {selGround && <><dt>Home ground</dt><dd>{selGround.name}</dd></>}
                  {selGround && <><dt>Conditions</dt><dd>{groundLabel(selGround)}</dd></>}
                  <dt>Home edge</dt><dd>{signed(selRow.homeEdge)}</dd>
                  <dt>Spent at auction</dt><dd>{fmt(selRow.spent)}</dd>
                  <dt>Purse left</dt><dd>{fmt(selRow.purseLeft)}</dd>
                  <dt>Squad size</dt><dd>{selRow.size}</dd>
                  <dt>Expected points</dt><dd>{selRow.expPts}</dd>
                  <dt>Reach the final</dt><dd>{pct(selRow.finalOdds)}</dd>
                </dl>
              </div>
              <div>
                <h3>Full squad</h3>
                <SquadStats team={selTeam} players={players} />
                <SquadList team={selTeam} players={players} />
              </div>
            </div>
          </section>
        )}
        <section className="card wide">
          <h2>💰 Biggest buys</h2>
          {!top.length && <p className="empty">No sales recorded.</p>}
          <div className="buys">
            {top.map((s, i) => (
              <PlayerLine key={`${s.pid}-${i}`} p={players[s.pid]} right={<><TeamChip team={teams[s.team]} size="sm" /> <b>{fmt(s.price)}</b>{s.how === 'rtm' && <em className="tag tag-rtm">RTM</em>}</>} />
            ))}
          </div>
          <div className="row gap wrap">
            <button type="button" className="btn" onClick={exportCSV}>Download CSV</button>
            <button type="button" className="btn" onClick={exportJSON}>Download JSON</button>
            <button type="button" className="btn btn-primary" onClick={leave}>New game</button>
          </div>
        </section>
      </main>
    </div>
  );
}
