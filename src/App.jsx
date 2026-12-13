import { useCallback, useEffect, useState } from 'react';
import { api, getOrganizerToken, getToken, setToken } from './api.js';
import { Avatar } from './components/ui.jsx';
import Arena from './pages/Arena.jsx';
import Auth from './pages/Auth.jsx';
import Landing from './pages/Landing.jsx';
import Organizer from './pages/Organizer.jsx';
import PlayerHub from './pages/PlayerHub.jsx';
import Profile from './pages/Profile.jsx';

export function navigate(to) {
  const next = `#${to}`;
  if (window.location.hash === next) return;
  window.location.hash = next;
}

function useRoute() {
  const read = () => (window.location.hash || '#/').replace(/^#/, '') || '/';
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onHash = () => setRoute(read());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return route;
}

const NAV = [
  { to: '/', label: 'Arenas' },
  { to: '/play', label: 'Play' },
  { to: '/organizer', label: 'Organizer' },
];

export default function App() {
  const route = useRoute();
  const [session, setSession] = useState({ ready: false, kind: null, player: null });
  const [toast, setToast] = useState('');

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      const token = getToken();
      if (!token) {
        if (!cancelled) setSession({ ready: true, kind: null, player: null });
        return;
      }
      try {
        const me = await api('/auth/me', { token });
        if (cancelled) return;
        setSession({
          ready: true,
          kind: me.kind,
          player: me.player || null,
        });
      } catch {
        setToken('');
        if (!cancelled) setSession({ ready: true, kind: null, player: null });
      }
    };
    boot();
    return () => {
      cancelled = true;
    };
  }, []);

  const flash = useCallback((message) => {
    setToast(message);
    window.setTimeout(() => setToast((current) => (current === message ? '' : current)), 3200);
  }, []);

  const onAuthed = useCallback((payload) => {
    setToken(payload.token);
    setSession({ ready: true, kind: payload.kind, player: payload.player || null });
    navigate('/play');
  }, []);

  const signOut = useCallback(() => {
    setToken('');
    setSession({ ready: true, kind: null, player: null });
    navigate('/');
  }, []);

  const refreshSession = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    try {
      const me = await api('/auth/me', { token });
      setSession({ ready: true, kind: me.kind, player: me.player || null });
    } catch {
      /* ignore */
    }
  }, []);

  const parts = route.split('/').filter(Boolean);
  const page = parts[0] || '';
  let view = null;

  if (page === '' || page === 'arenas') {
    view = <Landing session={session} onEnter={() => navigate('/play')} onOpen={(id) => navigate(`/arena/${id}`)} />;
  } else if (page === 'play') {
    view = session.kind === 'player' ? (
      <PlayerHub
        session={session}
        onOpen={(id) => navigate(`/arena/${id}`)}
        onFlash={flash}
        onNeedAuth={() => navigate('/play')}
      />
    ) : (
      <Auth onAuthed={onAuthed} onOrganizer={() => navigate('/organizer')} />
    );
  } else if (page === 'arena' && parts[1]) {
    view = (
      <Arena
        matchId={parts[1]}
        session={session}
        onFlash={flash}
        onNeedAuth={() => navigate('/play')}
        onOpenPlayer={(id) => navigate(`/profile/${id}`)}
      />
    );
  } else if (page === 'profile' && parts[1]) {
    view = <Profile playerId={parts[1]} session={session} onOpen={(id) => navigate(`/arena/${id}`)} />;
  } else if (page === 'organizer') {
    view = <Organizer onFlash={flash} onOpen={(id) => navigate(`/arena/${id}`)} />;
  } else {
    view = <Landing session={session} onEnter={() => navigate('/play')} onOpen={(id) => navigate(`/arena/${id}`)} />;
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/">
            <span className="brand-mark">⚔</span>
            <span>
              <span className="full">The Arena</span>
              <small>by Iris</small>
            </span>
          </a>
          <nav className="nav">
            {NAV.map((item) => {
              const active = item.to === '/' ? page === '' || page === 'arenas' : page === item.to.slice(1);
              return (
                <a key={item.to} href={`#${item.to}`} className={active ? 'active' : ''}>
                  {item.label}
                </a>
              );
            })}
            {session.kind === 'player' && session.player ? (
              <>
                <a
                  href={`#/profile/${session.player.id}`}
                  className={page === 'profile' ? 'active' : ''}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 8, paddingLeft: 6 }}
                >
                  <Avatar emoji={session.player.avatar} />
                  <span>{session.player.displayName}</span>
                </a>
                <button type="button" className="btn btn-sm" onClick={signOut}>
                  Sign out
                </button>
              </>
            ) : null}
            {getOrganizerToken() ? (
              <span className="pill" title="Organizer session saved in this browser">
                Organizer
              </span>
            ) : null}
          </nav>
        </div>
      </header>

      <main className="shell">{view}</main>

      <footer className="footer">
        THE ARENA by Iris · hydration, hunger, energy, bleeding and bandages simulated on the server, tick by tick.
      </footer>

      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  );
}
