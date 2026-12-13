import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  handle TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  avatar TEXT NOT NULL DEFAULT '🔥',
  created_at INTEGER NOT NULL,
  matches_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  eliminations INTEGER NOT NULL DEFAULT 0,
  bandages_used INTEGER NOT NULL DEFAULT 0,
  total_survived_ms INTEGER NOT NULL DEFAULT 0,
  best_survived_ms INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  config TEXT NOT NULL,
  round INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  last_tick_at INTEGER NOT NULL,
  tick_count INTEGER NOT NULL DEFAULT 0,
  state_version INTEGER NOT NULL DEFAULT 0,
  winner_player_id TEXT,
  winner_name TEXT
);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  health REAL NOT NULL,
  hydration REAL NOT NULL,
  hunger REAL NOT NULL,
  energy REAL NOT NULL,
  bleeding INTEGER NOT NULL DEFAULT 0,
  bleed_rate REAL NOT NULL DEFAULT 0,
  bandages INTEGER NOT NULL DEFAULT 0,
  alive INTEGER NOT NULL DEFAULT 1,
  kills INTEGER NOT NULL DEFAULT 0,
  damage_dealt REAL NOT NULL DEFAULT 0,
  damage_taken REAL NOT NULL DEFAULT 0,
  survived_ms INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  eliminated_at INTEGER,
  eliminated_cause TEXT,
  UNIQUE (match_id, player_id)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL,
  participant_id TEXT,
  player_id TEXT,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  match_id TEXT,
  status INTEGER NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cooldowns (
  participant_id TEXT NOT NULL,
  action TEXT NOT NULL,
  ready_at INTEGER NOT NULL,
  PRIMARY KEY (participant_id, action)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL,
  player_id TEXT,
  participant_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_match ON events (match_id, created_at);
CREATE INDEX IF NOT EXISTS idx_participants_match ON participants (match_id);
CREATE INDEX IF NOT EXISTS idx_notifications_match ON notifications (match_id, created_at);
CREATE INDEX IF NOT EXISTS idx_notifications_player ON notifications (match_id, player_id);
`;

/**
 * Columns added after the first release. Existing databases are upgraded in
 * place so no arena, player or result is ever lost on redeploy.
 */
const COLUMN_MIGRATIONS = [
  ['matches', 'last_event_at', 'INTEGER'],
  ['matches', 'last_gift_at', 'INTEGER'],
  ['participants', 'round_applied', 'INTEGER NOT NULL DEFAULT 0'],
  ['participants', 'mild_bleeding', 'INTEGER NOT NULL DEFAULT 0'],
  ['participants', 'bleed_suppressed', 'INTEGER NOT NULL DEFAULT 0'],
];

function applyMigrations(store) {
  for (const [table, column, definition] of COLUMN_MIGRATIONS) {
    let info = [];
    try {
      info = store.all(`PRAGMA table_info(${table})`);
    } catch {
      info = [];
    }
    if (!info.length) continue;
    if (!info.some((row) => row.name === column)) {
      store.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
}

/**
 * Opens (or creates) the arena database.
 * Uses sql.js: SQLite compiled to WebAssembly, so no native build step is needed.
 * `file === ':memory:'` keeps everything in memory (used by tests).
 */
export async function openDatabase(file = ':memory:') {
  const SQL = await initSqlJs();
  const persistent = Boolean(file) && file !== ':memory:';

  let db;
  if (persistent && fs.existsSync(file)) {
    db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
  } else {
    db = new SQL.Database();
  }
  db.run(SCHEMA);

  let saveTimer = null;
  let closed = false;

  const flush = () => {
    if (!persistent || closed) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const bytes = Buffer.from(db.export());
    const target = path.resolve(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
  };

  const scheduleSave = () => {
    if (!persistent || closed || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flush();
    }, 150);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  };

  const all = (sql, params = []) => {
    const stmt = db.prepare(sql);
    try {
      if (params && params.length) stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  };

  const get = (sql, params = []) => all(sql, params)[0] ?? null;

  const run = (sql, params = []) => {
    db.run(sql, params);
    scheduleSave();
  };

  const tx = (fn) => {
    db.run('BEGIN');
    try {
      const result = fn();
      db.run('COMMIT');
      scheduleSave();
      return result;
    } catch (error) {
      try {
        db.run('ROLLBACK');
      } catch {
        /* ignore rollback failures */
      }
      throw error;
    }
  };

  const close = () => {
    flush();
    closed = true;
    db.close();
  };

  const store = { raw: db, all, get, run, tx, flush, close, file, persistent };
  applyMigrations(store);
  return store;
}
