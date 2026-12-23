'use strict';
// Rules checks for Thirst. Run: node test/rules.test.js
const assert = require('assert');
const { Game, GameError, PRESETS, SITE_CODES, QR_PREFIX } = require('../game');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name); console.error(e); process.exitCode = 1; }
}

const T0 = 1_000_000;
function setup(n = 6, preset = 'standard') {
  const g = new Game('1234', T0);
  const secrets = [];
  for (let i = 0; i < n; i++) secrets.push(g.addPlayer(`P${i}`, { host: i === 0 }).secret);
  g.preset = preset;
  g.start(T0);
  const ps = [...g.players.values()];
  const role = (r) => ps.find((p) => p.role === r);
  const humans = ps.filter((p) => p.role === 'human');
  return { g, ps, secrets, vamp: role('vampire'), hunter: role('hunter'), priest: role('priest'), humans };
}
const throws = (fn) => assert.throws(fn, GameError);

test('roles: one vampire, one hunter with a stake, one priest', () => {
  const { ps, vamp, hunter, priest } = setup(7);
  assert.strictEqual(ps.filter((p) => p.team === 'vampires').length, 1);
  assert.strictEqual(hunter.stakes, 1);
  assert.ok(priest && vamp);
});

test('doom meter scales with players and preset', () => {
  assert.strictEqual(setup(9).g.doomMax, 23);
  assert.strictEqual(setup(9, 'quick').g.doomMax, 18);
  assert.strictEqual(setup(6).g.doomMax, 15);
});

test('needs 5 players outside debug mode', () => {
  const g = new Game('1', T0);
  for (let i = 0; i < 4; i++) g.addPlayer(`P${i}`);
  throws(() => g.start(T0));
});

test('thirst rises to 100% over the preset time and stops at 100', () => {
  const { g, vamp } = setup();
  g.updateThirst(vamp, T0 + PRESETS.standard.thirstFull / 2);
  assert.ok(Math.abs(vamp.thirst - 50) < 0.01);
  g.updateThirst(vamp, T0 + PRESETS.standard.thirstFull * 2);
  assert.strictEqual(vamp.thirst, 100);
});

test('turning has a cooldown, then the bite takes effect after the window', () => {
  const { g, vamp, humans } = setup();
  const h = humans[0];
  throws(() => g.bite(vamp, h.id, T0 + 1000));
  const t = T0 + PRESETS.standard.turnCooldown;
  g.bite(vamp, h.id, t);
  assert.ok(h.bitten);
  assert.ok(vamp.thirst >= 10, 'sire thirst jumps');
  g.tick(t + PRESETS.standard.biteWindow - 1);
  assert.strictEqual(h.team, 'humans');
  g.tick(t + PRESETS.standard.biteWindow);
  assert.strictEqual(h.team, 'vampires');
  assert.strictEqual(h.thirst, 0);
  assert.strictEqual(h.turnReadyAt, t + PRESETS.standard.biteWindow + PRESETS.standard.turnCooldown);
});

test('the priest cures a bite in time', () => {
  const { g, vamp, priest, humans } = setup();
  const h = humans[0];
  const t = T0 + PRESETS.standard.turnCooldown;
  g.bite(vamp, h.id, t);
  g.cure(priest, h.id, t + 1000);
  assert.strictEqual(h.bitten, null);
  g.tick(t + PRESETS.standard.biteWindow + 1);
  assert.strictEqual(h.team, 'humans');
  throws(() => g.cure(priest, h.id, t + 2000)); // resting
});

test('staking a vampire kills only the vampire, and humans win', () => {
  const { g, vamp, hunter } = setup();
  g.stake(hunter, vamp.id, T0 + 5000);
  assert.ok(!vamp.alive && hunter.alive);
  assert.strictEqual(g.phase, 'over');
  assert.strictEqual(g.result.winner, 'humans');
});

test('staking an innocent kills both', () => {
  const { g, hunter, humans } = setup(7);
  g.stake(hunter, humans[0].id, T0 + 5000);
  assert.ok(!humans[0].alive && !hunter.alive);
  assert.strictEqual(hunter.stakes, 0);
});

test('staking an incipient vampire counts as guilty; humans win only with none left', () => {
  const { g, vamp, hunter, humans } = setup(7);
  const t = T0 + PRESETS.standard.turnCooldown;
  g.bite(vamp, humans[0].id, t);
  hunter.stakes = 2;
  g.stake(hunter, vamp.id, t + 1000);
  assert.strictEqual(g.phase, 'running', 'incipient vampire still alive');
  g.stake(hunter, humans[0].id, t + 2000);
  assert.ok(hunter.alive);
  assert.strictEqual(g.result.winner, 'humans');
});

