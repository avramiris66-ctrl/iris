import React from 'react';

export function Meter({ label, value, max = 100, tone = 'health', hint }) {
  const pct = Math.max(0, Math.min(100, (Number(value) || 0) / (max || 100) * 100));
  const critical = pct <= 20;
  return (
    <div className={`meter${critical ? ' critical' : ''}`}>
      <div className="meter-head">
        <span>
          {label}
          {hint ? <em style={{ fontStyle: 'normal', opacity: 0.6 }}> {hint}</em> : null}
        </span>
        <strong>{Math.round(Number(value) || 0)}</strong>
      </div>
      <div className="meter-track">
        <div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

const STATUS_LABEL = {
  lobby: 'Lobby',
  running: 'Live',
  paused: 'Paused',
  finished: 'Finished',
};

export function StatusPill({ status }) {
  const cls = ['lobby', 'running', 'paused', 'finished'].includes(status) ? status : '';
  return <span className={`pill ${cls}`}>{STATUS_LABEL[status] || status || 'Unknown'}</span>;
}

export function Avatar({ emoji = '🔥', size = '' }) {
  return <div className={`avatar ${size}`}>{emoji}</div>;
}

export function Stat({ label, value, suffix = '' }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <strong>
        {value}
        {suffix}
      </strong>
    </div>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Toast({ message }) {
  if (!message) return null;
  return <div className="toast">{message}</div>;
}

export function clock(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function timeAgo(ts) {
  if (!ts) return '—';
  const diff = Math.max(0, Date.now() - Number(ts));
  if (diff < 60_000) return 'just now';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const FEED_ICON = {
  elimination: '💀',
  victory: '🏆',
  bleed: '🩸',
  bandage: '🩹',
  system: '📣',
  join: '➡️',
  leave: '⬅️',
  action: '•',
};

export function Feed({ events = [] }) {
  if (!events.length) return <Empty>No arena chatter yet.</Empty>;
  return (
    <div className="feed">
      {events.map((event) => (
        <div
          key={event.id}
          className={`feed-item ${event.type === 'elimination' ? 'elimination' : ''} ${
            event.type === 'victory' ? 'victory' : ''
          }`}
        >
          <span className="feed-time">{new Date(event.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          <span>
            {FEED_ICON[event.type] || FEED_ICON.action} {event.message}
          </span>
        </div>
      ))}
    </div>
  );
}
