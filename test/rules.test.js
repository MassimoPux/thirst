'use strict';
// Rules checks for Thirst. Run: node test/rules.test.js
const assert = require('assert');
const { Game, GameError, PRESETS, SITE_CODES, QR_PREFIX, GROUP, FLAMES } = require('../game');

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
  assert.strictEqual(setup(9).g.doomMax, 15);
  assert.strictEqual(setup(9, 'quick').g.doomMax, 14);
  assert.strictEqual(setup(6).g.doomMax, 13); // small lobbies get a bigger meter per player
});

test('needs 5 players outside debug mode', () => {
  const g = new Game('1', T0);
  for (let i = 0; i < 4; i++) g.addPlayer(`P${i}`);
  throws(() => g.start(T0));
});

test('thirst rises to 100% over the preset time and stops at 100', () => {
  const { g, vamp } = setup();
  const full = PRESETS.standard.thirstFull * g.t('starterSlow'); // the starting vampire is slower
  g.updateThirst(vamp, T0 + full / 2);
  assert.ok(Math.abs(vamp.thirst - 50) < 0.01);
  g.updateThirst(vamp, T0 + full * 2);
  assert.strictEqual(vamp.thirst, 100);
});

test('turned vampires thirst at the normal rate, faster than the starting vampire', () => {
  const { g, vamp, humans } = setup();
  const t = T0 + PRESETS.standard.turnCooldown;
  g.bite(vamp, humans[0].id, t);
  const turnAt = t + PRESETS.standard.biteWindow;
  g.tick(turnAt);
  g.updateThirst(humans[0], turnAt + PRESETS.standard.thirstFull / 2);
  assert.ok(Math.abs(humans[0].thirst - 50) < 0.01);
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
  const t = T0 + PRESETS.standard.thirstFull * g.t('starterSlow');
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

// Puts a group task of one type at a free site and gathers the players into it.
function group(g, type, players, now = T0) {
  for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
  g.forceGroup = type;
  const task = g.spawnCollab(now);
  for (const p of players) g.openSite(p, task.site, now);
  if (!task.begunAt) g.beginGroup(task, now);
  return task;
}
const play = (g, p, data, now = T0 + 1000) => g.groupAction(p, data, now);
const lastPub = (g, kind) => g.events.filter((x) => x.pub && x.kind === kind).pop();

test('silent ordering: success gives a stake to a human, never a vampire', () => {
  for (let k = 0; k < 20; k++) {
    const { g, vamp, humans } = setup(7);
    const members = [vamp, humans[0], humans[1], humans[2]];
    const task = group(g, 'ordering', members);
    assert.ok(task.begunAt, 'begins automatically at 4');
    const order = [...members].sort((x, y) => task.g.numbers[x.id] - task.g.numbers[y.id]);
    for (const p of order) play(g, p, {});
    assert.strictEqual(g.tasks.has(task.id), false);
    assert.strictEqual(vamp.stakes, 0);
    assert.strictEqual(humans.slice(0, 3).reduce((s, h) => s + h.stakes, 0), 1);
  }
});

test('silent ordering: two mistakes fail it, name the pair and add 3 doom', () => {
  const { g, humans } = setup(7);
  const members = humans.slice(0, 4);
  const task = group(g, 'ordering', members);
  const order = [...members].sort((x, y) => task.g.numbers[x.id] - task.g.numbers[y.id]);
  play(g, order[1], {}); // skips order[0]: one life used
  assert.ok(g.tasks.has(task.id));
  play(g, order[3], {}); // skips order[2]: fails
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 3);
  const e = lastPub(g, 'fail');
  assert.ok(e.text.includes(order[1].name) && e.text.includes(order[0].name));
});

test('every group type turns up, never the same twice in a row', () => {
  const { g } = setup(7);
  const seen = new Set();
  let last = null;
  for (let i = 0; i < 60; i++) {
    for (const t of [...g.tasks.values()]) g.tasks.delete(t.id);
    const t = g.spawnCollab(T0);
    assert.notStrictEqual(t.type, last);
    last = t.type;
    seen.add(t.type);
  }
  assert.strictEqual(seen.size, 5);
});

test('describe the runes: correct picks succeed', () => {
  const { g, humans } = setup(7);
  const task = group(g, 'describe', humans.slice(0, 3));
  const z = task.g;
  const leader = g.get(z.leader);
  const describer = g.get(z.describers[0]);
  assert.throws(() => play(g, describer, { move: 'submit' }), /Only the scribe/);
  assert.throws(() => play(g, leader, { move: 'submit' }), /first/);
  for (const id of z.describers) play(g, leader, { move: 'assign', who: id, rune: z.runes[id] });
  play(g, leader, { move: 'submit' });
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(lastPub(g, 'collabdone').kind, 'collabdone');
});

test('describe the runes: a wrong pick names the describer and the leader', () => {
  const { g, humans } = setup(7);
  const task = group(g, 'describe', humans.slice(0, 4));
  const z = task.g;
  const leader = g.get(z.leader);
  const [bad, ...rest] = z.describers;
  play(g, leader, { move: 'assign', who: bad, rune: z.grid.find((r) => r !== z.runes[bad]) });
  for (const id of rest) play(g, leader, { move: 'assign', who: id, rune: z.runes[id] });
  play(g, leader, { move: 'submit' });
  const e = lastPub(g, 'fail');
  assert.ok(e.text.includes(g.nm(bad)) && e.text.includes(leader.name));
  for (const id of rest) assert.ok(!e.text.includes(g.nm(id)));
  assert.strictEqual(g.doom, 3);
});

test('describe the runes: the leader sees the grid, describers only see their rune', () => {
  const { g, humans } = setup(7);
  const task = group(g, 'describe', humans.slice(0, 3));
  const lv = GROUP.describe.view(g, task, g.get(task.g.leader));
  const dv = GROUP.describe.view(g, task, g.get(task.g.describers[0]));
  assert.strictEqual(lv.grid.length, 12);
  assert.ok(dv.myRune && !dv.grid);
});

test('hold the line: everyone in sync succeeds', () => {
  const { g, humans } = setup(7);
  const members = humans.slice(0, 4);
  const task = group(g, 'hold', members);
  play(g, members[0], { move: 'down' });
  play(g, members[0], { move: 'up' }); // before everyone holds: no penalty
  for (const p of members) play(g, p, { move: 'down' });
  const cue = task.g.cueAt;
  assert.ok(cue);
  for (const p of members) play(g, p, { move: 'up' }, cue + 300);
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 0);
});

