'use strict';
// Thirst — game rules engine. Pure logic, no networking.
//
// The server holds every secret: roles, thirst, bites, leeches and stakes.
// Each phone only receives what its player is allowed to know (viewFor).
// Spectators (dead players) see everything.
const crypto = require('crypto');

// The same printed cards as False Colours: "FC:" + one of these codes.
const SITE_CODES = [
  'S2ZSFHF6', 'SB5TMHSM', 'SYADG7M4', 'S29KT2S3', 'S585KCW6',
  'SZ9GRTQU', 'SR2ZPZ74', 'SBAB8HFH', 'SH7U7VSU', 'SFFM8VPJ',
];
const QR_PREFIX = 'FC:';

const MIN = 60000;
// Timers for each lobby preset. Everything is in milliseconds.
const PRESETS = {
  standard: {
    label: 'Standard (25–30 min)',
    thirstFull: 16 * MIN,      // 0 → 100% thirst with no pauses
    leechFirst: 3 * MIN, leechEvery: 4 * MIN, leechLimit: 45000, leechHold: 12000,
    leechPause: 90000, leechedFor: 75000,
    turnCooldown: 8 * MIN, biteWindow: 90000, sireJump: 10,
    soloEvery: 3 * MIN,        // per living player
    soloTimeout: 3 * MIN,
    collabFirst: 4 * MIN, collabEvery: 4 * MIN, collabTimeout: 3 * MIN,
    doomPerPlayer: 2.5,
  },
  quick: {
    label: 'Quick (15–20 min)',
    thirstFull: 10 * MIN,
    leechFirst: 2 * MIN, leechEvery: 2.5 * MIN, leechLimit: 30000, leechHold: 10000,
    leechPause: 55000, leechedFor: 50000,
    turnCooldown: 5 * MIN, biteWindow: 60000, sireJump: 10,
    soloEvery: 2.5 * MIN,
    soloTimeout: 2.5 * MIN,
    collabFirst: 2.5 * MIN, collabEvery: 2.5 * MIN, collabTimeout: 2 * MIN,
    doomPerPlayer: 2,
  },
};
// Debug "fast timers" divide every timer by this, except the leech hold.
const FAST = 4;

const FIXED = {
  minPlayers: 5,
  holdTolerance: 600,       // network allowance on press-and-holds
  doomSolo: 1, doomCollab: 3,
  collabMin: 3, collabMax: 4,
  orderingLimit: 60000,     // time to finish silent ordering once begun
  priestCooldownFactor: 2,  // Priest waits this many bite windows between blessings
  bellCooldown: 30000,
  garlicShare: 0.25,        // share of solo tasks that use garlic
  startingTasks: 2,
};

