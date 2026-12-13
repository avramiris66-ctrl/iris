import assert from 'node:assert/strict';
import test from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { openDatabase } from '../server/db.js';
import {
  advanceMatch,
  createMatch,
  getSnapshot,
  joinMatch,
  performAction,
  setMatchStatus,
} from '../server/engine.js';
import { startServer } from '../server/index.js';

const T0 = 1_700_000_000_000;

/** Creates an in-memory arena with two players, already running. */
async function setup(configPatch = {}) {
  const db = await openDatabase(':memory:');
  const created = createMatch(db, { name: 'Test Arena', config: { attackBleedChance: 1, ...configPatch } });
  const matchId = created.match.id;

  for (const [id, name] of [
    ['player_iris', 'Iris'],
    ['player_rook', 'Rook'],
  ]) {
    db.run(
      'INSERT INTO players (id, display_name, handle, pin_hash, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, name, name.toLowerCase(), 'hash', '🔥', T0],
    );
  }

  joinMatch(db, { matchId, playerId: 'player_iris' });
  joinMatch(db, { matchId, playerId: 'player_rook' });
  setMatchStatus(db, { matchId, status: 'running' });

  return { db, matchId };
}

const participant = (db, matchId, playerId) =>
  getSnapshot(db, matchId).participants.find((p) => p.playerId === playerId);

/** Moves the arena clock forward, exactly like the autonomous tick scheduler. */
function advance(db, matchId, ms) {
  db.run('UPDATE matches SET last_tick_at = last_tick_at - ? WHERE id = ?', [ms, matchId]);
  advanceMatch(db, matchId, Date.now());
  return getSnapshot(db, matchId);
}

test('hydration, hunger and energy decrease automatically from server time only', async () => {
  const { db, matchId } = await setup();
  const before = participant(db, matchId, 'player_iris');

  // No client is connected anywhere in this test: the arena advances on its own.
  advance(db, matchId, 60_000);
  const after = participant(db, matchId, 'player_iris');

  assert.ok(Math.abs(before.hydration - after.hydration - 4) < 0.7, `water lost ${before.hydration - after.hydration}`);
  assert.ok(Math.abs(before.hunger - after.hunger - 3) < 0.7, `food lost ${before.hunger - after.hunger}`);
  assert.ok(Math.abs(before.energy - after.energy - 2.5) < 0.7, `energy lost ${before.energy - after.energy}`);
  assert.equal(after.health, before.health, 'full reserves must not cost health');
  db.close();
});

test('empty reserves start draining health while the player is offline', async () => {
  const { db, matchId } = await setup();
  db.run('UPDATE participants SET hydration = 0, hunger = 0 WHERE match_id = ?', [matchId]);

  advance(db, matchId, 60_000);
  const after = participant(db, matchId, 'player_iris');

  const lost = 100 - after.health;
  // thirst 8/min + starvation 6/min
  assert.ok(lost > 12, `expected thirst+starvation damage, lost ${lost}`);
  assert.ok(lost < 16, `damage should follow the configured rates, lost ${lost}`);
  db.close();
});

test('a long catch-up advances many ticks without duplicating progress', async () => {
  const { db, matchId } = await setup();

  advance(db, matchId, 120_000); // 2 minutes
  const twoMinutes = participant(db, matchId, 'player_iris');
  const ticks = getSnapshot(db, matchId).match.tickCount;

  advance(db, matchId, 120_000); // another 2 minutes
  const fourMinutes = participant(db, matchId, 'player_iris');

  assert.ok(ticks >= 24, `expected at least 24 ticks, got ${ticks}`);
  const first = 100 - twoMinutes.hydration;
  const second = 100 - fourMinutes.hydration;
  assert.ok(Math.abs(second - first * 2) < 0.8, `decay must be linear: ${first} then ${second}`);
  db.close();
});

test('attacks open a bleed that keeps damaging health over time', async () => {
  const { db, matchId } = await setup();
  const target = participant(db, matchId, 'player_rook');

  performAction(db, {
    matchId,
    playerId: 'player_iris',
    type: 'attack',
    targetParticipantId: target.id,
  }, Date.now());

  const hit = participant(db, matchId, 'player_rook');
  assert.equal(hit.bleeding, true, 'attack must open a bleeding wound');
  assert.ok(hit.bleedRate >= 4, `wound bleed rate ${hit.bleedRate}`);

  const healthAfterHit = hit.health;
  advance(db, matchId, 60_000);
  const later = participant(db, matchId, 'player_rook');

  const lost = healthAfterHit - later.health;
  assert.ok(lost >= 12, `bleeding must drain health, lost ${lost}`);
  assert.equal(later.bleeding, true, 'bleeding continues until bandaged');
  db.close();
});

test('a bandage stops bleeding, heals and is consumed exactly once', async () => {
  const { db, matchId } = await setup();
  const target = participant(db, matchId, 'player_rook');

  performAction(db, { matchId, playerId: 'player_iris', type: 'attack', targetParticipantId: target.id }, Date.now());
  const wounded = participant(db, matchId, 'player_rook');
  assert.equal(wounded.bleeding, true);

  const result = performAction(db, { matchId, playerId: 'player_rook', type: 'bandage' }, Date.now());
  assert.equal(result.bandagesLeft, wounded.bandages - 1);

  const healed = participant(db, matchId, 'player_rook');
  assert.equal(healed.bleeding, false, 'bandage must stop the bleeding');
  assert.equal(healed.bleedRate, 0, 'wound rate must reset');
  assert.equal(healed.bandages, wounded.bandages - 1, 'exactly one bandage is consumed');
  assert.ok(healed.health > wounded.health, 'bandage heals a little');

  const healthAfterBandage = healed.health;
  advance(db, matchId, 60_000);
  const settled = participant(db, matchId, 'player_rook');
  assert.equal(settled.health, healthAfterBandage, 'no bleed damage after bandaging');
  assert.equal(settled.bandages, healed.bandages, 'no extra bandage is consumed by time');
  db.close();
});

