import { clamp, matchCode, newId, round2 } from './util.js';

/**
 * THE ARENA - authoritative simulation engine.
 *
 * Every survival rule lives here and is evaluated on the server from wall-clock
 * time, so a player can close their phone and the arena keeps running. Clients
 * never send their own vitals; they only send intents (drink / eat / rest /
 * bandage / damage / attack) and the server answers with authoritative state.
 *
 * Rules that the organizer can tune live through `config`:
 *  - automatic hydration / hunger / energy reduction (enable, amount, interval)
 *  - recovery amounts for drink / eat / rest
 *  - bleeding (wounds, low-health bleeding, safety floor, bandage heal)
 *  - spoiled food (probability, health penalty)
 *  - rounds (hydration + hunger loss per round)
 *  - automatic arena events and sponsor gifts (enable + interval)
 */

export const MAX_CATCHUP_STEPS = 240; // 20 minutes at a 5s tick

export const DEFAULT_CONFIG = {
  // simulation
  tickSeconds: 5,
  maxHealth: 100,
  actionCooldownSeconds: 8,

  // starting vitals
  startingHealth: 100,
  startingHydration: 100,
  startingHunger: 100,
  startingEnergy: 100,

  // automatic reduction: enable flag, amount, interval (seconds)
  hydrationEnabled: 1,
  hydrationAmount: 4,
  hydrationIntervalSeconds: 60,
  hungerEnabled: 1,
  hungerAmount: 3,
  hungerIntervalSeconds: 60,
  energyEnabled: 1,
  energyAmount: 2.5,
  energyIntervalSeconds: 60,

  // recovery
  waterRestore: 22,
  foodRestore: 20,
  restRestore: 26,

  // bleeding
  bleedDamagePerMinute: 12,
  attackBleedRate: 4,
  maxBleedRate: 36,
  attackBleedChance: 0.4,
  lowHealthBleedEnabled: 1,
  lowHealthBleedThreshold: 50,
  lowHealthBleedAmount: 3,
  lowHealthBleedIntervalSeconds: 30,
  bleedHealthFloor: 5,
  bandageHeal: 6,
  startingBandages: 2,

  // combat / manual damage
  attackDamage: 9,
  manualDamageMax: 20,

  // spoiled food
  spoiledFoodChance: 0.25,
  spoiledFoodHealthPenalty: 12,
  spoiledFoodRestoreFactor: 0.5,

  // rounds
  roundHydrationLoss: 10,
  roundHungerLoss: 10,

  // arena events
  autoEventsEnabled: 1,
  eventIntervalSeconds: 90,

  // sponsor gifts
  autoGiftsEnabled: 0,
  giftIntervalSeconds: 180,
  sponsorGiftAmount: 10,
  sponsorGiftMessage: 'A sponsor sends supplies. Keep fighting.',
};

const NUMERIC_KEYS = Object.keys(DEFAULT_CONFIG).filter(
  (key) => typeof DEFAULT_CONFIG[key] === 'number',
);

export const ARENA_EVENT_CATALOG = [
  {
    kind: 'storm',
    title: 'Storm hits the arena',
    description:
      'Grit and wind tear across the floor. Visibility collapses to a few metres - stay low and keep moving.',
  },
  {
    kind: 'weather',
    title: 'The weather turns',
    description:
      'Heavy cloud rolls in and the temperature drops sharply. The arena feels like a different place.',
  },
  {
    kind: 'zone',
    title: 'A zone is sealed off',
    description:
      'A gate slams shut. One sector of the arena is now inaccessible - your routes have changed.',
  },
  {
    kind: 'favorable',
    title: 'Favourable weather',
    description:
      'The air clears and the light turns gold. A good window to push your luck.',
  },
];

export class ArenaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ArenaError';
    this.status = status;
  }
}

function num(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function flag(value, fallback = 1) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const parsed = Number(value);
  if (Number.isFinite(parsed)) return parsed ? 1 : 0;
  return fallback;
}

export function mergeConfig(base = DEFAULT_CONFIG, patch = {}) {
  const merged = { ...DEFAULT_CONFIG, ...(base && typeof base === 'object' ? base : {}) };
  const source = patch && typeof patch === 'object' ? patch : {};

  for (const key of NUMERIC_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      merged[key] = num(source[key], merged[key]);
    } else {
      merged[key] = num(merged[key], DEFAULT_CONFIG[key]);
    }
  }
  for (const key of ['hydrationEnabled', 'hungerEnabled', 'energyEnabled', 'lowHealthBleedEnabled', 'autoEventsEnabled', 'autoGiftsEnabled']) {
    merged[key] = flag(source[key] ?? merged[key], DEFAULT_CONFIG[key]);
  }

  merged.tickSeconds = clamp(Math.round(merged.tickSeconds), 1, 120);
  merged.maxHealth = clamp(Math.round(merged.maxHealth), 10, 1000);
  merged.actionCooldownSeconds = clamp(Math.round(merged.actionCooldownSeconds), 0, 600);

  for (const key of ['startingHealth', 'startingHydration', 'startingHunger', 'startingEnergy']) {
    merged[key] = clamp(merged[key], 0, merged.maxHealth);
  }

  for (const key of ['hydrationAmount', 'hungerAmount', 'energyAmount']) {
    merged[key] = clamp(merged[key], 0, 100);
  }
  for (const key of [
    'hydrationIntervalSeconds',
    'hungerIntervalSeconds',
    'energyIntervalSeconds',
    'lowHealthBleedIntervalSeconds',
    'eventIntervalSeconds',
    'giftIntervalSeconds',
  ]) {
    merged[key] = clamp(Math.round(merged[key]), 1, 86400);
  }

  for (const key of ['waterRestore', 'foodRestore', 'restRestore', 'bandageHeal']) {
    merged[key] = clamp(merged[key], 0, merged.maxHealth);
  }

  merged.bleedDamagePerMinute = clamp(merged.bleedDamagePerMinute, 0, 100);
  merged.attackBleedRate = clamp(merged.attackBleedRate, 0, 50);
  merged.maxBleedRate = clamp(merged.maxBleedRate, 0, 100);
  merged.attackBleedChance = clamp(merged.attackBleedChance, 0, 1);
  merged.lowHealthBleedThreshold = clamp(merged.lowHealthBleedThreshold, 1, merged.maxHealth);
  merged.lowHealthBleedAmount = clamp(merged.lowHealthBleedAmount, 0, 50);
  merged.bleedHealthFloor = clamp(merged.bleedHealthFloor, 0, merged.maxHealth);
  merged.startingBandages = clamp(Math.round(merged.startingBandages), 0, 99);

  merged.attackDamage = clamp(merged.attackDamage, 0, 100);
  merged.manualDamageMax = clamp(Math.round(merged.manualDamageMax), 1, 20);

  merged.spoiledFoodChance = clamp(merged.spoiledFoodChance, 0, 1);
  merged.spoiledFoodHealthPenalty = clamp(merged.spoiledFoodHealthPenalty, 0, merged.maxHealth);
  merged.spoiledFoodRestoreFactor = clamp(merged.spoiledFoodRestoreFactor, 0, 1);

  merged.roundHydrationLoss = clamp(merged.roundHydrationLoss, 0, 100);
  merged.roundHungerLoss = clamp(merged.roundHungerLoss, 0, 100);

  merged.sponsorGiftAmount = clamp(merged.sponsorGiftAmount, 0, 100);
  merged.sponsorGiftMessage = String(merged.sponsorGiftMessage || DEFAULT_CONFIG.sponsorGiftMessage).slice(0, 200);

  return merged;
}

