import { clamp, matchCode, newId, round2 } from './util.js';

/**
 * THE ARENA - authoritative simulation engine.
 *
 * Every survival rule lives here and is evaluated on the server from wall-clock
 * time, so a player can close their phone and the arena keeps running. Clients
 * never send their own vitals; they only send intents (drink / eat / rest /
 * bandage / attack) and the server answers with authoritative state.
 */

export const MAX_CATCHUP_STEPS = 240; // 20 minutes at a 5s tick

export const DEFAULT_CONFIG = {
  // simulation
  tickSeconds: 5,
  maxHealth: 100,

  // automatic reduction (per minute, server-side)
  hydrationPerMinute: 4,
  hungerPerMinute: 3,
  energyPerMinute: 2.5,

  // damage when a reserve is empty (health per minute)
  thirstDamagePerMinute: 8,
  starvationDamagePerMinute: 6,
  exhaustionDamagePerMinute: 3,

  // bleeding (health per minute)
  bleedDamagePerMinute: 12,
  attackBleedRate: 4,
  maxBleedRate: 36,
  attackBleedChance: 0.4,

  // bandages
  bandageHeal: 6,
  startingBandages: 2,

  // actions
  attackDamage: 9,
  waterRestore: 22,
  foodRestore: 20,
  restRestore: 26,
  actionCooldownSeconds: 8,

  // starting vitals
  startingHealth: 100,
  startingHydration: 100,
  startingHunger: 100,
  startingEnergy: 100,
};

const NUMERIC_KEYS = Object.keys(DEFAULT_CONFIG);

export class ArenaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ArenaError';
    this.status = status;
  }
}

export function mergeConfig(base = DEFAULT_CONFIG, patch = {}) {
  const next = { ...DEFAULT_CONFIG, ...(base || {}) };
  for (const key of NUMERIC_KEYS) {
    if (patch[key] === undefined || patch[key] === null || patch[key] === '') continue;
    const value = Number(patch[key]);
    if (!Number.isFinite(value)) continue;
    next[key] = value;
  }
  next.tickSeconds = clamp(next.tickSeconds, 1, 120);
  next.maxHealth = clamp(next.maxHealth, 10, 1000);
  next.actionCooldownSeconds = clamp(next.actionCooldownSeconds, 0, 600);
  next.startingBandages = clamp(Math.round(next.startingBandages), 0, 99);
  next.attackBleedChance = clamp(next.attackBleedChance, 0, 1);
  for (const key of NUMERIC_KEYS) {
    if (key === 'maxHealth' || key === 'tickSeconds' || key === 'actionCooldownSeconds') continue;
    if (key === 'attackBleedChance') continue;
    next[key] = Math.max(0, next[key]);
  }
  return next;
}

