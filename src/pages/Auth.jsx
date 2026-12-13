import { useEffect, useState } from 'react';
import { api } from '../api.js';

const FALLBACK_AVATARS = ['🔥', '🐺', '🦅', '🐍', '🦂', '🐅', '🦈', '👑', '💀', '⚔️', '🛡️', '🌪️'];

export default function Auth({ onAuthed, onOrganizer }) {
  const [mode, setMode] = useState('signin');
  const [displayName, setDisplayName] = useState('');
  const [pin, setPin] = useState('');
  const [avatar, setAvatar] = useState(FALLBACK_AVATARS[0]);
  const [avatars, setAvatars] = useState(FALLBACK_AVATARS);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api('/avatars')
      .then((data) => {
        if (alive && Array.isArray(data.avatars) && data.avatars.length) setAvatars(data.avatars);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const path = mode === 'create' ? '/players/register' : '/players/login';
      const body = mode === 'create' ? { displayName, pin, avatar } : { displayName, pin };
      const data = await api(path, { method: 'POST', body });
      onAuthed({ token: data.token, kind: 'player', player: data.player });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid two" style={{ alignItems: 'start' }}>
      <div className="card">
        <div className="row" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'signin' ? 'btn-primary' : ''}`}
            onClick={() => setMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            className={`btn btn-sm ${mode === 'create' ? 'btn-primary' : ''}`}
            onClick={() => setMode('create')}
          >
            Create fighter
          </button>
        </div>

        <form className="stack" onSubmit={submit} style={{ gap: 14 }}>
          <div className="field">
            <label htmlFor="fighter-name">Fighter name</label>
            <input
              id="fighter-name"
              className="input"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Iris"
              autoComplete="username"
              maxLength={24}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="fighter-pin">PIN (4-8 digits)</label>
            <input
              id="fighter-pin"
              className="input"
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder="••••"
              inputMode="numeric"
              autoComplete="current-password"
              required
            />
          </div>

          {mode === 'create' ? (
            <div className="field">
              <label>Sigil</label>
              <div className="avatar-picker">
                {avatars.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`avatar-option ${avatar === option ? 'sel' : ''}`}
                    onClick={() => setAvatar(option)}
                    aria-label={`Choose ${option}`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {error ? <div className="banner bleed">{error}</div> : null}

          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Working…' : mode === 'create' ? 'Forge my fighter' : 'Enter the arena'}
          </button>
        </form>

        <p className="tiny muted" style={{ marginTop: 14 }}>
          Your name and PIN are the only way back into your profile — pick something you will remember.
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>What awaits</h2>
        </div>
        <ul className="tiny muted" style={{ paddingLeft: 18, lineHeight: 1.9 }}>
          <li>Hydration, hunger and energy drop automatically, every minute, on the server.</li>
          <li>Health never drops on its own — only bleeding and the organizer's health buttons cost health.</li>
          <li>Below 50 health a mild bleed starts; it slows at a safety floor and can never kill you.</li>
          <li>Attacks can open bleeding wounds that keep draining health until you bandage them.</li>
          <li>You start with a couple of bandages. USE BANDAGE stops the bleeding and heals a little.</li>
          <li>Close the app, come back later: the arena kept running without you.</li>
        </ul>
        <div className="hr" />
        <button type="button" className="btn btn-sm" onClick={onOrganizer}>
          I run the games — organizer console
        </button>
      </div>
    </div>
  );
}