export function parseConfig(json) {
  if (!json) return mergeConfig();
  if (typeof json === 'object') return mergeConfig(json);
  try {
    return mergeConfig(JSON.parse(json));
  } catch {
    return mergeConfig();
  }
}

/** How much a stat loses per minute for the configured amount + interval. */
function perMinute(enabled, amount, intervalSeconds) {
  if (!Number(enabled) || !(Number(amount) > 0)) return 0;
  const seconds = Math.max(1, Number(intervalSeconds) || 60);
  return (Number(amount) * 60) / seconds;
}

function mildBleedRate(config) {
  return perMinute(1, config.lowHealthBleedAmount, config.lowHealthBleedIntervalSeconds);
}

/**
 * Pure tick. Health NEVER decays from hydration / hunger / energy and bleeding
 * never kills: damage is capped at the configured safety floor.
 */
export function computeTick(state, config) {
  const dtMinutes = config.tickSeconds / 60;
  const max = config.maxHealth;

  const hydration = clamp(
    num(state.hydration, 100) - perMinute(config.hydrationEnabled, config.hydrationAmount, config.hydrationIntervalSeconds) * dtMinutes,
    0,
    100,
  );
  const hunger = clamp(
    num(state.hunger, 100) - perMinute(config.hungerEnabled, config.hungerAmount, config.hungerIntervalSeconds) * dtMinutes,
    0,
    100,
  );
  const energy = clamp(
    num(state.energy, 100) - perMinute(config.energyEnabled, config.energyAmount, config.energyIntervalSeconds) * dtMinutes,
    0,
    100,
  );

  const healthBefore = clamp(num(state.health, max), 0, max);
  const wounds = Boolean(state.bleeding) && num(state.bleed_rate, 0) > 0;
  const thresholdActive = Number(config.lowHealthBleedEnabled) && healthBefore < config.lowHealthBleedThreshold;
  const suppressed = Boolean(state.suppressed) && healthBefore < config.lowHealthBleedThreshold;
  const mild = thresholdActive && !suppressed;

  const woundRate = wounds ? config.bleedDamagePerMinute + num(state.bleed_rate, 0) : 0;
  const bleedPerMinute = woundRate + (mild ? mildBleedRate(config) : 0);

  const floor = Math.min(config.bleedHealthFloor, max);
  const drainable = Math.max(0, healthBefore - floor);
  const damage = Math.min(bleedPerMinute * dtMinutes, drainable);
  const health = clamp(healthBefore - damage, floor > 0 ? Math.min(floor, healthBefore) : 0, max);

  return {
    hydration: round2(hydration),
    hunger: round2(hunger),
    energy: round2(energy),
    health: round2(health),
    damage: round2(damage),
    bleeding: wounds,
    mild,
    suppressed: suppressed ? 1 : 0,
    bleedRate: round2(bleedPerMinute),
  };
}

function effectiveBleedRate(row, config) {
  let rate = 0;
  if (row.bleeding && num(row.bleed_rate, 0) > 0) rate += config.bleedDamagePerMinute + num(row.bleed_rate, 0);
  if (row.mild_bleeding && !row.bleed_suppressed) rate += mildBleedRate(config);
  return round2(rate);
}

// ---------------------------------------------------------------- records

export function addEvent(db, { matchId, participantId = null, playerId = null, type, message, at = Date.now() }) {
  const id = newId('evt');
  db.run(
    'INSERT INTO events (id, match_id, participant_id, player_id, type, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, matchId, participantId, playerId, type, String(message).slice(0, 400), at],
  );
  return id;
}

export function addNotification(db, { matchId, playerId = null, participantId = null, kind = 'event', title, body, at = Date.now() }) {
  const id = newId('ntf');
  db.run(
    'INSERT INTO notifications (id, match_id, player_id, participant_id, kind, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, matchId, playerId, participantId, kind, String(title).slice(0, 120), String(body).slice(0, 400), at],
  );
  return id;
}

/** Global (player_id NULL) plus this player's private notifications. */
export function listNotifications(db, matchId, viewerPlayerId = null) {
  const rows = db.all(
    `SELECT * FROM notifications
     WHERE match_id = ? AND (player_id IS NULL OR player_id = ?)
     ORDER BY created_at DESC LIMIT 40`,
    [matchId, viewerPlayerId],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    private: Boolean(row.player_id),
  }));
}