test('parity: vampires win when they equal humans (incipient count as humans)', () => {
  const { g, vamp, ps } = setup(5);
  const others = ps.filter((p) => p !== vamp);
  others[0].alive = false; others[1].alive = false; // 1 vampire vs 2 humans
  g.checkWin(T0);
  assert.strictEqual(g.phase, 'running');
  others[2].alive = false; // 1 vs 1
  g.checkWin(T0);
  assert.strictEqual(g.result.winner, 'vampires');
});

test('vampires can use stakes; staking a fellow vampire is allowed', () => {
  const { g, vamp, humans } = setup(7);
  humans[0].team = 'vampires';
  vamp.stakes = 1;
  g.stake(vamp, humans[0].id, T0 + 1000);
  assert.ok(vamp.alive && !humans[0].alive);
});

test('leeching: only during an event, full hold, pauses thirst, no repeats', () => {
  const { g, vamp, humans } = setup();
  const P = PRESETS.standard;
  throws(() => g.leechStart(vamp, humans[0].id, T0 + 1000));
  const t = T0 + P.leechFirst;
  g.tick(t);
  assert.ok(vamp.leech);
  g.leechStart(vamp, humans[0].id, t + 1000);
  throws(() => g.leechEnd(vamp, t + 3000)); // too early
  g.leechStart(vamp, humans[0].id, t + 4000);
  g.leechEnd(vamp, t + 4000 + P.leechHold);
  assert.strictEqual(vamp.leech, null);
  assert.ok(humans[0].leechedUntil > t);
  assert.ok(g.tempOf(humans[0], t + 4000 + P.leechHold) < 36.2, 'leeched human runs cold');
  const before = vamp.thirst;
  g.updateThirst(vamp, t + 4000 + P.leechHold + P.leechPause - 1000);
  assert.ok(vamp.thirst - before < 0.01, 'thirst paused');
  g.tick(t + P.leechEvery);
  throws(() => g.leechStart(vamp, humans[0].id, t + P.leechEvery + 1000));
});

test('missed leech events close', () => {
  const { g, vamp } = setup();
  const t = T0 + PRESETS.standard.leechFirst;
  g.tick(t);
  g.tick(t + PRESETS.standard.leechLimit + 1);
  assert.strictEqual(vamp.leech, null);
});

test('vampires run cold as thirst rises', () => {
  const { g, vamp } = setup();
  const t = T0 + PRESETS.standard.thirstFull;
  assert.ok(g.tempOf(vamp, t) < 34);
});

function placeSolo(g, type, site = 1) {
  for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
  const task = { id: g.nextTaskId++, site, kind: 'solo', type, garlic: type === 'garlic', createdAt: T0, expiresAt: T0 + 180000, doer: null, startedAt: null, watchers: new Set(), puzzle: g.makePuzzle(type) };
  g.tasks.set(task.id, task);
  return task;
}

test('solo task: scanning with the printed QR, watching, failing names the doer and adds doom', () => {
  const { g, humans } = setup();
  const [a, b] = humans;
  const task = placeSolo(g, 'candles', 3);
  g.scan(a, QR_PREFIX + SITE_CODES[2], T0 + 100);
  g.scan(b, SITE_CODES[2], T0 + 200);
  assert.strictEqual(a.taskRole, 'doer');
  assert.strictEqual(b.taskRole, 'watcher');
  throws(() => g.submitSolo(b, 3, T0 + 300));
  g.startSolo(a, T0 + 300);
  g.submitSolo(a, task.puzzle.answer + 1, T0 + 400);
  assert.strictEqual(g.doom, 1);
  const e = g.events.filter((x) => x.pub && x.kind === 'fail').pop();
  assert.ok(e.text.includes(a.name) && !e.text.includes(b.name));
  assert.strictEqual(b.taskId, null);
});

test('solo task success; garlic always fails for a vampire', () => {
  const { g, humans, vamp } = setup();
  const task = placeSolo(g, 'candles');
  g.openSite(humans[0], 1, T0);
  g.startSolo(humans[0], T0);
  assert.strictEqual(g.submitSolo(humans[0], task.puzzle.answer, T0).ok, true);
  const gt = placeSolo(g, 'garlic');
  const picked = gt.puzzle.cells.map((c, i) => (c === 'garlic' ? i : -1)).filter((i) => i >= 0);
  g.openSite(vamp, 1, T0);
  g.startSolo(vamp, T0);
  assert.strictEqual(g.submitSolo(vamp, { picked, ms: 1000 }, T0).ok, false);
});