export function parseConfig(json) {
  try {
    return mergeConfig(DEFAULT_CONFIG, JSON.parse(json || '{}'));
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * One simulation step for a single participant. Pure function: same inputs
 * always produce the same output, which is what makes the tick engine testable
 * and duplicate-safe.
 */
export function computeTick(state, config) {
  const dtMin = config.tickSeconds / 60;

  const hydration = clamp(state.hydration - config.hydrationPerMinute * dtMin, 0, 100);
  const hunger = clamp(state.hunger - config.hungerPerMinute * dtMin, 0, 100);
  const energy = clamp(state.energy - config.energyPerMinute * dtMin, 0, 100);

  let damage = 0;
  const causes = [];
  if (hydration <= 0) {
    damage += config.thirstDamagePerMinute * dtMin;
    causes.push('dehydration');
  }
  if (hunger <= 0) {
    damage += config.starvationDamagePerMinute * dtMin;
    causes.push('starvation');
  }
  if (energy <= 0) {
    damage += config.exhaustionDamagePerMinute * dtMin;
    causes.push('exhaustion');
  }
  if (state.bleeding && state.bleed_rate > 0) {
    // Base bleeding damage plus the stacked wound rate, both per minute.
    damage += (config.bleedDamagePerMinute + state.bleed_rate) * dtMin;
    causes.push('bleeding');
  }

  const health = clamp(state.health - damage, 0, config.maxHealth);

  return {
    hydration: round2(hydration),
    hunger: round2(hunger),
    energy: round2(energy),
    health: round2(health),
    damage: round2(damage),
    bleeding: state.bleeding,
    bleedRate: state.bleed_rate,
    eliminatedCause: health <= 0 ? causes[0] || 'collapse' : null,
  };
}

export function addEvent(db, { matchId, participantId = null, playerId = null, type, message, at = Date.now() }) {
  db.run(
    'INSERT INTO events (id, match_id, participant_id, player_id, type, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [newId('evt'), matchId, participantId, playerId, type, message, at],
  );
}

const participantSelect = `
  SELECT p.*, pl.display_name, pl.handle, pl.avatar
  FROM participants p
  JOIN players pl ON pl.id = p.player_id
  WHERE p.match_id = ?
  ORDER BY p.alive DESC, p.health DESC, p.joined_at ASC
`;

export function listParticipants(db, matchId) {
  return db.all(participantSelect, [matchId]);
}

export function serializeParticipant(row) {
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
    bleedRate: round2(row.bleed_rate),
    bandages: row.bandages,
    alive: Boolean(row.alive),
    kills: row.kills,
    damageDealt: round2(row.damage_dealt),
    damageTaken: round2(row.damage_taken),
    survivedMs: row.survived_ms,
    joinedAt: row.joined_at,
    eliminatedAt: row.eliminated_at,
    eliminatedCause: row.eliminated_cause,
  };
}

export function getSnapshot(db, matchId) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match) return null;
  const config = parseConfig(match.config);
  const participants = listParticipants(db, matchId).map(serializeParticipant);
  const events = db
    .all('SELECT * FROM events WHERE match_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 60', [matchId])
    .map((row) => ({
      id: row.id,
      type: row.type,
      message: row.message,
      participantId: row.participant_id,
      playerId: row.player_id,
      createdAt: row.created_at,
    }));

  return {
    match: {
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
      tickSeconds: config.tickSeconds,
      participantCount: participants.length,
      aliveCount: participants.filter((p) => p.alive).length,
    },
    config,
    participants,
    events,
    serverTime: Date.now(),
  };
}

function aggregatePlayerStats(db, matchId) {
  const rows = db.all('SELECT * FROM participants WHERE match_id = ?', [matchId]);
  for (const row of rows) {
    db.run(
      `UPDATE players SET
         matches_played = matches_played + 1,
         total_survived_ms = total_survived_ms + ?,
         best_survived_ms = MAX(best_survived_ms, ?),
         eliminations = eliminations + ?
       WHERE id = ?`,
      [row.survived_ms, row.survived_ms, row.kills, row.player_id],
    );
  }
}

function finishMatch(db, matchId, at, winner) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match || match.status === 'finished') return;
  db.run(
    'UPDATE matches SET status = ?, ended_at = ?, winner_player_id = ?, winner_name = ?, state_version = state_version + 1 WHERE id = ?',
    ['finished', at, winner ? winner.player_id : null, winner ? winner.display_name : null, matchId],
  );
  if (winner) {
    db.run('UPDATE players SET wins = wins + 1 WHERE id = ?', [winner.player_id]);
    addEvent(db, {
      matchId,
      participantId: winner.id,
      playerId: winner.player_id,
      type: 'victory',
      message: `${winner.display_name} is the last one standing.`,
      at,
    });
  } else {
    addEvent(db, { matchId, type: 'result', message: 'The arena closed with nobody standing.', at });
  }
  aggregatePlayerStats(db, matchId);
}

/**
 * Advances a running match to `at`, applying every whole tick that has elapsed.
 *
 * Duplicate protection has two layers:
 *  1. a compare-and-set on `matches.last_tick_at` inside the transaction, so a
 *     concurrent or repeated call that read the same baseline applies nothing;
 *  2. a single-writer transaction, so participant rows are never double-charged.
 */
