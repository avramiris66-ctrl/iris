import { useCallback, useEffect, useRef, useState } from 'react';
import { api, requestKey } from '../api.js';
import { Avatar, Empty, Feed, Meter, StatusPill, clock } from '../components/ui.jsx';
import { getSocket } from '../socket.js';

const RECOVERY = [
  { type: 'drink', label: 'Drink water', icon: '💧' },
  { type: 'eat', label: 'Eat', icon: '🍖' },
  { type: 'rest', label: 'Rest', icon: '🌙' },
];

// The 20 separate health buttons: each subtracts exactly its own value.
export const DAMAGE_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];

export default function Arena({ matchId, session, onFlash, onNeedAuth }) {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState('');
  const [cooldowns, setCooldowns] = useState({});
  const [now, setNow] = useState(Date.now());
  const [lastNotice, setLastNotice] = useState(null);
  const versionRef = useRef(-1);
  const seenNoticeRef = useRef(new Set());
  const playerId = session?.player?.id || null;

  /**
   * Every update (socket push or REST fallback) is gated on the server's
   * monotonically increasing stateVersion, so a late packet can never roll the
   * UI back to older vitals.
   */
  const apply = useCallback((next) => {
    if (!next || !next.match) return;
    const version = Number(next.match.stateVersion) || 0;
    if (version < versionRef.current) return;
    versionRef.current = version;
    setSnapshot(next);
    setError('');

    const fresh = (next.notifications || []).filter((n) => !seenNoticeRef.current.has(n.id));
    (next.notifications || []).forEach((n) => seenNoticeRef.current.add(n.id));
    if (fresh.length > 0) {
      const notice = fresh[0];
      setLastNotice(notice);
      if (notice.kind === 'spoiled' || notice.kind === 'bleeding' || notice.kind === 'gift') {
        onFlash?.(`${notice.title}: ${notice.body}`);
      }
    }
  }, [onFlash]);

  useEffect(() => {
    let cancelled = false;
    versionRef.current = -1;
    seenNoticeRef.current = new Set();
    setSnapshot(null);
    setCooldowns({});

    const load = async () => {
      try {
        const data = await api(`/matches/${matchId}`);
        if (!cancelled) apply(data);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    };

    load();

    const socket = getSocket();
    const onConnect = () => {
      if (cancelled) return;
      setConnected(true);
      socket.emit('subscribe', matchId);
      load();
    };
    const onDisconnect = () => {
      if (!cancelled) setConnected(false);
    };
    const onState = (next) => {
      if (!cancelled) apply(next);
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('match:state', onState);
    setConnected(Boolean(socket.connected));
    socket.emit('subscribe', matchId);

    const poll = setInterval(load, 5000);
    const ticker = setInterval(() => setNow(Date.now()), 1000);

    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(ticker);
      socket.emit('unsubscribe', matchId);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('match:state', onState);
    };
  }, [matchId, apply]);

  const act = async (type, targetParticipantId, amount) => {
    if (!playerId) {
      onNeedAuth();
      return;
    }
    const key = requestKey(type);
    setBusy(type);
    try {
      const res = await api(`/matches/${matchId}/action`, {
        method: 'POST',
        body: { type, targetParticipantId, amount, requestId: key },
        idempotencyKey: key,
      });
      if (res.snapshot) apply(res.snapshot);
      // Manual health buttons and instant actions are not rate limited, so
      // repeated presses each subtract their exact value.
      if (type !== 'damage') {
        const cooldown = Number(snapshot?.config?.actionCooldownSeconds) || 0;
        if (cooldown > 0) setCooldowns((prev) => ({ ...prev, [type]: Date.now() + cooldown * 1000 }));
      }
      onFlash?.(res.duplicate ? 'That action was already applied.' : res.message || 'Done');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const join = async () => {
    if (!playerId) {
      onNeedAuth();
      return;
    }
    setBusy('join');
    try {
      const snap = await api('/matches/join', { method: 'POST', body: { matchId } });
      apply(snap);
      onFlash?.('You are in the arena.');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  if (error && !snapshot) {
    return (
      <div className="stack">
        <a className="btn btn-sm" href="#/" style={{ alignSelf: 'flex-start' }}>
          ← Back to arenas
        </a>
        <div className="banner warn">{error}</div>
      </div>
    );
  }

  if (!snapshot) {
    return <div className="empty">Entering the arena…</div>;
  }

  const { match, config, participants, events } = snapshot;
  const notifications = snapshot.notifications || [];
  const me = participants.find((p) => p.playerId === playerId) || null;
  const canAct = match.status === 'running' && Boolean(me?.alive);
  const targets = participants.filter((p) => p.alive && p.id !== me?.id);
  const remaining = (type) => Math.max(0, Math.ceil(((cooldowns[type] || 0) - now) / 1000));
  const elapsed = match.startedAt ? (match.status === 'finished' ? match.endedAt || now : now) - match.startedAt : 0;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="spread">
        <div className="row" style={{ gap: 10 }}>
          <a className="btn btn-sm" href="#/">
            ← Arenas
          </a>
          <h1 style={{ fontSize: 21 }}>{match.name}</h1>
          <span className="code-chip">{match.code}</span>
          <StatusPill status={match.status} />
        </div>
        <div className="row" style={{ gap: 14 }}>
          <span className={`conn ${connected ? 'on' : ''}`}>{connected ? 'Live sync' : 'Reconnecting'}</span>
          <span className="clock">
            {match.aliveCount} alive · round {match.round} · {clock(elapsed)}
          </span>
        </div>
      </div>

      {error ? <div className="banner warn">{error}</div> : null}

      {lastNotice ? (
        <div className={`banner ${lastNotice.kind === 'gift' ? 'good' : lastNotice.kind === 'bleeding' || lastNotice.kind === 'spoiled' ? 'warn' : 'bleed'}`}>
          <strong>{lastNotice.title}</strong> — {lastNotice.body}
          <button
            type="button"
            className="btn btn-xs"
            style={{ marginLeft: 10 }}
            onClick={() => setLastNotice(null)}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="grid two">
        <div className="stack">
          {me ? (
            <div className="card relative">
              {!me.alive ? (
                <div className="overlay">
                  <div>
                    <h2>Eliminated</h2>
                    <p className="tiny muted" style={{ marginTop: 8 }}>
                      {me.eliminatedCause ? `Cause: ${me.eliminatedCause}` : 'You are out of the arena.'} Survived{' '}
                      {clock(me.survivedMs)}.
                    </p>
                    <p className="tiny muted" style={{ marginTop: 4 }}>
                      You can keep watching — the arena is still running without you.
                    </p>
                  </div>
                </div>
              ) : null}

              <div className="row" style={{ gap: 14 }}>
                <Avatar emoji={me.avatar} size="lg" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row" style={{ gap: 8 }}>
                    <strong style={{ fontSize: 19 }}>{me.displayName}</strong>
                    {me.bleeding && me.alive ? (
                      <span className="badge bleed">🩸 {Math.round(me.bleedRate)}/min</span>
                    ) : null}
                    {me.mildBleeding && me.alive ? <span className="badge bleed">🩸 mild</span> : null}
                    {me.bleedSuppressed && me.alive ? <span className="badge">bandaged</span> : null}
                    {!me.alive ? <span className="badge out">Out</span> : null}
                  </div>
                  <div className="tiny muted">
                    @{me.handle} · {me.kills} eliminations · {me.bandages} bandages · dealt{' '}
                    {Math.round(me.damageDealt)}
                  </div>
                </div>
                <a className="btn btn-sm" href={`#/profile/${me.playerId}`}>
                  Profile
                </a>
              </div>

              <div className="hr" style={{ margin: '14px 0' }} />

              <div className="vitals">
                <Meter label="Health" value={me.health} max={config.maxHealth} tone="health" />
                <Meter label="Water" value={me.hydration} tone="hydration" />
                <Meter label="Food" value={me.hunger} tone="hunger" />
                <Meter label="Energy" value={me.energy} tone="energy" />
              </div>

              {me.bleeding && me.alive ? (
                <div className="banner bleed" style={{ marginTop: 14 }}>
                  🩸 Bleeding out — losing {Math.round(me.bleedRate)} health per minute. A bandage stops it instantly.
                </div>
              ) : null}

              {me.mildBleeding && me.alive && !me.bleeding ? (
                <div className="banner bleed" style={{ marginTop: 14 }}>
                  🩸 Mild bleeding below {config.lowHealthBleedThreshold} health: −{config.lowHealthBleedAmount} hp every{' '}
                  {config.lowHealthBleedIntervalSeconds}s. It will never take you below {config.bleedHealthFloor} hp — use a
                  bandage to stop it.
                </div>
              ) : null}

              {match.status === 'lobby' ? (
                <div className="banner warn" style={{ marginTop: 14 }}>
                  Waiting in the lobby. Vitals start draining the moment the organizer starts the arena.
                </div>
              ) : null}
              {match.status === 'paused' ? (
                <div className="banner warn" style={{ marginTop: 14 }}>
                  Arena paused by the organizer — vitals are frozen.
                </div>
              ) : null}
              {match.status === 'finished' ? (
                <div className="banner good" style={{ marginTop: 14 }}>
                  🏆 {match.winnerName ? `${match.winnerName} won this arena.` : 'This arena is closed.'}
                </div>
              ) : null}

              <div className="action-grid" style={{ marginTop: 16 }}>
                {RECOVERY.map((action) => (
                  <button
                    key={action.type}
                    type="button"
                    className="btn"
                    disabled={!canAct || busy === action.type || remaining(action.type) > 0}
                    onClick={() => act(action.type)}
                  >
                    {action.icon} {action.label}
                    {remaining(action.type) > 0 ? ` (${remaining(action.type)}s)` : ''}
                  </button>
                ))}
                <button
                  type="button"
                  className={`btn ${me.bleeding || me.mildBleeding ? 'btn-bleed' : ''}`}
                  disabled={!canAct || busy === 'bandage' || me.bandages <= 0 || remaining('bandage') > 0}
                  onClick={() => act('bandage')}
                >
                  🩹 USE BANDAGE ({me.bandages})
                  {remaining('bandage') > 0 ? ` (${remaining('bandage')}s)` : ''}
                </button>
              </div>

              <div style={{ marginTop: 18 }}>
                <div className="tiny muted section-label">Health buttons · each subtracts its exact value</div>
                <div className="damage-grid">
                  {DAMAGE_VALUES.map((value) => (
                    <button
                      key={value}
                      type="button"
                      data-damage={value}
                      aria-label={`Subtract ${value} health`}
                      className="btn btn-sm damage-btn"
                      disabled={!canAct}
                      onClick={() => act('damage', null, value)}
                    >
                      −{value}
                    </button>
                  ))}
                </div>
              </div>

              {canAct && targets.length > 0 ? (
                <div style={{ marginTop: 16 }}>
                  <div className="tiny muted section-label">
                    Attack · {config.attackDamage} damage
                    {remaining('attack') > 0 ? ` · ready in ${remaining('attack')}s` : ''}
                  </div>
                  <div className="targets">
                    {targets.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        className="btn btn-sm"
                        disabled={busy === 'attack' || remaining('attack') > 0}
                        onClick={() => act('attack', target.id)}
                      >
                        {target.avatar} {target.displayName} · {Math.round(target.health)} hp
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="row" style={{ marginTop: 16 }}>
                <button type="button" className="btn btn-sm" onClick={join} disabled={busy === 'join'}>
                  Rejoin arena
                </button>
                <span className="tiny muted">
                  Every vital is simulated on the server; the next tick lands in ~{match.tickSeconds}s.
                </span>
              </div>
            </div>
          ) : (
            <div className="card">
              <div className="card-head">
                <h2>You are watching</h2>
                <StatusPill status={match.status} />
              </div>
              <p className="tiny muted">
                Sign in and join to take a place in this arena. Game code <span className="code-chip">{match.code}</span>
              </p>
              <div className="row" style={{ marginTop: 14 }}>
                <button type="button" className="btn btn-primary" onClick={join} disabled={busy === 'join'}>
                  {playerId ? 'Join this arena' : 'Sign in to fight'}
                </button>
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <h2>Feed</h2>
              <span className="tiny muted">{events.length} events</span>
            </div>
            <Feed events={events} />
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-head">
              <h2>Notifications</h2>
              <span className="pill">{notifications.length}</span>
            </div>
            {notifications.length === 0 ? (
              <Empty>No arena events yet.</Empty>
            ) : (
              <div className="notice-list">
                {notifications.map((notice) => (
                  <div key={notice.id} className={`notice ${notice.kind}`}>
                    <div className="notice-title">
                      {notice.title}
                      {notice.private ? <span className="badge">private</span> : null}
                    </div>
                    <div className="tiny muted">{notice.body}</div>
                    <div className="notice-time">{new Date(notice.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Fighters</h2>
              <span className="pill">{match.aliveCount} alive</span>
            </div>
            {participants.length === 0 ? (
              <Empty>Nobody has entered yet.</Empty>
            ) : (
              participants.map((p) => (
                <div key={p.id} className={`fighter ${p.playerId === playerId ? 'me' : ''} ${p.alive ? '' : 'out'}`}>
                  <Avatar emoji={p.avatar} />
                  <div className="fighter-body">
                    <div className="fighter-name">
                      {p.displayName}
                      {p.playerId === playerId ? <span className="badge">You</span> : null}
                      {p.bleeding && p.alive ? <span className="badge bleed">🩸 {Math.round(p.bleedRate)}</span> : null}
                      {!p.alive ? <span className="badge out">Out</span> : null}
                    </div>
                    <div className="meter-track" style={{ height: 6, marginTop: 6 }}>
                      <div
                        className="meter-fill health"
                        style={{
                          width: `${Math.max(0, Math.min(100, (p.health / (config.maxHealth || 100)) * 100))}%`,
                        }}
                      />
                    </div>
                    <div className="fighter-meta">
                      {Math.round(p.health)} hp · {p.kills} elim · {p.bandages} 🩹
                      {!p.alive && p.eliminatedCause ? ` · ${p.eliminatedCause}` : ''}
                    </div>
                  </div>
                  <a className="btn btn-sm" href={`#/profile/${p.playerId}`}>
                    View
                  </a>
                </div>
              ))
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Arena rules</h2>
            </div>
            <ul className="tiny muted rules-list">
              <li>
                Water −{config.hydrationAmount} every {config.hydrationIntervalSeconds}s
                {config.hydrationEnabled ? '' : ' (off)'} · Food −{config.hungerAmount} every{' '}
                {config.hungerIntervalSeconds}s{config.hungerEnabled ? '' : ' (off)'} · Energy −
                {config.energyAmount} every {config.energyIntervalSeconds}s{config.energyEnabled ? '' : ' (off)'}
              </li>
              <li>
                Drink water +{config.waterRestore} · Eat +{config.foodRestore} · Rest +{config.restRestore}
              </li>
              <li>
                Spoiled food: {Math.round(config.spoiledFoodChance * 100)}% chance, −{config.spoiledFoodHealthPenalty} hp
              </li>
              <li>
                Bleeding: −{config.bleedDamagePerMinute} hp/min base, each wound adds {config.attackBleedRate} (cap{' '}
                {config.maxBleedRate})
              </li>
              <li>
                Mild bleeding below {config.lowHealthBleedThreshold} hp: −{config.lowHealthBleedAmount} every{' '}
                {config.lowHealthBleedIntervalSeconds}s, never below {config.bleedHealthFloor} hp
              </li>
              <li>Bandage: stops all bleeding and heals {config.bandageHeal} hp</li>
              <li>
                Rounds: ending a round costs everyone −{config.roundHydrationLoss} water and −{config.roundHungerLoss} food
              </li>
              <li>Health never drains on its own — only bleeding and the health buttons touch it</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