test('hold the line: letting go early breaks your side, named', () => {
  const { g, humans } = setup(7);
  const members = humans.slice(0, 4);
  const task = group(g, 'hold', members);
  for (const p of members) play(g, p, { move: 'down' });
  const early = members[2];
  play(g, early, { move: 'up' }, task.g.cueAt - 2000);
  const e = lastPub(g, 'fail');
  const side = task.g.side[early.id];
  assert.ok(e.text.includes(`${side} chain`) && e.text.includes(early.name));
  const other = members.find((p) => task.g.side[p.id] !== side);
  assert.ok(!e.text.includes(other.name));
});

test('hold the line: nobody letting go in time breaks it', () => {
  const { g, humans } = setup(7);
  const members = humans.slice(0, 3);
  const task = group(g, 'hold', members);
  for (const p of members) play(g, p, { move: 'down' });
  g.nextSoloAt = Infinity; g.nextCollabAt = Infinity; g.nextLeechAt = Infinity;
  g.tick(task.g.cueAt + 2500);
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 3);
});

test('call the flames: pairs of 2, or one spotter and two actors with 3', () => {
  const { g, humans } = setup(7);
  const t4 = group(g, 'stations', humans.slice(0, 4));
  assert.strictEqual(t4.g.parts.length, 2);
  assert.ok(t4.g.parts.every((p) => p.actors.length === 1));
  const t3 = group(g, 'stations', humans.slice(0, 3));
  assert.strictEqual(t3.g.parts.length, 1);
  assert.strictEqual(t3.g.parts[0].actors.length, 2);
});

test('call the flames: three right answers per pair succeeds; a wrong one names the pair', () => {
  const { g, humans } = setup(7);
  const task = group(g, 'stations', humans.slice(0, 4));
  for (let r = 0; r < 3; r++) {
    for (const part of task.g.parts) play(g, g.get(part.actors[0]), { flame: part.value });
  }
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 0);

  const t2 = group(g, 'stations', humans.slice(0, 4));
  const [p1, p2] = t2.g.parts;
  play(g, g.get(p1.actors[0]), { flame: FLAMES.find((f) => f !== p1.value) });
  const e = lastPub(g, 'fail');
  assert.ok(e.text.includes(g.nm(p1.spotter)) && e.text.includes(g.nm(p1.actors[0])));
  assert.ok(!e.text.includes(g.nm(p2.spotter)));
  assert.throws(() => play(g, g.get(p2.spotter), { flame: 'red' }));
});

