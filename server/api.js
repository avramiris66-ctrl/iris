import express from 'express';
import {
  adjustParticipant,
  advanceMatch,
  createMatch,
  eliminateParticipant,
  endRound,
  getSnapshot,
  joinMatch,
  kickParticipant,
  leaveMatch,
  listMatches,
  listNotifications,
  performAction,
  resetMatch,
  sendArenaEvent,
  sendSponsorGift,
  setMatchStatus,
  updateMatchConfig,
  ArenaError,
} from './engine.js';
import { hashPin, newId, newToken } from './util.js';

const AVATARS = ['🔥', '🐺', '🦅', '🐍', '🦂', '🐅', '🦈', '👑', '💀', '⚔️', '🛡️', '🌪️'];

function bearer(req) {
  const header = req.get('authorization') || '';
  return header.replace(/^Bearer\s+/i, '').trim();
}

function sanitizeName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

export function createApi({ db, organizerPasscode, broadcast }) {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  const sessionFor = (token) => {
    if (!token) return null;
    const row = db.get('SELECT * FROM sessions WHERE token = ?', [token]);
    if (!row) return null;
    if (row.kind === 'player') {
      const player = db.get('SELECT * FROM players WHERE id = ?', [row.subject_id]);
      if (!player) return null;
      return { kind: 'player', subjectId: player.id, player };
    }
    return { kind: 'organizer', subjectId: row.subject_id };
  };

  const requirePlayer = (req, res, next) => {
    const session = sessionFor(bearer(req));
    if (!session || session.kind !== 'player') {
      return res.status(401).json({ error: 'Sign in to enter the arena' });
    }
    req.session = session;
    return next();
  };

  const requireOrganizer = (req, res, next) => {
    const session = sessionFor(bearer(req));
    if (!session || session.kind !== 'organizer') {
      return res.status(401).json({ error: 'Organizer sign-in required' });
    }
    req.session = session;
    return next();
  };

  const profileFor = (playerId) => {
    const player = db.get('SELECT * FROM players WHERE id = ?', [playerId]);
    if (!player) return null;
    const history = db
      .all(
        `SELECT p.*, m.name AS match_name, m.status AS match_status, m.code AS match_code, m.ended_at
         FROM participants p JOIN matches m ON m.id = p.match_id
         WHERE p.player_id = ? ORDER BY p.joined_at DESC LIMIT 20`,
        [playerId],
      )
      .map((row) => ({
        matchId: row.match_id,
        matchName: row.match_name,
        matchCode: row.match_code,
        matchStatus: row.match_status,
        health: Math.round(row.health),
        alive: Boolean(row.alive),
        kills: row.kills,
        bandages: row.bandages,
        survivedMs: row.survived_ms,
        joinedAt: row.joined_at,
        eliminatedCause: row.eliminated_cause,
      }));
    return {
      player: {
        id: player.id,
        displayName: player.display_name,
        handle: player.handle,
        avatar: player.avatar,
        createdAt: player.created_at,
        matchesPlayed: player.matches_played,
        wins: player.wins,
        eliminations: player.eliminations,
        bandagesUsed: player.bandages_used,
        totalSurvivedMs: player.total_survived_ms,
        bestSurvivedMs: player.best_survived_ms,
      },
      history,
    };
  };

  router.get('/health', (req, res) => {
    res.json({ ok: true, app: 'THE ARENA by Iris', time: Date.now() });
  });

  router.get('/avatars', (req, res) => res.json({ avatars: AVATARS }));

  // ---------------------------------------------------------------- auth
  router.post('/players/register', (req, res) => {
    const displayName = sanitizeName(req.body?.displayName);
    const pin = String(req.body?.pin || '');
    const avatar = AVATARS.includes(req.body?.avatar) ? req.body.avatar : AVATARS[0];

    if (displayName.length < 2 || displayName.length > 24) {
      return res.status(400).json({ error: 'Fighter name must be 2-24 characters' });
    }
    if (!/^\d{4,8}$/.test(pin)) {
      return res.status(400).json({ error: 'PIN must be 4-8 digits' });
    }
    const handle = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'fighter';
    const clash = db.get('SELECT id FROM players WHERE handle = ?', [handle]);
    if (clash) return res.status(409).json({ error: 'That fighter name is taken' });

    const id = newId('ply');
    const token = newToken();
    db.tx(() => {
      db.run(
        'INSERT INTO players (id, display_name, handle, pin_hash, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, displayName, handle, hashPin(pin), avatar, Date.now()],
      );
      db.run('INSERT INTO sessions (token, subject_id, kind, created_at) VALUES (?, ?, ?, ?)', [
        token,
        id,
        'player',
        Date.now(),
      ]);
    });
    return res.status(201).json({ token, ...profileFor(id) });
  });

  router.post('/players/login', (req, res) => {
    const displayName = sanitizeName(req.body?.displayName);
    const pin = String(req.body?.pin || '');
    const handle = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const player = db.get('SELECT * FROM players WHERE handle = ? OR lower(display_name) = lower(?)', [
      handle,
      displayName,
    ]);
    if (!player || player.pin_hash !== hashPin(pin)) {
      return res.status(401).json({ error: 'Unknown fighter or wrong PIN' });
    }
    const token = newToken();
    db.run('INSERT INTO sessions (token, subject_id, kind, created_at) VALUES (?, ?, ?, ?)', [
      token,
      player.id,
      'player',
      Date.now(),
    ]);
    return res.json({ token, ...profileFor(player.id) });
  });

  router.post('/organizer/login', (req, res) => {
    const passcode = String(req.body?.passcode || '');
    if (passcode !== organizerPasscode) {
      return res.status(401).json({ error: 'Wrong organizer passcode' });
    }
    const token = newToken();
    db.run('INSERT INTO sessions (token, subject_id, kind, created_at) VALUES (?, ?, ?, ?)', [
      token,
      'organizer',
      'organizer',
      Date.now(),
    ]);
    return res.json({ token, kind: 'organizer' });
  });

  router.get('/auth/me', (req, res) => {
    const session = sessionFor(bearer(req));
    if (!session) return res.status(401).json({ error: 'Not signed in' });
    if (session.kind === 'organizer') return res.json({ kind: 'organizer' });
    return res.json({ kind: 'player', ...profileFor(session.subjectId) });
  });

  // ------------------------------------------------------------- players
  router.get('/leaderboard', (req, res) => {
    const rows = db.all(
      'SELECT * FROM players ORDER BY wins DESC, eliminations DESC, matches_played DESC LIMIT 20',
    );
    res.json({
      players: rows.map((p) => ({
        id: p.id,
        displayName: p.display_name,
        avatar: p.avatar,
        wins: p.wins,
        matchesPlayed: p.matches_played,
        eliminations: p.eliminations,
        bestSurvivedMs: p.best_survived_ms,
      })),
    });
  });

  router.get('/players/:id', (req, res) => {
    const profile = profileFor(req.params.id);
    if (!profile) return res.status(404).json({ error: 'Fighter not found' });
    res.json(profile);
  });

  // ------------------------------------------------------------- matches
  router.get('/matches', (req, res) => {
    res.json({ matches: listMatches(db) });
  });

  router.get('/matches/:id', (req, res) => {
    // Notifications are scoped: a player only ever sees global ones plus their own.
    const session = sessionFor(bearer(req));
    const viewer = session && session.kind === 'player' ? session.subjectId : null;
    const snapshot = getSnapshot(db, req.params.id, viewer);
    if (!snapshot) return res.status(404).json({ error: 'Arena not found' });
    res.json(snapshot);
  });

  router.get('/matches/:id/notifications', (req, res) => {
    const session = sessionFor(bearer(req));
    const viewer = session && session.kind === 'player' ? session.subjectId : null;
    res.json({ notifications: listNotifications(db, req.params.id, viewer) });
  });

  router.post('/matches/join', requirePlayer, (req, res) => {
    const code = String(req.body?.code || '').trim().toUpperCase();
    const match = code
      ? db.get('SELECT id FROM matches WHERE code = ?', [code])
      : req.body?.matchId
        ? db.get('SELECT id FROM matches WHERE id = ?', [req.body.matchId])
        : null;
    if (!match) return res.status(404).json({ error: 'No arena with that code' });
    const snapshot = joinMatch(db, { matchId: match.id, playerId: req.session.subjectId });
    broadcast(match.id);
    res.json(snapshot);
  });

  router.post('/matches/:id/leave', requirePlayer, (req, res) => {
    const snapshot = leaveMatch(db, { matchId: req.params.id, playerId: req.session.subjectId });
    broadcast(req.params.id);
    res.json(snapshot);
  });

  router.post('/matches/:id/action', requirePlayer, (req, res, next) => {
    try {
      const matchId = req.params.id;
      const playerId = req.session.subjectId;
      const type = String(req.body?.type || '');
      const targetParticipantId = req.body?.targetParticipantId || null;
      const amount = req.body?.amount ?? null;
      const rawKey = String(req.get('idempotency-key') || req.body?.requestId || '').slice(0, 120);
      const scope = rawKey ? `${matchId}:${playerId}:${rawKey}` : null;

      // Duplicate-submit guard: the same request key can only take effect once.
      if (scope) {
        const seen = db.get('SELECT payload FROM idempotency WHERE key = ?', [scope]);
        if (seen) {
          const cached = JSON.parse(seen.payload);
          res.set('X-Idempotent-Replay', 'true');
          return res.json({ ...cached, duplicate: true, snapshot: getSnapshot(db, matchId) });
        }
      }

      // Effect guard: an identical intent that already landed moments ago is a
      // repeated tap (flaky network, double click) and must not apply twice.
      if (['drink', 'eat', 'rest', 'bandage', 'attack'].includes(type)) {
        // NOTE: 'damage' is deliberately excluded - each of the 20 health buttons
        // must subtract its exact value even when pressed repeatedly.
        const recent = db.get(
          `SELECT id FROM events WHERE match_id = ? AND player_id = ? AND type = ? AND created_at > ?
           ORDER BY created_at DESC LIMIT 1`,
          [matchId, playerId, `action:${type}`, Date.now() - 3000],
        );
        if (recent) {
          res.set('X-Duplicate-Intent', 'true');
          return res.json({
            ok: true,
            duplicate: true,
            message: 'That action was already applied.',
            snapshot: getSnapshot(db, matchId),
          });
        }
      }

      const result = performAction(db, { matchId, playerId, type, targetParticipantId, amount });
      const body = {
        ok: true,
        duplicate: false,
        message: result.message,
        targetId: result.targetId ?? null,
        damage: result.damage ?? null,
        causedBleed: result.causedBleed ?? null,
        bandagesLeft: result.bandagesLeft ?? null,
        spoiled: result.spoiled ?? null,
        healthPenalty: result.healthPenalty ?? null,
        snapshot: result.snapshot,
      };
      if (scope) {
        const { snapshot, ...rest } = body;
        db.run('INSERT OR REPLACE INTO idempotency (key, match_id, status, payload, created_at) VALUES (?, ?, ?, ?, ?)', [
          scope,
          matchId,
          200,
          JSON.stringify(rest),
          Date.now(),
        ]);
      }
      broadcast(matchId);
      return res.json(body);
    } catch (error) {
      return next(error);
    }
  });

  // ---------------------------------------------------------- organizer
  router.post('/matches', requireOrganizer, (req, res) => {
    const snapshot = createMatch(db, { name: req.body?.name, config: req.body?.config });
    broadcast(snapshot.match.id);
    res.status(201).json(snapshot);
  });

  router.patch('/matches/:id', requireOrganizer, (req, res) => {
    const { status, config, name } = req.body || {};
    let snapshot = getSnapshot(db, req.params.id);
    if (!snapshot) return res.status(404).json({ error: 'Arena not found' });
    if (config || name) snapshot = updateMatchConfig(db, { matchId: req.params.id, config, name });
    if (status) snapshot = setMatchStatus(db, { matchId: req.params.id, status });
    broadcast(req.params.id);
    res.json(snapshot);
  });

  router.post('/matches/:id/reset', requireOrganizer, (req, res) => {
    const snapshot = resetMatch(db, { matchId: req.params.id });
    broadcast(req.params.id);
    res.json(snapshot);
  });

  router.post('/matches/:id/advance', requireOrganizer, (req, res) => {
    const seconds = Math.max(0, Math.min(3600, Number(req.body?.seconds) || 0));
    const snapshot = getSnapshot(db, req.params.id);
    if (!snapshot) return res.status(404).json({ error: 'Arena not found' });
    db.run('UPDATE matches SET last_tick_at = last_tick_at - ? WHERE id = ?', [seconds * 1000, req.params.id]);
    advanceMatch(db, req.params.id, Date.now());
    broadcast(req.params.id);
    res.json(getSnapshot(db, req.params.id));
  });

  // Organizer-only: close the current round for everybody, exactly once.
  router.post('/matches/:id/rounds/end', requireOrganizer, (req, res, next) => {
    try {
      const matchId = req.params.id;
      const rawKey = String(req.get('idempotency-key') || req.body?.requestId || '').slice(0, 120);
      const scope = rawKey ? `round:${matchId}:${rawKey}` : null;
      if (scope) {
        const seen = db.get('SELECT payload FROM idempotency WHERE key = ?', [scope]);
        if (seen) {
          res.set('X-Idempotent-Replay', 'true');
          return res.json({ ...JSON.parse(seen.payload), duplicate: true, snapshot: getSnapshot(db, matchId) });
        }
      }
      const result = endRound(db, { matchId, expectedRound: req.body?.round ?? null });
      const body = {
        ok: true,
        duplicate: false,
        skipped: Boolean(result.skipped),
        round: result.round,
        closedRound: result.closedRound ?? null,
        affected: result.affected ?? 0,
        snapshot: result.snapshot,
      };
      if (scope && !result.skipped) {
        const { snapshot, ...rest } = body;
        db.run('INSERT OR REPLACE INTO idempotency (key, match_id, status, payload, created_at) VALUES (?, ?, ?, ?, ?)', [
          scope,
          matchId,
          200,
          JSON.stringify(rest),
          Date.now(),
        ]);
      }
      broadcast(matchId);
      return res.json(body);
    } catch (error) {
      return next(error);
    }
  });

  // Organizer-only: broadcast an arena event to every player.
  router.post('/matches/:id/events', requireOrganizer, (req, res, next) => {
    try {
      const snapshot = sendArenaEvent(db, {
        matchId: req.params.id,
        title: req.body?.title,
        description: req.body?.description,
        kind: String(req.body?.kind || 'custom').slice(0, 20),
      });
      broadcast(req.params.id);
      res.status(201).json(snapshot);
    } catch (error) {
      next(error);
    }
  });

  // Organizer-only: private sponsor gift to one player (or a random one).
  router.post('/matches/:id/gifts', requireOrganizer, (req, res, next) => {
    try {
      const result = sendSponsorGift(db, {
        matchId: req.params.id,
        participantId: req.body?.participantId || null,
        random: Boolean(req.body?.random),
        message: req.body?.message,
        amounts: req.body?.amounts || {},
      });
      broadcast(req.params.id);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/matches/:id/participants/:pid/adjust', requireOrganizer, (req, res) => {
    const result = adjustParticipant(db, {
      matchId: req.params.id,
      participantId: req.params.pid,
      field: req.body?.field,
      value: req.body?.value,
    });
    broadcast(req.params.id);
    res.json(result);
  });

  router.post('/matches/:id/participants/:pid/eliminate', requireOrganizer, (req, res) => {
    const snapshot = eliminateParticipant(db, {
      matchId: req.params.id,
      participantId: req.params.pid,
      cause: String(req.body?.cause || 'organizer').slice(0, 40),
    });
    broadcast(req.params.id);
    res.json(snapshot);
  });

  router.delete('/matches/:id/participants/:pid', requireOrganizer, (req, res) => {
    const snapshot = kickParticipant(db, { matchId: req.params.id, participantId: req.params.pid });
    broadcast(req.params.id);
    res.json(snapshot);
  });

  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (error instanceof ArenaError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[arena] api error', error);
    return res.status(500).json({ error: 'The arena hit an unexpected error' });
  });

  return router;
}