export function requireMatch(db, matchId) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match) throw new ArenaError('Arena not found', 404);
  return match;
}

export function requireParticipant(db, matchId, playerId) {
  const row = db.get(
    `SELECT p.*, pl.display_name, pl.handle, pl.avatar
     FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ? AND p.player_id = ?`,
    [matchId, playerId],
  );
  if (!row) throw new ArenaError('You are not in this arena', 403);
  return row;
}

function bumpVersion(db, matchId) {
  db.run('UPDATE matches SET state_version = state_version + 1 WHERE id = ?', [matchId]);
}

// ------------------------------------------------------------- serializing

export function listParticipants(db, matchId) {
  return db.all(
    `SELECT p.*, pl.display_name, pl.handle, pl.avatar
     FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ? ORDER BY p.alive DESC, p.eliminated_at IS NOT NULL, p.joined_at ASC`,
    [matchId],
  );
}

export function serializeParticipant(row, config = DEFAULT_CONFIG) {
  return {
    id: row.id,
    playerId: row.player_id,
    displayName: row.display_name,
    handle: row.handle,
    avatar: row.avatar,
    health: round2(row.health),
    hydration: round2(row.hydration),
    hunger: round2(row.hunger),
    energy: round2(row.energy),
    bleeding: Boolean(row.bleeding),
    mildBleeding: Boolean(row.mild_bleeding) && !row.bleed_suppressed,
    bleedSuppressed: Boolean(row.bleed_suppressed),
    bleedRate: effectiveBleedRate(row, config),
    bandages: row.bandages,
    alive: Boolean(row.alive),
    kills: row.kills,
    damageDealt: round2(row.damage_dealt),
    damageTaken: round2(row.damage_taken),
    survivedMs: row.survived_ms,
    joinedAt: row.joined_at,
    eliminatedAt: row.eliminated_at,
    eliminatedCause: row.eliminated_cause,
    roundApplied: row.round_applied,
  };
}

function serializeMatch(match, config, participants) {
  const aliveCount = participants.filter((p) => p.alive).length;
  return {
    id: match.id,
    code: match.code,
    name: match.name,
    status: match.status,
    round: match.round,
    createdAt: match.created_at,
    startedAt: match.started_at,
    endedAt: match.ended_at,
    lastTickAt: match.last_tick_at,
    tickCount: match.tick_count,
    stateVersion: match.state_version,
    winnerPlayerId: match.winner_player_id,
    winnerName: match.winner_name,
    aliveCount,
    participantCount: participants.length,
    tickSeconds: config.tickSeconds,
    nextTickAt: match.status === 'running' ? match.last_tick_at + config.tickSeconds * 1000 : null,
    config,
  };
}

export function getSnapshot(db, matchId, viewerPlayerId = null) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match) return null;
  const config = parseConfig(match.config);
  const rows = listParticipants(db, matchId);
  const participants = rows.map((row) => serializeParticipant(row, config));
  const events = db
    .all('SELECT * FROM events WHERE match_id = ? ORDER BY created_at DESC LIMIT 40', [matchId])
    .map((row) => ({
      id: row.id,
      type: row.type,
      message: row.message,
      participantId: row.participant_id,
      playerId: row.player_id,
      createdAt: row.created_at,
    }));

  return {
    match: serializeMatch(match, config, participants),
    config,
    participants,
    events,
    notifications: listNotifications(db, matchId, viewerPlayerId),
    serverTime: Date.now(),
  };
}

export function listMatches(db) {
  const rows = db.all('SELECT * FROM matches ORDER BY created_at DESC LIMIT 50');
  return rows.map((match) => {
    const config = parseConfig(match.config);
    const counts = db.get(
      'SELECT COUNT(*) AS total, COALESCE(SUM(alive), 0) AS alive FROM participants WHERE match_id = ?',
      [match.id],
    );
    return {
      id: match.id,
      code: match.code,
      name: match.name,
      status: match.status,
      round: match.round,
      participantCount: counts?.total || 0,
      aliveCount: counts?.alive || 0,
      createdAt: match.created_at,
      startedAt: match.started_at,
      endedAt: match.ended_at,
      winnerName: match.winner_name,
      stateVersion: match.state_version,
      tickSeconds: config.tickSeconds,
    };
  });
}

// -------------------------------------------------------------- lifecycle