test('call the flames: a slow pair fails it', () => {
  const { g, humans } = setup(7);
  const task = group(g, 'stations', humans.slice(0, 3));
  g.nextSoloAt = Infinity; g.nextCollabAt = Infinity; g.nextLeechAt = Infinity;
  g.tick(task.g.parts[0].deadline + 1000);
  assert.ok(!g.tasks.has(task.id));
  assert.ok(lastPub(g, 'fail').text.includes('too slow'));
});

test('the tithe: only the total counts', () => {
  const { g, humans } = setup(7);
  const members = humans.slice(0, 4);
  const task = group(g, 'tithe', members);
  const z = task.g;
  assert.throws(() => play(g, members[0], { amount: z.tokens[members[0].id] + 1 }));
  for (const p of members) play(g, p, { amount: z.tokens[p.id] });
  assert.ok(!g.tasks.has(task.id));
  assert.strictEqual(g.doom, 0);

  const t2 = group(g, 'tithe', members);
  for (const p of members) play(g, p, { amount: p === members[0] ? 0 : Math.floor(t2.g.tokens[p.id] / 2) });
  const e = lastPub(g, 'fail');
  assert.ok(e.text.includes('needed'));
  assert.ok(!members.some((p) => e.text.includes(p.name)), 'nobody is named');
});

