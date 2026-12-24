'use strict';
// Thirst — game rules engine. Pure logic, no networking.
//
// The server holds every secret: roles, thirst, bites, leeches and stakes.
// Each phone only receives what its player is allowed to know (viewFor).
// Spectators (dead players) see everything.
const crypto = require('crypto');

// The same printed cards as False Colours, Infection and Murder Mystery: "FC:" + one of
// these codes. Sites 1–10 are the original False Colours set. The host picks how many to use.
const SITE_CODES = [
  'S2ZSFHF6', 'SB5TMHSM', 'SYADG7M4', 'S29KT2S3', 'S585KCW6',
  'SZ9GRTQU', 'SR2ZPZ74', 'SBAB8HFH', 'SH7U7VSU', 'SFFM8VPJ',
  'SX3XQZAK', 'SC3DRYG2', 'SYCAHND5', 'SEZMY5SR', 'SRC9U8A2',
  'SKNHRJ46', 'SNKH3F6Q', 'S5Y7CP3N', 'SH8S8U6U', 'S25KQJTP',
  'SZHP59H8', 'S4UYBSSM', 'SQ3AHM66', 'S4C3RWD3', 'S9H4ZGMC',
  'SYACYQ5Q', 'S5M4UAC8', 'SBH5M8CT', 'SQKGDQXW', 'SJMKQTUM',
];
const SITES_DEFAULT = 10, SITES_MIN = 5;
const QR_PREFIX = 'FC:';

const MIN = 60000;
// Timers for each lobby preset. Everything is in milliseconds.
const PRESETS = {
  standard: {
    label: 'Standard (20–30 min)',
    thirstFull: 31 * MIN,      // 0 → 100% thirst with no pauses (the starting vampire: see SIZE_TUNING)
    leechFirst: 4 * MIN, leechEvery: 5 * MIN, leechLimit: 45000, leechHold: 12000,
    leechPause: 2 * MIN, leechedFor: 75000,
    turnCooldown: 10 * MIN, biteWindow: 90000, sireJump: 10,
    soloEvery: 3 * MIN,        // per living player
    soloTimeout: 3 * MIN,
    collabFirst: 5 * MIN, collabEvery: 8 * MIN, collabTimeout: 3 * MIN,
    doomPerPlayer: 1.7,        // × SIZE_TUNING doom; the host can set the meter size directly
    tempAskCooldown: 45000,    // between temperature requests, per asker
  },
  quick: {
    label: 'Quick (15–20 min)',
    thirstFull: 21 * MIN,
    leechFirst: 3 * MIN, leechEvery: 3.5 * MIN, leechLimit: 30000, leechHold: 10000,
    leechPause: 75000, leechedFor: 50000,
    turnCooldown: 7 * MIN, biteWindow: 60000, sireJump: 10,
    soloEvery: 2.5 * MIN,
    soloTimeout: 2.5 * MIN,
    collabFirst: 3.5 * MIN, collabEvery: 5 * MIN, collabTimeout: 2 * MIN,
    doomPerPlayer: 1.5,
    tempAskCooldown: 30000,
  },
};
// Debug "fast timers" divide every timer by this, except the leech hold.
const FAST = 4;

// Auto-balance by lobby size, found with test/sim.js so the humans win about half
// the time at every size. For each preset and player count: how much slower the
// starting vampire thirsts, and multipliers on the doom meter and turning cooldown.
// Sizes outside the table use the nearest entry.
const SIZE_TUNING = {
  standard: {
    5: { slow: 1, doom: 1.25, cd: 1 },
    6: { slow: 1.4, doom: 1.25, cd: 1 },
    7: { slow: 1.4, doom: 1.25, cd: 1 },
    8: { slow: 1.4, doom: 1, cd: 1 },
    9: { slow: 1.5, doom: 1, cd: 1 },
    10: { slow: 1.65, doom: 1, cd: 1 },
    11: { slow: 1.6, doom: 0.8, cd: 1.25 },
  },
  quick: {
    5: { slow: 1, doom: 1.5, cd: 1.25 },
    6: { slow: 1.4, doom: 1.25, cd: 1.25 },
    7: { slow: 1.4, doom: 1.25, cd: 1 },
    8: { slow: 1.6, doom: 1.25, cd: 1 },
    9: { slow: 1.55, doom: 1, cd: 1 },
    10: { slow: 1.55, doom: 1, cd: 1 },
    11: { slow: 1.5, doom: 1, cd: 0.85 },
  },
};
function sizeTuning(preset, n) {
  const table = SIZE_TUNING[preset];
  const sizes = Object.keys(table).map(Number);
  const nearest = sizes.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a));
  return table[nearest];
}

// Settings the host can change in the lobby. Values are stored in milliseconds
// (or plain numbers); `scale` converts to the unit shown on screen.
const SETTINGS = [
  { key: 'thirstFull', label: 'Thirst: minutes until fully obvious', unit: 'min', scale: MIN, min: 3, max: 90, step: 0.5 },
  { key: 'starterSlow', label: 'Starting vampire thirsts slower by', unit: '×', scale: 1, min: 0.5, max: 3, step: 0.05 },
  { key: 'turnCooldown', label: 'Turning cooldown', unit: 'min', scale: MIN, min: 1, max: 40, step: 0.5 },
  { key: 'biteWindow', label: 'Time before a bite takes effect', unit: 's', scale: 1000, min: 15, max: 600, step: 5 },
  { key: 'leechEvery', label: 'Leech events every', unit: 'min', scale: MIN, min: 0.5, max: 20, step: 0.5 },
  { key: 'leechPause', label: 'Thirst pause per leech', unit: 's', scale: 1000, min: 0, max: 900, step: 5 },
  { key: 'soloEvery', label: 'Solo tasks: one per player every', unit: 'min', scale: MIN, min: 0.5, max: 15, step: 0.5 },
  { key: 'collabEvery', label: 'Group task every', unit: 'min', scale: MIN, min: 1, max: 30, step: 0.5 },
  { key: 'doomMax', label: 'Doom meter size', unit: 'points', scale: 1, min: 2, max: 100, step: 1 },
  { key: 'tempAskCooldown', label: 'Temperature request cooldown', unit: 's', scale: 1000, min: 0, max: 600, step: 5 },
];