test('bandaging with no bandages left is rejected', async () => {
  const { db, matchId } = await setup();
  db.run('UPDATE participants SET bandages = 0, bleeding = 1, bleed_rate = 4 WHERE match_id = ?', [matchId]);

  assert.throws(
    () => performAction(db, { matchId, playerId: 'player_iris', type: 'bandage' }, Date.now()),
    /bandage/i,
  );
  db.close();
});

test('action cooldown blocks a second identical intent on the server', async () => {
  const { db, matchId } = await setup();
  db.run('UPDATE participants SET hydration = 20 WHERE match_id = ?', [matchId]);
  const at = Date.now();

  performAction(db, { matchId, playerId: 'player_iris', type: 'drink' }, at);
  const once = participant(db, matchId, 'player_iris');

  assert.throws(
    () => performAction(db, { matchId, playerId: 'player_iris', type: 'drink' }, at + 500),
    /recharg/i,
  );
  const twice = participant(db, matchId, 'player_iris');
  assert.equal(twice.hydration, once.hydration, 'blocked action must not change vitals');
  db.close();
});

test('API: duplicate submissions and realtime pushes stay consistent', async (t) => {
  const instance = await startServer({ port: 0, dbFile: ':memory:', organizerPasscode: 'test-pass' });
  t.after(async () => {
    await instance.close();
  });
  const base = `http://127.0.0.1:${instance.port}/api`;

  const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };

  const fighter = await call('/players/register', {
    method: 'POST',
    body: { displayName: 'Nova', pin: '1234', avatar: '🐺' },
  });
  assert.equal(fighter.status, 201, JSON.stringify(fighter.body));
  const playerToken = fighter.body.token;

  const organizer = await call('/organizer/login', { method: 'POST', body: { passcode: 'test-pass' } });
  assert.equal(organizer.status, 200, JSON.stringify(organizer.body));
  const organizerToken = organizer.body.token;

  const created = await call('/matches', { method: 'POST', body: { name: 'Realtime Cup' }, token: organizerToken });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const matchId = created.body.match.id;

  const joined = await call('/matches/join', { method: 'POST', body: { matchId }, token: playerToken });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const me = joined.body.participants.find((p) => p.playerId === fighter.body.player.id);

  await call(`/matches/${matchId}/participants/${me.id}/adjust`, {
    method: 'POST',
    body: { field: 'hydration', value: 10 },
    token: organizerToken,
  });

  await call(`/matches/${matchId}`, { method: 'PATCH', body: { status: 'running' }, token: organizerToken });

  // Realtime: the arena pushes authoritative state to subscribed clients.
  const socket = ioClient(`http://127.0.0.1:${instance.port}`, { transports: ['websocket'] });
  t.after(() => socket.close());
  const pushed = [];
  socket.on('match:state', (snapshot) => pushed.push(snapshot));
  await new Promise((resolve, reject) => {
    socket.on('connect', () => {
      socket.emit('subscribe', matchId);
      resolve();
    });
    socket.on('connect_error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 150));

  const key = 'drink-once-1';
  const first = await call(`/matches/${matchId}/action`, {
    method: 'POST',
    body: { type: 'drink', requestId: key },
    token: playerToken,
    headers: { 'idempotency-key': key },
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.duplicate, false);
  const hydrationAfterFirst = first.body.snapshot.participants.find((p) => p.playerId === fighter.body.player.id).hydration;

  const second = await call(`/matches/${matchId}/action`, {
    method: 'POST',
    body: { type: 'drink', requestId: key },
    token: playerToken,
    headers: { 'idempotency-key': key },
  });
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true, 'replayed request must be reported as a duplicate');
  const hydrationAfterSecond = second.body.snapshot.participants.find(
    (p) => p.playerId === fighter.body.player.id,
  ).hydration;
  assert.equal(hydrationAfterSecond, hydrationAfterFirst, 'replay must not apply the effect twice');

  // A rapid second tap with a fresh key is also suppressed server-side.
  const third = await call(`/matches/${matchId}/action`, {
    method: 'POST',
    body: { type: 'drink', requestId: 'drink-once-2' },
    token: playerToken,
    headers: { 'idempotency-key': 'drink-once-2' },
  });
  assert.equal(third.body.duplicate, true, 'double tap inside the guard window must not stack');
  const hydrationAfterThird = third.body.snapshot.participants.find(
    (p) => p.playerId === fighter.body.player.id,
  ).hydration;
  assert.equal(hydrationAfterThird, hydrationAfterFirst);

  // Realtime push arrived and versions never move backwards.
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.ok(pushed.length >= 1, 'subscribed client must receive match:state pushes');
  const versions = pushed.map((snapshot) => snapshot.match.stateVersion);
  for (let i = 1; i < versions.length; i += 1) {
    assert.ok(versions[i] >= versions[i - 1], `state version regressed: ${versions.join(',')}`);
  }
  const latest = pushed[pushed.length - 1];
  assert.equal(latest.match.id, matchId);
  assert.ok(latest.participants.length >= 1);
});