test('a member dying mid-task does not break the group', () => {
  const { g, humans, hunter } = setup(8);
  const members = humans.slice(0, 3).concat(hunter);
  const task = group(g, 'tithe', members);
  for (const p of members.slice(0, 3)) play(g, p, { amount: task.g.tokens[p.id] });
  g.kill(hunter, T0 + 2000, 'test');
  assert.ok(!g.tasks.has(task.id), 'finishes once the living have given');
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

// ---------- debug controls ----------
function debugGame(nBots = 5) {
  const g = new Game('7', T0);
  const host = g.addPlayer('Host', { host: true });
  g.setDebug(true);
  const bots = [];
  for (let i = 0; i < nBots; i++) bots.push(g.addPlayer(`Bot ${i}`, { bot: true }));
  return { g, host, bots, act: (type, extra = {}, who = host) => g.handle(who.secret, { type, ...extra }, T0) };
}

test('debug: the host can choose roles in the lobby', () => {
  const { g, host, bots, act } = debugGame();
  act('debugRole', { id: host.player.id, role: 'vampire' });
  act('debugRole', { id: bots[0].player.id, role: 'priest' });
  act('debugRole', { id: bots[1].player.id, role: 'vampire' }); // moves the vampire
  assert.strictEqual(g.forcedRoles.get(host.player.id), undefined);
  act('debugRole', { id: host.player.id, role: 'vampire' });
  act('start');
  assert.strictEqual(host.player.role, 'vampire');
  assert.strictEqual(bots[0].player.role, 'priest');
  assert.strictEqual([...g.players.values()].filter((p) => p.role === 'vampire').length, 1);
  assert.strictEqual([...g.players.values()].filter((p) => p.role === 'hunter').length, 1);
});

test('debug: playing as a bot hands over its seat and pauses it', () => {
  const { g, bots, act } = debugGame();
  act('start');
  const r = act('debugAs', { id: bots[2].player.id });
  assert.strictEqual(r.reply.secret, bots[2].secret);
  assert.ok(bots[2].player.controlled);
  const v = g.viewFor(r.reply.secret, T0);
  assert.strictEqual(v.me.id, bots[2].player.id);
  g.handle(r.reply.secret, { type: 'debugRelease' }, T0);
  assert.ok(!bots[2].player.controlled);
  assert.throws(() => act('debugAs', { id: g.hostId }), /only play as a bot/);
});

test('debug: only the host, only in debug', () => {
  const { g, bots, act } = debugGame();
  act('start');
  assert.throws(() => act('debugCmd', { cmd: 'leechNow' }, bots[0]), /Only the host/);
  g.debug = false;
  assert.throws(() => act('debugAs', { id: bots[0].player.id }), /Debug mode only/);
});

test('debug: shortcuts', () => {
  const { g, bots, act } = debugGame(6);
  act('debugAuto', { on: false }); // stop bots leeching on their own mid-test
  act('start');
  const vamp = [...g.players.values()].find((p) => p.team === 'vampires');
  const human = [...g.players.values()].find((p) => p.team === 'humans' && p.bot);
  act('debugCmd', { cmd: 'thirst', id: vamp.id, value: 85 });
  assert.strictEqual(Math.round(vamp.thirst), 85);
  act('debugCmd', { cmd: 'readyTurn', id: vamp.id });
  g.bite(vamp, human.id, T0 + 10);
  act('debugCmd', { cmd: 'turnNow', id: human.id });
  g.tick(T0 + 20);
  assert.strictEqual(human.team, 'vampires');
  act('debugCmd', { cmd: 'leechNow' });
  g.tick(T0 + 30);
  assert.ok(vamp.leech);
  act('debugCmd', { cmd: 'stake', id: bots[0].player.id });
  assert.ok(bots[0].player.stakes >= 1);
  const before = g.doom;
  act('debugCmd', { cmd: 'doom', n: 2 });
  assert.strictEqual(g.doom, before + 2);
});

test('debug: a bot can be told to do a task, and autopilot can be switched off', () => {
  const { g, bots, act } = debugGame(6);
  act('start');
  const b = [...g.players.values()].find((p) => p.bot && p.team === 'humans');
  const doom = g.doom;
  act('debugCmd', { cmd: 'botTask', id: b.id, ok: false });
  assert.strictEqual(g.doom, doom + 1);
  assert.strictEqual(b.failed, 1);
  act('debugAuto', { on: false });
  for (const p of g.players.values()) p.botNextAt = 0;
  const done = [...g.players.values()].reduce((s, p) => s + p.completed + p.failed, 0);
  g.tickBots(T0 + 60000);
  assert.strictEqual([...g.players.values()].reduce((s, p) => s + p.completed + p.failed, 0), done, 'idle bots do nothing on their own');
});

// ---------- leeching is silent; temperatures are private ----------
test('the leeched player is not told', () => {
  const { g, vamp, humans } = setup();
  const t = T0 + PRESETS.standard.leechFirst;
  g.tick(t);
  g.leechStart(vamp, humans[0].id, t + 100);
  g.leechEnd(vamp, t + 100 + PRESETS.standard.leechHold);
  assert.ok(!g.events.some((e) => e.to && e.to.includes(humans[0].id)), 'no private message to the victim');
  const sv = [...g.sessions].find(([, id]) => id === humans[0].id)[0];
  const v = g.viewFor(sv, t + 200 + PRESETS.standard.leechHold);
  assert.ok(v.me.temp < 36.2, 'but their own temperature shows the chill');
});

test('temperatures are private: you see only your own', () => {
  const { g, humans } = setup();
  const sv = [...g.sessions].find(([, id]) => id === humans[0].id)[0];
  const v = g.viewFor(sv, T0);
  assert.ok(typeof v.me.temp === 'number');
  assert.ok(v.players.every((q) => q.id === humans[0].id || q.temp === undefined));
});

test('asking: a shared reading goes only to the asker', () => {
  const { g, humans } = setup(7);
  const [a, b, c] = humans;
  const r = g.askTemp(a, b.id, T0);
  assert.throws(() => g.askTemp(a, c.id, T0 + 100), GameError, 'one request at a time');
  g.answerTemp(b, r.id, true, T0 + 1000);
  assert.ok(a.readings[b.id] && typeof a.readings[b.id].temp === 'number');
  const sa = [...g.sessions].find(([, id]) => id === a.id)[0];
  const sc = [...g.sessions].find(([, id]) => id === c.id)[0];
  assert.ok(g.viewFor(sa, T0 + 1100).players.find((q) => q.id === b.id).reading);
  assert.ok(!g.viewFor(sc, T0 + 1100).players.find((q) => q.id === b.id).reading);
  assert.ok(!g.events.some((e) => e.pub && e.kind === 'declined'));
});

test('asking: cooldown, refusals and silence are announced', () => {
  const { g, humans } = setup(7);
  const [a, b, c] = humans;
  const r = g.askTemp(a, b.id, T0);
  g.answerTemp(b, r.id, false, T0 + 1000);
  assert.ok(g.events.filter((e) => e.pub && e.kind === 'declined').pop().text.includes(b.name));
  assert.throws(() => g.askTemp(a, c.id, T0 + 2000), /ask again/);
  const r2 = g.askTemp(a, c.id, T0 + PRESETS.standard.tempAskCooldown);
  g.tick(r2.expiresAt);
  const e = g.events.filter((x) => x.pub && x.kind === 'declined').pop();
  assert.ok(e.text.includes(c.name) && e.text.includes('ignored'));
  assert.strictEqual(g.tempRequests.length, 0);
});

// ---------- auto-balance and host settings ----------
test('settings: recommended values follow lobby size; host changes override them', () => {
  const g = new Game('5', T0);
  const host = g.addPlayer('Host', { host: true });
  for (let i = 0; i < 4; i++) g.addPlayer(`P${i}`);
  const act = (type, extra = {}) => g.handle(host.secret, { type, ...extra }, T0);
  const doomAt5 = g.recommended('doomMax');
  for (let i = 4; i < 9; i++) g.addPlayer(`P${i}`);
  assert.notStrictEqual(g.recommended('doomMax'), doomAt5, 'doom follows player count');
  act('setting', { key: 'doomMax', value: 21 });
  act('setting', { key: 'thirstFull', value: 12 });
  assert.throws(() => act('setting', { key: 'thirstFull', value: 0 }), /between/);
  assert.throws(() => act('setting', { key: 'nope', value: 1 }), /Unknown setting/);
  const v = g.viewFor(host.secret, T0);
  assert.strictEqual(v.settings.find((x) => x.key === 'doomMax').value, 21);
  assert.strictEqual(v.tunedFor, 10);
  act('start');
  assert.strictEqual(g.doomMax, 21);
  assert.strictEqual(g.t('thirstFull'), 12 * 60000);
  g.phase = 'over'; act('lobby');
  act('setting', { key: 'doomMax', value: null });
  assert.strictEqual(g.viewFor(host.secret, T0).settings.find((x) => x.key === 'doomMax').value, null);
  act('setting', { key: 'turnCooldown', value: 3 });
  act('resetSettings');
  assert.deepStrictEqual(g.overrides, {});
});

test('settings: changing the preset clears host changes', () => {
  const g = new Game('6', T0);
  const host = g.addPlayer('Host', { host: true });
  g.handle(host.secret, { type: 'setting', key: 'doomMax', value: 9 }, T0);
  g.handle(host.secret, { type: 'options', preset: 'quick' }, T0);
  assert.deepStrictEqual(g.overrides, {});
});

test('sites: 10 by default, host can use up to 30', () => {
  const g = new Game('S', T0);
  const host = g.addPlayer('Host', { host: true });
  const v = () => g.viewFor(host.secret, T0);
  assert.strictEqual(SITE_CODES.length, 30);
  assert.strictEqual(v().siteNames.length, 10);
  assert.strictEqual(g.printCards().sites.length, 10);
  assert.throws(() => g.handle(host.secret, { type: 'siteName', site: 11, name: 'Attic' }, T0), GameError);
  g.handle(host.secret, { type: 'options', townSquare: 4 }, T0);
  g.handle(host.secret, { type: 'options', sites: '30' }, T0);
  assert.strictEqual(v().siteNames.length, 30);
  assert.strictEqual(g.printCards().sites[29].code, 'SJMKQTUM');
  g.handle(host.secret, { type: 'siteName', site: 30, name: 'Attic' }, T0);
  assert.strictEqual(v().siteNames[29], 'Attic');
  assert.throws(() => g.handle(host.secret, { type: 'options', sites: 31 }, T0), GameError);
  assert.throws(() => g.handle(host.secret, { type: 'options', sites: 4 }, T0), GameError);
  g.handle(host.secret, { type: 'options', sites: 8 }, T0);
  assert.strictEqual(g.townSquare, 4);
  g.handle(host.secret, { type: 'options', townSquare: 8 }, T0);
  g.handle(host.secret, { type: 'options', sites: 6 }, T0);
  assert.strictEqual(g.townSquare, 1);                  // the square was no longer in use
  assert.strictEqual(g.freeSites().length, 6);
});

test('sites: a card beyond the sites in use is refused, and tasks spawn across all of them', () => {
  const { g } = setup(6);
  assert.throws(() => g.parseCode(QR_PREFIX + SITE_CODES[10]), /isn't in use/);
  const g2 = new Game('S2', T0);
  const h = g2.addPlayer('Host', { host: true });
  g2.handle(h.secret, { type: 'options', sites: 30 }, T0);
  assert.strictEqual(g2.parseCode('FC:' + SITE_CODES[29]), 30);
  assert.strictEqual(g2.freeSites().length, 30);
});

console.log(`\n${passed} passed`);
