import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, getOrganizerToken, setOrganizerToken } from '../api.js';

const STATS = [
  { key: 'health', label: 'Health' },
  { key: 'hydration', label: 'Water' },
  { key: 'hunger', label: 'Food' },
  { key: 'energy', label: 'Energy' },
];

const REDUCTIONS = [
  { key: 'hydration', label: 'Water' },
  { key: 'hunger', label: 'Food' },
  { key: 'energy', label: 'Energy' },
];

const EVENT_KINDS = [
  { value: 'custom', label: 'Custom' },
  { value: 'storm', label: 'Storm' },
  { value: 'weather', label: 'Weather change' },
  { value: 'zone', label: 'Inaccessible zone' },
  { value: 'favorable', label: 'Favorable weather' },
];

function NumberField({ label, value, onChange, step = 1, min = 0, max = 100000, hint }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint ? <em className="tiny muted" style={{ fontStyle: 'normal' }}>{hint}</em> : null}
    </label>
  );
}

function Toggle({ label, checked, onChange }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export default function Organizer({ onFlash, onOpen }) {
  const [token, setToken] = useState(getOrganizerToken());
  const [passcode, setPasscode] = useState('');
  const [matches, setMatches] = useState([]);
  const [selected, setSelected] = useState('');
  const [snapshot, setSnapshot] = useState(null);
  const [config, setConfig] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [eventForm, setEventForm] = useState({ title: '', description: '', kind: 'custom' });
  const [giftForm, setGiftForm] = useState({ participantId: '', random: false, message: '', health: 0, hydration: 10, hunger: 10, energy: 10 });
  const [adjust, setAdjust] = useState({});

  const authToken = token || undefined;

  const loadMatches = useCallback(async () => {
    try {
      const data = await api('/matches');
      setMatches(data.matches || []);
      setSelected((current) => current || data.matches?.[0]?.id || '');
    } catch (err) {
      onFlash?.(err.message);
    }
  }, [onFlash]);

  const loadSnapshot = useCallback(async (matchId) => {
    if (!matchId) {
      setSnapshot(null);
      return;
    }
    try {
      const data = await api(`/matches/${matchId}`, { token: authToken });
      setSnapshot(data);
      setConfig(data.config);
    } catch (err) {
      onFlash?.(err.message);
    }
  }, [authToken, onFlash]);

  useEffect(() => {
    loadMatches();
  }, [loadMatches]);

  useEffect(() => {
    loadSnapshot(selected);
    if (!selected) return undefined;
    const timer = setInterval(() => loadSnapshot(selected), 5000);
    return () => clearInterval(timer);
  }, [selected, loadSnapshot]);

  const login = async (e) => {
    e.preventDefault();
    setBusy('login');
    try {
      const res = await api('/organizer/login', { method: 'POST', body: { passcode } });
      setOrganizerToken(res.token);
      setToken(res.token);
      setPasscode('');
      onFlash?.('Organizer unlocked.');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const createMatch = async (e) => {
    e.preventDefault();
    setBusy('create');
    try {
      const snap = await api('/matches', { method: 'POST', body: { name: name || 'New arena' }, token: authToken });
      setName('');
      await loadMatches();
      setSelected(snap.match.id);
      onFlash?.(`Arena created — code ${snap.match.code}`);
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const patch = async (body, label) => {
    if (!selected) return;
    setBusy(label);
    try {
      const snap = await api(`/matches/${selected}`, { method: 'PATCH', body, token: authToken });
      setSnapshot(snap);
      setConfig(snap.config);
      await loadMatches();
      onFlash?.(`${label} applied`);
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const saveConfig = async () => {
    await patch({ config }, 'Configuration');
  };

  const endRound = async () => {
    if (!selected) return;
    setBusy('round');
    try {
      const key = `round-${selected}-${Date.now()}`;
      const res = await api(`/matches/${selected}/rounds/end`, {
        method: 'POST',
        body: { round: snapshot?.match?.round ?? null, requestId: key },
        token: authToken,
        idempotencyKey: key,
      });
      if (res.snapshot) {
        setSnapshot(res.snapshot);
        setConfig(res.snapshot.config);
      }
      onFlash?.(res.skipped ? 'Round was already closed.' : `Round ${res.closedRound} closed for ${res.affected} players`);
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const sendEvent = async (e) => {
    e.preventDefault();
    if (!selected) return;
    setBusy('event');
    try {
      const snap = await api(`/matches/${selected}/events`, {
        method: 'POST',
        body: eventForm,
        token: authToken,
      });
      setSnapshot(snap);
      setEventForm({ title: '', description: '', kind: 'custom' });
      onFlash?.('Event sent to every player');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const sendGift = async (e) => {
    e.preventDefault();
    if (!selected) return;
    setBusy('gift');
    try {
      const res = await api(`/matches/${selected}/gifts`, {
        method: 'POST',
        body: {
          participantId: giftForm.random ? null : giftForm.participantId || null,
          random: giftForm.random,
          message: giftForm.message,
          amounts: {
            health: Number(giftForm.health) || 0,
            hydration: Number(giftForm.hydration) || 0,
            hunger: Number(giftForm.hunger) || 0,
            energy: Number(giftForm.energy) || 0,
          },
        },
        token: authToken,
      });
      if (res.snapshot) {
        setSnapshot(res.snapshot);
        setConfig(res.snapshot.config);
      }
      onFlash?.(`Private gift sent to ${res.recipientName || 'a player'}`);
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const adjustStat = async (participantId, field, value) => {
    if (!selected) return;
    setBusy(`adjust-${participantId}-${field}`);
    try {
      const res = await api(`/matches/${selected}/participants/${participantId}/adjust`, {
        method: 'POST',
        body: { field, value },
        token: authToken,
      });
      if (res.snapshot) {
        setSnapshot(res.snapshot);
        setConfig(res.snapshot.config);
      }
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const eliminate = async (participantId) => {
    if (!selected) return;
    setBusy(`elim-${participantId}`);
    try {
      const snap = await api(`/matches/${selected}/participants/${participantId}/eliminate`, {
        method: 'POST',
        body: { cause: 'organizer' },
        token: authToken,
      });
      setSnapshot(snap);
      onFlash?.('Player eliminated');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const kick = async (participantId) => {
    if (!selected) return;
    setBusy(`kick-${participantId}`);
    try {
      await api(`/matches/${selected}/participants/${participantId}`, { method: 'DELETE', token: authToken });
      await loadSnapshot(selected);
      onFlash?.('Player removed');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const resetMatch = async () => {
    if (!selected) return;
    setBusy('reset');
    try {
      const snap = await api(`/matches/${selected}/reset`, { method: 'POST', token: authToken });
      setSnapshot(snap);
      setConfig(snap.config);
      onFlash?.('Arena reset');
    } catch (err) {
      onFlash?.(err.message);
    } finally {
      setBusy('');
    }
  };

  const participants = snapshot?.participants || [];
  const match = snapshot?.match || null;
  const aliveParticipants = useMemo(() => participants.filter((p) => p.alive), [participants]);

  if (!token) {
    return (
      <div className="stack" style={{ maxWidth: 420 }}>
        <div className="card">
          <div className="card-head">
            <h2>Organizer access</h2>
          </div>
          <p className="tiny muted">
            Enter the organizer passcode to run arenas, configure the simulation and send events.
          </p>
          <form className="stack" onSubmit={login} style={{ gap: 12, marginTop: 14 }}>
            <label className="field">
              <span>Passcode</span>
              <input
                className="input"
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="••••••"
                autoComplete="current-password"
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={busy === 'login' || !passcode}>
              Unlock dashboard
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="spread">
        <div className="row" style={{ gap: 10 }}>
          <h1 style={{ fontSize: 21 }}>Organizer</h1>
          {match ? <span className="code-chip">{match.code}</span> : null}
          {match ? <span className="pill">{match.status}</span> : null}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setOrganizerToken('');
            setToken('');
          }}
        >
          Lock dashboard
        </button>
      </div>

      <div className="grid two">
        <div className="card">
          <div className="card-head">
            <h2>Arenas</h2>
            <span className="pill">{matches.length}</span>
          </div>
          <div className="stack" style={{ gap: 8 }}>
            {matches.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn btn-sm ${item.id === selected ? 'btn-primary' : ''}`}
                style={{ justifyContent: 'space-between' }}
                onClick={() => setSelected(item.id)}
              >
                <span>{item.name}</span>
                <span className="tiny">{item.code} · {item.status}</span>
              </button>
            ))}
            {matches.length === 0 ? <p className="tiny muted">No arenas yet.</p> : null}
          </div>
          <form className="row" style={{ marginTop: 14, gap: 8 }} onSubmit={createMatch}>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Arena name"
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy === 'create'}>
              Create
            </button>
          </form>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Round &amp; arena control</h2>
            {match ? <span className="pill">Round {match.round}</span> : null}
          </div>
          {!match ? (
            <p className="tiny muted">Select an arena.</p>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              <div className="row wrap">
                <button type="button" className="btn btn-sm" disabled={busy === 'start'} onClick={() => patch({ status: 'running' }, 'Arena started')}>
                  Start arena
                </button>
                <button type="button" className="btn btn-sm" onClick={() => patch({ status: 'paused' }, 'Arena paused')}>
                  Pause
                </button>
                <button type="button" className="btn btn-sm" onClick={() => patch({ status: 'finished' }, 'Arena closed')}>
                  Close
                </button>
                <button type="button" className="btn btn-sm" onClick={resetMatch} disabled={busy === 'reset'}>
                  Reset
                </button>
              </div>
              <button type="button" className="btn btn-primary" onClick={endRound} disabled={busy === 'round'}>
                END ROUND · −{config?.roundHydrationLoss ?? 0} water, −{config?.roundHungerLoss ?? 0} food for everyone
              </button>
              <div className="tiny muted">
                Round closes exactly once: the server stamps each player, so a double click or a retry cannot drain twice.
              </div>
              <div className="row wrap">
                <NumberField
                  label="Water lost per round"
                  value={config?.roundHydrationLoss ?? 0}
                  onChange={(v) => setConfig({ ...config, roundHydrationLoss: v })}
                />
                <NumberField
                  label="Food lost per round"
                  value={config?.roundHungerLoss ?? 0}
                  onChange={(v) => setConfig({ ...config, roundHungerLoss: v })}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {match ? (
        <>
          <div className="card">
            <div className="card-head">
              <h2>Players &amp; statistics</h2>
              <span className="pill">{aliveParticipants.length} alive</span>
            </div>
            <div className="table-scroll">
              <table className="stats-table">
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Health</th>
                    <th>Water</th>
                    <th>Food</th>
                    <th>Energy</th>
                    <th>🩹</th>
                    <th>State</th>
                    <th>Edit</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {participants.map((p) => (
                    <tr key={p.id} className={p.alive ? '' : 'out'}>
                      <td>
                        <strong>{p.avatar} {p.displayName}</strong>
                        <div className="tiny muted">@{p.handle}</div>
                      </td>
                      {STATS.map((stat) => (
                        <td key={stat.key}>{Math.round(p[stat.key])}</td>
                      ))}
                      <td>{p.bandages}</td>
                      <td>
                        {p.alive ? 'alive' : 'out'}
                        {p.bleeding ? <div className="tiny">🩸 {Math.round(p.bleedRate)}/min</div> : null}
                        {p.mildBleeding && !p.bleeding ? <div className="tiny">🩸 mild</div> : null}
                      </td>
                      <td>
                        <div className="edit-cell">
                          {STATS.map((stat) => (
                            <span key={stat.key} className="edit-group">
                              <span className="tiny muted">{stat.label[0]}</span>
                              <input
                                className="input input-xs"
                                type="number"
                                min={0}
                                max={100}
                                value={adjust[`${p.id}-${stat.key}`] ?? ''}
                                placeholder="±"
                                onChange={(e) =>
                                  setAdjust((prev) => ({ ...prev, [`${p.id}-${stat.key}`]: e.target.value }))
                                }
                              />
                              <button
                                type="button"
                                className="btn btn-xs"
                                onClick={() => adjustStat(p.id, stat.key, Number(adjust[`${p.id}-${stat.key}`]) || 0)}
                              >
                                Set
                              </button>
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 4 }}>
                          <button type="button" className="btn btn-xs" onClick={() => eliminate(p.id)} disabled={!p.alive}>
                            Out
                          </button>
                          <button type="button" className="btn btn-xs" onClick={() => kick(p.id)}>
                            Kick
                          </button>
                          <a className="btn btn-xs" href={`#/arena/${match.id}`} onClick={() => onOpen?.(match.id)}>
                            View
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {participants.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="tiny muted">Nobody has joined yet.</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid two">
            <div className="card">
              <div className="card-head">
                <h2>Automatic reductions</h2>
              </div>
              <div className="stack" style={{ gap: 14 }}>
                {REDUCTIONS.map((item) => (
                  <div key={item.key} className="reduction-row">
                    <Toggle
                      label={item.label}
                      checked={Boolean(config?.[`${item.key}Enabled`])}
                      onChange={(v) => setConfig({ ...config, [`${item.key}Enabled`]: v ? 1 : 0 })}
                    />
                    <div className="row wrap" style={{ gap: 10 }}>
                      <NumberField
                        label="Amount"
                        step={0.5}
                        value={config?.[`${item.key}Amount`] ?? 0}
                        onChange={(v) => setConfig({ ...config, [`${item.key}Amount`]: v })}
                      />
                      <NumberField
                        label="Every (seconds)"
                        value={config?.[`${item.key}IntervalSeconds`] ?? 60}
                        onChange={(v) => setConfig({ ...config, [`${item.key}IntervalSeconds`]: v })}
                      />
                    </div>
                  </div>
                ))}
                <div className="hr" />
                <div className="row wrap" style={{ gap: 10 }}>
                  <NumberField label="Drink restores" value={config?.waterRestore ?? 0} onChange={(v) => setConfig({ ...config, waterRestore: v })} />
                  <NumberField label="Eat restores" value={config?.foodRestore ?? 0} onChange={(v) => setConfig({ ...config, foodRestore: v })} />
                  <NumberField label="Rest restores" value={config?.restRestore ?? 0} onChange={(v) => setConfig({ ...config, restRestore: v })} />
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Bleeding &amp; spoiled food</h2>
              </div>
              <div className="stack" style={{ gap: 14 }}>
                <Toggle
                  label="Mild bleeding below threshold"
                  checked={Boolean(config?.lowHealthBleedEnabled)}
                  onChange={(v) => setConfig({ ...config, lowHealthBleedEnabled: v ? 1 : 0 })}
                />
                <div className="row wrap" style={{ gap: 10 }}>
                  <NumberField label="Threshold (hp)" value={config?.lowHealthBleedThreshold ?? 50} onChange={(v) => setConfig({ ...config, lowHealthBleedThreshold: v })} />
                  <NumberField label="Amount (hp)" step={0.5} value={config?.lowHealthBleedAmount ?? 3} onChange={(v) => setConfig({ ...config, lowHealthBleedAmount: v })} />
                  <NumberField label="Every (seconds)" value={config?.lowHealthBleedIntervalSeconds ?? 30} onChange={(v) => setConfig({ ...config, lowHealthBleedIntervalSeconds: v })} />
                  <NumberField label="Safety floor (hp)" value={config?.bleedHealthFloor ?? 5} onChange={(v) => setConfig({ ...config, bleedHealthFloor: v })} hint="Bleeding never drops health below this" />
                </div>
                <div className="hr" />
                <div className="row wrap" style={{ gap: 10 }}>
                  <NumberField label="Spoil chance (0-1)" step={0.05} max={1} value={config?.spoiledFoodChance ?? 0} onChange={(v) => setConfig({ ...config, spoiledFoodChance: v })} />
                  <NumberField label="Spoil health penalty" value={config?.spoiledFoodHealthPenalty ?? 0} onChange={(v) => setConfig({ ...config, spoiledFoodHealthPenalty: v })} />
                  <NumberField label="Spoil food restore ×" step={0.1} max={1} value={config?.spoiledFoodRestoreFactor ?? 0.5} onChange={(v) => setConfig({ ...config, spoiledFoodRestoreFactor: v })} />
                </div>
                <div className="hr" />
                <div className="row wrap" style={{ gap: 10 }}>
                  <NumberField label="Wound bleed rate" step={0.5} value={config?.attackBleedRate ?? 0} onChange={(v) => setConfig({ ...config, attackBleedRate: v })} />
                  <NumberField label="Max bleed rate" value={config?.maxBleedRate ?? 0} onChange={(v) => setConfig({ ...config, maxBleedRate: v })} />
                  <NumberField label="Bandage heals" value={config?.bandageHeal ?? 0} onChange={(v) => setConfig({ ...config, bandageHeal: v })} />
                  <NumberField label="Starting bandages" value={config?.startingBandages ?? 0} onChange={(v) => setConfig({ ...config, startingBandages: v })} />
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Save configuration</h2>
              <span className="tiny muted">Applies to this arena only</span>
            </div>
            <div className="row wrap" style={{ gap: 10 }}>
              <NumberField label="Tick (seconds)" value={config?.tickSeconds ?? 5} onChange={(v) => setConfig({ ...config, tickSeconds: v })} />
              <NumberField label="Action cooldown (s)" value={config?.actionCooldownSeconds ?? 8} onChange={(v) => setConfig({ ...config, actionCooldownSeconds: v })} />
              <NumberField label="Attack damage" value={config?.attackDamage ?? 9} onChange={(v) => setConfig({ ...config, attackDamage: v })} />
              <NumberField label="Max health-button damage" value={config?.manualDamageMax ?? 20} onChange={(v) => setConfig({ ...config, manualDamageMax: v })} />
            </div>
            <button type="button" className="btn btn-primary" style={{ marginTop: 14 }} onClick={saveConfig} disabled={busy === 'Configuration'}>
              Save configuration
            </button>
          </div>

          <div className="grid two">
            <div className="card">
              <div className="card-head">
                <h2>Global events</h2>
                <span className="pill">{snapshot?.notifications?.length || 0} sent</span>
              </div>
              <form className="stack" style={{ gap: 12 }} onSubmit={sendEvent}>
                <label className="field">
                  <span>Title</span>
                  <input
                    className="input"
                    value={eventForm.title}
                    onChange={(e) => setEventForm({ ...eventForm, title: e.target.value })}
                    placeholder="Storm incoming"
                  />
                </label>
                <label className="field">
                  <span>Description</span>
                  <textarea
                    className="input"
                    rows={2}
                    value={eventForm.description}
                    onChange={(e) => setEventForm({ ...eventForm, description: e.target.value })}
                    placeholder="A storm rolls over the arena. Shelter or lose supplies."
                  />
                </label>
                <label className="field">
                  <span>Kind</span>
                  <select
                    className="input"
                    value={eventForm.kind}
                    onChange={(e) => setEventForm({ ...eventForm, kind: e.target.value })}
                  >
                    {EVENT_KINDS.map((kind) => (
                      <option key={kind.value} value={kind.value}>{kind.label}</option>
                    ))}
                  </select>
                </label>
                <button type="submit" className="btn btn-primary" disabled={busy === 'event' || !eventForm.title}>
                  Send to all players
                </button>
              </form>
              <div className="hr" />
              <Toggle
                label="Automatic arena events"
                checked={Boolean(config?.autoEventsEnabled)}
                onChange={(v) => setConfig({ ...config, autoEventsEnabled: v ? 1 : 0 })}
              />
              <div className="row wrap" style={{ gap: 10, marginTop: 10 }}>
                <NumberField label="Event interval (s)" value={config?.eventIntervalSeconds ?? 90} onChange={(v) => setConfig({ ...config, eventIntervalSeconds: v })} />
              </div>
            </div>

            <div className="card">
              <div className="card-head">
                <h2>Sponsor gifts</h2>
                <span className="pill">private</span>
              </div>
              <form className="stack" style={{ gap: 12 }} onSubmit={sendGift}>
                <label className="field">
                  <span>Recipient</span>
                  <select
                    className="input"
                    value={giftForm.random ? 'random' : giftForm.participantId}
                    onChange={(e) =>
                      setGiftForm({
                        ...giftForm,
                        random: e.target.value === 'random',
                        participantId: e.target.value === 'random' ? '' : e.target.value,
                      })
                    }
                  >
                    <option value="">Select a player…</option>
                    <option value="random">🎲 Random player</option>
                    {participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName} ({Math.round(p.health)} hp)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Message</span>
                  <textarea
                    className="input"
                    rows={2}
                    value={giftForm.message}
                    onChange={(e) => setGiftForm({ ...giftForm, message: e.target.value })}
                    placeholder={config?.sponsorGiftMessage || 'A sponsor sends supplies.'}
                  />
                </label>
                <div className="row wrap" style={{ gap: 10 }}>
                  <NumberField label="Health" value={giftForm.health} onChange={(v) => setGiftForm({ ...giftForm, health: v })} />
                  <NumberField label="Water" value={giftForm.hydration} onChange={(v) => setGiftForm({ ...giftForm, hydration: v })} />
                  <NumberField label="Food" value={giftForm.hunger} onChange={(v) => setGiftForm({ ...giftForm, hunger: v })} />
                  <NumberField label="Energy" value={giftForm.energy} onChange={(v) => setGiftForm({ ...giftForm, energy: v })} />
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy === 'gift' || (!giftForm.random && !giftForm.participantId)}>
                  Send private gift
                </button>
              </form>
              <div className="hr" />
              <Toggle
                label="Automatic sponsor gifts"
                checked={Boolean(config?.autoGiftsEnabled)}
                onChange={(v) => setConfig({ ...config, autoGiftsEnabled: v ? 1 : 0 })}
              />
              <div className="row wrap" style={{ gap: 10, marginTop: 10 }}>
                <NumberField label="Gift interval (s)" value={config?.giftIntervalSeconds ?? 180} onChange={(v) => setConfig({ ...config, giftIntervalSeconds: v })} />
                <NumberField label="Auto gift amount" value={config?.sponsorGiftAmount ?? 10} onChange={(v) => setConfig({ ...config, sponsorGiftAmount: v })} />
              </div>
              <label className="field" style={{ marginTop: 10 }}>
                <span>Default gift message</span>
                <input
                  className="input"
                  value={config?.sponsorGiftMessage ?? ''}
                  onChange={(e) => setConfig({ ...config, sponsorGiftMessage: e.target.value })}
                />
              </label>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Event log</h2>
            </div>
            <div className="notice-list">
              {(snapshot?.notifications || []).map((notice) => (
                <div key={notice.id} className={`notice ${notice.kind}`}>
                  <div className="notice-title">
                    {notice.title}
                    {notice.private ? <span className="badge">private</span> : null}
                  </div>
                  <div className="tiny muted">{notice.body}</div>
                  <div className="notice-time">
                    {new Date(notice.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              ))}
              {(snapshot?.notifications || []).length === 0 ? <p className="tiny muted">Nothing sent yet.</p> : null}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
