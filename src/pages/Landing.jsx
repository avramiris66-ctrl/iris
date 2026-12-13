import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Empty, StatusPill, Stat, timeAgo } from '../components/ui.jsx';

function ArenaCard({ match, onOpen }) {
  return (
    <button
      type="button"
      className="card tight"
      style={{ textAlign: 'left', cursor: 'pointer', background: 'rgba(255,255,255,.03)' }}
      onClick={() => onOpen(match.id)}
    >
      <div className="spread" style={{ marginBottom: 10 }}>
        <strong style={{ fontSize: 15 }}>{match.name}</strong>
        <StatusPill status={match.status} />
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className="code-chip">{match.code}</span>
        <span className="tiny muted">
          {match.aliveCount} alive / {match.participantCount} entered
        </span>
      </div>
      <div className="tiny muted" style={{ marginTop: 8 }}>
        {match.status === 'finished'
          ? `Winner: ${match.winnerName || 'nobody'}`
          : `Opened ${timeAgo(match.createdAt)}`}
      </div>
    </button>
  );
}

export default function Landing({ session, onEnter, onOpen }) {
  const [matches, setMatches] = useState([]);
  const [leaders, setLeaders] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [m, l] = await Promise.all([api('/matches'), api('/leaderboard')]);
        if (!alive) return;
        setMatches(m.matches || []);
        setLeaders(l.players || []);
        setError('');
      } catch (err) {
        if (alive) setError(err.message);
      }
    };
    load();
    const timer = setInterval(load, 8000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const live = matches.filter((m) => m.status === 'running');
  const open = matches.filter((m) => m.status !== 'finished');
  const fighters = matches.reduce((sum, m) => sum + (m.participantCount || 0), 0);

  return (
    <div className="stack" style={{ gap: 22 }}>
      <section className="hero">
        <span className="eyebrow">The Arena by Iris</span>
        <h1>
          Enter the <em>Games</em>
        </h1>
        <p className="lede">
          A live survival arena. Water, food and energy drain in real time, wounds bleed you out, and bandages are the
          only thing between you and the floor. Every clock runs on the server — close your phone and the arena keeps
          taking its cut.
        </p>
        <div className="row" style={{ marginTop: 22 }}>
          <button type="button" className="btn btn-primary" onClick={onEnter}>
            {session.kind === 'player' ? 'Go to my arena' : 'Enter the arena'}
          </button>
          {live[0] ? (
            <button type="button" className="btn" onClick={() => onOpen(live[0].id)}>
              Watch a live match
            </button>
          ) : null}
          <a className="btn" href="#/organizer">
            Organizer console
          </a>
        </div>
        <div className="stat-grid" style={{ marginTop: 26, maxWidth: 560 }}>
          <Stat label="Live arenas" value={live.length} />
          <Stat label="Open games" value={open.length} />
          <Stat label="Fighters entered" value={fighters} />
        </div>
      </section>

      {error ? <div className="banner warn">{error}</div> : null}

      <section className="stack" id="arenas">
        <div className="spread">
          <h2 style={{ fontSize: 18 }}>Arenas</h2>
          <span className="tiny muted">Joining takes a game code — or tap a card.</span>
        </div>
        {matches.length === 0 ? (
          <Empty>
            No arena has been opened yet. An organizer creates a game, then players join with the code.
          </Empty>
        ) : (
          <div className="grid three">
            {matches.slice(0, 9).map((match) => (
              <ArenaCard key={match.id} match={match} onOpen={onOpen} />
            ))}
          </div>
        )}
      </section>

      <section className="grid three">
        <div className="card">
          <div className="card-head">
            <h3>Server-side vitals</h3>
          </div>
          <p className="tiny muted">
            Hydration, hunger and energy fall every minute of wall-clock time. The tick engine keeps stepping while your
            phone is in your pocket, then hands you the exact current numbers when you return.
          </p>
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Bleeding &amp; bandages</h3>
          </div>
          <p className="tiny muted">
            Strikes can open wounds. An open wound drains health every minute until it is bandaged — and bandages are
            limited, so bleeding is the real clock in this arena.
          </p>
        </div>
        <div className="card">
          <div className="card-head">
            <h3>One truth, no doubles</h3>
          </div>
          <p className="tiny muted">
            Every action is validated against the server's own state with an idempotency key, so a double tap or a flaky
            connection can never heal you twice. Updates stream live to everyone watching.
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Top fighters</h2>
          <span className="tiny muted">Wins, then eliminations</span>
        </div>
        {leaders.length === 0 ? (
          <Empty>No fighters ranked yet. Be the first name on this board.</Empty>
        ) : (
          <div className="scroll-x">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Fighter</th>
                  <th className="num">Wins</th>
                  <th className="num">Elims</th>
                  <th className="num">Matches</th>
                </tr>
              </thead>
              <tbody>
                {leaders.map((player, index) => (
                  <tr key={player.id}>
                    <td className="num muted">{index + 1}</td>
                    <td>
                      <a href={`#/profile/${player.id}`} className="row" style={{ gap: 10 }}>
                        <Avatar emoji={player.avatar} />
                        <span>{player.displayName}</span>
                      </a>
                    </td>
                    <td className="num">{player.wins}</td>
                    <td className="num">{player.eliminations}</td>
                    <td className="num">{player.matchesPlayed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
