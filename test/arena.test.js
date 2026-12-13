import assert from 'node:assert/strict';
import test from 'node:test';
import { io as ioClient } from 'socket.io-client';
import { openDatabase } from '../server/db.js';
import {
  advanceMatch,
  createMatch,
  eliminateParticipant,
  endRound,
  getSnapshot,
  joinMatch,
  listNotifications,
  performAction,
  sendArenaEvent,
  sendSponsorGift,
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

test('empty reserves never cost health - only the bleeding system damages health', async () => {
  const { db, matchId } = await setup();
  db.run('UPDATE participants SET hydration = 0, hunger = 0, energy = 0 WHERE match_id = ?', [matchId]);

  // A full minute offline with every reserve empty.
  advance(db, matchId, 60_000);
  const after = participant(db, matchId, 'player_iris');

  assert.equal(after.hydration, 0, 'hydration bottoms out at 0');
  assert.equal(after.hunger, 0, 'hunger bottoms out at 0');
  assert.equal(after.energy, 0, 'energy bottoms out at 0');
  assert.equal(after.health, 100, 'health must not drop automatically except through bleeding');
  assert.equal(after.bleeding, false);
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

test('all twenty health buttons subtract exactly their own value', async () => {
  const { db, matchId } = await setup();
  const playerId = 'player_iris';

  for (let amount = 1; amount <= 20; amount += 1) {
    db.run('UPDATE participants SET health = 100 WHERE match_id = ? AND player_id = ?', [matchId, playerId]);
    const result = performAction(db, { matchId, playerId, type: 'damage', amount }, Date.now());
    assert.equal(result.damage, amount, `button -${amount} must deal ${amount}`);
    const after = participant(db, matchId, playerId);
    assert.equal(after.health, 100 - amount, `health after -${amount} must be ${100 - amount}`);
  }

  // Values outside 1..20 are rejected instead of silently applied.
  db.run('UPDATE participants SET health = 100, alive = 1 WHERE match_id = ? AND player_id = ?', [matchId, playerId]);
  assert.throws(() => performAction(db, { matchId, playerId, type: 'damage', amount: 21 }, Date.now()), /between 1 and 20/);
  assert.throws(() => performAction(db, { matchId, playerId, type: 'damage', amount: 0 }, Date.now()), /between 1 and 20/);
  assert.equal(participant(db, matchId, playerId).health, 100, 'rejected values change nothing');

  // Health is clamped at 0 and a lethal hit only removes what is left.
  db.run('UPDATE participants SET health = 7 WHERE match_id = ? AND player_id = ?', [matchId, playerId]);
  const lethal = performAction(db, { matchId, playerId, type: 'damage', amount: 20 }, Date.now());
  const dead = participant(db, matchId, playerId);
  assert.equal(dead.health, 0, 'health never goes below 0');
  assert.equal(dead.alive, false, 'reaching 0 eliminates the player');
  assert.equal(lethal.damage, 7, 'only the remaining health is dealt');
  db.close();
});

test('feed events name the fighter instead of leaking "undefined"', async () => {
  const { db, matchId } = await setup({ actionCooldownSeconds: 0, spoiledFoodChance: 0 });
  const playerId = 'player_iris';
  performAction(db, { matchId, playerId, type: 'damage', amount: 7 }, Date.now());
  performAction(db, { matchId, playerId, type: 'drink' }, Date.now());

  const feed = () => db.all('SELECT message FROM events WHERE match_id = ?', [matchId]).map((row) => row.message);
  const damageLine = feed().find((line) => line.includes('takes 7 damage'));
  assert.ok(damageLine, 'the damage hit is recorded in the feed');
  assert.ok(damageLine.startsWith('Iris '), `damage feed line must name the fighter: ${damageLine}`);

  // Elimination and winner lines must carry real names as well.
  const row = participant(db, matchId, playerId);
  eliminateParticipant(db, { matchId, participantId: row.id, cause: 'test' });
  const lines = feed();
  assert.ok(lines.some((line) => line.startsWith('Iris is eliminated')), 'elimination line names the fighter');
  assert.ok(lines.some((line) => line.startsWith('Rook wins the arena')), 'winner line names the fighter');
  for (const line of lines) assert.ok(!line.includes('undefined'), `feed line leaked undefined: ${line}`);
  db.close();
});

test('DRINK WATER, EAT and REST restore only their own statistic', async () => {
  const { db, matchId } = await setup({ actionCooldownSeconds: 0, spoiledFoodChance: 0 });
  const playerId = 'player_iris';
  db.run(
    'UPDATE participants SET hydration = 30, hunger = 40, energy = 20, health = 100 WHERE match_id = ? AND player_id = ?',
    [matchId, playerId],
  );

  performAction(db, { matchId, playerId, type: 'drink' }, Date.now());
  const drank = participant(db, matchId, playerId);
  assert.equal(drank.hydration, 52, 'drink adds the configured water restore');
  assert.equal(drank.hunger, 40, 'drinking does not feed');
  assert.equal(drank.energy, 20, 'drinking does not restore energy');

  performAction(db, { matchId, playerId, type: 'eat' }, Date.now());
  const ate = participant(db, matchId, playerId);
  assert.equal(ate.hunger, 60, 'eating adds the configured food restore');
  assert.equal(ate.hydration, 52, 'eating does not hydrate');

  performAction(db, { matchId, playerId, type: 'rest' }, Date.now());
  const rested = participant(db, matchId, playerId);
  assert.equal(rested.energy, 46, 'rest adds the configured energy restore');
  assert.equal(rested.health, 100, 'recovery actions never damage health');

  // Restoration is capped at 100.
  performAction(db, { matchId, playerId, type: 'drink' }, Date.now());
  performAction(db, { matchId, playerId, type: 'drink' }, Date.now());
  assert.equal(participant(db, matchId, playerId).hydration, 96, '96 after two more drinks');
  performAction(db, { matchId, playerId, type: 'drink' }, Date.now());
  assert.equal(participant(db, matchId, playerId).hydration, 100, 'hydration caps at 100');
  db.close();
});

test('automatic reductions honour the organizer switches, amounts and intervals', async () => {
  const { db, matchId } = await setup({
    hydrationEnabled: 0,
    hungerAmount: 6,
    hungerIntervalSeconds: 120,
    energyAmount: 2,
    energyIntervalSeconds: 60,
  });

  advance(db, matchId, 120_000);
  const after = participant(db, matchId, 'player_iris');

  assert.equal(after.hydration, 100, 'a disabled statistic must not change');
  assert.ok(Math.abs(100 - after.hunger - 6) < 0.8, `hunger loss ${100 - after.hunger}`);
  assert.ok(Math.abs(100 - after.energy - 4) < 0.8, `energy loss ${100 - after.energy}`);
  assert.equal(after.health, 100, 'reductions alone never damage health');
  db.close();
});

test('low health bleeding starts below the threshold, never kills and stops with a bandage', async () => {
  const { db, matchId } = await setup({
    lowHealthBleedEnabled: 1,
    lowHealthBleedThreshold: 50,
    lowHealthBleedAmount: 3,
    lowHealthBleedIntervalSeconds: 30,
    bleedHealthFloor: 5,
  });
  const playerId = 'player_iris';
  db.run('UPDATE participants SET health = 48 WHERE match_id = ? AND player_id = ?', [matchId, playerId]);

  advance(db, matchId, 60_000);
  const bleeding = participant(db, matchId, playerId);
  assert.equal(bleeding.mildBleeding, true, 'bleeding activates below the threshold');
  assert.ok(bleeding.health < 48, `bleeding must drain health, got ${bleeding.health}`);
  assert.ok(
    listNotifications(db, matchId, playerId).some((notice) => notice.kind === 'bleeding'),
    'the player is warned that bleeding started',
  );

  // Fifteen more minutes offline: the safety floor holds and nobody dies.
  advance(db, matchId, 15 * 60_000);
  const drained = participant(db, matchId, playerId);
  assert.ok(drained.health >= 5, `health must stay at or above the safety floor, got ${drained.health}`);
  assert.equal(drained.alive, true, 'bleeding must never kill a player');

  const bandaged = performAction(db, { matchId, playerId, type: 'bandage' }, Date.now());
  const healed = participant(db, matchId, playerId);
  assert.equal(healed.mildBleeding, false, 'the bandage stops the bleeding');
  assert.equal(healed.bleeding, false);
  assert.equal(bandaged.bandagesLeft, drained.bandages - 1, 'exactly one bandage is used');
  assert.ok(healed.health > drained.health, 'the bandage heals a little');

  const settled = healed.health;
  advance(db, matchId, 60_000);
  assert.equal(participant(db, matchId, playerId).health, settled, 'no bleeding damage after bandaging');
  db.close();
});

test('END ROUND charges every player exactly once, even when pressed twice', async () => {
  const { db, matchId } = await setup({ roundHydrationLoss: 10, roundHungerLoss: 7 });
  const openingRound = getSnapshot(db, matchId).match.round;

  const first = endRound(db, { matchId, expectedRound: openingRound });
  assert.equal(first.skipped, false, 'the first press closes the round');
  assert.equal(first.affected, 2, 'every player is charged');
  const afterFirst = participant(db, matchId, 'player_iris');
  assert.equal(afterFirst.hydration, 90, 'round costs the configured water');
  assert.equal(afterFirst.hunger, 93, 'round costs the configured food');

  // A double tap or a retry for the same round is rejected as stale.
  const second = endRound(db, { matchId, expectedRound: openingRound });
  assert.equal(second.skipped, true, 'the duplicate press is skipped');
  const afterSecond = participant(db, matchId, 'player_iris');
  assert.equal(afterSecond.hydration, 90, 'a duplicate END ROUND must not drain twice');
  assert.equal(afterSecond.hunger, 93, 'a duplicate END ROUND must not drain twice');
  assert.equal(getSnapshot(db, matchId).match.round, openingRound + 1, 'the round counter advances once');
  assert.equal(afterSecond.health, 100, 'ending a round never damages health');
  db.close();
});

test('global events reach every player while sponsor gifts stay private', async () => {
  const { db, matchId } = await setup();
  const rook = participant(db, matchId, 'player_rook');

  sendArenaEvent(db, {
    matchId,
    title: 'Storm incoming',
    description: 'Shelter now or lose supplies.',
    kind: 'storm',
  });
  for (const playerId of ['player_iris', 'player_rook']) {
    assert.ok(
      listNotifications(db, matchId, playerId).some((notice) => notice.title === 'Storm incoming'),
      `${playerId} receives the global event`,
    );
  }

  db.run('UPDATE participants SET health = 50, hydration = 50, hunger = 50, energy = 50 WHERE id = ?', [rook.id]);
  const gift = sendSponsorGift(db, {
    matchId,
    participantId: rook.id,
    message: 'Take this from a sponsor.',
    amounts: { health: 5, hydration: 20, hunger: 10, energy: 0 },
  });
  assert.equal(gift.participantId, rook.id, 'the chosen player receives the gift');

  const gifted = participant(db, matchId, 'player_rook');
  const untouched = participant(db, matchId, 'player_iris');
  assert.equal(gifted.health, 55);
  assert.equal(gifted.hydration, 70);
  assert.equal(gifted.hunger, 60);
  assert.equal(untouched.health, 100, 'the other player receives nothing');
  assert.equal(untouched.hydration, 100);

  const rookNotices = listNotifications(db, matchId, 'player_rook');
  assert.ok(rookNotices.some((notice) => notice.kind === 'gift' && notice.private), 'the gift notice is private to the recipient');
  assert.ok(
    !listNotifications(db, matchId, 'player_iris').some((notice) => notice.kind === 'gift'),
    'other players never see the private gift',
  );
  db.close();
});

test('spoiled food applies the configured penalty and warns only that player', async () => {
  const { db, matchId } = await setup({
    spoiledFoodChance: 1,
    spoiledFoodHealthPenalty: 12,
    foodRestore: 20,
    spoiledFoodRestoreFactor: 0.5,
    actionCooldownSeconds: 0,
  });
  const playerId = 'player_iris';
  db.run('UPDATE participants SET hunger = 40, health = 90 WHERE match_id = ? AND player_id = ?', [matchId, playerId]);

  const result = performAction(db, { matchId, playerId, type: 'eat' }, Date.now());
  assert.equal(result.spoiled, true, 'a 100% spoil chance always spoils');
  const after = participant(db, matchId, playerId);
  assert.equal(after.health, 78, 'the configured health penalty is applied');
  assert.equal(after.hunger, 50, 'spoiled food only restores half');
  assert.ok(
    listNotifications(db, matchId, playerId).some((notice) => notice.kind === 'spoiled'),
    'the player is warned about the spoiled food',
  );
  assert.ok(
    !listNotifications(db, matchId, 'player_rook').some((notice) => notice.kind === 'spoiled'),
    'the warning is private',
  );
  db.close();
});