export function advanceMatch(db, matchId, at = Date.now()) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match || match.status !== 'running') return null;

  const config = parseConfig(match.config);
  const tickMs = Math.max(1000, Math.round(config.tickSeconds * 1000));
  const elapsed = at - match.last_tick_at;
  if (elapsed < tickMs) return null;

  const rawSteps = Math.floor(elapsed / tickMs);
  const steps = Math.min(rawSteps, MAX_CATCHUP_STEPS);
  const nextTickAt = steps < rawSteps ? at : match.last_tick_at + steps * tickMs;

  const alive = db.all(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ? AND p.alive = 1`,
    [matchId],
  );

  const updates = [];
  const eliminations = [];

  for (const participant of alive) {
    let state = {
      health: participant.health,
      hydration: participant.hydration,
      hunger: participant.hunger,
      energy: participant.energy,
      bleeding: participant.bleeding,
      bleed_rate: participant.bleed_rate,
    };
    let survivedSteps = 0;
    let cause = null;

    for (let i = 0; i < steps; i += 1) {
      const next = computeTick(state, config);
      survivedSteps += 1;
      state = {
        health: next.health,
        hydration: next.hydration,
        hunger: next.hunger,
        energy: next.energy,
        bleeding: state.bleeding,
        bleed_rate: state.bleed_rate,
      };
      if (next.health <= 0) {
        cause = next.eliminatedCause;
        break;
      }
    }

    updates.push({
      id: participant.id,
      player_id: participant.player_id,
      display_name: participant.display_name,
      health: state.health,
      hydration: state.hydration,
      hunger: state.hunger,
      energy: state.energy,
      survivedMs: survivedSteps * tickMs,
      cause,
    });
    if (cause) eliminations.push(updates[updates.length - 1]);
  }

  const applied = db.tx(() => {
    const fresh = db.get('SELECT last_tick_at, status FROM matches WHERE id = ?', [matchId]);
    // Compare-and-set: if another tick already advanced this match, do nothing.
    if (!fresh || fresh.status !== 'running' || fresh.last_tick_at !== match.last_tick_at) return false;

    for (const update of updates) {
      if (update.cause) {
        db.run(
          `UPDATE participants SET health = 0, hydration = ?, hunger = ?, energy = ?,
             alive = 0, survived_ms = survived_ms + ?, eliminated_at = ?, eliminated_cause = ?
           WHERE id = ?`,
          [update.hydration, update.hunger, update.energy, update.survivedMs, at, update.cause, update.id],
        );
      } else {
        db.run(
          `UPDATE participants SET health = ?, hydration = ?, hunger = ?, energy = ?,
             survived_ms = survived_ms + ? WHERE id = ?`,
          [update.health, update.hydration, update.hunger, update.energy, update.survivedMs, update.id],
        );
      }
    }

    db.run(
      'UPDATE matches SET last_tick_at = ?, tick_count = tick_count + ?, state_version = state_version + 1 WHERE id = ?',
      [nextTickAt, steps, matchId],
    );

    for (const dead of eliminations) {
      addEvent(db, {
        matchId,
        participantId: dead.id,
        playerId: dead.player_id,
        type: 'elimination',
        message: `${dead.display_name} was eliminated (${dead.cause}).`,
        at,
      });
    }

    const counts = db.get(
      'SELECT COUNT(*) AS total, SUM(CASE WHEN alive = 1 THEN 1 ELSE 0 END) AS alive FROM participants WHERE match_id = ?',
      [matchId],
    );
    const total = counts.total || 0;
    const aliveNow = counts.alive || 0;

    if (total >= 2 && aliveNow <= 1) {
      const winner =
        aliveNow === 1
          ? db.get(
              `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
               WHERE p.match_id = ? AND p.alive = 1`,
              [matchId],
            )
          : null;
      finishMatch(db, matchId, at, winner);
    }

    return true;
  });

  return applied ? { steps, eliminations: eliminations.map((e) => e.display_name) } : null;
}

function requireMatch(db, matchId) {
  const match = db.get('SELECT * FROM matches WHERE id = ?', [matchId]);
  if (!match) throw new ArenaError('Arena not found', 404);
  return match;
}

function requireParticipant(db, matchId, playerId) {
  const participant = db.get(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
     WHERE p.match_id = ? AND p.player_id = ?`,
    [matchId, playerId],
  );
  if (!participant) throw new ArenaError('You are not in this arena', 403);
  return participant;
}

function bumpVersion(db, matchId) {
  db.run('UPDATE matches SET state_version = state_version + 1 WHERE id = ?', [matchId]);
}