test('untouched tasks expire and add doom', () => {
  const { g } = setup();
  const n = g.tasks.size;
  assert.ok(n >= 1);
  const t = T0 + PRESETS.standard.soloTimeout;
  g.nextSoloAt = Infinity; g.nextCollabAt = Infinity; g.nextLeechAt = Infinity;
  g.tick(t);
  assert.strictEqual(g.doom, n);
});

test('solo tasks spawn faster with more players', () => {
  const a = setup(6).g.soloInterval();
  const b = setup(9).g.soloInterval();
  assert.ok(b < a);
});

test('silent ordering: success gives a stake to a human, never a vampire', () => {
  for (let k = 0; k < 20; k++) {
    const { g, vamp, humans } = setup(7);
    for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
    const task = g.spawnCollab(T0);
    const group = [vamp, humans[0], humans[1], humans[2]];
    for (const p of group) g.openSite(p, task.site, T0);
    assert.ok(task.begunAt, 'begins automatically at 4');
    vamp.thirst = 0;
    const order = [...group].sort((x, y) => task.numbers[x.id] - task.numbers[y.id]);
    for (const p of order) g.playOrdering(p, T0 + 1000);
    assert.strictEqual(g.tasks.has(task.id), false);
    assert.strictEqual(vamp.stakes, 0);
    assert.strictEqual(humans.slice(0, 3).reduce((s, h) => s + h.stakes, 0), 1);
  }
});

test('silent ordering: two mistakes fail it, name the pair and add 3 doom', () => {
  const { g, humans } = setup(7);
  for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
  const task = g.spawnCollab(T0);
  const group = humans.slice(0, 4);
  for (const p of group) g.openSite(p, task.site, T0);
  const order = [...group].sort((x, y) => task.numbers[x.id] - task.numbers[y.id]);
  g.playOrdering(order[1], T0 + 100); // skips order[0]: one life used
  assert.ok(g.tasks.has(task.id));
  g.playOrdering(order[3], T0 + 200); // skips order[2]: fails
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 3);
  const e = g.events.filter((x) => x.pub && x.kind === 'fail').pop();
  assert.ok(e.text.includes(order[1].name) && e.text.includes(order[0].name));
});

test('group task that never gathers expires with 3 doom', () => {
  const { g } = setup(7);
  for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
  const task = g.spawnCollab(T0);
  g.nextSoloAt = Infinity; g.nextCollabAt = Infinity; g.nextLeechAt = Infinity;
  g.tick(task.expiresAt);
  assert.strictEqual(g.doom, 3);
});

test('doom meter full: vampires win', () => {
  const { g } = setup();
  g.addDoom(g.doomMax, T0);
  assert.strictEqual(g.result.winner, 'vampires');
});

test('views: living players never see other roles; spectators see everything', () => {
  const { g, secrets, vamp, hunter } = setup(6);
  const sv = [...g.sessions.entries()].find(([, id]) => id === hunter.id)[0];
  const v = g.viewFor(sv, T0);
  assert.ok(v.players.every((p) => p.role === undefined && p.thirst === undefined));
  assert.strictEqual(v.me.role, 'hunter');
  assert.ok(!JSON.stringify(v).includes('"vampire"') || v.me.role === 'vampire');
  hunter.alive = false;
  const d = g.viewFor(sv, T0);
  assert.ok(d.spectator);
  assert.ok(d.players.find((p) => p.id === vamp.id).role === 'Vampire');
  assert.ok(secrets.length === 6);
});

test('bell rings publicly with a short cooldown', () => {
  const { g, humans } = setup();
  g.ringBell(humans[0], T0);
  throws(() => g.ringBell(humans[0], T0 + 1000));
  g.ringBell(humans[0], T0 + 31000);
  assert.strictEqual(g.events.filter((e) => e.kind === 'bell').length, 2);
});

test('debug game with bots runs to an end without errors', () => {
  const g = new Game('9', T0);
  g.addPlayer('Host', { host: true });
  g.setDebug(true);
  for (let i = 0; i < 7; i++) g.addPlayer(`Bot ${i}`, { bot: true });
  g.fast = true;
  g.start(T0);
  for (const p of g.players.values()) p.bot = true;
  let t = T0;
  while (g.phase === 'running' && t < T0 + 3600000) { t += 1000; g.tick(t); }
  assert.strictEqual(g.phase, 'over');
});

console.log(`\n${passed} passed`);