export function createMatch(db, { name, config } = {}) {
  const id = newId('mtc');
  const at = Date.now();
  let code = matchCode();
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const clash = db.get('SELECT id FROM matches WHERE code = ?', [code]);
    if (!clash) break;
    code = matchCode();
  }
  const resolved = mergeConfig(DEFAULT_CONFIG, config);
  db.run(
    `INSERT INTO matches (id, code, name, status, config, round, created_at, last_tick_at, tick_count, state_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, code, String(name || 'Arena').slice(0, 60), 'lobby', JSON.stringify(resolved), 1, at, at, 0, 1],
  );
  return getSnapshot(db, id);
}

export function updateMatchConfig(db, { matchId, config, name } = {}) {
  const match = requireMatch(db, matchId);
  const merged = mergeConfig(parseConfig(match.config), config || {});
  const nextName = name ? String(name).slice(0, 60) : match.name;
  db.run('UPDATE matches SET config = ?, name = ?, state_version = state_version + 1 WHERE id = ?', [
    JSON.stringify(merged),
    nextName,
    matchId,
  ]);
  return getSnapshot(db, matchId);
}

export function setMatchStatus(db, { matchId, status } = {}) {
  const match = requireMatch(db, matchId);
  const allowed = ['lobby', 'running', 'paused', 'finished'];
  if (!allowed.includes(status)) throw new ArenaError('Unknown arena status', 400);
  const at = Date.now();

  if (status === 'running' && match.status !== 'running') {
    db.run(
      `UPDATE matches SET status = 'running', started_at = COALESCE(started_at, ?), last_tick_at = ?,
       last_event_at = COALESCE(last_event_at, ?), last_gift_at = COALESCE(last_gift_at, ?),
       state_version = state_version + 1 WHERE id = ?`,
      [at, at, at, at, matchId],
    );
    addEvent(db, { matchId, type: 'status', message: 'The arena is live.', at });
  } else if (status === 'finished') {
    const winner = db.get(
      'SELECT p.player_id, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id WHERE p.match_id = ? AND p.alive = 1 LIMIT 1',
      [matchId],
    );
    db.run('UPDATE matches SET status = ?, ended_at = ?, winner_player_id = ?, winner_name = ?, state_version = state_version + 1 WHERE id = ?', [
      'finished',
      at,
      winner?.player_id || null,
      winner?.display_name || null,
      matchId,
    ]);
    addEvent(db, { matchId, type: 'status', message: 'The arena has closed.', at });
  } else {
    db.run('UPDATE matches SET status = ?, state_version = state_version + 1 WHERE id = ?', [status, matchId]);
    addEvent(db, { matchId, type: 'status', message: `The arena is ${status}.`, at });
  }
  return getSnapshot(db, matchId);
}

export function resetMatch(db, { matchId } = {}) {
  const match = requireMatch(db, matchId);
  const config = parseConfig(match.config);
  const at = Date.now();
  db.tx(() => {
    db.run('DELETE FROM participants WHERE match_id = ?', [matchId]);
    db.run('DELETE FROM cooldowns WHERE participant_id NOT IN (SELECT id FROM participants)');
    db.run(
      `UPDATE matches SET status = 'lobby', round = 1, started_at = NULL, ended_at = NULL, winner_player_id = NULL,
       winner_name = NULL, last_tick_at = ?, tick_count = 0, last_event_at = ?, last_gift_at = ?,
       state_version = state_version + 1 WHERE id = ?`,
      [at, at, at, matchId],
    );
    addEvent(db, { matchId, type: 'status', message: 'The arena was reset for a new game.', at });
  });
  return getSnapshot(db, matchId);
}

export function joinMatch(db, { matchId, playerId } = {}) {
  const match = requireMatch(db, matchId);
  if (match.status === 'finished') throw new ArenaError('This arena has finished', 409);
  const config = parseConfig(match.config);
  const at = Date.now();
  const existing = db.get('SELECT * FROM participants WHERE match_id = ? AND player_id = ?', [matchId, playerId]);

  if (existing) {
    if (!existing.alive) throw new ArenaError('You were eliminated from this arena', 409);
    return getSnapshot(db, matchId, playerId);
  }

  const count = db.get('SELECT COUNT(*) AS total FROM participants WHERE match_id = ?', [matchId]);
  if ((count?.total || 0) >= 40) throw new ArenaError('This arena is full', 409);

  const id = newId('par');
  const player = db.get('SELECT * FROM players WHERE id = ?', [playerId]);
  if (!player) throw new ArenaError('Fighter not found', 404);

  db.tx(() => {
    db.run(
      `INSERT INTO participants
        (id, match_id, player_id, health, hydration, hunger, energy, bleeding, bleed_rate, bandages, alive,
         kills, damage_dealt, damage_taken, survived_ms, joined_at, round_applied, mild_bleeding, bleed_suppressed)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 1, 0, 0, 0, 0, ?, ?, 0, 0)`,
      [
        id,
        matchId,
        playerId,
        clamp(config.startingHealth, 0, config.maxHealth),
        clamp(config.startingHydration, 0, 100),
        clamp(config.startingHunger, 0, 100),
        clamp(config.startingEnergy, 0, 100),
        config.startingBandages,
        at,
        Math.max(0, match.round - 1),
      ],
    );
    db.run('UPDATE players SET matches_played = matches_played + 1 WHERE id = ?', [playerId]);
    addEvent(db, {
      matchId,
      participantId: id,
      playerId,
      type: 'join',
      message: `${player.display_name} enters the arena.`,
      at,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId, playerId);
}

export function leaveMatch(db, { matchId, playerId } = {}) {
  const participant = requireParticipant(db, matchId, playerId);
  const player = db.get('SELECT display_name FROM players WHERE id = ?', [playerId]);
  const at = Date.now();
  db.tx(() => {
    db.run('DELETE FROM participants WHERE id = ?', [participant.id]);
    db.run('DELETE FROM cooldowns WHERE participant_id = ?', [participant.id]);
    addEvent(db, {
      matchId,
      participantId: participant.id,
      playerId,
      type: 'leave',
      message: `${player?.display_name || 'A fighter'} leaves the arena.`,
      at,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId, playerId);
}

export function kickParticipant(db, { matchId, participantId } = {}) {
  requireMatch(db, matchId);
  const participant = db.get('SELECT * FROM participants WHERE id = ? AND match_id = ?', [participantId, matchId]);
  if (!participant) throw new ArenaError('Participant not found', 404);
  const player = db.get('SELECT display_name FROM players WHERE id = ?', [participant.player_id]);
  db.tx(() => {
    db.run('DELETE FROM participants WHERE id = ?', [participantId]);
    db.run('DELETE FROM cooldowns WHERE participant_id = ?', [participantId]);
    addEvent(db, {
      matchId,
      participantId,
      playerId: participant.player_id,
      type: 'leave',
      message: `${player?.display_name || 'A fighter'} was removed by the organizer.`,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId);
}

export function eliminateParticipant(db, { matchId, participantId, cause = 'organizer' } = {}) {
  requireMatch(db, matchId);
  const participant = db.get(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.id = ? AND p.match_id = ?`,
    [participantId, matchId],
  );
  if (!participant) throw new ArenaError('Participant not found', 404);
  if (!participant.alive) return getSnapshot(db, matchId);
  const at = Date.now();
  db.tx(() => {
    db.run('UPDATE participants SET alive = 0, health = 0, eliminated_at = ?, eliminated_cause = ? WHERE id = ?', [
      at,
      String(cause).slice(0, 40),
      participantId,
    ]);
    addEvent(db, {
      matchId,
      participantId,
      playerId: participant.player_id,
      type: 'elimination',
      message: `${participant.display_name || 'A fighter'} is eliminated (${cause}).`,
      at,
    });
    addNotification(db, {
      matchId,
      playerId: participant.player_id,
      participantId,
      kind: 'elimination',
      title: 'You are out',
      body: `You were eliminated from the arena (${cause}).`,
      at,
    });
    bumpVersion(db, matchId);
  });
  finishIfDecided(db, matchId, at);
  return getSnapshot(db, matchId);
}