const FIXED = {
  minPlayers: 5,
  holdTolerance: 600,       // network allowance on press-and-holds
  doomSolo: 1, doomCollab: 3,
  collabMin: 3, collabMax: 4,
  priestCooldownFactor: 2,  // Priest waits this many bite windows between blessings
  bellCooldown: 30000,
  tempRequestLife: 20000,   // an unanswered temperature request counts as declined
  garlicShare: 0.25,        // share of solo tasks that use garlic
  startingTasks: 2,
};

const ROLE_NAMES = { human: 'Human', hunter: 'Hunter', priest: 'Priest', vampire: 'Vampire' };
const SOLO_TYPES = ['runes', 'candles', 'lamps', 'well'];
// Solo: runes, candles, lamps, well, garlic. Group: ordering, describe, hold, stations, tithe.
const TASK_NAMES = {
  runes: 'Trace the Wards', candles: 'Count the Vigil', lamps: 'Light the Icon Lamps',
  well: 'Draw from the Holy Well', garlic: 'Braid the Garlic', ordering: 'Toll the Bells',
  describe: 'Copy the Grave Marks', hold: 'Bar the Gate', stations: 'Signal Fires', tithe: 'The Candle Tithe',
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
    this.botsAuto = true;          // debug: bots act on their own
    this.forcedRoles = new Map();  // debug: player id -> role chosen in the lobby
    this.overrides = {};           // host's changes to the recommended settings (kept between games)
    this.startCount = 0;
    this.siteNames = SITE_CODES.map(() => ''); // kept between games
    this.townSquare = 1;
    this.siteCount = SITES_DEFAULT;          // sites in use: Site 1 up to this one (kept between games)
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
    this.tempRequests = [];   // { id, from, to, at, expiresAt }
    this.nextReqId = 1;
    this.result = null;
  }

  // ---------- timers ----------

  // Players the balance is tuned for: everyone in the lobby, then the starting count.
  balanceCount() { return this.phase === 'lobby' ? Math.max(this.players.size, 1) : this.startCount || this.players.size; }

  // The recommended value for this preset and lobby size, before any host change.
  recommended(key) {
    const base = PRESETS[this.preset][key];
    const st = sizeTuning(this.preset, this.balanceCount());
    if (key === 'starterSlow') return st.slow;
    if (key === 'doomPerPlayer') return base * st.doom;
    if (key === 'turnCooldown') return base * st.cd;
    if (key === 'doomMax') return Math.max(2, Math.round(this.recommended('doomPerPlayer') * this.balanceCount()));
    return base;
  }

  t(key) {
    const v = this.overrides[key] ?? this.recommended(key);
    if (!this.fast || ['leechHold', 'doomPerPlayer', 'doomMax', 'sireJump', 'starterSlow'].includes(key)) return v;
    return v / FAST;
  }

  setSetting(key, value) {
    const def = SETTINGS.find((x) => x.key === key);
    if (!def) fail('Unknown setting.');
    if (value === null || value === '' || value === undefined) { delete this.overrides[key]; return; }
    const shown = Number(value);
    if (!Number.isFinite(shown) || shown < def.min || shown > def.max) fail(`${def.label}: choose between ${def.min} and ${def.max} ${def.unit}.`);
    this.overrides[key] = shown * def.scale;
  }

  settingsView() {
    return SETTINGS.map((d) => ({
      key: d.key, label: d.label, unit: d.unit, min: d.min, max: d.max, step: d.step,
      recommended: Math.round(this.recommended(d.key) / d.scale * 100) / 100,
      value: this.overrides[d.key] != null ? Math.round(this.overrides[d.key] / d.scale * 100) / 100 : null,
    }));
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
      lastResult: null,                // last group task this player was in
      completed: 0, failed: 0,
      tempSeed: rand() * 1000, botNextAt: 0,
      controlled: false,             // debug: the host is playing as this bot
      tempAskAt: 0,                  // last temperature request this player sent
      readings: {},                  // player id -> { temp, at } shared with this player
    });
  }

  setOptions(o) {
    if (o.preset !== undefined) { if (!PRESETS[o.preset]) fail('Unknown preset.'); if (o.preset !== this.preset) this.overrides = {}; this.preset = o.preset; }
    if (o.fast !== undefined) this.fast = !!o.fast && this.debug;
    if (o.sites !== undefined) {
      const n = Math.round(Number(o.sites));
      if (!(n >= SITES_MIN && n <= SITE_CODES.length)) fail(`Use between ${SITES_MIN} and ${SITE_CODES.length} sites.`);
      this.siteCount = n;
      if (this.townSquare > n) this.townSquare = 1;
    }
    if (o.townSquare !== undefined) {
      const n = Number(o.townSquare);
      if (!(n >= 1 && n <= this.siteCount)) fail('No such site.');
      this.townSquare = n;
    }
  }

  setSiteName(n, name) {
    n = Number(n);
    if (!(n >= 1 && n <= this.siteCount)) fail('No such site.');
    this.siteNames[n - 1] = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
  }

  setDebug(on) {
    this.debug = !!on;
    if (!this.debug) {
      this.fast = false;
      this.botsAuto = true;
      this.forcedRoles.clear();
      for (const p of [...this.players.values()]) if (p.bot) this.removePlayer(p.id);
    }
  }

  removePlayer(id) {
    this.players.delete(id);
    this.forcedRoles.delete(id);
    for (const [s, pid] of this.sessions) if (pid === id) this.sessions.delete(s);
  }

  start(now) {
    if (this.phase !== 'lobby') fail('The game has already started.');
    const all = shuffle([...this.players.values()]);
    const min = this.debug ? 2 : FIXED.minPlayers;
    if (all.length < min) fail(`You need at least ${min} players.`);
    this.resetRound();
    for (const p of all) this.freshPlayer(p);
    // Debug mode can fix some roles in the lobby; everyone else is dealt as usual.
    const forced = this.debug ? new Map([...this.forcedRoles].filter(([id]) => this.players.has(id))) : new Map();
    const deck = ['vampire', 'hunter', 'priest'];
    for (const r of forced.values()) { const i = deck.indexOf(r); if (i >= 0) deck.splice(i, 1); }
    const unforced = all.filter((p) => !forced.has(p.id));
    if ([...forced.values()].includes('vampire') === false && forced.size && !unforced.length) fail('Someone has to be the vampire.');
    const dealt = new Map(unforced.map((p, i) => [p.id, deck[i] || 'human']));
    all.forEach((p) => {
      p.role = forced.get(p.id) || dealt.get(p.id);
      p.team = p.role === 'vampire' ? 'vampires' : 'humans';
      if (p.role === 'hunter') p.stakes = 1;
      if (p.role === 'vampire') { p.thirstAt = now; p.turnReadyAt = now + this.t('turnCooldown'); }
      p.botNextAt = now + 8000 + rint(15000);
    });
    this.phase = 'running';
    this.startedAt = now;
    this.startCount = all.length;
    this.doomMax = this.t('doomMax');
    this.nextLeechAt = now + this.t('leechFirst');
    this.nextCollabAt = now + this.t('collabFirst');
    for (let i = 0; i < FIXED.startingTasks; i++) this.spawnSolo(now);
    this.nextSoloAt = now + this.soloInterval();
    const v = all.find((p) => p.role === 'vampire');
    this.event(now, 'start', 'Night falls on the village. One of you is a vampire.', true);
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
    // The starting vampire (the only one whose role is 'vampire') thirsts more slowly,
    // so they have time to pass the torch before they are found.
    const slow = p.role === 'vampire' ? this.t('starterSlow') : 1;
    p.thirst = Math.min(100, p.thirst + active * 100 / this.t('thirstFull') / slow);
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
    return SITE_CODES.slice(0, this.siteCount).map((_, i) => i + 1).filter((n) => !used.has(n));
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
    const types = GROUP_TYPES.filter((t) => t !== this.lastGroupType);
    const type = this.forceGroup || pick(types);
    this.lastGroupType = type;
    const task = {
      id: this.nextTaskId++, site: pick(pool), kind: 'collab', type, garlic: false,
      createdAt: now, expiresAt: now + this.t('collabTimeout'),
      members: [], begunAt: null, endsAt: null, g: null,
    };
    this.tasks.set(task.id, task);
    this.event(now, 'collab', `${TASK_NAMES[task.type]} at ${this.label(task.site)} needs ${FIXED.collabMin}–${FIXED.collabMax} people.`, true);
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
    if (idx >= this.siteCount) fail(`Site ${idx + 1} isn't in use this game.`);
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
      if (task.members.length >= FIXED.collabMax) this.beginGroup(task, now);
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

  // ---------- group tasks ----------
  //
  // All group tasks share joining, the time limit, the stake reward and doom.
  // Each type adds its own setup (GROUP[type].begin), actions (act), view and
  // bot behaviour. A failure always says which players or pairing it came from,
  // without saying why.

  beginGroup(task, now) {
    if (task.begunAt) return;
    if (task.members.length < FIXED.collabMin) fail(`This needs at least ${FIXED.collabMin} people.`);
    task.begunAt = now;
    task.endsAt = now + GROUP[task.type].limit;
    task.g = {};
    GROUP[task.type].begin(this, task, now);
  }

  groupAction(p, a, now) {
    this.requireLiving(p);
    const task = this.myTask(p, 'member');
    if (!task.begunAt) fail('The task hasn\'t begun yet.');
    if (p.leech && p.leech.holdStart) fail('Your hands won\'t move.');
    GROUP[task.type].act(this, task, p, a || {}, now);
  }

  // A corrupted input for a vampire at their current thirst stage?
  corrupts(q, now) {
    if (!q || q.team !== 'vampires') return false;
    this.updateThirst(q, now);
    return rand() < CORRUPT[stageOf(q.thirst)];
  }

  livingMembers(task) { return task.members.filter((id) => this.get(id)?.alive); }
  nm(id) { return this.get(id)?.name || '?'; }

  finishCollab(task, ok, now, detail = null) {
    if (!this.tasks.has(task.id)) return;
    this.tasks.delete(task.id);
    const where = this.label(task.site);
    for (const id of task.members) {
      const q = this.get(id);
      if (!q) continue;
      if (q.taskId === task.id) { q.taskId = null; q.taskRole = null; }
      q.lastResult = { taskId: task.id, ok, text: detail, at: now };
    }
    if (ok) {
      const pool = task.members.map((id) => this.get(id)).filter((q) => q && q.alive && q.team === 'humans');
      let winner = null;
      const total = pool.reduce((s, q) => s + (q.bitten ? 0.5 : 1), 0);
      let r = rand() * total;
      for (const q of pool) { r -= q.bitten ? 0.5 : 1; if (r <= 0) { winner = q; break; } }
      if (!winner && pool.length) winner = pool[pool.length - 1];
      this.event(now, 'collabdone', `The group at ${where} completed ${TASK_NAMES[task.type]}${detail ? `: ${detail}` : ''}. A stake has been forged for one of them.`, true);
      if (winner) {
        winner.stakes++;
        this.tell(now, winner.id, `You were given a stake from the group task at ${where}. Keep it quiet.`, 'stake');
      }
    } else {
      this.addDoom(FIXED.doomCollab, now);
      this.event(now, 'fail', `The group at ${where} failed ${TASK_NAMES[task.type]}${detail ? `: ${detail}` : ''}.`, true);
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
    // The victim is not told. They can only notice by their own temperature dropping.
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
      const keep = task && task.kind === 'collab' && task.begunAt;
      if (keep) { q.taskId = null; q.taskRole = null; GROUP[task.type].lost?.(this, task, q, now); }
      else this.leaveTask(q, now, { silent: true });
    }
  }

  ringBell(p, now) {
    this.requireLiving(p);
    if (now - p.bellAt < FIXED.bellCooldown) fail('The bell is still ringing.');
    p.bellAt = now;
    this.event(now, 'bell', `${p.name} rang the town bell. Gather at ${this.label(this.townSquare)}.`, true);
  }

  // ---------- temperature requests ----------
  //
  // Temperatures are private. Anyone can ask someone to share theirs; only the
  // asker sees the reading. Declining, or not answering in time, is announced.

  askTemp(p, targetId, now) {
    this.requireLiving(p);
    const q = this.get(targetId);
    if (!q || !q.alive || q.id === p.id) fail('Pick a living player.');
    const ready = p.tempAskAt + this.t('tempAskCooldown');
    if (p.tempAskAt && now < ready) fail(`You can ask again in ${Math.ceil((ready - now) / 1000)}s.`);
    if (this.tempRequests.some((r) => r.from === p.id)) fail('You are already waiting on an answer.');
    p.tempAskAt = now;
    const r = { id: this.nextReqId++, from: p.id, to: q.id, at: now, expiresAt: now + FIXED.tempRequestLife, botAt: now + 2000 + rint(4000) };
    this.tempRequests.push(r);
    this.event(now, 'note', `${p.name} asked ${q.name} for their temperature.`, false);
    return r;
  }

  answerTemp(q, reqId, accept, now) {
    this.requireLiving(q);
    const r = this.tempRequests.find((x) => x.id === Number(reqId) && x.to === q.id);
    if (!r) fail('That request has gone.');
    this.tempRequests = this.tempRequests.filter((x) => x !== r);
    const p = this.get(r.from);
    if (!p || !p.alive) return;
    if (accept) {
      const temp = this.tempOf(q, now);
      p.readings[q.id] = { temp, at: now };
      this.tell(now, p.id, `${q.name} shared their temperature: ${temp.toFixed(1)}°.`, 'temp');
      this.event(now, 'note', `${q.name} shared their temperature with ${p.name} (${temp.toFixed(1)}°).`, false);
    } else {
      this.event(now, 'declined', `${q.name} refused to share their temperature with ${p.name}.`, true);
    }
  }

  expireTempRequests(now) {
    let changed = false;
    for (const r of [...this.tempRequests]) {
      const p = this.get(r.from);
      const q = this.get(r.to);
      if (!p || !q || !p.alive || !q.alive) { this.tempRequests = this.tempRequests.filter((x) => x !== r); changed = true; continue; }
      if (now >= r.expiresAt) {
        this.tempRequests = this.tempRequests.filter((x) => x !== r);
        this.event(now, 'declined', `${q.name} ignored ${p.name}'s request for their temperature.`, true);
        changed = true;
      }
    }
    return changed;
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

    if (this.expireTempRequests(now)) changed = true;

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
      } else if (task.begunAt && GROUP[task.type].tick && (GROUP[task.type].tick(this, task, now), !this.tasks.has(task.id))) {
        changed = true; // the task's own clock ended it (a missed cue, a slow pair)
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
    // Bots answer temperature requests even with autopilot off: humans share, and
    // vampires share early on but tend to refuse once they run cold.
    for (const r of [...this.tempRequests]) {
      const b = this.get(r.to);
      if (!b || !b.bot || b.controlled || now < r.botAt) continue;
      let share = true;
      if (b.team === 'vampires') { this.updateThirst(b, now); share = stageOf(b.thirst) < 2 || rand() < 0.3; }
      this.answerTemp(b, r.id, share, now);
      changed = true;
    }
    for (const b of this.living().filter((q) => q.bot && !q.controlled)) {
      // Group tasks: bots play their part even with autopilot off.
      const task = b.taskId && this.tasks.get(b.taskId);
      if (task && task.kind === 'collab' && task.begunAt) {
        try { if (GROUP[task.type].bot(this, task, b, now)) changed = true; } catch (e) { if (!(e instanceof GameError)) throw e; }
        if (this.phase !== 'running') return true;
        continue;
      }
      if (!this.botsAuto) continue; // everything below is the bot's own initiative
      if (rand() < 0.01 && now >= b.tempAskAt + this.t('tempAskCooldown') && !this.tempRequests.some((r) => r.from === b.id)) {
        const others = this.living().filter((q) => q.id !== b.id);
        if (others.length) { this.askTemp(b, pick(others).id, now); changed = true; }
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
      case 'setting': needHost(); needLobby(); this.setSetting(a.key, a.value); return { broadcast: true };
      case 'resetSettings': needHost(); needLobby(); this.overrides = {}; return { broadcast: true };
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
      // ----- debug controls (host only) -----
      case 'debugRole': {
        needHost(); needLobby();
        if (!this.debug) fail('Debug mode only.');
        if (!this.players.has(a.id)) fail('No such player.');
        if (a.role && !ROLE_NAMES[a.role]) fail('Unknown role.');
        if (a.role === 'vampire' || a.role === 'hunter' || a.role === 'priest') {
          for (const [id, r] of this.forcedRoles) if (r === a.role) this.forcedRoles.delete(id); // only one of each
        }
        if (a.role) this.forcedRoles.set(a.id, a.role); else this.forcedRoles.delete(a.id);
        return { broadcast: true };
      }
      case 'debugAuto': needHost(); if (!this.debug) fail('Debug mode only.'); this.botsAuto = !!a.on; return { broadcast: true };
      case 'debugAs': {
        // The host takes over a bot: their phone switches to the bot's seat.
        needHost();
        if (!this.debug) fail('Debug mode only.');
        const q = this.get(a.id);
        if (!q || !q.bot) fail('You can only play as a bot.');
        const secret = [...this.sessions].find(([, id]) => id === q.id)?.[0];
        if (!secret) fail('That bot has no seat.');
        q.controlled = true;
        return { broadcast: true, reply: { secret, name: q.name } };
      }
      case 'debugRelease': {
        // Sent from the bot's seat when the host switches back.
        if (!this.debug || !p.bot) fail('Debug mode only.');
        p.controlled = false;
        p.botNextAt = now + 5000;
        return { broadcast: true };
      }
      case 'debugCmd': {
        needHost();
        if (!this.debug) fail('Debug mode only.');
        if (this.phase !== 'running') fail('The game is not running.');
        const q = a.id ? this.get(a.id) : null;
        const needQ = () => { if (!q) fail('No such player.'); };
        switch (a.cmd) {
          case 'leechNow': this.nextLeechAt = now; break;
          case 'spawnSolo': if (!this.spawnSolo(now)) fail('No free site.'); break;
          case 'doom': this.addDoom(Number(a.n) || 1, now); break;
          case 'kill': needQ(); if (!q.alive) fail('Already dead.'); this.kill(q, now, 'removed in debug'); this.event(now, 'death', `${q.name} fell down dead. They were a ${this.roleLabel(q)}.`, true); this.checkWin(now); break;
          case 'stake': needQ(); q.stakes++; this.tell(now, q.id, 'A stake was slipped into your hands (debug).', 'stake'); break;
          case 'thirst': needQ(); if (q.team !== 'vampires') fail('Only vampires thirst.'); this.updateThirst(q, now); q.thirst = clamp(Number(a.value) || 0, 0, 100); break;
          case 'readyTurn': needQ(); if (q.team !== 'vampires') fail('Only vampires turn people.'); q.turnReadyAt = now; break;
          case 'turnNow': needQ(); if (!q.bitten) fail('They have not been bitten.'); q.bitten.turnsAt = now; break;
          case 'botTask': {
            needQ();
            if (!q.bot || !q.alive) fail('Only a living bot.');
            const t = [...this.tasks.values()].find((x) => x.kind === 'solo' && !x.doer && !(x.garlic && q.team === 'vampires'));
            if (!t) fail('No free solo task for them.');
            this.openSite(q, t.site, now); this.startSolo(q, now); this.finishSolo(t, q, !!a.ok, now);
            break;
          }
          default: fail('Unknown debug command.');
        }
        return { broadcast: true };
      }
      case 'debugGroup': {
        if (!this.debug || !host) fail('Debug mode only.');
        if (this.phase !== 'running') fail('The game is not running.');
        if (!GROUP[a.groupType]) fail('Unknown group task.');
        this.forceGroup = a.groupType;
        const t = this.spawnCollab(now);
        this.forceGroup = null;
        if (!t) fail('No free site.');
        // Pre-fill with two bots so the host can test it alone.
        for (const b of shuffle(this.living().filter((q) => q.bot && !q.taskId)).slice(0, 2)) t.members.push(b.id), (b.taskId = t.id), (b.taskRole = 'member');
        return { broadcast: true };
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
        this.beginGroup(this.myTask(p, 'member'), now); return { broadcast: true };
      }
      case 'group': this.groupAction(p, a.data, now); return { broadcast: true };
      case 'leechStart': this.leechStart(p, a.target, now); return { broadcast: 'private' };
      case 'leechCancel': this.leechCancel(p); return { broadcast: 'private' };
      case 'leechEnd': this.leechEnd(p, now); return { broadcast: true };
      case 'bite': this.bite(p, a.target, now); return { broadcast: true };
      case 'cure': this.cure(p, a.target, now); return { broadcast: true };
      case 'stake': this.stake(p, a.target, now); return { broadcast: true };
      case 'bell': this.ringBell(p, now); return { broadcast: true };
      case 'askTemp': this.askTemp(p, a.target, now); return { broadcast: true };
      case 'answerTemp': this.answerTemp(p, a.id, !!a.accept, now); return { broadcast: true };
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
      game: t.begunAt ? GROUP[t.type].view(this, t, p) : null,
    };
  }

  viewFor(secret, now = Date.now()) {
    const p = this.players.get(this.sessions.get(secret));
    if (!p) return null;
    const isHost = p.id === this.hostId;
    const base = {
      game: this.code, phase: this.phase, now, isHost, debug: this.debug, botsAuto: this.botsAuto,
      siteNames: this.siteNames.slice(0, this.siteCount), siteCount: this.siteCount,
      siteLimits: [SITES_MIN, SITE_CODES.length], townSquare: this.townSquare,
      preset: this.preset, presetLabel: PRESETS[this.preset].label,
      me: { id: p.id, name: p.name, alive: p.alive },
    };

    if (this.phase === 'lobby') {
      return {
        ...base, fast: this.fast,
        presets: Object.entries(PRESETS).map(([k, v]) => ({ key: k, label: v.label })),
        settings: this.settingsView(), tunedFor: this.balanceCount(),
        minPlayers: this.debug ? 2 : FIXED.minPlayers,
        players: [...this.players.values()].map((q) => ({ id: q.id, name: q.name, bot: q.bot || undefined, host: q.id === this.hostId || undefined, forcedRole: this.debug ? this.forcedRoles.get(q.id) || null : undefined })),
      };
    }

    const everything = !p.alive || this.phase === 'over' || (this.debug && isHost);
    const players = [...this.players.values()].map((q) => {
      const o = { id: q.id, name: q.name, alive: q.alive, bot: q.bot || undefined };
      // Temperatures are private: you see your own, and everything if you are dead or the debug host.
      if (q.alive && this.phase === 'running' && (everything || q.id === p.id)) o.temp = this.tempOf(q, now);
      if (!everything && p.readings[q.id] && q.alive) o.reading = p.readings[q.id];
      if (!q.alive) { o.role = this.roleLabel(q); o.cause = q.cause; }
      if (everything) {
        this.updateThirst(q, now);
        Object.assign(o, {
          role: this.roleLabel(q), team: q.team, stakes: q.stakes,
          thirst: q.team === 'vampires' ? Math.round(q.thirst) : undefined,
          bitten: q.bitten ? { by: this.get(q.bitten.by)?.name, turnsAt: q.bitten.turnsAt } : undefined,
          leeching: q.leech ? true : undefined, completed: q.completed, failed: q.failed,
          controlled: q.controlled || undefined, turnReadyAt: q.team === 'vampires' ? q.turnReadyAt : undefined,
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
      temp: this.tempOf(p, now),
      askReadyAt: p.tempAskAt ? p.tempAskAt + this.t('tempAskCooldown') : 0,
      asking: (this.tempRequests.find((r) => r.from === p.id) || {}).to || null,
      requests: this.tempRequests.filter((r) => r.to === p.id).map((r) => ({ id: r.id, from: this.get(r.from)?.name, expiresAt: r.expiresAt })),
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
      lastResult: p.lastResult && now - p.lastResult.at < 60000 ? p.lastResult : null,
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
    return { prefix: QR_PREFIX, sites: SITE_CODES.slice(0, this.siteCount).map((code, i) => ({ n: i + 1, code })) };
  }
}


// ---------- group task types ----------

const GROUP_RUNES = ['ᚠ', 'ᚢ', 'ᚦ', 'ᚨ', 'ᚱ', 'ᚲ', 'ᚷ', 'ᚹ', 'ᚺ', 'ᚾ', 'ᛁ', 'ᛃ', 'ᛇ', 'ᛈ', 'ᛉ', 'ᛊ', 'ᛏ', 'ᛒ', 'ᛖ', 'ᛗ', 'ᛚ', 'ᛜ', 'ᛞ', 'ᛟ'];
const FLAMES = ['red', 'blue', 'green', 'white', 'gold', 'violet'];
const HOLD_WINDOW = 1500; // release this soon after the cue to stay in sync
const STATION_ROUNDS = 3;
const STATION_ROUND_MS = 8000;
const otherThan = (list, v) => pick(list.filter((x) => x !== v));
const names = (g, ids) => ids.map((id) => g.nm(id)).join(', ');

const GROUP = {
  // Everyone gets a secret number and taps in ascending order without talking.
  ordering: {
    limit: 60000,
    begin(g, task, now) {
      const z = task.g;
      z.numbers = {}; z.shown = {}; z.played = []; z.lives = 1; z.mistakes = [];
      const nums = shuffle([...Array(100).keys()].map((i) => i + 1)).slice(0, task.members.length);
      task.members.forEach((id, i) => {
        z.numbers[id] = nums[i];
        let shown = nums[i];
        if (g.corrupts(g.get(id), now)) {
          shown = clamp(shown + (rand() < 0.5 ? -1 : 1) * (6 + rint(12)), 1, 100);
          g.event(now, 'note', `${g.nm(id)}'s number was corrupted (${nums[i]} shown as ${shown}).`, false);
        }
        z.shown[id] = shown;
      });
    },
    act(g, task, p, a, now) {
      const z = task.g;
      if (z.played.includes(p.id)) fail('You already played.');
      const mine = z.numbers[p.id];
      const skipped = task.members.filter((id) => !z.played.includes(id) && id !== p.id && z.numbers[id] < mine);
      z.played.push(p.id);
      if (skipped.length) {
        for (const id of skipped) { z.mistakes.push([p.id, id]); z.played.push(id); }
        z.lives -= 1;
      }
      this.check(g, task, now);
    },
    lost(g, task, q, now) { if (!task.g.played.includes(q.id)) task.g.played.push(q.id); this.check(g, task, now); },
    check(g, task, now) {
      const z = task.g;
      const pairs = z.mistakes.map(([a, b]) => `${g.nm(a)} played before ${g.nm(b)}`).join('; ');
      if (z.lives < 0) return g.finishCollab(task, false, now, `out of order: ${pairs}`);
      if (z.played.length >= task.members.length) g.finishCollab(task, true, now, pairs ? `out of order once: ${pairs}` : null);
    },
    view(g, task, p) {
      const z = task.g;
      return { myNumber: z.shown[p.id], played: z.played.map((id) => g.nm(id)), iPlayed: z.played.includes(p.id), lives: z.lives, mistakes: z.mistakes.map(([a, b]) => `${g.nm(a)} before ${g.nm(b)}`) };
    },
    bot(g, task, b, now) {
      const z = task.g;
      if (!z.played.includes(b.id) && now >= task.begunAt + z.shown[b.id] * 350 + 1500) { this.act(g, task, b, {}, now); return true; }
    },
  },

  // One leader sees a grid of runes. Everyone else describes their rune aloud.
  describe: {
    limit: 75000,
    begin(g, task, now) {
      const z = task.g;
      const living = g.livingMembers(task);
      z.leader = pick(living);
      z.describers = living.filter((id) => id !== z.leader);
      z.grid = shuffle([...GROUP_RUNES]).slice(0, 12);
      z.runes = {}; z.shown = {}; z.picks = {};
      z.describers.forEach((id, i) => {
        // Now and then two describers share a rune, so mismatched descriptions stand out.
        z.runes[id] = i > 0 && rand() < 0.3 ? z.runes[z.describers[0]] : pick(z.grid.filter((r) => !Object.values(z.runes).includes(r)));
        z.shown[id] = z.runes[id];
        if (g.corrupts(g.get(id), now)) {
          z.shown[id] = otherThan(z.grid, z.runes[id]);
          g.event(now, 'note', `${g.nm(id)}'s rune was corrupted.`, false);
        }
      });
    },
    act(g, task, p, a, now) {
      const z = task.g;
      if (p.id !== z.leader) fail('Only the scribe picks. Read your mark out loud.');
      if (a.move === 'assign') {
        if (!z.describers.includes(a.who)) fail('Pick one of the describers.');
        if (!z.grid.includes(a.rune)) fail('Pick a rune from the grid.');
        z.picks[a.who] = a.rune;
        return;
      }
      if (a.move === 'submit') {
        const left = z.describers.filter((id) => !z.picks[id]);
        if (left.length) fail(`Pick a rune for ${names(g, left)} first.`);
        this.check(g, task, now, true);
      }
    },
    lost(g, task, q, now) {
      const z = task.g;
      if (q.id === z.leader) return g.finishCollab(task, false, now, `the scribe, ${q.name}, was lost`);
      z.describers = z.describers.filter((id) => id !== q.id);
      if (!z.describers.length) g.finishCollab(task, false, now, 'no one was left to read the graves');
    },
    check(g, task, now) {
      const z = task.g;
      const wrong = z.describers.filter((id) => z.picks[id] !== z.runes[id]);
      if (!wrong.length) return g.finishCollab(task, true, now, null);
      g.finishCollab(task, false, now, `${wrong.length === 1 ? 'the mark' : 'the marks'} read by ${names(g, wrong)} didn't match what the scribe, ${g.nm(z.leader)}, copied`);
    },
    view(g, task, p) {
      const z = task.g;
      const v = { leader: g.nm(z.leader), isLeader: p.id === z.leader };
      if (v.isLeader) {
        v.grid = z.grid;
        v.describers = z.describers.map((id) => ({ id, name: g.nm(id), pick: z.picks[id] || null, botRune: g.debug && g.get(id)?.bot ? z.shown[id] : undefined }));
      } else {
        v.myRune = z.shown[p.id];
      }
      return v;
    },
    bot(g, task, b, now) {
      const z = task.g;
      if (b.id !== z.leader || now < task.begunAt + 6000) return false;
      for (const id of z.describers) z.picks[id] = rand() < 0.88 ? z.shown[id] : otherThan(z.grid, z.shown[id]);
      this.check(g, task, now);
      return true;
    },
  },

  // Everyone holds, then releases together when the cue appears.
  hold: {
    limit: 60000,
    begin(g, task) {
      const z = task.g;
      z.side = {};
      shuffle(g.livingMembers(task)).forEach((id, i) => { z.side[id] = i % 2 ? 'right' : 'left'; });
      z.holding = {}; z.released = {}; z.armedAt = null; z.cueAt = null; z.shownCue = {}; z.botAt = {};
    },
    act(g, task, p, a, now) {
      const z = task.g;
      if (a.move === 'down') {
        if (z.released[p.id]) return;
        z.holding[p.id] = true;
        const living = g.livingMembers(task);
        if (!z.armedAt && living.every((id) => z.holding[id])) {
          z.armedAt = now;
          z.cueAt = now + 6000 + rint(6000);
          for (const id of living) {
            z.shownCue[id] = z.cueAt;
            if (g.corrupts(g.get(id), now)) {
              z.shownCue[id] = z.cueAt + 900 + rint(900);
              g.event(now, 'note', `${g.nm(id)}'s cue was corrupted (shown late).`, false);
            }
          }
        }
        return;
      }
      if (a.move === 'up') {
        if (!z.armedAt) { z.holding[p.id] = false; return; } // nothing lost before everyone is holding
        if (z.released[p.id]) return;
        z.released[p.id] = now;
        this.check(g, task, now);
      }
    },
    lost(g, task, q, now) { delete task.g.holding[q.id]; this.check(g, task, now); },
    tick(g, task, now) { if (task.g.cueAt && now > task.g.cueAt + HOLD_WINDOW + 400) this.check(g, task, now, true); },
    check(g, task, now, final = false) {
      const z = task.g;
      if (!z.armedAt) return;
      const living = g.livingMembers(task);
      const broke = new Set();
      for (const id of living) {
        const t = z.released[id];
        if (t != null && t < z.cueAt) broke.add(z.side[id]);
        if (t != null && t > z.cueAt + HOLD_WINDOW) broke.add(z.side[id]);
        if (t == null && final) broke.add(z.side[id]);
      }
      if (broke.size) {
        const sides = [...broke].map((s) => `the ${s} chain (${names(g, living.filter((id) => z.side[id] === s))})`);
        return g.finishCollab(task, false, now, `${sides.join(' and ')} slipped`);
      }
      if (living.every((id) => z.released[id] != null)) g.finishCollab(task, true, now, null);
    },
    view(g, task, p) {
      const z = task.g;
      const living = g.livingMembers(task);
      const sides = { left: [], right: [] };
      for (const id of living) sides[z.side[id]].push(g.nm(id));
      return {
        side: z.side[p.id], sides, armed: !!z.armedAt, cueAt: z.shownCue[p.id] || null,
        holding: living.filter((id) => z.holding[id]).length, total: living.length,
        iHolding: !!z.holding[p.id], iReleased: z.released[p.id] != null,
      };
    },
    bot(g, task, b, now) {
      const z = task.g;
      if (!z.holding[b.id] && !z.released[b.id]) { this.act(g, task, b, { move: 'down' }, now); return true; }
      if (z.cueAt && !z.released[b.id]) {
        if (!z.botAt[b.id]) z.botAt[b.id] = z.shownCue[b.id] + 100 + rint(500);
        if (now >= z.botAt[b.id]) { z.released[b.id] = Math.min(now, z.botAt[b.id] + 300); this.check(g, task, now); return true; }
      }
      return false;
    },
  },

  // Spotters call out a flame's colour; their actors tap the matching one.
  stations: {
    limit: 90000,
    begin(g, task, now) {
      const z = task.g;
      const ids = shuffle(g.livingMembers(task));
      const parts = ids.length >= 4 ? [[ids[0], ids[1]], [ids[2], ids[3]]] : [[ids[0], ...ids.slice(1)]];
      z.parts = parts.map(([spotter, ...actors], i) => ({ n: i + 1, spotter, actors, round: 0, done: false }));
      for (const part of z.parts) this.round(g, part, now);
    },
    round(g, part, now) {
      part.round++;
      part.value = pick(FLAMES);
      part.shown = part.value;
      if (g.corrupts(g.get(part.spotter), now)) {
        part.shown = otherThan(FLAMES, part.value);
        g.event(now, 'note', `${g.nm(part.spotter)}'s flame was corrupted.`, false);
      }
      part.answers = {};
      part.deadline = now + STATION_ROUND_MS;
      part.botAt = now + 2000 + rint(2500);
    },
    partOf(task, id) { return task.g.parts.find((x) => x.spotter === id || x.actors.includes(id)); },
    who(g, part) { return `watchman ${g.nm(part.spotter)}, ${part.actors.length > 1 ? 'keepers' : 'keeper'} ${names(g, part.actors)}`; },
    act(g, task, p, a, now) {
      const part = this.partOf(task, p.id);
      if (!part || part.done) fail('Your part is finished.');
      if (part.spotter === p.id) fail('You are the watchman. Call out the colour.');
      if (part.answers[p.id]) fail('You already answered this round.');
      if (!FLAMES.includes(a.flame)) fail('Pick a colour.');
      let flame = a.flame;
      if (g.corrupts(p, now)) { flame = otherThan(FLAMES, flame); g.event(now, 'note', `${p.name}'s tap was corrupted.`, false); }
      part.answers[p.id] = flame;
      if (flame !== part.value) return g.finishCollab(task, false, now, `fire ${part.n} was lit wrong (${this.who(g, part)})`);
      if (part.actors.every((id) => part.answers[id])) {
        if (part.round >= STATION_ROUNDS) part.done = true; else this.round(g, part, now);
      }
      if (task.g.parts.every((x) => x.done)) g.finishCollab(task, true, now, null);
    },
    lost(g, task, q, now) {
      for (const part of task.g.parts) {
        if (part.spotter === q.id) part.done = true;
        part.actors = part.actors.filter((id) => id !== q.id);
        if (!part.actors.length) part.done = true;
      }
      if (task.g.parts.every((x) => x.done)) g.finishCollab(task, true, now, null);
    },
    tick(g, task, now) {
      for (const part of task.g.parts) {
        if (!part.done && now > part.deadline + 500) return g.finishCollab(task, false, now, `fire ${part.n} was too slow (${this.who(g, part)})`);
      }
    },
    view(g, task, p) {
      const part = this.partOf(task, p.id);
      if (!part) return { watching: true };
      const spotterBot = g.debug && g.get(part.spotter)?.bot;
      return {
        pair: part.n, pairs: task.g.parts.length, round: part.round, rounds: STATION_ROUNDS, done: part.done,
        isSpotter: part.spotter === p.id, spotter: g.nm(part.spotter), actors: part.actors.map((id) => g.nm(id)),
        flame: part.spotter === p.id ? part.shown : undefined,
        answered: !!part.answers[p.id], deadline: part.deadline, flames: FLAMES,
        botCall: !part.done && part.spotter !== p.id && spotterBot ? part.shown : undefined,
      };
    },
    bot(g, task, b, now) {
      const part = this.partOf(task, b.id);
      if (!part || part.done || part.spotter === b.id || part.answers[b.id] || now < part.botAt) return false;
      const spotterBot = g.get(part.spotter)?.bot;
      const flame = (spotterBot || g.debug) && rand() < 0.93 ? part.shown : pick(FLAMES);
      this.act(g, task, b, { flame }, now);
      return true;
    },
  },

  // Everyone secretly gives some of their candles. The total must reach the target.
  tithe: {
    limit: 45000,
    begin(g, task, now) {
      const z = task.g;
      z.tokens = {}; z.given = {};
      for (const id of g.livingMembers(task)) z.tokens[id] = 3 + rint(5);
      z.target = Math.ceil(Object.values(z.tokens).reduce((a, b) => a + b, 0) * 0.8);
      z.botAt = now + 3000 + rint(4000);
    },
    act(g, task, p, a, now) {
      const z = task.g;
      if (z.given[p.id] != null) fail('You already gave.');
      const n = Math.floor(Number(a.amount));
      if (!(n >= 0 && n <= z.tokens[p.id])) fail(`Give between 0 and ${z.tokens[p.id]}.`);
      let given = n;
      if (n > 0 && g.corrupts(p, now)) { given = Math.max(0, n - 1 - rint(2)); g.event(now, 'note', `${p.name}'s gift was corrupted (${n} became ${given}).`, false); }
      z.given[p.id] = given;
      g.event(now, 'note', `${p.name} gave ${given} of ${z.tokens[p.id]} at the tithe.`, false);
      this.check(g, task, now);
    },
    lost(g, task, q, now) {
      const z = task.g;
      if (z.given[q.id] == null) z.target = Math.ceil(g.livingMembers(task).reduce((a, id) => a + z.tokens[id], 0) * 0.8);
      this.check(g, task, now);
    },
    check(g, task, now) {
      const z = task.g;
      const living = g.livingMembers(task);
      if (!living.every((id) => z.given[id] != null)) return;
      const total = Object.values(z.given).reduce((a, b) => a + b, 0);
      g.finishCollab(task, total >= z.target, now, `${total} candles given of the ${z.target} needed`);
    },
    view(g, task, p) {
      const z = task.g;
      const living = g.livingMembers(task);
      return { myTokens: z.tokens[p.id], target: z.target, gave: living.filter((id) => z.given[id] != null).length, total: living.length, myGift: z.given[p.id] ?? null };
    },
    bot(g, task, b, now) {
      const z = task.g;
      if (z.given[b.id] != null || now < z.botAt) return false;
      this.act(g, task, b, { amount: b.team === 'vampires' ? Math.floor(z.tokens[b.id] / 2) : z.tokens[b.id] }, now);
      return true;
    },
  },
};
const GROUP_TYPES = Object.keys(GROUP);

module.exports = { Game, GameError, PRESETS, FIXED, SITE_CODES, SITES_DEFAULT, QR_PREFIX, stageOf, CORRUPT, GROUP, GROUP_TYPES, FLAMES, SIZE_TUNING, SETTINGS };
