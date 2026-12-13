import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Empty, StatusPill, clock, timeAgo } from '../components/ui.jsx';

function StatBlock({ label, value }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}

export default function Profile({ playerId, session }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setData(null);
    setError('');
    api(`/players/${playerId}`)
      .then((payload) => {
        if (active) setData(payload);
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [playerId]);

  if (error) {
    return (
      <div className="stack">
        <a className="btn btn-sm" href="#/" style={{ alignSelf: 'flex-start' }}>
          ← Back
        </a>
        <div className="banner warn">{error}</div>
      </div>
    );
  }

  if (!data) return <div className="empty">Loading fighter profile…</div>;

  const player = data.player || {};
  const history = data.history || [];
  const isMe = session?.player?.id === player.id;
  const best = Math.max(0, ...history.map((entry) => Number(entry.survivedMs) || 0));

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="row">
        <a className="btn btn-sm" href="#/">
          ← Arenas
        </a>
        {isMe ? (
          <a className="btn btn-sm" href="#/organizer">
            Organizer console
          </a>
        ) : null}
      </div>

      <div className="card">
        <div className="row" style={{ gap: 16 }}>
          <Avatar emoji={player.avatar || '🔥'} size="lg" />
          <div style={{ flex: 1 }}>
            <h1 style={{ fontSize: 24 }}>{player.displayName}</h1>
            <div className="tiny muted">
              @{player.handle} · joined {timeAgo(player.createdAt)}
            </div>
          </div>
          {player.wins > 0 ? <span className="badge gold">🏆 {player.wins} wins</span> : null}
        </div>

        <div className="hr" style={{ margin: '16px 0' }} />

        <div className="stats">
          <StatBlock label="Arenas" value={player.matchesPlayed ?? 0} />
          <StatBlock label="Wins" value={player.wins ?? 0} />
          <StatBlock label="Eliminations" value={player.eliminations ?? 0} />
          <StatBlock label="Bandages used" value={player.bandagesUsed ?? 0} />
          <StatBlock label="Total survived" value={clock(player.totalSurvivedMs ?? 0)} />
          <StatBlock label="Best run" value={clock(best)} />
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Match history</h2>
          <span className="tiny muted">{history.length} entries</span>
        </div>
        {history.length === 0 ? (
          <Empty>No arena runs recorded yet.</Empty>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {history.map((entry) => (
              <div key={entry.matchId} className="match-row" style={{ cursor: 'default' }}>
                <div style={{ flex: 1 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{entry.matchName}</strong>
                    <StatusPill status={entry.matchStatus} />
                  </div>
                  <div className="tiny muted">
                    {entry.alive ? 'Still standing' : entry.eliminatedCause || 'Eliminated'} · survived{' '}
                    {clock(entry.survivedMs)} · {entry.kills ?? 0} eliminations · {entry.bandagesUsed ?? 0} bandages
                  </div>
                </div>
                <a className="btn btn-sm" href={`#/arena/${entry.matchId}`}>
                  View
                </a>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