export function adjustParticipant(db, { matchId, participantId, field, value, mode = 'set' } = {}) {
  requireMatch(db, matchId);
  const participant = db.get(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.id = ? AND p.match_id = ?`,
    [participantId, matchId],
  );
  if (!participant) throw new ArenaError('Participant not found', 404);
  const match = db.get('SELECT config FROM matches WHERE id = ?', [matchId]);
  const config = parseConfig(match.config);

  const limits = {
    health: [0, config.maxHealth],
    hydration: [0, 100],
    hunger: [0, 100],
    energy: [0, 100],
    bandages: [0, 99],
  };
  if (!limits[field]) throw new ArenaError('That statistic cannot be edited', 400);
  const raw = num(value, NaN);
  if (!Number.isFinite(raw)) throw new ArenaError('Enter a number', 400);

  const current = num(participant[field], 0);
  const next = clamp(mode === 'delta' ? current + raw : raw, limits[field][0], limits[field][1]);

  const patch = { [field]: field === 'bandages' ? Math.round(next) : next };
  if (field === 'health' && next >= config.lowHealthBleedThreshold) {
    patch.mild_bleeding = 0;
    patch.bleed_suppressed = 0;
  }

  const columns = Object.keys(patch);
  db.tx(() => {
    db.run(
      `UPDATE participants SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
      [...columns.map((column) => patch[column]), participantId],
    );
    addEvent(db, {
      matchId,
      participantId,
      playerId: participant.player_id,
      type: 'organizer',
      message: `Organizer set ${participant.display_name || 'a fighter'}'s ${field} to ${round2(next)}.`,
    });
    bumpVersion(db, matchId);
  });
  return { participant: serializeParticipant({ ...participant, ...patch }, config), snapshot: getSnapshot(db, matchId) };
}

function finishIfDecided(db, matchId, at) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match || match.status !== 'running') return;
  const alive = db.all(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ? AND p.alive = 1`,
    [matchId],
  );
  const total = db.get('SELECT COUNT(*) AS total FROM participants WHERE match_id = ?', [matchId]);
  if ((total?.total || 0) === 0 || alive.length > 1) return;
  const winner = alive[0] || null;
  db.run('UPDATE matches SET status = ?, ended_at = ?, winner_player_id = ?, winner_name = ?, state_version = state_version + 1 WHERE id = ?', [
    'finished',
    at,
    winner?.player_id || null,
    winner?.display_name || null,
    matchId,
  ]);
  if (winner) {
    db.run('UPDATE players SET wins = wins + 1 WHERE id = ?', [winner.player_id]);
    addEvent(db, { matchId, type: 'status', message: `${winner.display_name} wins the arena.`, at });
    addNotification(db, {
      matchId,
      playerId: winner.player_id,
      participantId: winner.id,
      kind: 'result',
      title: 'You win',
      body: 'You are the last fighter standing.',
      at,
    });
  } else {
    addEvent(db, { matchId, type: 'status', message: 'The arena has closed.', at });
  }
}

// ------------------------------------------------------------------ gifts

function applySponsorGift(db, { matchId, config, participant, message, amounts = {}, at }) {
  const gift = {
    health: clamp(num(amounts.health, config.sponsorGiftAmount), 0, config.maxHealth),
    hydration: clamp(num(amounts.hydration, config.sponsorGiftAmount), 0, 100),
    hunger: clamp(num(amounts.hunger, config.sponsorGiftAmount), 0, 100),
    energy: clamp(num(amounts.energy, config.sponsorGiftAmount), 0, 100),
    bandages: clamp(Math.round(num(amounts.bandages, 0)), 0, 20),
  };
  const health = clamp(num(participant.health, 0) + gift.health, 0, config.maxHealth);
  const hydration = clamp(num(participant.hydration, 0) + gift.hydration, 0, 100);
  const hunger = clamp(num(participant.hunger, 0) + gift.hunger, 0, 100);
  const energy = clamp(num(participant.energy, 0) + gift.energy, 0, 100);
  const bandages = clamp(num(participant.bandages, 0) + gift.bandages, 0, 99);

  const patch = { health, hydration, hunger, energy, bandages };
  if (health >= config.lowHealthBleedThreshold) {
    patch.mild_bleeding = 0;
    patch.bleed_suppressed = 0;
  }
  const columns = Object.keys(patch);
  db.run(
    `UPDATE participants SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
    [...columns.map((column) => patch[column]), participant.id],
  );

  const text = String(message || config.sponsorGiftMessage).slice(0, 200);
  addNotification(db, {
    matchId,
    playerId: participant.player_id,
    participantId: participant.id,
    kind: 'gift',
    title: 'Sponsor gift',
    body: text,
    at,
  });
  // Public feed stays anonymous so only the recipient knows who got it.
  addEvent(db, { matchId, type: 'gift', message: 'A sponsor gift was delivered to a fighter.', at });
  return { participantId: participant.id, displayName: participant.display_name, message: text, applied: gift };
}