export function createMatch(db, { name, config, organizerId = 'organizer' } = {}) {
  const at = Date.now();
  const merged = mergeConfig(DEFAULT_CONFIG, config || {});
  let code = matchCode();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const clash = db.get('SELECT id FROM matches WHERE code = ?', [code]);
    if (!clash) break;
    code = matchCode();
  }
  const id = newId('mtc');
  db.tx(() => {
    db.run(
      `INSERT INTO matches (id, code, name, status, config, round, created_at, started_at, ended_at, last_tick_at, tick_count, state_version)
       VALUES (?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, 0, 0)`,
      [id, code, String(name || 'Arena Night').slice(0, 80), 'lobby', JSON.stringify(merged), at, at],
    );
    addEvent(db, { matchId: id, type: 'system', message: `Arena "${name || 'Arena Night'}" opened by the organizer.`, at });
  });
  return getSnapshot(db, id);
}

export function joinMatch(db, { matchId, playerId }) {
  const match = requireMatch(db, matchId);
  if (match.status === 'finished') throw new ArenaError('This arena has already finished', 409);
  const config = parseConfig(match.config);
  const player = db.get('SELECT * FROM players WHERE id = ?', [playerId]);
  if (!player) throw new ArenaError('Player not found', 404);

  const existing = db.get('SELECT * FROM participants WHERE match_id = ? AND player_id = ?', [matchId, playerId]);
  if (existing) return getSnapshot(db, matchId);

  const at = Date.now();
  db.tx(() => {
    db.run(
      `INSERT INTO participants (id, match_id, player_id, health, hydration, hunger, energy, bleeding, bleed_rate,
         bandages, alive, kills, damage_dealt, damage_taken, survived_ms, joined_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 1, 0, 0, 0, 0, ?)`,
      [
        newId('prt'),
        matchId,
        playerId,
        config.startingHealth,
        config.startingHydration,
        config.startingHunger,
        config.startingEnergy,
        config.startingBandages,
        at,
      ],
    );
    addEvent(db, {
      matchId,
      playerId,
      type: 'join',
      message: `${player.display_name} entered the arena.`,
      at,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId);
}

export function leaveMatch(db, { matchId, playerId }) {
  const participant = requireParticipant(db, matchId, playerId);
  const at = Date.now();
  db.tx(() => {
    db.run('DELETE FROM participants WHERE id = ?', [participant.id]);
    db.run('DELETE FROM cooldowns WHERE participant_id = ?', [participant.id]);
    addEvent(db, {
      matchId,
      playerId,
      type: 'leave',
      message: `${participant.display_name} left the arena.`,
      at,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId);
}

export function setMatchStatus(db, { matchId, status }) {
  const match = requireMatch(db, matchId);
  const at = Date.now();
  if (!['lobby', 'running', 'paused', 'finished'].includes(status)) {
    throw new ArenaError('Unknown arena status', 400);
  }
  db.tx(() => {
    if (status === 'running') {
      const alive = db.get('SELECT COUNT(*) AS c FROM participants WHERE match_id = ? AND alive = 1', [matchId]).c;
      if (alive === 0) throw new ArenaError('At least one living player is required to start', 409);
      db.run('UPDATE matches SET status = ?, started_at = COALESCE(started_at, ?), last_tick_at = ?, state_version = state_version + 1 WHERE id = ?', [
        'running',
        at,
        at,
        matchId,
      ]);
      addEvent(db, { matchId, type: 'system', message: 'The arena gates are open. Survival clocks are running.', at });
    } else if (status === 'paused') {
      // Freeze the clock: bank the elapsed time so resuming does not fast-forward.
      advanceMatch(db, matchId, at);
      db.run('UPDATE matches SET status = ?, last_tick_at = ?, state_version = state_version + 1 WHERE id = ?', [
        'paused',
        at,
        matchId,
      ]);
      addEvent(db, { matchId, type: 'system', message: 'The arena is paused. Vitals are frozen.', at });
    } else if (status === 'lobby') {
      db.run('UPDATE matches SET status = ?, last_tick_at = ?, state_version = state_version + 1 WHERE id = ?', [
        'lobby',
        at,
        matchId,
      ]);
      addEvent(db, { matchId, type: 'system', message: 'The arena returned to the lobby.', at });
    } else {
      db.run('UPDATE matches SET status = ?, ended_at = ?, state_version = state_version + 1 WHERE id = ?', [
        'finished',
        at,
        matchId,
      ]);
      addEvent(db, { matchId, type: 'system', message: 'The organizer closed the arena.', at });
      aggregatePlayerStats(db, matchId);
    }
  });
  return getSnapshot(db, matchId);
}

export function resetMatch(db, { matchId }) {
  requireMatch(db, matchId);
  const config = parseConfig(requireMatch(db, matchId).config);
  const at = Date.now();
  db.tx(() => {
    db.run(
      `UPDATE participants SET health = ?, hydration = ?, hunger = ?, energy = ?, bleeding = 0, bleed_rate = 0,
         bandages = ?, alive = 1, kills = 0, damage_dealt = 0, damage_taken = 0, survived_ms = 0,
         eliminated_at = NULL, eliminated_cause = NULL, joined_at = ?
       WHERE match_id = ?`,
      [
        config.startingHealth,
        config.startingHydration,
        config.startingHunger,
        config.startingEnergy,
        config.startingBandages,
        at,
        matchId,
      ],
    );
    db.run(
      `UPDATE matches SET status = 'lobby', round = round + 1, started_at = NULL, ended_at = NULL,
         last_tick_at = ?, tick_count = 0, state_version = state_version + 1,
         winner_player_id = NULL, winner_name = NULL WHERE id = ?`,
      [at, matchId],
    );
    addEvent(db, { matchId, type: 'system', message: 'The organizer reset the arena for a new round.', at });
  });
  return getSnapshot(db, matchId);
}

export function updateMatchConfig(db, { matchId, name, config }) {
  const match = requireMatch(db, matchId);
  const merged = mergeConfig(parseConfig(match.config), config || {});
  db.tx(() => {
    db.run('UPDATE matches SET config = ?, name = ?, state_version = state_version + 1 WHERE id = ?', [
      JSON.stringify(merged),
      name ? String(name).slice(0, 80) : match.name,
      matchId,
    ]);
    addEvent(db, { matchId, type: 'system', message: 'Organizer updated the arena rules.', at: Date.now() });
  });
  return getSnapshot(db, matchId);
}

const ACTION_COOLDOWN_TYPES = new Set(['drink', 'eat', 'rest', 'bandage', 'attack']);

/**
 * Applies a player intent. Everything is validated against server state, so a
 * tampered or replayed client request cannot create a second effect.
 */
export function performAction(db, { matchId, playerId, type, targetParticipantId = null }, at = Date.now()) {
  const match = requireMatch(db, matchId);
  if (match.status !== 'running') throw new ArenaError('The arena is not running', 409);

  // Bank any elapsed ticks first so the player acts on current vitals.
  advanceMatch(db, matchId, at);

  const participant = requireParticipant(db, matchId, playerId);
  if (!participant.alive) throw new ArenaError('You have been eliminated', 409);

  const config = parseConfig(match.config);
  const nowMs = at;

  if (ACTION_COOLDOWN_TYPES.has(type) && config.actionCooldownSeconds > 0) {
    const cooldown = db.get('SELECT ready_at FROM cooldowns WHERE participant_id = ? AND action = ?', [participant.id, type]);
    if (cooldown && cooldown.ready_at > nowMs) {
      const wait = Math.ceil((cooldown.ready_at - nowMs) / 1000);
      throw new ArenaError(`That action is recharging (${wait}s)`, 429);
    }
  }

  let message = '';
  let payloadExtra = {};

  const result = db.tx(() => {
    const fresh = db.get('SELECT * FROM participants WHERE id = ?', [participant.id]);
    if (!fresh || !fresh.alive) throw new ArenaError('You have been eliminated', 409);

    if (type === 'drink') {
      const hydration = clamp(fresh.hydration + config.waterRestore, 0, 100);
      db.run('UPDATE participants SET hydration = ? WHERE id = ?', [hydration, fresh.id]);
      message = `${fresh.display_name} drinks water.`;
    } else if (type === 'eat') {
      const hunger = clamp(fresh.hunger + config.foodRestore, 0, 100);
      db.run('UPDATE participants SET hunger = ? WHERE id = ?', [hunger, fresh.id]);
      message = `${fresh.display_name} eats a ration.`;
    } else if (type === 'rest') {
      const energy = clamp(fresh.energy + config.restRestore, 0, 100);
      db.run('UPDATE participants SET energy = ? WHERE id = ?', [energy, fresh.id]);
      message = `${fresh.display_name} catches their breath.`;
    } else if (type === 'bandage') {
      if (fresh.bandages <= 0) throw new ArenaError('No bandages left', 409);
      if (!fresh.bleeding && fresh.bleed_rate <= 0 && fresh.health >= config.maxHealth) {
        throw new ArenaError('Nothing to bandage right now', 409);
      }
      const health = clamp(fresh.health + config.bandageHeal, 0, config.maxHealth);
      db.run(
        'UPDATE participants SET bandages = bandages - 1, bleeding = 0, bleed_rate = 0, health = ? WHERE id = ?',
        [health, fresh.id],
      );
      db.run('UPDATE players SET bandages_used = bandages_used + 1 WHERE id = ?', [fresh.player_id]);
      message = `${fresh.display_name} applies a bandage and stops the bleeding.`;
      payloadExtra = { bandagesLeft: fresh.bandages - 1 };
    } else if (type === 'attack') {
      if (!targetParticipantId) throw new ArenaError('Choose a target', 400);
      if (targetParticipantId === fresh.id) throw new ArenaError('You cannot attack yourself', 400);
      const target = db.get(
        `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id WHERE p.id = ? AND p.match_id = ?`,
        [targetParticipantId, matchId],
      );
      if (!target) throw new ArenaError('Target not in this arena', 404);
      if (!target.alive) throw new ArenaError('That player is already out', 409);

      const damage = config.attackDamage;
      const health = clamp(target.health - damage, 0, config.maxHealth);
      const woundChance = Math.random();
      const causedBleed = woundChance < config.attackBleedChance;
      const bleedRate = causedBleed
        ? clamp(target.bleed_rate + config.attackBleedRate, 0, config.maxBleedRate)
        : target.bleed_rate;
      const bleeding = causedBleed || target.bleeding ? 1 : 0;
      const eliminated = health <= 0;

      if (eliminated) {
        db.run(
          `UPDATE participants SET health = ?, bleeding = ?, bleed_rate = ?, damage_taken = damage_taken + ?,
             alive = 0, eliminated_at = ?, eliminated_cause = 'combat' WHERE id = ?`,
          [health, bleeding, bleedRate, damage, at, target.id],
        );
      } else {
        db.run(
          'UPDATE participants SET health = ?, bleeding = ?, bleed_rate = ?, damage_taken = damage_taken + ? WHERE id = ?',
          [health, bleeding, bleedRate, damage, target.id],
        );
      }
      db.run('UPDATE participants SET kills = kills + ?, damage_dealt = damage_dealt + ? WHERE id = ?', [
        eliminated ? 1 : 0,
        damage,
        fresh.id,
      ]);

      message = causedBleed
        ? `${fresh.display_name} strikes ${target.display_name} for ${damage} and opens a wound.`
        : `${fresh.display_name} strikes ${target.display_name} for ${damage}.`;
      payloadExtra = { targetId: target.id, damage, causedBleed, eliminated };

      if (eliminated) {
        addEvent(db, {
          matchId,
          participantId: target.id,
          playerId: target.player_id,
          type: 'elimination',
          message: `${target.display_name} was eliminated by ${fresh.display_name}.`,
          at,
        });
      }
    } else {
      throw new ArenaError('Unknown action', 400);
    }

    if (ACTION_COOLDOWN_TYPES.has(type) && config.actionCooldownSeconds > 0) {
      db.run(
        `INSERT INTO cooldowns (participant_id, action, ready_at) VALUES (?, ?, ?)
         ON CONFLICT(participant_id, action) DO UPDATE SET ready_at = excluded.ready_at`,
        [fresh.id, type, at + config.actionCooldownSeconds * 1000],
      );
    }

    addEvent(db, {
      matchId,
      participantId: fresh.id,
      playerId: fresh.player_id,
      type: `action:${type}`,
      message,
      at,
    });
    bumpVersion(db, matchId);

    // Re-check the win condition after a kill.
    const counts = db.get(
      'SELECT COUNT(*) AS total, SUM(CASE WHEN alive = 1 THEN 1 ELSE 0 END) AS alive FROM participants WHERE match_id = ?',
      [matchId],
    );
    if ((counts.total || 0) >= 2 && (counts.alive || 0) <= 1) {
      const winner =
        counts.alive === 1
          ? db.get(
              `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id
               WHERE p.match_id = ? AND p.alive = 1`,
              [matchId],
            )
          : null;
      finishMatch(db, matchId, at, winner);
    }

    return true;
  });

  return { ok: result, message, ...payloadExtra, snapshot: getSnapshot(db, matchId) };
}

export function adjustParticipant(db, { matchId, participantId, field, value }) {
  requireMatch(db, matchId);
  const allowed = {
    health: 'health',
    hydration: 'hydration',
    hunger: 'hunger',
    energy: 'energy',
    bandages: 'bandages',
    bleed_rate: 'bleed_rate',
  };
  const column = allowed[field];
  if (!column) throw new ArenaError('Unknown field', 400);
  const participant = db.get('SELECT * FROM participants WHERE id = ? AND match_id = ?', [participantId, matchId]);
  if (!participant) throw new ArenaError('Participant not found', 404);

  const match = requireMatch(db, matchId);
  const config = parseConfig(match.config);
  const upper = column === 'bandages' ? 99 : column === 'bleed_rate' ? config.maxBleedRate : 100;
  const current = Number(participant[column]) || 0;
  const next = clamp(Number(value), 0, upper);
  const at = Date.now();

  db.tx(() => {
    db.run(`UPDATE participants SET ${column} = ? WHERE id = ?`, [next, participantId]);
    if (column === 'bleed_rate') {
      db.run('UPDATE participants SET bleeding = ? WHERE id = ?', [next > 0 ? 1 : 0, participantId]);
    }
    if (column === 'health' && next <= 0 && participant.alive) {
      db.run('UPDATE participants SET alive = 0, eliminated_at = ?, eliminated_cause = ? WHERE id = ?', [
        at,
        'organizer',
        participantId,
      ]);
      addEvent(db, {
        matchId,
        participantId,
        playerId: participant.player_id,
        type: 'elimination',
        message: `Organizer eliminated ${participant.display_name}.`,
        at,
      });
    }
    if (column === 'health' && next > 0 && !participant.alive) {
      db.run('UPDATE participants SET alive = 1, eliminated_at = NULL, eliminated_cause = NULL WHERE id = ?', [participantId]);
    }
    bumpVersion(db, matchId);
  });
  return { ok: true, field: column, from: current, to: next, snapshot: getSnapshot(db, matchId) };
}

export function eliminateParticipant(db, { matchId, participantId, cause = 'organizer' }) {
  const participant = db.get(
    `SELECT p.*, pl.display_name FROM participants p JOIN players pl ON pl.id = p.player_id WHERE p.id = ? AND p.match_id = ?`,
    [participantId, matchId],
  );
  if (!participant) throw new ArenaError('Participant not found', 404);
  const at = Date.now();
  db.tx(() => {
    db.run(
      'UPDATE participants SET health = 0, alive = 0, eliminated_at = ?, eliminated_cause = ? WHERE id = ?',
      [at, cause, participantId],
    );
    addEvent(db, {
      matchId,
      participantId,
      playerId: participant.player_id,
      type: 'elimination',
      message: `${participant.display_name} was eliminated (${cause}).`,
      at,
    });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId);
}

export function kickParticipant(db, { matchId, participantId }) {
  const participant = db.get('SELECT * FROM participants WHERE id = ? AND match_id = ?', [participantId, matchId]);
  if (!participant) throw new ArenaError('Participant not found', 404);
  const at = Date.now();
  db.tx(() => {
    db.run('DELETE FROM participants WHERE id = ?', [participantId]);
    db.run('DELETE FROM cooldowns WHERE participant_id = ?', [participantId]);
    addEvent(db, { matchId, type: 'leave', message: 'Organizer removed a player from the arena.', at });
    bumpVersion(db, matchId);
  });
  return getSnapshot(db, matchId);
}

export function listMatches(db) {
  return db
    .all(
      `SELECT m.*,
         (SELECT COUNT(*) FROM participants p WHERE p.match_id = m.id) AS participant_count,
         (SELECT COUNT(*) FROM participants p WHERE p.match_id = m.id AND p.alive = 1) AS alive_count
       FROM matches m ORDER BY m.created_at DESC LIMIT 50`,
    )
    .map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      status: row.status,
      round: row.round,
      createdAt: row.created_at,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      stateVersion: row.state_version,
      participantCount: row.participant_count,
      aliveCount: row.alive_count,
      winnerName: row.winner_name,
      tickSeconds: parseConfig(row.config).tickSeconds,
    }));
}