const ROLE_NAMES = { human: 'Human', hunter: 'Hunter', priest: 'Priest', vampire: 'Vampire' };
const SOLO_TYPES = ['runes', 'candles', 'lamps', 'well'];
const TASK_NAMES = {
  runes: 'Remember the runes', candles: 'Count the candles', lamps: 'Light the lamps',
  well: 'Draw from the well', garlic: 'Hang the garlic', ordering: 'Silent ordering',
};
const RUNES = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ'];
const ITEMS = ['onion', 'rose', 'bone', 'candle', 'coin', 'key', 'apple', 'feather'];

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randStr(n) {
  const b = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHA[b[i] % ALPHA.length];
  return s;
}
const newSecret = () => crypto.randomBytes(16).toString('hex');
const rint = (n) => crypto.randomInt(n);
const rand = () => crypto.randomInt(1e9) / 1e9;
const pick = (a) => a[rint(a.length)];
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) { const j = rint(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

// Thirst stage 0-4: hidden, faint, noticeable, strong, obvious.
const stageOf = (thirst) => Math.min(4, Math.floor(thirst / 20));
const STAGE_NAMES = ['Hidden', 'Faint', 'Noticeable', 'Strong', 'Obvious'];
// Chance that a vampire's task input is corrupted, by stage.
const CORRUPT = [0, 0, 0.1, 0.25, 0.5];

class Game {
  constructor(code, now = Date.now()) {
    this.code = code;
    this.phase = 'lobby'; // lobby | running | over
    this.preset = 'standard';
    this.fast = false;
    this.debug = false;
    this.botCount = 0;
    this.siteNames = SITE_CODES.map(() => ''); // kept between games
    this.townSquare = 1;
    this.players = new Map();
    this.sessions = new Map(); // secret -> player id
    this.hostId = null;
    this.touched = now;
    this.resetRound();
  }

  resetRound() {
    this.tasks = new Map();  // id -> task
    this.doom = 0;
    this.doomMax = 0;
    this.events = [];
    this.nextEventId = 1;
    this.nextTaskId = 1;
    this.startedAt = null;
    this.nextSoloAt = 0;
    this.nextCollabAt = 0;
    this.nextLeechAt = 0;
    this.nextTempAt = 0;
    this.result = null;
  }

  // ---------- timers ----------

  t(key) {
    const v = PRESETS[this.preset][key];
    if (!this.fast || key === 'leechHold' || key === 'doomPerPlayer' || key === 'sireJump') return v;
    return v / FAST;
  }

  // ---------- lobby ----------

  addPlayer(name, { bot = false, host = false } = {}) {
    if (this.phase !== 'lobby') fail('This game has already started.');
    name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
    if (!name) fail('Enter a name.');
    for (const p of this.players.values()) {
      if (p.name.toLowerCase() === name.toLowerCase()) fail('That name is taken in this game.');
    }
    if (this.players.size >= 16) fail('This game is full.');
    let id;
    do { id = randStr(6); } while (this.players.has(id));
    const player = { id, name, bot };
    this.freshPlayer(player);
    this.players.set(id, player);
    if (host) this.hostId = id;
    const secret = newSecret();
    this.sessions.set(secret, id);
    return { secret, player };
  }

  freshPlayer(p) {
    Object.assign(p, {
      role: null, team: null, alive: true, briefed: false, diedAt: null, cause: null,
      stakes: 0,
      thirst: 0, thirstAt: 0, pausedUntil: 0, turnReadyAt: 0, sire: null, turnedAt: null,
      bitten: null,          // { by, at, turnsAt } while incipient
      leech: null,           // { endsAt, holdStart, target } during a leech event
      lastLeechTarget: null,
      leechedUntil: 0, coldUntil: 0,
      priestReadyAt: 0, bellAt: 0,
      taskId: null, taskRole: null, // 'doer' | 'watcher' | 'member'
      completed: 0, failed: 0,
      tempSeed: rand() * 1000, botNextAt: 0,
    });
  }

  setOptions(o) {
    if (o.preset !== undefined) { if (!PRESETS[o.preset]) fail('Unknown preset.'); this.preset = o.preset; }
    if (o.fast !== undefined) this.fast = !!o.fast && this.debug;
    if (o.townSquare !== undefined) {
      const n = Number(o.townSquare);
      if (!(n >= 1 && n <= SITE_CODES.length)) fail('No such site.');
      this.townSquare = n;
    }
  }

  setSiteName(n, name) {
    n = Number(n);
    if (!(n >= 1 && n <= SITE_CODES.length)) fail('No such site.');
    this.siteNames[n - 1] = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  }

  setDebug(on) {
    this.debug = !!on;
    if (!this.debug) {
      this.fast = false;
      for (const p of [...this.players.values()]) if (p.bot) this.removePlayer(p.id);
    }
  }

  removePlayer(id) {
    this.players.delete(id);
    for (const [s, pid] of this.sessions) if (pid === id) this.sessions.delete(s);
  }

  start(now) {
    if (this.phase !== 'lobby') fail('The game has already started.');
    const all = shuffle([...this.players.values()]);
    const min = this.debug ? 2 : FIXED.minPlayers;
    if (all.length < min) fail(`You need at least ${min} players.`);
    this.resetRound();
    for (const p of all) this.freshPlayer(p);
    const roles = ['vampire', 'hunter', 'priest'];
    all.forEach((p, i) => {
      p.role = roles[i] || 'human';
      p.team = p.role === 'vampire' ? 'vampires' : 'humans';
      if (p.role === 'hunter') p.stakes = 1;
      if (p.role === 'vampire') { p.thirstAt = now; p.turnReadyAt = now + this.t('turnCooldown'); }
      p.botNextAt = now + 8000 + rint(15000);
    });
    this.phase = 'running';
    this.startedAt = now;
    this.doomMax = Math.round(this.t('doomPerPlayer') * all.length);
    this.nextLeechAt = now + this.t('leechFirst');
    this.nextCollabAt = now + this.t('collabFirst');
    for (let i = 0; i < FIXED.startingTasks; i++) this.spawnSolo(now);
    this.nextSoloAt = now + this.soloInterval();
    const v = all.find((p) => p.role === 'vampire');
    this.event(now, 'start', 'Night falls on the town. One of you is a vampire.', true);
    this.event(now, 'roles', `Roles: ${all.map((p) => `${p.name} (${ROLE_NAMES[p.role]})`).join(', ')}`, false);
    if (v) this.event(now, 'note', `${v.name} is the starting vampire.`, false);
  }

  backToLobby() {
    if (this.phase !== 'over') fail('The game is still running.');
    this.phase = 'lobby';
    this.resetRound();
    for (const p of this.players.values()) this.freshPlayer(p);
  }

  // ---------- helpers ----------

  label(n) { return this.siteNames[n - 1] || `Site ${n}`; }
  living() { return [...this.players.values()].filter((p) => p.alive); }
  vampires() { return this.living().filter((p) => p.team === 'vampires'); }
  humans() { return this.living().filter((p) => p.team === 'humans'); }
  get(id) { return this.players.get(id); }

  // pub: shown to everyone. to: private recipients. Everything goes in the timeline.
  event(now, kind, text, pub, extra = {}) {
    const e = { id: this.nextEventId++, t: now - (this.startedAt || now), kind, text, pub, ...extra };
    this.events.push(e);
    if (this.events.length > 3000) this.events.shift();
    return e;
  }
  tell(now, to, text, kind = 'msg', extra = {}) {
    return this.event(now, kind, text, false, { to: [].concat(to), ...extra });
  }

  roleLabel(p) {
    if (p.team === 'vampires') return p.role === 'vampire' ? 'Vampire' : `Vampire (was ${ROLE_NAMES[p.role]})`;
    if (p.bitten) return `${ROLE_NAMES[p.role]} (bitten)`;
    return ROLE_NAMES[p.role];
  }

  requireLiving(p) {
    if (this.phase !== 'running') fail('The game is not running.');
    if (!p.alive) fail('You are dead.');
  }

  // ---------- thirst ----------

  updateThirst(p, now) {
    if (p.team !== 'vampires' || !p.alive) return;
    const from = Math.max(p.thirstAt, Math.min(now, p.pausedUntil));
    const active = Math.max(0, now - from);
    p.thirst = Math.min(100, p.thirst + active * 100 / this.t('thirstFull'));
    p.thirstAt = now;
  }

  // Body temperature shown on every player card.
  tempOf(p, now) {
    const s = p.tempSeed;
    let t = 36.8 + 0.28 * Math.sin(now / 90000 + s) + 0.12 * Math.sin(now / 23000 + s * 3);
    if (p.team === 'vampires') {
      this.updateThirst(p, now);
      t -= Math.max(0, p.thirst - 20) / 80 * 3.6;
    }
    if (now < p.leechedUntil) t -= 1.3 * ((p.leechedUntil - now) / this.t('leechedFor')) + 0.2;
    if (now < p.coldUntil) t -= 0.9 * ((p.coldUntil - now) / 60000);
    return Math.round(t * 10) / 10;
  }

  // ---------- tasks ----------

  soloInterval() { return this.t('soloEvery') / Math.max(1, this.living().length); }

  freeSites() {
    const used = new Set([...this.tasks.values()].map((t) => t.site));
    return SITE_CODES.map((_, i) => i + 1).filter((n) => !used.has(n));
  }

  spawnSolo(now) {
    const free = this.freeSites();
    if (!free.length) return null;
    const garlic = rand() < FIXED.garlicShare;
    const type = garlic ? 'garlic' : pick(SOLO_TYPES);
    const task = {
      id: this.nextTaskId++, site: pick(free), kind: 'solo', type, garlic,
      createdAt: now, expiresAt: now + this.t('soloTimeout'),
      doer: null, startedAt: null, watchers: new Set(), puzzle: this.makePuzzle(type),
    };
    this.tasks.set(task.id, task);
    return task;
  }

  spawnCollab(now) {
    const free = this.freeSites().filter((n) => n !== this.townSquare);
    const pool = free.length ? free : this.freeSites();
    if (!pool.length) return null;
    const task = {
      id: this.nextTaskId++, site: pick(pool), kind: 'collab', type: 'ordering', garlic: false,
      createdAt: now, expiresAt: now + this.t('collabTimeout'),
      members: [], begunAt: null, numbers: {}, shown: {}, played: [], lives: 1, mistakes: [],
    };
    this.tasks.set(task.id, task);
    this.event(now, 'collab', `A group task has appeared at ${this.label(task.site)}. It needs ${FIXED.collabMin}–${FIXED.collabMax} people.`, true);
    return task;
  }

  makePuzzle(type) {
    switch (type) {
      case 'runes': {
        const symbols = shuffle([...RUNES]).slice(0, 8);
        return { symbols, seq: shuffle([...symbols]).slice(0, 4), showMs: 3000 };
      }
      case 'candles': {
        const n = 7 + rint(8);
        const cells = shuffle([...Array(25).keys()]).slice(0, n);
        const opts = shuffle([n - 2, n - 1, n, n + 1, n + 2]).slice(0, 4);
        if (!opts.includes(n)) opts[rint(4)] = n;
        return { cells, answer: n, options: opts, showMs: 2500 };
      }
      case 'lamps': {
        const nums = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        return { layout: nums, limitMs: 7000 };
      }
      case 'well':
        return { zone: [0.62 + rand() * 0.18, 0], speed: 0.33 + rand() * 0.1 };
      case 'garlic': {
        const cells = [];
        const g = 4 + rint(2);
        for (let i = 0; i < 12; i++) cells.push(i < g ? 'garlic' : pick(ITEMS));
        return { cells: shuffle(cells), limitMs: 9000 };
      }
    }
    return {};
  }

  // What the client needs to play a solo task (the answer stays here where possible).
  publicPuzzle(task) {
    const z = task.puzzle;
    switch (task.type) {
      case 'runes': return { symbols: z.symbols, seq: z.seq, showMs: z.showMs };
      case 'candles': return { cells: z.cells, options: z.options, showMs: z.showMs };
      case 'lamps': return { layout: z.layout, limitMs: z.limitMs };
      case 'well': return { zone: z.zone[0], speed: z.speed };
      case 'garlic': return { cells: z.cells, limitMs: z.limitMs };
    }
    return {};
  }

  checkSolo(task, answer) {
    const z = task.puzzle;
    switch (task.type) {
      case 'runes': return Array.isArray(answer) && answer.length === 4 && answer.every((s, i) => s === z.seq[i]);
      case 'candles': return Number(answer) === z.answer;
      case 'lamps': return !!answer && Array.isArray(answer.seq) && answer.seq.join() === '1,2,3,4,5,6,7,8,9' && Number(answer.ms) <= z.limitMs + 800;
      case 'well': { const pos = Number(answer); return pos >= z.zone[0] && pos <= z.zone[0] + 0.14; }
      case 'garlic': {
        if (!answer || !Array.isArray(answer.picked)) return false;
        const want = z.cells.map((c, i) => (c === 'garlic' ? i : -1)).filter((i) => i >= 0).sort().join();
        return [...new Set(answer.picked.map(Number))].sort().join() === want && Number(answer.ms) <= z.limitMs + 800;
      }
    }
    return false;
  }

  taskAt(n) { return [...this.tasks.values()].find((t) => t.site === n) || null; }

  parseCode(raw) {
    let code = String(raw || '').trim().toUpperCase();
    if (code.startsWith(QR_PREFIX)) code = code.slice(QR_PREFIX.length);
    const idx = SITE_CODES.indexOf(code);
    if (idx < 0) fail('That is not one of the site codes.');
    return idx + 1;
  }

  leaveTask(p, now, { silent = false } = {}) {
    const task = p.taskId && this.tasks.get(p.taskId);
    const role = p.taskRole;
    p.taskId = null; p.taskRole = null;
    if (!task) return;
    if (role === 'watcher') task.watchers.delete(p.id);
    if (role === 'doer' && task.doer === p.id) {
      if (task.startedAt) return this.finishSolo(task, p, false, now, 'gave up');
      task.doer = null;
    }
    if (role === 'member' && !task.begunAt) task.members = task.members.filter((id) => id !== p.id);
    if (!silent) return null;
  }

  scan(p, raw, now) {
    this.requireLiving(p);
    const n = this.parseCode(raw);
    return this.openSite(p, n, now);
  }

  openSite(p, n, now) {
    const task = this.taskAt(n);
    if (p.taskId && (!task || p.taskId !== task.id)) {
      const cur = this.tasks.get(p.taskId);
      if (cur && ((p.taskRole === 'doer' && cur.startedAt) || (p.taskRole === 'member' && cur.begunAt))) {
        fail('Finish the task you are on first.');
      }
      this.leaveTask(p, now, { silent: true });
    }
    if (!task) return { site: n, name: this.label(n), empty: true };
    if (task.kind === 'solo') {
      if (!task.doer || task.doer === p.id) { p.taskId = task.id; p.taskRole = 'doer'; task.doer = p.id; }
      else if (p.taskId !== task.id) { p.taskId = task.id; p.taskRole = 'watcher'; task.watchers.add(p.id); }
    } else {
      if (!task.members.includes(p.id)) {
        if (task.begunAt) fail('This group task has already begun.');
        if (task.members.length >= FIXED.collabMax) fail('This group task is full.');
        task.members.push(p.id);
      }
      p.taskId = task.id; p.taskRole = 'member';
      if (task.members.length >= FIXED.collabMax) this.beginOrdering(task, now);
    }
    return { site: n, name: this.label(n), taskId: task.id };
  }

  startSolo(p, now) {
    this.requireLiving(p);
    const task = this.myTask(p, 'doer');
    if (task.startedAt) fail('Already started.');
    task.startedAt = now;
    return { puzzle: this.publicPuzzle(task) };
  }

  submitSolo(p, answer, now) {
    this.requireLiving(p);
    const task = this.myTask(p, 'doer');
    if (!task.startedAt) fail('Start the task first.');
    if (p.leech && p.leech.holdStart) fail('Your hands won\'t move.');
    let ok = this.checkSolo(task, answer);
    if (task.garlic && p.team === 'vampires') ok = false;
    if (ok && p.team === 'vampires') {
      this.updateThirst(p, now);
      if (rand() < CORRUPT[stageOf(p.thirst)]) {
        ok = false;
        this.event(now, 'note', `${p.name}'s input was corrupted.`, false);
      }
    }
    this.finishSolo(task, p, ok, now);
    return { ok };
  }

  finishSolo(task, p, ok, now, why = null) {
    this.tasks.delete(task.id);
    const watchers = [...task.watchers];
    for (const w of watchers) { const q = this.get(w); if (q && q.taskId === task.id) { q.taskId = null; q.taskRole = null; } }
    if (p.taskId === task.id) { p.taskId = null; p.taskRole = null; }
    const where = this.label(task.site);
    if (ok) {
      p.completed++;
      if (task.type === 'well') p.coldUntil = now + 60000;
      this.event(now, 'done', `${p.name} completed ${TASK_NAMES[task.type]} at ${where}.`, false);
      if (watchers.length) this.tell(now, watchers, `You watched ${p.name} complete the task at ${where}.`, 'watch');
    } else {
      p.failed++;
      this.addDoom(FIXED.doomSolo, now);
      this.event(now, 'fail', `${p.name} failed the task at ${where}${why ? ` (${why})` : ''}.`, true);
    }
  }

  myTask(p, role) {
    const task = p.taskId && this.tasks.get(p.taskId);
    if (!task || p.taskRole !== role) fail('That task is gone.');
    return task;
  }

  // ---------- silent ordering (group task) ----------

  beginOrdering(task, now) {
    if (task.begunAt) return;
    if (task.members.length < FIXED.collabMin) fail(`This needs at least ${FIXED.collabMin} people.`);
    task.begunAt = now;
    task.endsAt = now + FIXED.orderingLimit;
    const nums = shuffle([...Array(100).keys()].map((i) => i + 1)).slice(0, task.members.length);
    task.members.forEach((id, i) => {
      task.numbers[id] = nums[i];
      let shown = nums[i];
      const q = this.get(id);
      if (q && q.team === 'vampires') {
        this.updateThirst(q, now);
        if (rand() < CORRUPT[stageOf(q.thirst)]) {
          shown = clamp(shown + (rand() < 0.5 ? -1 : 1) * (6 + rint(12)), 1, 100);
          this.event(now, 'note', `${q.name}'s number was corrupted (${nums[i]} shown as ${shown}).`, false);
        }
      }
      task.shown[id] = shown;
    });
    task.lives = 1;
  }

  playOrdering(p, now) {
    this.requireLiving(p);
    const task = this.myTask(p, 'member');
    if (!task.begunAt) fail('The task hasn\'t begun yet.');
    if (task.played.includes(p.id)) fail('You already played.');
    if (p.leech && p.leech.holdStart) fail('Your hands won\'t move.');
    const mine = task.numbers[p.id];
    const skipped = task.members.filter((id) => !task.played.includes(id) && id !== p.id && task.numbers[id] < mine);
    task.played.push(p.id);
    if (skipped.length) {
      for (const id of skipped) {
        task.mistakes.push([p.id, id]);
        task.played.push(id);
      }
      task.lives -= 1;
      if (task.lives < 0) return this.finishCollab(task, false, now);
    }
    if (task.played.length >= task.members.length) return this.finishCollab(task, true, now);
  }

  finishCollab(task, ok, now, why = null) {
    this.tasks.delete(task.id);
    const where = this.label(task.site);
    const names = (ids) => ids.map((id) => this.get(id)?.name || '?');
    const pairs = task.mistakes.map(([a, b]) => `${names([a])} and ${names([b])}`);
    for (const id of task.members) {
      const q = this.get(id);
      if (q && q.taskId === task.id) { q.taskId = null; q.taskRole = null; }
    }
    if (ok) {
      const pool = task.members.map((id) => this.get(id)).filter((q) => q && q.alive && q.team === 'humans');
      let winner = null;
      const total = pool.reduce((s, q) => s + (q.bitten ? 0.5 : 1), 0);
      let r = rand() * total;
      for (const q of pool) { r -= q.bitten ? 0.5 : 1; if (r <= 0) { winner = q; break; } }
      if (!winner && pool.length) winner = pool[pool.length - 1];
      this.event(now, 'collabdone', `The group at ${where} completed their task${pairs.length ? ` (out of order once: ${pairs.join('; ')})` : ''}. A stake has been forged for one of them.`, true);
      if (winner) {
        winner.stakes++;
        this.tell(now, winner.id, `You were given a stake from the group task at ${where}. Keep it quiet.`, 'stake');
      }
    } else {
      this.addDoom(FIXED.doomCollab, now);
      const detail = why || (pairs.length ? `out of order: ${pairs.join('; ')}` : 'failed');
      this.event(now, 'fail', `The group at ${where} failed their task (${detail}).`, true);
    }
  }

  // ---------- doom ----------

  addDoom(n, now) {
    this.doom += n;
    if (this.doom >= this.doomMax) this.end(now, 'vampires', 'The doom meter filled. The town is lost to the night.');
  }

  // ---------- vampire actions ----------

  leechStart(p, targetId, now) {
    this.requireLiving(p);
    if (p.team !== 'vampires' || !p.leech) fail('You can\'t leech right now.');
    if (now > p.leech.endsAt) fail('The thirst event has passed.');
    const q = this.get(targetId);
    if (!q || !q.alive || q.id === p.id) fail('Pick a living player.');
    if (q.team === 'vampires') fail('You can\'t leech another vampire.');
    if (q.id === p.lastLeechTarget) fail('You leeched them last time. Pick someone else.');
    p.leech.holdStart = now;
    p.leech.target = q.id;
  }

  leechCancel(p) {
    if (p.leech) { p.leech.holdStart = null; p.leech.target = null; }
  }

  leechEnd(p, now) {
    this.requireLiving(p);
    const l = p.leech;
    if (p.team !== 'vampires' || !l || !l.holdStart) fail('You aren\'t leeching anyone.');
    if (now - l.holdStart < this.t('leechHold') - FIXED.holdTolerance) { this.leechCancel(p); fail('You let go too early.'); }
    const q = this.get(l.target);
    if (!q || !q.alive || q.team === 'vampires') { this.leechCancel(p); fail('They are out of reach.'); }
    this.updateThirst(p, now);
    p.pausedUntil = now + this.t('leechPause');
    p.lastLeechTarget = q.id;
    p.leech = null;
    q.leechedUntil = now + this.t('leechedFor');
    this.tell(now, q.id, 'You feel faint and cold. You were leeched by a vampire.', 'leeched');
    this.tell(now, p.id, `You leeched ${q.name}. Your thirst is held back for a while.`, 'msg');
    this.event(now, 'note', `${p.name} leeched ${q.name}.`, false);
  }

  bite(p, targetId, now) {
    this.requireLiving(p);
    if (p.team !== 'vampires') fail('Only vampires can turn people.');
    if (now < p.turnReadyAt) fail('You aren\'t ready to turn anyone yet.');
    const q = this.get(targetId);
    if (!q || !q.alive || q.id === p.id || q.team !== 'humans') fail('Pick a living human.');
    if (q.bitten) fail('They have already been bitten.');
    this.updateThirst(p, now);
    p.thirst = Math.min(100, p.thirst + this.t('sireJump'));
    p.turnReadyAt = now + this.t('turnCooldown');
    q.bitten = { by: p.id, at: now, turnsAt: now + this.t('biteWindow') };
    this.tell(now, q.id, 'You have been bitten. You will turn into a vampire unless the Priest cures you in time.', 'bitten');
    this.tell(now, p.id, `You bit ${q.name}. They will turn soon.`, 'msg');
    this.event(now, 'note', `${p.name} bit ${q.name}.`, false);
  }

  turn(q, now) {
    const sire = this.get(q.bitten.by);
    q.bitten = null;
    q.team = 'vampires';
    q.thirst = 0; q.thirstAt = now; q.pausedUntil = 0;
    q.turnReadyAt = now + this.t('turnCooldown');
    q.sire = sire ? sire.id : null;
    q.turnedAt = now;
    if (q.taskId) this.leaveTask(q, now, { silent: true });
    const others = this.vampires().filter((v) => v.id !== q.id).map((v) => v.name);
    this.tell(now, q.id, `You have turned. You are a vampire now${sire ? `; ${sire.name} is your sire` : ''}.${others.length ? ` Your fellow vampires: ${others.join(', ')}.` : ''}`, 'turned');
    const fellows = this.vampires().filter((v) => v.id !== q.id).map((v) => v.id);
    if (fellows.length) this.tell(now, fellows, `${q.name} has turned and joined you.`, 'msg');
    this.event(now, 'note', `${q.name} turned into a vampire.`, false);
    this.checkWin(now);
  }

  // ---------- human actions ----------

  cure(p, targetId, now) {
    this.requireLiving(p);
    if (p.role !== 'priest' || p.team !== 'humans') fail('Only the Priest can bless.');
    if (now < p.priestReadyAt) fail('You need to rest before blessing again.');
    const q = this.get(targetId);
    if (!q || !q.alive) fail('Pick a living player.');
    p.priestReadyAt = now + this.t('biteWindow') * FIXED.priestCooldownFactor;
    if (q.bitten) {
      q.bitten = null;
      this.tell(now, q.id, 'Your fever breaks. The Priest has cured your bite.', 'cured');
      this.tell(now, p.id, `The blessing took hold. ${q.name} had been bitten, and is cured.`, 'msg');
      this.event(now, 'note', `${p.name} cured ${q.name}.`, false);
    } else {
      this.tell(now, p.id, `You blessed ${q.name}, but there was no bite to cure.`, 'msg');
      this.event(now, 'note', `${p.name} blessed ${q.name} (no bite).`, false);
    }
  }

  stake(p, targetId, now) {
    this.requireLiving(p);
    if (p.stakes < 1) fail('You don\'t have a stake.');
    const q = this.get(targetId);
    if (!q || !q.alive || q.id === p.id) fail('Pick a living player.');
    p.stakes--;
    const guilty = q.team === 'vampires' || !!q.bitten;
    this.kill(q, now, `staked by ${p.name}`);
    if (guilty) {
      this.event(now, 'death', `${p.name} staked ${q.name}. ${q.name} was a ${this.roleLabel(q)}.`, true);
    } else {
      this.kill(p, now, 'staked an innocent');
      this.event(now, 'death', `${p.name} staked ${q.name}, who was innocent (${this.roleLabel(q)}). ${p.name} died too, and was a ${this.roleLabel(p)}.`, true);
    }
    this.checkWin(now);
  }

  kill(q, now, cause) {
    q.alive = false; q.diedAt = now; q.cause = cause;
    q.leech = null;
    if (q.taskId) {
      const task = this.tasks.get(q.taskId);
      if (task && task.kind === 'collab' && task.begunAt && !task.played.includes(q.id)) task.played.push(q.id);
      this.leaveTask(q, now, { silent: true });
    }
  }

  ringBell(p, now) {
    this.requireLiving(p);
    if (now - p.bellAt < FIXED.bellCooldown) fail('The bell is still ringing.');
    p.bellAt = now;
    this.event(now, 'bell', `${p.name} rang the town bell. Gather at ${this.label(this.townSquare)}.`, true);
  }

  // ---------- win and end ----------

  checkWin(now) {
    if (this.phase !== 'running') return;
    const v = this.vampires().length;
    const incipient = this.humans().filter((p) => p.bitten).length;
    const h = this.humans().length;
    if (v === 0 && incipient === 0) return this.end(now, 'humans', 'Every vampire has been staked. The town survives until dawn.');
    if (v > 0 && v >= h) return this.end(now, 'vampires', 'The vampires now equal the humans. The town belongs to the night.');
  }

  end(now, winner, text) {
    if (this.phase !== 'running') return;
    this.phase = 'over';
    this.result = { winner, text, at: now };
    this.event(now, 'end', text, true);
  }

  // ---------- clock ----------

  tick(now) {
    if (this.phase !== 'running') return false;
    let changed = false;

    // Bites take effect.
    for (const p of this.living()) {
      if (p.bitten && now >= p.bitten.turnsAt) { this.turn(p, now); changed = true; if (this.phase !== 'running') return true; }
    }

    // Leech events open for every vampire at once.
    if (now >= this.nextLeechAt) {
      this.nextLeechAt += this.t('leechEvery');
      for (const v of this.vampires()) {
        v.leech = { endsAt: now + this.t('leechLimit'), holdStart: null, target: null };
        this.tell(now, v.id, 'The thirst rises. Leech someone before it passes.', 'thirst');
      }
      changed = true;
    }
    for (const v of this.vampires()) {
      const l = v.leech;
      if (l && now > l.endsAt + (l.holdStart ? this.t('leechHold') + 2000 : 0)) {
        v.leech = null;
        this.event(now, 'note', `${v.name} missed a leech event.`, false);
        changed = true;
      }
    }

    // Task timeouts.
    for (const task of [...this.tasks.values()]) {
      const where = this.label(task.site);
      if (task.kind === 'solo') {
        if (task.startedAt && now > task.startedAt + 60000) {
          const p = this.get(task.doer);
          if (p) { this.finishSolo(task, p, false, now, 'took too long'); changed = true; }
        } else if (!task.startedAt && now >= task.expiresAt) {
          this.tasks.delete(task.id);
          for (const id of [task.doer, ...task.watchers]) { const q = id && this.get(id); if (q && q.taskId === task.id) { q.taskId = null; q.taskRole = null; } }
          this.addDoom(FIXED.doomSolo, now);
          this.event(now, 'expired', `The task at ${where} was left undone.`, true);
          changed = true;
        }
      } else if (task.begunAt && now >= task.endsAt) {
        this.finishCollab(task, false, now, 'ran out of time'); changed = true;
      } else if (!task.begunAt && now >= task.expiresAt) {
        this.finishCollab(task, false, now, 'not enough people came'); changed = true;
      }
      if (this.phase !== 'running') return true;
    }

    // New tasks.
    if (now >= this.nextSoloAt) {
      this.spawnSolo(now);
      this.nextSoloAt = now + this.soloInterval();
      changed = true;
    }
    if (now >= this.nextCollabAt) {
      this.nextCollabAt = this.spawnCollab(now) ? now + this.t('collabEvery') : now + 10000;
      changed = true;
    }

    if (this.debug) changed = this.tickBots(now) || changed;

    // Refresh temperatures and timers on every phone now and then.
    if (now >= this.nextTempAt) { this.nextTempAt = now + 4000; changed = true; }
    return changed;
  }

  // Simple bots for testing alone.
  tickBots(now) {
    let changed = false;
    for (const b of this.living().filter((q) => q.bot)) {
      // Group tasks: bots play roughly in order.
      const task = b.taskId && this.tasks.get(b.taskId);
      if (task && task.kind === 'collab' && task.begunAt && !task.played.includes(b.id)) {
        if (now >= task.begunAt + task.shown[b.id] * 350 + 1500) { this.playOrdering(b, now); changed = true; }
        continue;
      }
      if (b.leech && rand() < 0.15) {
        const targets = this.humans().filter((q) => q.id !== b.lastLeechTarget);
        if (targets.length) { const q = pick(targets); this.leechStart(b, q.id, now); b.leech.holdStart = now - 20000; this.leechEnd(b, now); changed = true; }
      }
      if (b.team === 'vampires' && now >= b.turnReadyAt && rand() < 0.05) {
        const targets = this.humans().filter((q) => !q.bitten);
        if (targets.length) { this.bite(b, pick(targets).id, now); changed = true; }
      }
      if (now < b.botNextAt) continue;
      b.botNextAt = now + 15000 + rint(20000);
      const open = [...this.tasks.values()].filter((t) => (t.kind === 'solo' && !t.doer && !(t.garlic && b.team === 'vampires')) || (t.kind === 'collab' && !t.begunAt && t.members.length < FIXED.collabMax));
      if (!open.length) continue;
      const t = pick(open);
      try {
        this.openSite(b, t.site, now);
        if (t.kind === 'solo') {
          this.startSolo(b, now);
          const good = rand() < 0.88;
          this.finishSolo(t, b, good && !(b.team === 'vampires' && rand() < CORRUPT[stageOf(b.thirst)]), now);
        }
        changed = true;
      } catch (e) { if (!(e instanceof GameError)) throw e; }
      if (this.phase !== 'running') return true;
    }
    return changed;
  }

  // ---------- actions from phones ----------

  handle(secret, a, now) {
    const p = this.players.get(this.sessions.get(secret));
    if (!p) fail('You are not in this game.');
    this.touched = now;
    const host = p.id === this.hostId;
    const needHost = () => { if (!host) fail('Only the host can do that.'); };
    const needLobby = () => { if (this.phase !== 'lobby') fail('Only in the lobby.'); };
    switch (a.type) {
      case 'options': needHost(); needLobby(); this.setOptions(a); return { broadcast: true };
      case 'siteName': needHost(); needLobby(); this.setSiteName(a.site, a.name); return { broadcast: true };
      case 'debug': needHost(); needLobby(); this.setDebug(a.on); return { broadcast: true };
      case 'addBot': {
        needHost(); needLobby();
        if (!this.debug) fail('Turn on debug mode first.');
        this.botCount++;
        this.addPlayer(`Bot ${this.botCount}`, { bot: true });
        return { broadcast: true };
      }
      case 'kick': {
        needHost(); needLobby();
        if (a.id === this.hostId) fail('You can\'t remove yourself.');
        this.removePlayer(a.id); return { broadcast: true };
      }
      case 'start': needHost(); this.start(now); return { broadcast: true };
      case 'lobby': needHost(); this.backToLobby(); return { broadcast: true };
      case 'briefed': p.briefed = true; return { broadcast: true };
      case 'scan': return { broadcast: true, reply: this.scan(p, a.code, now) };
      case 'debugScan': {
        if (!this.debug) fail('Debug mode only.');
        this.requireLiving(p);
        return { broadcast: true, reply: this.openSite(p, Number(a.site), now) };
      }
      case 'leaveTask': {
        const task = p.taskId && this.tasks.get(p.taskId);
        if (task && p.taskRole === 'member' && task.begunAt) fail('The group is counting on you.');
        this.leaveTask(p, now, { silent: true }); return { broadcast: true };
      }
      case 'startSolo': return { broadcast: true, reply: this.startSolo(p, now) };
      case 'submitSolo': return { broadcast: true, reply: this.submitSolo(p, a.answer, now) };
      case 'beginGroup': {
        this.requireLiving(p);
        this.beginOrdering(this.myTask(p, 'member'), now); return { broadcast: true };
      }
      case 'playGroup': this.playOrdering(p, now); return { broadcast: true };
      case 'leechStart': this.leechStart(p, a.target, now); return { broadcast: 'private' };
      case 'leechCancel': this.leechCancel(p); return { broadcast: 'private' };
      case 'leechEnd': this.leechEnd(p, now); return { broadcast: true };
      case 'bite': this.bite(p, a.target, now); return { broadcast: true };
      case 'cure': this.cure(p, a.target, now); return { broadcast: true };
      case 'stake': this.stake(p, a.target, now); return { broadcast: true };
      case 'bell': this.ringBell(p, now); return { broadcast: true };
      default: fail('Unknown action.');
    }
  }

  // ---------- what each phone may see ----------

  taskList(now, everything = false) {
    return [...this.tasks.values()].sort((a, b) => a.expiresAt - b.expiresAt).map((t) => ({
      id: t.id, site: t.site, kind: t.kind, type: t.type, name: TASK_NAMES[t.type], garlic: t.garlic,
      expiresAt: t.kind === 'collab' && t.begunAt ? t.endsAt : t.expiresAt,
      busy: t.kind === 'solo' ? !!t.startedAt : !!t.begunAt,
      people: t.kind === 'collab' ? t.members.length : undefined,
      doer: everything && t.doer ? this.get(t.doer)?.name : undefined,
    }));
  }

  myTaskView(p) {
    const t = p.taskId && this.tasks.get(p.taskId);
    if (!t) return null;
    const base = { id: t.id, site: t.site, siteName: this.label(t.site), kind: t.kind, type: t.type, name: TASK_NAMES[t.type], garlic: t.garlic, role: p.taskRole, expiresAt: t.expiresAt };
    if (t.kind === 'solo') {
      return { ...base, started: !!t.startedAt, doer: this.get(t.doer)?.name || null, watchers: [...t.watchers].map((id) => this.get(id)?.name) };
    }
    const names = (ids) => ids.map((id) => this.get(id)?.name || '?');
    return {
      ...base, members: names(t.members), min: FIXED.collabMin, max: FIXED.collabMax,
      begunAt: t.begunAt, endsAt: t.endsAt || null,
      myNumber: t.begunAt ? t.shown[p.id] : null,
      played: names(t.played), iPlayed: t.played.includes(p.id), lives: t.lives,
      mistakes: t.mistakes.map(([a, b]) => `${this.get(a)?.name} and ${this.get(b)?.name}`),
    };
  }

  viewFor(secret, now = Date.now()) {
    const p = this.players.get(this.sessions.get(secret));
    if (!p) return null;
    const isHost = p.id === this.hostId;
    const base = {
      game: this.code, phase: this.phase, now, isHost, debug: this.debug,
      siteNames: this.siteNames, townSquare: this.townSquare,
      preset: this.preset, presetLabel: PRESETS[this.preset].label,
      me: { id: p.id, name: p.name, alive: p.alive },
    };

    if (this.phase === 'lobby') {
      return {
        ...base, fast: this.fast,
        presets: Object.entries(PRESETS).map(([k, v]) => ({ key: k, label: v.label })),
        minPlayers: this.debug ? 2 : FIXED.minPlayers,
        players: [...this.players.values()].map((q) => ({ id: q.id, name: q.name, bot: q.bot || undefined, host: q.id === this.hostId || undefined })),
      };
    }

    const everything = !p.alive || this.phase === 'over' || (this.debug && isHost);
    const players = [...this.players.values()].map((q) => {
      const o = { id: q.id, name: q.name, alive: q.alive, bot: q.bot || undefined };
      if (q.alive && this.phase === 'running') o.temp = this.tempOf(q, now);
      if (!q.alive) { o.role = this.roleLabel(q); o.cause = q.cause; }
      if (everything) {
        this.updateThirst(q, now);
        Object.assign(o, {
          role: this.roleLabel(q), team: q.team, stakes: q.stakes,
          thirst: q.team === 'vampires' ? Math.round(q.thirst) : undefined,
          bitten: q.bitten ? { by: this.get(q.bitten.by)?.name, turnsAt: q.bitten.turnsAt } : undefined,
          leeching: q.leech ? true : undefined, completed: q.completed, failed: q.failed,
        });
      }
      return o;
    });

    if (this.phase === 'over') {
      return { ...base, result: this.result, players, doom: this.doom, doomMax: this.doomMax, timeline: this.events, startedAt: this.startedAt };
    }

    const common = {
      ...base, players, startedAt: this.startedAt,
      doom: this.doom, doomMax: this.doomMax,
      tasks: this.taskList(now, everything),
      feed: this.events.filter((e) => e.pub).slice(-40),
      leechHold: this.t('leechHold'),
    };

    if (!p.alive) {
      return { ...common, spectator: true, events: this.events.slice(-200) };
    }

    this.updateThirst(p, now);
    const me = {
      ...base.me, briefed: p.briefed, role: p.role, roleName: ROLE_NAMES[p.role], team: p.team,
      stakes: p.stakes, completed: p.completed,
      bitten: p.bitten ? { turnsAt: p.bitten.turnsAt } : null,
      bellReadyAt: p.bellAt + FIXED.bellCooldown,
    };
    if (p.team === 'vampires') {
      Object.assign(me, {
        thirst: Math.round(p.thirst), stage: stageOf(p.thirst), stageName: STAGE_NAMES[stageOf(p.thirst)],
        paused: now < p.pausedUntil ? p.pausedUntil : 0,
        turnReadyAt: p.turnReadyAt, lastLeechTarget: p.lastLeechTarget,
        leech: p.leech ? { endsAt: p.leech.endsAt, holding: !!p.leech.holdStart, target: p.leech.target } : null,
        fellows: this.vampires().filter((v) => v.id !== p.id).map((v) => v.name),
        sire: p.sire ? this.get(p.sire)?.name : null,
      });
    }
    if (p.role === 'priest' && p.team === 'humans') me.priestReadyAt = p.priestReadyAt;
    const out = {
      ...common, me, task: this.myTaskView(p),
      inbox: this.events.filter((e) => e.to && e.to.includes(p.id)).slice(-30),
    };
    if (this.debug && isHost) out.events = this.events.slice(-200);
    return out;
  }

  playerId(secret) { return this.sessions.get(secret) || null; }

  seesEverything(secret) {
    const p = this.players.get(this.sessions.get(secret));
    return !!p && (!p.alive || (this.debug && p.id === this.hostId));
  }

  printCards() {
    return { prefix: QR_PREFIX, sites: SITE_CODES.map((code, i) => ({ n: i + 1, code })) };
  }
}

module.exports = { Game, GameError, PRESETS, FIXED, SITE_CODES, QR_PREFIX, stageOf, CORRUPT };