export function sendSponsorGift(db, { matchId, participantId = null, random = false, message, amounts } = {}) {
  const match = requireMatch(db, matchId);
  const config = parseConfig(match.config);
  const at = Date.now();

  const pool = listParticipants(db, matchId);
  if (!pool.length) throw new ArenaError('Nobody is in the arena to receive a gift', 409);
  const alive = pool.filter((row) => row.alive);
  const candidates = alive.length ? alive : pool;

  let target = null;
  if (participantId && !random) {
    target = pool.find((row) => row.id === participantId) || null;
    if (!target) throw new ArenaError('That player is not in this arena', 404);
  } else {
    target = candidates[Math.floor(Math.random() * candidates.length)];
  }

  let result = null;
  db.tx(() => {
    result = applySponsorGift(db, { matchId, config, participant: target, message, amounts, at });
    db.run('UPDATE matches SET last_gift_at = ?, state_version = state_version + 1 WHERE id = ?', [at, matchId]);
  });

  return { ...result, snapshot: getSnapshot(db, matchId) };
}

// ----------------------------------------------------------------- events

export function sendArenaEvent(db, { matchId, title, description, kind = 'custom' } = {}) {
  requireMatch(db, matchId);
  const cleanTitle = String(title || '').trim().slice(0, 120);
  const cleanBody = String(description || '').trim().slice(0, 400);
  if (cleanTitle.length < 2) throw new ArenaError('Give the event a title', 400);
  if (cleanBody.length < 2) throw new ArenaError('Give the event a description', 400);
  const at = Date.now();
  db.tx(() => {
    addNotification(db, { matchId, kind, title: cleanTitle, body: cleanBody, at });
    addEvent(db, { matchId, type: 'event', message: `${cleanTitle} - ${cleanBody}`, at });
    db.run('UPDATE matches SET last_event_at = ?, state_version = state_version + 1 WHERE id = ?', [at, matchId]);
  });
  return getSnapshot(db, matchId);
}

// ----------------------------------------------------------------- rounds

/**
 * Organizer-only END ROUND. Applies the configured hydration/hunger loss to
 * every participant exactly once, even if the button is double-tapped or two
 * organizers press it at the same moment: the round counter is compared inside
 * the transaction and each participant records which round it was charged for.
 */
export function endRound(db, { matchId, expectedRound = null } = {}) {
  const match = requireMatch(db, matchId);
  if (match.status === 'finished') throw new ArenaError('This arena has finished', 409);

  let outcome = null;
  db.tx(() => {
    const fresh = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
    if (!fresh || fresh.status === 'finished') {
      outcome = { skipped: true, reason: 'finished', round: fresh?.round ?? match.round };
      return;
    }
    if (expectedRound !== null && Number(expectedRound) !== fresh.round) {
      outcome = { skipped: true, reason: 'stale', round: fresh.round };
      return;
    }
    const config = parseConfig(fresh.config);
    const closingRound = fresh.round;
    const at = Date.now();

    const pending = db.all(
      'SELECT * FROM participants WHERE match_id = ? AND round_applied < ?',
      [matchId, closingRound],
    );
    for (const participant of pending) {
      db.run(
        `UPDATE participants SET hydration = ?, hunger = ?, round_applied = ? WHERE id = ?`,
        [
          round2(clamp(num(participant.hydration, 100) - config.roundHydrationLoss, 0, 100)),
          round2(clamp(num(participant.hunger, 100) - config.roundHungerLoss, 0, 100)),
          closingRound,
          participant.id,
        ],
      );
    }

    const nextRound = closingRound + 1;
    db.run('UPDATE matches SET round = ?, state_version = state_version + 1 WHERE id = ?', [nextRound, matchId]);
    addEvent(db, {
      matchId,
      type: 'round',
      message: `Round ${closingRound} ended - every fighter lost ${config.roundHydrationLoss} water and ${config.roundHungerLoss} food.`,
      at,
    });
    addNotification(db, {
      matchId,
      kind: 'round',
      title: `Round ${closingRound} ended`,
      body: `Hydration -${config.roundHydrationLoss}, hunger -${config.roundHungerLoss}. Round ${nextRound} begins.`,
      at,
    });
    outcome = { skipped: false, round: nextRound, closedRound: closingRound, affected: pending.length };
  });

  return { ...outcome, snapshot: getSnapshot(db, matchId) };
}

// ------------------------------------------------------------------ ticks

/**
 * Server-side background simulation. Called once a second by the server for
 * every running arena, so vitals keep moving while phones are closed.
 * Returns the snapshot when anything changed, otherwise null.
 */
