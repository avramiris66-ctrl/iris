import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Avatar, Empty, StatusPill, timeAgo } from '../components/ui.jsx';

export default function PlayerHub({ session, onOpen, onFlash, onNeedAuth }) {
  const [code, setCode] = useState('');
  const [matches, setMatches] = useState([]);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const playerId = session?.player?.id || null;

  const load = useCallback(async () => {
    try {
      const [m, p] = await Promise.all([
        api('/matches'),
        playerId ? api(`/players/${playerId}`) : Promise.resolve({ history: [] }),
      ]);
      setMatches(m.matches || []);
      setHistory(p.history || []);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [playerId]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 7000);
    return () => clearInterval(timer);
  }, [load]);

  const join = async (payload, key) => {
    if (!playerId) {
      onNeedAuth();
      return;
    }
    setBusy(key);
    try {
      const snapshot = await api('/matches/join', { method: 'POST', body: payload });
      onFlash?.(`You joined ${snapshot.match.name}.`);
      onOpen(snapshot.match.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const joinByCode = async (event) => {
    event.preventDefault();
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return;
    await join({ code: trimmed }, 'code');
  };

  const active = history.filter((entry) => entry.matchStatus !== 'finished');
  const player = session?.player;

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="spread">
        <div className="row" style={{ gap: 14 }}>
          <Avatar emoji={player?.avatar || '🔥'} size="lg" />
          <div>
            <h1 style={{ fontSize: 24 }}>{player?.displayName || 'Fighter'}</h1>
            <div className="tiny muted">
              {player?.wins || 0} wins · {player?.eliminations || 0} eliminations · {player?.matchesPlayed || 0} arenas
            </div>
          </div>
        </div>
        <a className="btn btn-sm" href={`#/profile/${playerId}`}>
          My profile
        </a>
      </div>

      {error ? <div className="banner warn">{error}</div> : null}

      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head">
            <h2>Join with a game code</h2>
          </div>
          <form className="stack" onSubmit={joinByCode} style={{ gap: 12 }}>
            <input
              className="input code"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase().slice(0, 8))}
              placeholder="ARENA"
              aria-label="Game code"
              maxLength={8}
            />
            <button className="btn btn-primary btn-block" type="submit" disabled={busy === 'code'}>
              {busy === 'code' ? 'Joining…' : 'Enter arena'}
            </button>
          </form>
          <p className="tiny muted" style={{ marginTop: 12 }}>
            The organizer shows the code when a game is created.
          </p>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Your live arenas</h2>
          </div>
          {active.length === 0 ? (
            <Empty>You are not in an open arena right now.</Empty>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {active.map((entry) => (
                <button
                  key={entry.matchId}
                  type="button"
                  className="match-row"
                  onClick={() => onOpen(entry.matchId)}
                >
                  <div style={{ flex: 1, textAlign: 'left' }}>
                    <strong>{entry.matchName}</strong>
                    <div className="tiny muted">
                      {entry.alive ? `${entry.health} hp · still standing` : 'Eliminated — spectating'}
                    </div>
                  </div>
                  <StatusPill status={entry.matchStatus} />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Open games</h2>
          <span className="tiny muted">Tap to join or watch</span>
        </div>
        {matches.length === 0 ? (
          <Empty>No games have been created yet.</Empty>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {matches.map((match) => (
              <div key={match.id} className="match-row" style={{ cursor: 'default' }}>
                <div style={{ flex: 1 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong>{match.name}</strong>
                    <StatusPill status={match.status} />
                  </div>
                  <div className="tiny muted">
                    {match.participantCount} entered · {match.aliveCount} alive · opened {timeAgo(match.createdAt)}
                  </div>
                </div>
                <span className="code-chip">{match.code}</span>
                {match.status !== 'finished' ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => join({ matchId: match.id }, match.id)}
                    disabled={busy === match.id}
                  >
                    Join
                  </button>
                ) : null}
                <button type="button" className="btn btn-sm" onClick={() => onOpen(match.id)}>
                  Watch
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
