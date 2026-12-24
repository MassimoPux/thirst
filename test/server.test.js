'use strict';
// End-to-end check: starts the real server and plays the start of a game over HTTP.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { SITE_CODES } = require('../game');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;

async function post(p, body) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}

// Reads the first state message from the event stream.
async function view(game, secret) {
  const r = await fetch(`${BASE}/api/stream?game=${game}&secret=${secret}`);
  const reader = r.body.getReader();
  let buf = '';
  while (!buf.includes('data: {"game"')) buf += new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  return JSON.parse(buf.slice(buf.indexOf('data: {"game"') + 6).split('\n')[0]);
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT } });
  srv.stderr.pipe(process.stderr);
  await new Promise((r) => srv.stdout.once('data', r));
  try {
    const page = await (await fetch(BASE + '/')).text();
    assert.ok(page.includes('Thirst'));
    const version = (page.match(/name="app-version" content="(\w+)"/) || [])[1];
    assert.ok(version && version !== '__VERSION__', 'page carries the app version');
    const health = await (await fetch(BASE + '/healthz')).json();
    assert.strictEqual(health.app, 'thirst');

    const host = await post('/api/create', { name: 'Host' });
    const g = host.game;
    const others = [];
    for (const n of ['Ana', 'Ben', 'Cy', 'Dee', 'Eli']) others.push(await post('/api/join', { game: g, name: n }));
    await assert.rejects(post('/api/join', { game: g, name: 'ana' }), /taken/);
    await assert.rejects(post('/api/action', { game: g, secret: others[0].secret, type: 'start' }), /Only the host/);
    const cards = await post('/api/cards', { game: g, secret: host.secret });
    assert.strictEqual(cards.sites.length, 10);
    assert.strictEqual(cards.prefix, 'FC:');

    await post('/api/action', { game: g, secret: host.secret, type: 'siteName', site: 1, name: 'Kitchen' });
    await post('/api/action', { game: g, secret: host.secret, type: 'options', preset: 'quick', townSquare: 1 });
    await post('/api/action', { game: g, secret: host.secret, type: 'start' });

    const all = [host, ...others];
    const views = [];
    for (const p of all) views.push(await view(g, p.secret));
    assert.ok(views.every((v) => v.phase === 'running' && v.me.role), 'everyone has a role');
    assert.strictEqual(views.filter((v) => v.me.team === 'vampires').length, 1);
    assert.ok(views.every((v) => v.players.every((p) => p.role === undefined)), 'no one sees other roles');
    assert.strictEqual(views[0].doomMax, 11); // 6 players on Quick: 1.5 × 1.25 per player
    assert.strictEqual(views[0].siteNames[0], 'Kitchen');

    // Scan a site that has a task, using the printed card's text.
    const task = views[0].tasks[0];
    const human = all[views.findIndex((v) => v.me.team === 'humans')];
    const scan = await post('/api/action', { game: g, secret: human.secret, type: 'scan', code: 'FC:' + SITE_CODES[task.site - 1] });
    assert.strictEqual(scan.reply.site, task.site);
    const started = await post('/api/action', { game: g, secret: human.secret, type: 'startSolo' });
    assert.ok(started.reply.puzzle);
    const res = await post('/api/action', { game: g, secret: human.secret, type: 'submitSolo', answer: 'nonsense' });
    assert.strictEqual(res.reply.ok, false);
    const v2 = await view(g, all[0].secret);
    assert.strictEqual(v2.doom, 1);
    assert.ok(v2.feed.some((e) => e.kind === 'fail'));

    await assert.rejects(post('/api/action', { game: g, secret: human.secret, type: 'scan', code: 'nope' }), /not one of the site codes/);
    console.log('ok   server end-to-end');
  } catch (e) {
    console.error('FAIL server end-to-end');
    console.error(e);
    process.exitCode = 1;
  } finally {
    srv.kill();
  }
})();