export function advanceMatch(db, matchId, now = Date.now()) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match || match.status !== 'running') return null;

  const config = parseConfig(match.config);
  const tickMs = config.tickSeconds * 1000;
  const elapsed = now - num(match.last_tick_at, now);
  if (elapsed < tickMs) return null;

  const steps = Math.min(MAX_CATCHUP_STEPS, Math.floor(elapsed / tickMs));
  if (steps <= 0) return null;

  const rows = db.all(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ?`,
    [matchId],
  );
  const events = [];
  const notices = [];
  let changed = false;

  db.tx(() => {
    for (const row of rows) {
      if (!row.alive) continue;

      let state = {
        health: num(row.health, config.maxHealth),
        hydration: num(row.hydration, 100),
        hunger: num(row.hunger, 100),
        energy: num(row.energy, 100),
        bleeding: Boolean(row.bleeding),
        bleed_rate: num(row.bleed_rate, 0),
        mild: Boolean(row.mild_bleeding),
        suppressed: Boolean(row.bleed_suppressed),
      };
      const before = { ...state };
      let totalDamage = 0;

      for (let i = 0; i < steps; i += 1) {
        const next = computeTick(state, config);
        totalDamage += next.damage;
        state = {
          health: next.health,
          hydration: next.hydration,
          hunger: next.hunger,
          energy: next.energy,
          bleeding: state.bleeding,
          bleed_rate: state.bleed_rate,
          mild: next.mild,
          suppressed: next.suppressed,
        };
      }

      const survived = num(row.survived_ms, 0) + steps * tickMs;
      db.run(
        `UPDATE participants SET health = ?, hydration = ?, hunger = ?, energy = ?, mild_bleeding = ?,
         bleed_suppressed = ?, survived_ms = ? WHERE id = ?`,
        [
          round2(state.health),
          round2(state.hydration),
          round2(state.hunger),
          round2(state.energy),
          state.mild ? 1 : 0,
          state.suppressed ? 1 : 0,
          survived,
          row.id,
        ],
      );
      changed = true;

      if (!before.mild && state.mild) {
        notices.push({
          playerId: row.player_id,
          participantId: row.id,
          kind: 'bleeding',
          title: 'Bleeding',
          body: `Your health is below ${config.lowHealthBleedThreshold}. You are losing ${config.lowHealthBleedAmount} HP every ${config.lowHealthBleedIntervalSeconds}s - use a bandage to stop it.`,
        });
        events.push({
          participantId: row.id,
          playerId: row.player_id,
          type: 'bleeding',
          message: `${row.display_name} starts bleeding below ${config.lowHealthBleedThreshold} HP.`,
        });
      }
      if (before.mild && !state.mild) {
        events.push({
          participantId: row.id,
          playerId: row.player_id,
          type: 'bleeding',
          message: `${row.display_name}'s bleeding stops.`,
        });
      }
      if (totalDamage > 0 && !before.bleeding && !before.mild) {
        events.push({
          participantId: row.id,
          playerId: row.player_id,
          type: 'bleeding',
          message: `${row.display_name} is bleeding.`,
        });
      }
    }

    // automatic arena events
    if (Number(config.autoEventsEnabled) && config.eventIntervalSeconds > 0) {
      const last = num(match.last_event_at, num(match.started_at, now));
      if (now - last >= config.eventIntervalSeconds * 1000) {
        const pick = ARENA_EVENT_CATALOG[Math.floor(Math.random() * ARENA_EVENT_CATALOG.length)];
        addNotification(db, {
          matchId,
          kind: 'event',
          title: pick.title,
          body: pick.description,
          at: now,
        });
        addEvent(db, { matchId, type: 'event', message: `${pick.title} - ${pick.description}`, at: now });
        db.run('UPDATE matches SET last_event_at = ? WHERE id = ?', [now, matchId]);
      }
    }

    // automatic sponsor gifts
    if (Number(config.autoGiftsEnabled) && config.giftIntervalSeconds > 0) {
      const last = num(match.last_gift_at, num(match.started_at, now));
      if (now - last >= config.giftIntervalSeconds * 1000) {
        const pool = rows.filter((row) => row.alive);
        if (pool.length) {
          const target = pool[Math.floor(Math.random() * pool.length)];
          applySponsorGift(db, {
            matchId,
            config,
            participant: target,
            message: config.sponsorGiftMessage,
            amounts: {},
            at: now,
          });
        }
        db.run('UPDATE matches SET last_gift_at = ? WHERE id = ?', [now, matchId]);
      }
    }

    for (const notice of notices) {
      addNotification(db, { matchId, ...notice, at: now });
    }
    for (const event of events) {
      addEvent(db, { matchId, ...event, at: now });
    }

    db.run('UPDATE matches SET last_tick_at = ?, tick_count = tick_count + ?, state_version = state_version + 1 WHERE id = ?', [
      num(match.last_tick_at, now) + steps * tickMs,
      steps,
      matchId,
    ]);
  });

  if (!changed) return null;
  return getSnapshot(db, matchId);
}

// ---------------------------------------------------------------- actions

const COOLDOWN_TYPES = new Set(['drink', 'eat', 'rest', 'bandage', 'attack']);

