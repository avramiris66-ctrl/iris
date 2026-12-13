import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, getOrganizerToken, setToken } from '../api.js';
import { Avatar, Empty, StatusPill, clock } from '../components/ui.jsx';

const RULE_FIELDS = [
  ['hydrationPerMinute', 'Water / min'],
  ['hungerPerMinute', 'Hunger / min'],
  ['energyPerMinute', 'Energy / min'],
  ['thirstDamagePerMinute', 'Thirst damage / min'],
  ['starvationDamagePerMinute', 'Starvation damage / min'],
  ['bleedDamagePerMinute', 'Bleed base / min'],
  ['attackBleedRate', 'Wound bleed / min'],
  ['maxBleedRate', 'Max bleed / min'],
  ['bandageHeal', 'Bandage heal'],
  ['startingBandages', 'Start bandages'],
  ['attackDamage', 'Attack damage'],
  ['actionCooldownSeconds', 'Action cooldown (s)'],
  ['tickSeconds', 'Tick (s)'],
];

const ADJUST_FIELDS = [
  ['health', 'Health'],
  ['hydration', 'Water'],
  ['hunger', 'Food'],
  ['energy', 'Energy'],
  ['bandages', 'Bandages'],
  ['bleed_rate', 'Bleed / min'],
];

export default function Organizer({ onFlash }) {
  const [token, setOrganizerToken] = useState(() => getOrganizerToken());
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [matches, setMatches] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [draft, setDraft] = useState(null);
  const [newName, setNewName] = useState('');

  const authed = Boolean(token);

  const login = async (event) => {
    event.preventDefault();
    setBusy('login');
    setError('');
    try {
      const data = await api('/organizer/login', { method: 'POST', body: { passcode } });
      const next = data.token || data.session || '';
      if (!next) throw new Error('Organizer session could not be created');
      setOrganizerToken(next);
      setToken(next);
      setPasscode('');
      onFlash?.('Organizer console unlocked.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const logout = () => {
    setOrganizerToken('');
    setToken('');
    setMatches([]);
    setSnapshot(null);
    setSelectedId(null);
  };

  const call = useCallback(
    async (path, options = {}) => {
      try {
        return await api(path, { ...options, token });
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          setOrganizerToken('');
          setToken('');
          setError('Organizer session expired — sign in again.');
        }
        throw err;
      }
    },
    [token],
  );

  const loadMatches = useCallback(async () => {
    if (!authed) return;
    try {
      const data = await api('/matches');
      setMatches(data.matches || []);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [authed]);

  const loadSnapshot = useCallback(
    async (matchId) => {
      if (!authed || !matchId) return;
      try {
        const data = await api(`/matches/${matchId}`);
        setSnapshot(data);
        setDraft((prev) => prev || data.config);
      } catch (err) {
        setError(err.message);
      }
    },
    [authed],
  );

  useEffect(() => {
    if (!authed) return undefined;
    loadMatches();
    const timer = setInterval(loadMatches, 6000);
    return () => clearInterval(timer);
  }, [authed, loadMatches]);

  useEffect(() => {
    if (!selectedId) return undefined;
    loadSnapshot(selectedId);
    const timer = setInterval(() => loadSnapshot(selectedId), 4000);
    return () => clearInterval(timer);
  }, [selectedId, loadSnapshot]);

  const select = (id) => {
    setSelectedId(id);
    setSnapshot(null);
    setDraft(null);
  };

  const createArena = async (event) => {
    event.preventDefault();
    setBusy('create');
    try {
      const data = await call('/matches', {
        method: 'POST',
        body: { name: newName.trim() || undefined },
      });
      setNewName('');
      setSelectedId(data.match.id);
      setSnapshot(data);
      setDraft(data.config);
      await loadMatches();
      onFlash?.(`Arena ${data.match.code} created.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const patch = async (body, label) => {
    if (!selectedId) return;
    setBusy(label);
    try {
      const data = await call(`/matches/${selectedId}`, { method: 'PATCH', body });
      setSnapshot(data);
      setDraft(data.config);
      await loadMatches();
      onFlash?.(`${label} applied.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const saveRules = () => {
    const config = {};
    for (const [key] of RULE_FIELDS) {
      const value = Number(draft?.[key]);
      if (Number.isFinite(value)) config[key] = value;
    }
    patch({ config }, 'Rules saved');
  };

  const adjust = async (participant, field, value) => {
    if (!selectedId) return;
    setBusy(`${participant.id}:${field}`);
    try {
      const data = await call(`/matches/${selectedId}/participants/${participant.id}/adjust`, {
        method: 'POST',
        body: { field, value: Number(value) },
      });
      setSnapshot(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const removeParticipant = async (participant) => {
    if (!selectedId) return;
    setBusy(`${participant.id}:remove`);
    try {
      const data = await call(`/matches/${selectedId}/participants/${participant.id}`, { method: 'DELETE' });
      setSnapshot(data);
      await loadMatches();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const reset = async () => {
    if (!selectedId) return;
    setBusy('reset');
    try {
      const data = await call(`/matches/${selectedId}/reset`, { method: 'POST' });
      setSnapshot(data);
      onFlash?.('Arena reset to the lobby.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const fastForward = async (seconds) => {
    if (!selectedId) return;
    setBusy('advance');
    try {
      const data = await call(`/matches/${selectedId}/advance`, { method: 'POST', body: { seconds } });
      setSnapshot(data);
      onFlash?.(`Simulated ${seconds}s of survival time.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  };

  const participantCount = snapshot?.participants?.length ?? 0;
  const rules = useMemo(() => snapshot?.config || null, [snapshot]);

  if (!authed) {
    return (
      <div className="stack" style={{ gap: 18, maxWidth: 460, margin: '0 auto' }}>
        <div className="card">
          <div className="card-head">
            <h1 style={{ fontSize: 22 }}>Organizer console</h1>
          </div>
          <p className="tiny muted">
            Enter the organizer passcode to create games, control the arena clock and tune the survival rules.
          </p>
          <form className="stack" onSubmit={login} style={{ gap: 12, marginTop: 14 }}>
            <input
              className="input"
              type="password"
              value={passcode}
              onChange={(event) => setPasscode(event.target.value)}
              placeholder="Organizer passcode"
              aria-label="Organizer passcode"
              autoComplete="current-password"
            />
            <button className="btn btn-primary btn-block" type="submit" disabled={busy === 'login'}>
              {busy === 'login' ? 'Unlocking…' : 'Unlock console'}
            </button>
          </form>
          {error ? (
            <div className="banner warn" style={{ marginTop: 12 }}>
              {error}
            </div>
          ) : null}
          <p className="tiny muted" style={{ marginTop: 12 }}>
            The default passcode is <span className="code-chip">arena</span> — set ORGANIZER_PASSCODE in Settings to change it.
          </p>
        </div>
        <a className="btn btn-sm" href="#/" style={{ alignSelf: 'flex-start' }}>
          ← Back to arenas
        </a>
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="spread">
        <div className="row" style={{ gap: 10 }}>
          <a className="btn btn-sm" href="#/">
            ← Arenas
          </a>
          <h1 style={{ fontSize: 22 }}>Organizer console</h1>
        </div>
        <button type="button" className="btn btn-sm" onClick={logout}>
          Sign out
        </button>
      </div>

      {error ? <div className="banner warn">{error}</div> : null}

      <div className="grid two" style={{ alignItems: 'start' }}>
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h2>Create arena</h2>
            </div>
            <form className="row" onSubmit={createArena} style={{ gap: 10 }}>
              <input
                className="input"
                value={newName}
                onChange={(event) => setNewName(event.target.value.slice(0, 40))}
                placeholder="Arena name (optional)"
                aria-label="Arena name"
                style={{ flex: 1 }}
              />
              <button className="btn btn-primary" type="submit" disabled={busy === 'create'}>
                Create
              </button>
            </form>
            <p className="tiny muted" style={{ marginTop: 10 }}>
              A game code is generated automatically and shared with players.
            </p>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Games</h2>
              <span className="tiny muted">{matches.length}</span>
            </div>
            {matches.length === 0 ? (
              <Empty>No games yet — create the first arena.</Empty>
            ) : (
              <div className="stack" style={{ gap: 8 }}>
                {matches.map((match) => (
                  <button
                    key={match.id}
                    type="button"
                    className={`match-row ${selectedId === match.id ? 'selected' : ''}`}
                    onClick={() => select(match.id)}
                  >
                    <div style={{ flex: 1, textAlign: 'left' }}>
                      <div className="row" style={{ gap: 8 }}>
                        <strong>{match.name}</strong>
                        <StatusPill status={match.status} />
                      </div>
                      <div className="tiny muted">
                        {match.participantCount} entered · {match.aliveCount} alive
                      </div>
                    </div>
                    <span className="code-chip">{match.code}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="stack">
          {!snapshot ? (
            <div className="card">
              <Empty>Select a game to control it.</Empty>
            </div>
          ) : (
            <>
              <div className="card">
                <div className="card-head">
                  <div>
                    <h2>{snapshot.match.name}</h2>
                    <div className="tiny muted">
                      code <span className="code-chip">{snapshot.match.code}</span> · {participantCount} players ·{' '}
                      {snapshot.match.aliveCount} alive · {clock(snapshot.match.startedAt ? Date.now() - snapshot.match.startedAt : 0)}
                    </div>
                  </div>
                  <StatusPill status={snapshot.match.status} />
                </div>

                <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busy === 'start' || snapshot.match.status === 'running'}
                    onClick={() => patch({ status: 'running' }, 'Arena started')}
                  >
                    ▶ Start
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy === 'pause' || snapshot.match.status !== 'running'}
                    onClick={() => patch({ status: 'paused' }, 'Arena paused')}
                  >
                    ⏸ Pause
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy === 'finish' || snapshot.match.status === 'finished'}
                    onClick={() => patch({ status: 'finished' }, 'Arena finished')}
                  >
                    ■ Finish
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy === 'reset'} onClick={reset}>
                    ↺ Reset
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy === 'advance'} onClick={() => fastForward(60)}>
                    ⏩ +60s
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy === 'advance'} onClick={() => fastForward(300)}>
                    ⏩ +5m
                  </button>
                </div>
                <p className="tiny muted" style={{ marginTop: 10 }}>
                  Vitals keep ticking on the server while players are offline. The clock only advances while the arena is running.
                </p>
              </div>

              <div className="card">
                <div className="card-head">
                  <h2>Survival rules</h2>
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy === 'rules'} onClick={saveRules}>
                    Save rules
                  </button>
                </div>
                <div className="rule-grid">
                  {RULE_FIELDS.map(([key, label]) => (
                    <label key={key} className="rule">
                      <span className="tiny muted">{label}</span>
                      <input
                        className="input"
                        type="number"
                        step="0.1"
                        value={draft?.[key] ?? ''}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...(prev || rules || {}), [key]: event.target.value }))
                        }
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="card">
                <div className="card-head">
                  <h2>Players</h2>
                  <span className="tiny muted">Adjust vitals directly</span>
                </div>
                {participantCount === 0 ? (
                  <Empty>Nobody has joined yet.</Empty>
                ) : (
                  snapshot.participants.map((p) => (
                    <div key={p.id} className={`fighter ${p.alive ? '' : 'out'}`}>
                      <Avatar emoji={p.avatar} />
                      <div className="fighter-body">
                        <div className="fighter-name">
                          {p.displayName}
                          {p.bleeding && p.alive ? <span className="badge bleed">🩸 {Math.round(p.bleedRate)}</span> : null}
                          {!p.alive ? <span className="badge out">Out</span> : null}
                        </div>
                        <div className="fighter-meta">
                          {Math.round(p.health)} hp · {Math.round(p.hydration)} water · {Math.round(p.hunger)} food ·{' '}
                          {Math.round(p.energy)} energy · {p.bandages} 🩹 · {p.kills} elim
                        </div>
                        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          {ADJUST_FIELDS.map(([field, label]) => (
                            <button
                              key={field}
                              type="button"
                              className="btn btn-xs"
                              disabled={busy === `${p.id}:${field}`}
                              onClick={() => {
                                const current = field === 'bleed_rate' ? p.bleedRate : p[field];
                                const value = window.prompt(`${label} for ${p.displayName}`, String(Math.round(current)));
                                if (value !== null) adjust(p, field, value);
                              }}
                            >
                              {label}
                            </button>
                          ))}
                          <button
                            type="button"
                            className="btn btn-xs"
                            disabled={busy === `${p.id}:remove`}
                            onClick={() => removeParticipant(p)}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