export function performAction(db, { matchId, playerId, type, targetParticipantId = null, amount = null } = {}) {
  const match = requireMatch(db, matchId);
  if (match.status !== 'running') throw new ArenaError('The arena is not running', 409);
  const config = parseConfig(match.config);
  const actor = requireParticipant(db, matchId, playerId);
  if (!actor.alive) throw new ArenaError('You have been eliminated', 409);

  const at = Date.now();

  if (COOLDOWN_TYPES.has(type)) {
    const ready = db.get('SELECT ready_at FROM cooldowns WHERE participant_id = ? AND action = ?', [actor.id, type]);
    if (ready && num(ready.ready_at, 0) > at) {
      const wait = Math.ceil((num(ready.ready_at, 0) - at) / 1000);
      throw new ArenaError(`That action is recharging - ${wait}s left`, 429);
    }
  }

  let message = '';
  let damage = null;
  let causedBleed = null;
  let bandagesLeft = null;
  let targetId = null;
  let spoiled = null;
  let healthPenalty = null;

  db.tx(() => {
    if (type === 'drink') {
      const hydration = clamp(num(actor.hydration, 0) + config.waterRestore, 0, 100);
      db.run('UPDATE participants SET hydration = ? WHERE id = ?', [hydration, actor.id]);
      message = `${actor.display_name} drinks water (+${config.waterRestore} hydration).`;
    } else if (type === 'eat') {
      const roll = Math.random();
      spoiled = roll < config.spoiledFoodChance;
      const factor = spoiled ? config.spoiledFoodRestoreFactor : 1;
      const restored = round2(config.foodRestore * factor);
      const hunger = clamp(num(actor.hunger, 0) + restored, 0, 100);
      let health = num(actor.health, config.maxHealth);
      if (spoiled) {
        healthPenalty = round2(config.spoiledFoodHealthPenalty);
        health = clamp(health - healthPenalty, 0, config.maxHealth);
      }
      db.run('UPDATE participants SET hunger = ?, health = ? WHERE id = ?', [hunger, round2(health), actor.id]);
      message = spoiled
        ? `${actor.display_name} eats spoiled food (-${healthPenalty} health, +${restored} hunger).`
        : `${actor.display_name} eats a ration (+${restored} hunger).`;
      if (spoiled) {
        addNotification(db, {
          matchId,
          playerId,
          participantId: actor.id,
          kind: 'spoiled',
          title: 'Spoiled food',
          body: `That ration had spoiled. You lost ${healthPenalty} health.`,
          at,
        });
      }
    } else if (type === 'rest') {
      const energy = clamp(num(actor.energy, 0) + config.restRestore, 0, 100);
      db.run('UPDATE participants SET energy = ? WHERE id = ?', [energy, actor.id]);
      message = `${actor.display_name} rests (+${config.restRestore} energy).`;
    } else if (type === 'bandage') {
      if (num(actor.bandages, 0) <= 0) throw new ArenaError('You have no bandages left', 409);
      const bleedingNow = Boolean(actor.bleeding) || Boolean(actor.mild_bleeding) || num(actor.health, 0) < config.maxHealth;
      if (!bleedingNow) throw new ArenaError('You have nothing to bandage', 409);
      const health = clamp(num(actor.health, 0) + config.bandageHeal, 0, config.maxHealth);
      db.run(
        'UPDATE participants SET bandages = bandages - 1, bleeding = 0, bleed_rate = 0, mild_bleeding = 0, bleed_suppressed = 1, health = ? WHERE id = ?',
        [round2(health), actor.id],
      );
      db.run('UPDATE players SET bandages_used = bandages_used + 1 WHERE id = ?', [playerId]);
      bandagesLeft = num(actor.bandages, 0) - 1;
      message = `${actor.display_name} applies a bandage and stops the bleeding.`;
      addNotification(db, {
        matchId,
        playerId,
        participantId: actor.id,
        kind: 'bandage',
        title: 'Bleeding stopped',
        body: 'You applied a bandage. The bleeding has stopped.',
        at,
      });
    } else if (type === 'damage') {
      const requested = Math.round(num(amount, NaN));
      if (!Number.isFinite(requested) || requested < 1 || requested > config.manualDamageMax) {
        throw new ArenaError(`Damage must be between 1 and ${config.manualDamageMax}`, 400);
      }
      const health = clamp(num(actor.health, 0) - requested, 0, config.maxHealth);
      const dealt = round2(num(actor.health, 0) - health);
      damage = dealt;
      db.run('UPDATE participants SET health = ?, damage_taken = damage_taken + ? WHERE id = ?', [
        round2(health),
        dealt,
        actor.id,
      ]);
      message = `${actor.display_name} takes ${dealt} damage (${round2(health)} HP left).`;
      if (health <= 0) {
        db.run('UPDATE participants SET alive = 0, eliminated_at = ?, eliminated_cause = ? WHERE id = ?', [
          at,
          'health',
          actor.id,
        ]);
        addNotification(db, {
          matchId,
          playerId,
          participantId: actor.id,
          kind: 'elimination',
          title: 'You are out',
          body: 'Your health reached 0 and you were eliminated.',
          at,
        });
      }
    } else if (type === 'attack') {
      if (!targetParticipantId) throw new ArenaError('Choose a target', 400);
      const target = db.get(
        `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
         WHERE p.id = ? AND p.match_id = ?`,
        [targetParticipantId, matchId],
      );
      if (!target || !target.alive) throw new ArenaError('That fighter is not available', 404);
      if (target.id === actor.id) throw new ArenaError('You cannot attack yourself', 400);
      targetId = target.id;
      const health = clamp(num(target.health, 0) - config.attackDamage, 0, config.maxHealth);
      const wound = Math.random() < config.attackBleedChance;
      const bleedRate = wound
        ? clamp(num(target.bleed_rate, 0) + config.attackBleedRate, 0, config.maxBleedRate)
        : num(target.bleed_rate, 0);
      causedBleed = wound;
      damage = config.attackDamage;
      db.run(
        'UPDATE participants SET health = ?, bleeding = ?, bleed_rate = ?, damage_taken = damage_taken + ? WHERE id = ?',
        [round2(health), wound ? 1 : target.bleeding, round2(bleedRate), config.attackDamage, target.id],
      );
      db.run('UPDATE participants SET damage_dealt = damage_dealt + ? WHERE id = ?', [config.attackDamage, actor.id]);
      if (health <= 0) {
        db.run('UPDATE participants SET alive = 0, kills = kills + 1, eliminated_at = ?, eliminated_cause = ? WHERE id = ?', [
          at,
          'combat',
          target.id,
        ]);
        db.run('UPDATE participants SET kills = kills + 1 WHERE id = ?', [actor.id]);
        db.run('UPDATE players SET eliminations = eliminations + 1 WHERE id = ?', [playerId]);
        addEvent(db, {
          matchId,
          participantId: target.id,
          playerId: target.player_id,
          type: 'elimination',
          message: `${actor.display_name} eliminates ${target.display_name}.`,
          at,
        });
      }
      message = `${actor.display_name} hits ${target.display_name} for ${config.attackDamage}${wound ? ' and opens a wound' : ''}.`;
    } else {
      throw new ArenaError('Unknown action', 400);
    }

    if (COOLDOWN_TYPES.has(type) && config.actionCooldownSeconds > 0) {
      db.run('INSERT OR REPLACE INTO cooldowns (participant_id, action, ready_at) VALUES (?, ?, ?)', [
        actor.id,
        type,
        at + config.actionCooldownSeconds * 1000,
      ]);
    }

    addEvent(db, {
      matchId,
      participantId: actor.id,
      playerId,
      type: `action:${type}`,
      message,
      at,
    });
    bumpVersion(db, matchId);
  });

  finishIfDecided(db, matchId, at);

  return {
    message,
    targetId,
    damage,
    causedBleed,
    bandagesLeft,
    spoiled,
    healthPenalty,
    snapshot: getSnapshot(db, matchId, playerId),
  };
}
