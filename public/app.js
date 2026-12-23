'use strict';
// Thirst — phone client.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ITEM_EMOJI = { garlic: '🧄', onion: '🧅', rose: '🌹', bone: '🦴', candle: '🕯️', coin: '🪙', key: '🗝️', apple: '🍎', feather: '🪶' };
const DROP = '<svg class="drop" viewBox="0 0 100 100"><path d="M50 8 C50 8 22 46 22 63 a28 28 0 0 0 56 0 C78 46 50 8 50 8 Z" fill="#a3212a"/></svg>';

const S = {
  sess: null, st: null, es: null, offset: 0,
  taskOpen: false,   // task overlay showing
  scanReply: null,   // last scan result (for empty sites)
  play: null,        // a solo mini-game running locally
  sheet: null,       // open bottom sheet name
  showRole: false,
  seenFeed: 0, seenInbox: 0,
};

const now = () => Date.now() + S.offset;
function mmss(ms) {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
const siteName = (n) => (S.st && S.st.siteNames && S.st.siteNames[n - 1]) || `Site ${n}`;
const cd = (until) => `<span data-cd="${until}">${mmss(until - now())}</span>`;
const nameOf = (id) => (S.st.players.find((p) => p.id === id) || {}).name || '?';

// ---------- session ----------

function loadSess() { try { return JSON.parse(localStorage.getItem('thirst-sess')); } catch { return null; } }
function saveSess(s) { S.sess = s; try { s ? localStorage.setItem('thirst-sess', JSON.stringify(s)) : localStorage.removeItem('thirst-sess'); } catch {} }

const APP_VERSION = document.querySelector('meta[name="app-version"]').content;
function reloadIfOutdated(v) {
  if (!v || v === APP_VERSION || APP_VERSION === '__VERSION__') return false;
  try {
    if (sessionStorage.getItem('thirst-reloaded') === v) return false;
    sessionStorage.setItem('thirst-reloaded', v);
  } catch {}
  location.reload();
  return true;
}

// ---------- network ----------

async function post(path, body) {
  let r;
  try {
    r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('No connection to the game server.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}

async function act(type, extra = {}, quiet = false) {
  try {
    const j = await post('/api/action', { game: S.sess.game, secret: S.sess.secret, type, ...extra });
    if (j.message && !quiet) toast(j.message, 'good');
    return j;
  } catch (e) {
    if (!quiet) toast(e.message, 'error');
    return null;
  }
}

function connect() {
  if (S.es) S.es.close();
  S.es = null;
  S.st = null;
  if (!S.sess) return render();
  const q = `game=${encodeURIComponent(S.sess.game)}&secret=${encodeURIComponent(S.sess.secret)}`;
  const es = new EventSource('/api/stream?' + q);
  S.es = es;
  es.onopen = () => setConn(true);
  es.onerror = () => setConn(false);
  es.onmessage = (e) => {
    const st = JSON.parse(e.data);
    if (reloadIfOutdated(st.version)) return;
    S.offset = st.now - Date.now();
    const first = !S.st;
    const prev = S.st;
    S.st = st;
    setConn(true);
    handleNews(st, first);
    if (prev && prev.me.alive && !st.me.alive && st.phase === 'running') { buzz([400, 100, 400]); closeAll(); }
    if (prev && prev.phase !== st.phase) { closeAll(); if (st.phase === 'running') buzz([200]); }
    render();
    if (S.taskOpen) renderTask();
    if (S.sheet) renderSheet();
  };
  es.addEventListener('gone', () => {
    es.close();
    S.es = null;
    saveSess(null);
    S.st = null;
    toast('That game is no longer on the server. It ended, or the server restarted.', 'error');
    render();
  });
  render();
}

function setConn(ok) {
  $('#conn').className = 'conn ' + (ok ? 'ok' : 'bad');
  clearTimeout(S.connTimer);
  if (ok) { $('#reconnect')?.remove(); return; }
  S.connTimer = setTimeout(() => {
    if ($('#reconnect') || !S.sess) return;
    document.body.insertAdjacentHTML('beforeend', '<div id="reconnect" class="reconnect">Reconnecting to the game…</div>');
  }, 3000);
}

// Public news and private messages pop up as toasts.
function handleNews(st, first) {
  const feed = st.feed || [];
  const inbox = st.inbox || [];
  const maxF = feed.reduce((m, e) => Math.max(m, e.id), 0);
  const maxI = inbox.reduce((m, e) => Math.max(m, e.id), 0);
  if (first || st.phase === 'lobby') { S.seenFeed = maxF; S.seenInbox = maxI; return; }
  for (const e of feed) {
    if (e.id <= S.seenFeed) continue;
    if (e.kind === 'death') { toast('☠ ' + e.text, 'death'); buzz([300, 80, 300]); }
    else if (e.kind === 'bell') { toast('🔔 ' + e.text, 'good'); buzz([120, 80, 120, 80, 120]); }
    else if (e.kind === 'fail' || e.kind === 'expired') toast(e.text, 'error');
    else if (e.kind === 'collab' || e.kind === 'collabdone') toast(e.text, 'info');
  }
  // Private messages: a plain pop-up that gives nothing away; the text is behind the role tap.
  if (inbox.some((e) => e.id > S.seenInbox)) {
    if (S.showRole) render(); else toast('You have a private message. Tap your role to read it.', 'info');
    buzz([60]);
  }
  S.seenFeed = Math.max(S.seenFeed, maxF);
  S.seenInbox = Math.max(S.seenInbox, maxI);
}

function buzz(p) { try { navigator.vibrate?.(p); } catch {} }

function toast(text, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'death' ? 7000 : 4500);
}

function closeAll() {
  closeTask(); closeSheet(); closeScanner();
}

// ---------- main rendering ----------

function render() {
  const app = $('#app');
  const focus = document.activeElement && document.activeElement.id && app.contains(document.activeElement)
    ? { id: document.activeElement.id, value: document.activeElement.value, pos: document.activeElement.selectionStart } : null;
  const st = S.st;
  let html;
  if (!S.sess) html = viewStart();
  else if (!st) html = '<div class="title"><p class="muted">Lighting the candles…</p></div>';
  else if (st.phase === 'lobby') html = viewLobby(st);
  else if (st.phase === 'over') html = viewOver(st);
  else if (st.spectator) html = viewSpectator(st);
  else if (!st.me.briefed) html = viewBriefing(st);
  else html = viewHome(st);
  app.innerHTML = html;
  if (focus) {
    const el = document.getElementById(focus.id);
    if (el) { el.value = focus.value; el.focus(); try { el.setSelectionRange(focus.pos, focus.pos); } catch {} }
  }
  if (st && st.phase === 'lobby') drawInvite();
}

function viewStart() {
  const m = location.pathname.match(/\/join\/(\d{4})/);
  const code = m ? m[1] : '';
  return `
  <div class="title">${DROP}<h1>Thirst</h1><div class="tag">One of you is not human</div></div>
  <div class="card">
    <label for="name">Your name</label>
    <input id="name" maxlength="20" autocomplete="off" value="${esc(localStorage.getItem('thirst-name') || '')}">
    <label for="code">Game code</label>
    <input id="code" inputmode="numeric" maxlength="4" value="${esc(code)}" placeholder="4 digits">
    <div style="height:12px"></div>
    <button data-act="join">Join game</button>
    <button class="ghost" data-act="create">Host a new game</button>
  </div>`;
}

function viewLobby(st) {
  const host = st.isHost;
  const sites = st.siteNames.map((nm, i) => `<div><label>Site ${i + 1}</label><input id="sn-${i + 1}" data-sitename="${i + 1}" maxlength="24" value="${esc(nm)}" placeholder="Site ${i + 1}"${host ? '' : ' disabled'}></div>`).join('');
  return `
  <div class="title" style="padding-top:20px">${DROP}<h1 style="font-size:38px">Thirst</h1></div>
  <div class="card center">
    <div class="small muted">Game code</div>
    <div class="code">${esc(st.game)}</div>
    <div class="invite-qr" id="invite"></div>
  </div>
  <div class="card">
    <h3 style="margin-top:0;color:var(--muted)">Players (${st.players.length})</h3>
    <ul class="list">${st.players.map((p) => `<li><span>${esc(p.name)}${p.host ? ' <span class="chip">host</span>' : ''}${p.bot ? ' <span class="chip">bot</span>' : ''}</span>${host && !p.host ? `<button class="small ghost" data-act="kick" data-id="${p.id}">Remove</button>` : ''}</li>`).join('')}</ul>
    <p class="small muted">Needs at least ${st.minPlayers} players. 6–9 is best.</p>
  </div>
  <div class="card">
    <label for="preset">Length</label>
    <select id="preset" data-opt="preset"${host ? '' : ' disabled'}>${st.presets.map((p) => `<option value="${p.key}"${p.key === st.preset ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
    <label for="square">Town square (where the bell calls people)</label>
    <select id="square" data-opt="townSquare"${host ? '' : ' disabled'}>${st.siteNames.map((_, i) => `<option value="${i + 1}"${i + 1 === st.townSquare ? ' selected' : ''}>${esc(siteName(i + 1))}</option>`).join('')}</select>
    <h3 style="color:var(--muted)">Sites</h3>
    <p class="small muted">${host ? 'Name each site after where its card is. These are the same QR cards as False Colours.' : 'Where each site is.'}</p>
    <div class="grid2">${sites}</div>
  </div>
  ${host ? `
  <div class="card">
    <label class="check"><input type="checkbox" data-act="debug" ${st.debug ? 'checked' : ''}> Debug mode (bots, fake scans)</label>
    ${st.debug ? `
      <label class="check"><input type="checkbox" data-act="fast" ${st.fast ? 'checked' : ''}> Fast timers (everything ×4 quicker)</label>
      <div style="height:8px"></div><button class="ghost" data-act="addBot">Add a bot</button>` : ''}
    <button class="ghost" data-act="cards">Print QR cards</button>
    <div style="height:6px"></div>
    <button class="big" data-act="start">Start the night</button>
  </div>` : '<p class="center muted">Waiting for the host to start…</p>'}
  <button class="ghost" data-act="leave">Leave game</button>`;
}

function drawInvite() {
  const el = $('#invite');
  if (!el || !window.qrcode) return;
  const q = qrcode(0, 'M');
  q.addData(`${location.origin}/join/${S.st.game}`);
  q.make();
  el.innerHTML = q.createSvgTag({ scalable: true, margin: 0 });
}

const ROLE_TEXT = {
  human: 'Keep the town alive. Do tasks to hold back the doom meter, and find the vampire before it spreads.',
  hunter: 'You start with a stake. Use it on someone you are sure is a vampire. If they were innocent, you die too.',
  priest: 'If someone tells you they were bitten, bless them before they turn to cure them.',
  vampire: 'Turn humans when your cooldown is ready, leech someone when the thirst rises, and quietly let the town fall. Your thirst never stops rising.',
};

function viewBriefing(st) {
  const me = st.me;
  const vamp = me.team === 'vampires';
  return `
  <div class="title" style="padding-top:30px"><div class="tag">Your role</div></div>
  <div class="card ${vamp ? 'blood' : ''} center">
    <h1 style="font-size:40px;margin:10px 0">${vamp ? 'Vampire' : esc(me.roleName)}</h1>
    <p>${ROLE_TEXT[vamp ? 'vampire' : me.role]}</p>
    ${me.stakes ? `<p><b>You hold ${me.stakes} stake.</b></p>` : ''}
  </div>
  <p class="center muted small">Keep your screen hidden. Your role is always available later, behind a tap.</p>
  <button class="big" data-act="briefed">Got it</button>`;
}

function tempHtml(p) {
  if (p.temp == null) return '';
  return `<span class="temp${p.temp < 36.2 ? ' cold' : ''}">${p.temp.toFixed(1)}°</span>`;
}

function taskRows(st, showDoer = false) {
  if (!st.tasks.length) return '<p class="muted small">No tasks right now.</p>';
  return `<ul class="list tasks">${st.tasks.map((t) => `<li>
    <span><span class="where">${esc(siteName(t.site))}</span> ${t.kind === 'collab' ? `<span class="chip group">group ${t.people}/4</span>` : ''}${t.garlic ? ' <span class="chip garlic">🧄 garlic</span>' : ''}${t.busy ? ' <span class="chip busy">in progress</span>' : ''}
    <br><span class="small muted">${esc(t.name)}${showDoer && t.doer ? ` · ${esc(t.doer)}` : ''}</span></span>
    <span class="mono small">${cd(t.expiresAt)}</span></li>`).join('')}</ul>`;
}

function feedRows(list, startedAt) {
  return `<ul class="feed">${list.slice().reverse().map((e) => `<li class="${e.kind === 'death' ? 'death' : ''}${e.to ? ' private' : ''}"><span class="t">${mmss(e.t)}</span>${esc(e.text)}</li>`).join('')}</ul>`;
}

function doomHtml(st) {
  const pct = Math.min(100, Math.round(st.doom / st.doomMax * 100));
  return `<div class="doom"><div class="lbl"><span>Doom</span><span>${st.doom} / ${st.doomMax}</span></div><div class="bar"><div style="width:${pct}%"></div></div></div>`;
}

function viewHome(st) {
  const me = st.me;
  const vamp = me.team === 'vampires';
  const t = now();
  // Secret alerts only show behind the role tap, so a glance at the screen gives nothing away.
  let alert = '';
  if (S.showRole && vamp && me.leech) {
    alert = `<div class="card blood thirst-banner">
      <b>The thirst rises.</b> ${me.leech.holding ? 'Keep holding…' : `Leech someone within ${cd(me.leech.endsAt)}.`}
      <div style="height:8px"></div><button class="danger" data-act="leechPick">Leech</button></div>`;
  }
  if (S.showRole && me.bitten) {
    alert += `<div class="card blood"><b>You have been bitten.</b> You turn in ${cd(me.bitten.turnsAt)} unless the Priest blesses you.</div>`;
  }
  const playerRows = st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}">
    <span class="nm">${esc(p.name)}${p.id === me.id ? ' <span class="chip">you</span>' : ''}${p.role ? ` <span class="small muted">${esc(p.role)}</span>` : ''}</span>
    ${p.alive ? tempHtml(p) : ''}</li>`).join('');
  const debug = st.debug && st.isHost ? viewDebug(st) : '';
  return `
  <div class="topbar">
    <div><div class="small muted">${esc(st.presetLabel)}</div><div class="who">${esc(me.name)}</div></div>
    <div class="small muted" style="text-align:right">Night time<br><span class="mono" data-up="${st.startedAt}">${mmss(t - st.startedAt)}</span></div>
  </div>
  ${doomHtml(st)}
  ${alert}
  <button class="big" data-act="scan">Scan a site</button>
  ${roleCard(st)}
  <div class="card dark"><h3 style="margin-top:0">Tasks</h3>${taskRows(st)}</div>
  <div class="card dark"><h3 style="margin-top:0">Townsfolk</h3><ul class="list">${playerRows}</ul>
    <p class="small muted">Body temperature updates live.</p></div>
  <button class="ghost" data-act="bell" ${t < me.bellReadyAt ? 'disabled' : ''}>🔔 Ring the town bell</button>
  <div class="card dark"><h3 style="margin-top:0">News</h3>${feedRows(st.feed.slice(-30))}</div>
  ${debug}`;
}

function roleCard(st) {
  const me = st.me;
  if (!S.showRole) {
    return `<div class="card dark secret-toggle" data-act="toggleRole">Tap to show your role, actions and private messages</div>`;
  }
  const vamp = me.team === 'vampires';
  const t = now();
  let body = '';
  if (vamp) {
    body += `<p><b>Thirst:</b> ${me.thirst}% · ${esc(me.stageName)}${me.paused ? ` · held back for ${cd(me.paused)}` : ''}</p>
      <div class="meter"><div style="width:${me.thirst}%"></div></div>`;
    if (me.fellows.length) body += `<p class="small">Fellow vampires: ${esc(me.fellows.join(', '))}</p>`;
    if (me.sire) body += `<p class="small">Your sire: ${esc(me.sire)}</p>`;
    body += t >= me.turnReadyAt
      ? '<button class="danger" data-act="pick" data-kind="bite">Turn someone</button>'
      : `<p class="small">You can turn someone in ${cd(me.turnReadyAt)}.</p>`;
    body += '<p class="small muted">You can\'t do garlic tasks. Leech events only come privately.</p>';
  } else {
    body += `<p class="small">${ROLE_TEXT[me.role]}</p>`;
    if (me.role === 'priest') {
      body += t >= (me.priestReadyAt || 0)
        ? '<button data-act="pick" data-kind="cure">Bless someone</button>'
        : `<p class="small">You can bless again in ${cd(me.priestReadyAt)}.</p>`;
    }
  }
  if (me.stakes > 0) body += `<p><b>Stakes:</b> ${me.stakes}</p><button class="${vamp ? 'ghost' : ''}" data-act="pick" data-kind="stake">Use a stake</button>`;
  else body += '<p class="small muted">You have no stake.</p>';
  const inbox = (st.inbox || []).slice(-8);
  if (inbox.length) body += `<h3 style="color:inherit;opacity:.7">Private messages</h3>${feedRows(inbox)}`;
  return `<div class="card ${vamp ? 'blood' : ''}">
    <div class="row"><h2 style="margin:0">${vamp ? 'Vampire' : esc(me.roleName)}</h2><button class="small ghost" style="flex:0" data-act="toggleRole">Hide</button></div>
    ${body}</div>`;
}

function viewDebug(st) {
  const sites = Array.from({ length: 10 }, (_, i) => `<button class="small ghost" data-act="dscan" data-site="${i + 1}">${i + 1}</button>`).join(' ');
  const rows = st.players.map((p) => `<li><span>${esc(p.name)} <span class="small muted">${esc(p.role || '')}${p.thirst != null ? ` · thirst ${p.thirst}%` : ''}${p.bitten ? ' · bitten' : ''}${p.stakes ? ` · ${p.stakes} stake` : ''}</span></span></li>`).join('');
  return `<div class="card dark"><h3 style="margin-top:0">Debug</h3>
    <p class="small muted">Pretend to scan a site:</p><div>${sites}</div>
    <ul class="list" style="margin-top:10px">${rows}</ul>
    <h3>Tasks (with who's on them)</h3>${taskRows(st, true)}
    <h3>Full timeline</h3>${feedRows((st.events || []).slice(-40))}</div>`;
}

function viewSpectator(st) {
  const rows = st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}"><span class="nm">${esc(p.name)} <span class="small muted">${esc(p.role || '')}${p.thirst != null ? ` · thirst ${p.thirst}%` : ''}${p.bitten ? ` · bitten by ${esc(p.bitten.by)}` : ''}${p.stakes ? ` · ${p.stakes} stake` : ''}</span></span>${p.alive ? tempHtml(p) : ''}</li>`).join('');
  return `
  <div class="over-head"><h2>You are dead</h2><p class="muted">Spectating. You can see everything. Don't tell the living.</p></div>
  ${doomHtml(st)}
  <div class="card dark"><h3 style="margin-top:0">Everyone</h3><ul class="list">${rows}</ul></div>
  <div class="card dark"><h3 style="margin-top:0">Tasks</h3>${taskRows(st, true)}</div>
  <div class="card dark"><h3 style="margin-top:0">Everything that has happened</h3>${feedRows(st.events || [])}</div>`;
}

function viewOver(st) {
  const r = st.result || {};
  const v = r.winner === 'vampires';
  const rows = st.players.map((p) => `<li class="${p.alive ? '' : 'dead'}"><span class="nm">${esc(p.name)}</span><span class="small">${esc(p.role || '')}${p.alive ? '' : ' · dead'}</span></li>`).join('');
  return `
  <div class="over-head"><div class="small muted">The night is over</div><h1 class="${v ? 'v' : ''}">${v ? 'The vampires win' : 'The humans win'}</h1><p>${esc(r.text || '')}</p></div>
  <div class="card"><h3 style="margin-top:0;color:var(--muted)">Who was who</h3><ul class="list">${rows}</ul>
    <p class="small muted">Doom: ${st.doom} / ${st.doomMax}</p></div>
  <div class="card dark"><h3 style="margin-top:0">The whole night, in order</h3>${feedRows(st.timeline || [])}</div>
  ${st.isHost ? '<button data-act="lobby">Back to the lobby</button>' : '<p class="center muted">The host can start another game.</p>'}
  <button class="ghost" data-act="leave">Leave game</button>`;
}

// ---------- sheets (pickers, print cards) ----------

function openSheet(name) { S.sheet = name; $('#sheet').hidden = false; renderSheet(); }
function closeSheet() { S.sheet = null; const el = $('#sheet'); el.hidden = true; el.innerHTML = ''; }

const PICK = {
  leech: { title: 'Leech whom?', note: 'Hold for the whole time. Your task inputs freeze while you hold.', act: 'leechTarget' },
  bite: { title: 'Turn whom?', note: 'Only they will know they were bitten, not by whom. They turn when the bite takes hold.', act: 'biteTarget' },
  cure: { title: 'Bless whom?', note: 'If they were bitten, the bite is cured.', act: 'cureTarget' },
  stake: { title: 'Stake whom?', note: 'If they are not a vampire or bitten, you die too.', act: 'stakeTarget' },
};

function renderSheet() {
  const el = $('#sheet');
  const st = S.st;
  if (!st) return closeSheet();
  if (S.sheet === 'cards') return;
  if (S.sheet === 'hold') return renderHold();
  const cfg = PICK[S.sheet];
  if (!cfg || st.phase !== 'running' || !st.me.alive) return closeSheet();
  const me = st.me;
  const targets = st.players.filter((p) => p.alive && p.id !== me.id && !(S.sheet === 'leech' && p.id === me.lastLeechTarget));
  el.innerHTML = `<div class="sheet"><h2>${cfg.title}</h2><p class="muted small">${cfg.note}</p>
    <div class="pick-list">${targets.map((p) => `<button class="ghost" data-act="${cfg.act}" data-id="${p.id}"><span>${esc(p.name)}</span>${tempHtml(p)}</button>`).join('')}</div>
    <div style="height:10px"></div><button data-act="closeSheet">Cancel</button></div>`;
}

// The leech press-and-hold.
function renderHold() {
  const st = S.st;
  const me = st.me;
  if (!me.leech && !S.hold?.done) { closeSheet(); return; }
  if (S.hold && S.hold.drawn) return; // keep the running hold intact
  S.hold = S.hold || {};
  S.hold.drawn = true;
  const C = 2 * Math.PI * 88;
  $('#sheet').innerHTML = `<div class="sheet task-screen"><h2>Leech ${esc(nameOf(S.hold.target))}</h2>
    <p class="muted">Press and hold for ${Math.round(st.leechHold / 1000)} seconds.</p>
    <div class="hold-btn" id="holdbtn"><svg viewBox="0 0 200 200"><circle id="ring" cx="100" cy="100" r="88" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg><span id="holdtxt">Hold</span></div>
    <p class="small muted">Thirst event ends in ${cd(me.leech.endsAt)}</p>
    <button class="ghost" data-act="closeSheet">Cancel</button></div>`;
  const btn = $('#holdbtn');
  const ring = $('#ring');
  const total = st.leechHold;
  let raf = null;
  const stop = (cancel) => {
    cancelAnimationFrame(raf);
    btn.classList.remove('holding');
    if (cancel && S.hold.start && !S.hold.done) { act('leechCancel', {}, true); $('#holdtxt').textContent = 'Hold'; ring.style.strokeDashoffset = C; toast('You let go too early.', 'error'); }
    S.hold.start = 0;
  };
  btn.addEventListener('pointerdown', async (e) => {
    e.preventDefault();
    if (S.hold.start || S.hold.done) return;
    S.hold.start = performance.now();
    btn.classList.add('holding');
    $('#holdtxt').textContent = 'Holding…';
    act('leechStart', { target: S.hold.target }).then((j) => { if (!j) stop(false); });
    const step = () => {
      if (!S.hold.start) return;
      const p = Math.min(1, (performance.now() - S.hold.start) / total);
      ring.style.strokeDashoffset = C * (1 - p);
      if (p >= 1) {
        S.hold.done = true;
        stop(false);
        act('leechEnd').then((j) => { if (j) { buzz([60]); } S.hold = null; closeSheet(); });
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, () => { if (S.hold && S.hold.start) stop(true); });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}

function openCards() {
  post('/api/cards', { game: S.sess.game, secret: S.sess.secret }).then((c) => {
    const qr = (txt) => { const q = qrcode(0, 'M'); q.addData(txt); q.make(); return q.createSvgTag({ scalable: true, margin: 2 }); };
    S.sheet = 'cards';
    const el = $('#sheet');
    el.hidden = false;
    el.innerHTML = `<div class="sheet"><div class="no-print"><h2>QR cards</h2>
      <p class="muted small">These are the same codes as False Colours. If you already printed those, you don't need to print again.</p>
      <button data-act="print">Print</button><button class="ghost" data-act="closeSheet">Close</button></div>
      <div class="print-grid">${c.sites.map((s) => `<div class="print-card"><div class="t">Site ${s.n}</div>${qr(c.prefix + s.code)}</div>`).join('')}</div></div>`;
  }).catch((e) => toast(e.message, 'error'));
}

// ---------- scanner ----------

function openScanner() {
  const ov = $('#scanner');
  ov.hidden = false;
  ov.innerHTML = `<div class="sheet"><h2>Scan a site</h2><div id="reader"></div><div style="height:12px"></div><button class="ghost" data-act="closeScan">Cancel</button></div>`;
  if (!window.Html5Qrcode) { $('#reader').innerHTML = '<p class="muted center" style="padding:40px 10px">The camera scanner failed to load. Check your connection and try again.</p>'; return; }
  S.scanner = new Html5Qrcode('reader', { verbose: false });
  S.scanner.start({ facingMode: 'environment' }, { fps: 12, qrbox: { width: 230, height: 230 } }, (txt) => submitScan(txt), () => {})
    .catch(() => { $('#reader').innerHTML = '<p class="muted center" style="padding:40px 10px">Couldn\'t open the camera. Allow camera access and try again.</p>'; S.scanner = null; });
}
async function closeScanner() {
  const sc = S.scanner;
  S.scanner = null;
  if (sc) { try { await sc.stop(); } catch {} try { sc.clear(); } catch {} }
  const ov = $('#scanner');
  ov.hidden = true; ov.innerHTML = '';
}
async function submitScan(txt) {
  if (S.scanBusy || !String(txt).trim()) return;
  S.scanBusy = true;
  buzz([40]);
  await closeScanner();
  const j = await act('scan', { code: txt });
  S.scanBusy = false;
  if (j && j.reply) openTask(j.reply);
}

// ---------- task screens ----------

function openTask(reply) {
  S.taskOpen = true;
  S.scanReply = reply;
  S.play = null;
  $('#task').hidden = false;
  renderTask();
}
function closeTask() {
  if (S.play && S.play.timer) clearInterval(S.play.timer);
  S.taskOpen = false; S.play = null; S.scanReply = null;
  const el = $('#task'); el.hidden = true; el.innerHTML = '';
}

function renderTask() {
  const el = $('#task');
  const st = S.st;
  if (!st || st.phase !== 'running' || !st.me.alive) return closeTask();
  if (S.play && !S.play.result) return; // a mini-game is running: don't redraw it
  if (S.play && S.play.result) {
    const ok = S.play.result.ok;
    el.innerHTML = `<div class="sheet task-screen"><div class="where">${esc(S.play.siteName)}</div>
      <div class="result-big ${ok ? 'ok' : 'bad'}">${ok ? 'Done' : 'Failed'}</div>
      <p class="muted">${ok ? 'The town holds a little longer.' : 'Everyone has been told.'}</p>
      <button data-act="closeTask">Close</button></div>`;
    return;
  }
  const t = st.task;
  const r = S.scanReply;
  if (!t) {
    if (r && r.empty) {
      el.innerHTML = `<div class="sheet task-screen"><div class="where">${esc(r.name)}</div><h2 style="margin-top:20px">Nothing here</h2><p class="muted">There is no task at this site right now.</p><button data-act="closeTask">Close</button></div>`;
    } else if (r && r.taskId && !S.taskSeen) {
      el.innerHTML = '<div class="sheet task-screen"><p class="muted">Opening…</p></div>';
      S.taskSeen = true;
    } else {
      el.innerHTML = `<div class="sheet task-screen"><h2 style="margin-top:20px">The task has ended</h2><p class="muted">Check the news for how it went.</p><button data-act="closeTask">Close</button></div>`;
    }
    return;
  }
  S.taskSeen = false;
  const head = `<div class="where">${esc(t.siteName)}</div><h2>${esc(t.name)}</h2>`;
  if (t.kind === 'solo' && t.role === 'watcher') {
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p>You are watching <b>${esc(t.doer)}</b>.</p><p class="muted small">Only they act. If they fail, only they are named.</p>
      <p class="muted">${t.started ? 'In progress…' : 'Not started yet.'}</p>
      <button class="ghost" data-act="leaveTask">Stop watching</button></div>`;
    return;
  }
  if (t.kind === 'solo') {
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p class="muted">${TASK_HELP[t.type] || ''}</p>
      ${t.watchers.length ? `<p class="small">Watching: ${esc(t.watchers.join(', '))}</p>` : ''}
      <p class="small muted">Once you start, leaving counts as a failure.</p>
      <button class="big" data-act="startSolo">Start</button>
      <button class="ghost" data-act="leaveTask">Leave</button></div>`;
    return;
  }
  // Group task: silent ordering.
  if (!t.begunAt) {
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p class="muted">${TASK_HELP.ordering}</p>
      <div class="card dark"><b>${t.members.length} / ${t.max}</b> here: ${esc(t.members.join(', '))}</div>
      <p class="small muted">Needs ${t.min}–${t.max}. Expires in ${cd(t.expiresAt)}.</p>
      <button class="big" data-act="beginGroup" ${t.members.length < t.min ? 'disabled' : ''}>Begin</button>
      <button class="ghost" data-act="leaveTask">Leave</button></div>`;
    return;
  }
  el.innerHTML = `<div class="sheet task-screen">${head}
    <p class="muted small">No talking. Tap when you think yours is the lowest number left.</p>
    <div class="big-num">${t.myNumber}</div>
    <button class="big" data-act="playGroup" ${t.iPlayed ? 'disabled' : ''}>${t.iPlayed ? 'Played' : 'Play'}</button>
    <p class="small">Played: ${esc(t.played.join(', ') || 'nobody yet')}</p>
    <p class="small muted">Spare lives: ${Math.max(0, t.lives)} · ${cd(t.endsAt)} left</p>
    ${t.mistakes.length ? `<p class="small red">Out of order: ${esc(t.mistakes.join('; '))}</p>` : ''}</div>`;
}

const TASK_HELP = {
  runes: 'Four runes will flash for 3 seconds. Then tap them in the same order.',
  candles: 'Candles will flash for a moment. Count how many were lit.',
  lamps: 'Light the lamps from 1 to 9 as fast as you can. One wrong tap fails it.',
  well: 'Stop the bucket inside the marked band. The water is icy.',
  garlic: 'Tap every bulb of garlic, and nothing else, then tap Done.',
  ordering: 'Everyone gets a secret number. Without talking, each of you taps Play when you think yours is the lowest left.',
};

async function startSolo() {
  const t = S.st.task;
  const j = await act('startSolo');
  if (!j || !j.reply) return;
  S.play = { type: t.type, puzzle: j.reply.puzzle, siteName: t.siteName, garlic: t.garlic, startedAt: performance.now() };
  GAMES[t.type](S.play);
}

async function submitSolo(answer) {
  const p = S.play;
  if (!p || p.sent) return;
  p.sent = true;
  if (p.timer) clearInterval(p.timer);
  const j = await act('submitSolo', { answer }, true);
  if (!S.play) return;
  S.play.result = { ok: !!(j && j.reply && j.reply.ok) };
  buzz(S.play.result.ok ? [60] : [200, 60, 200]);
  renderTask();
}

function timerBar(p, limit, onEnd) {
  const start = performance.now();
  p.timer = setInterval(() => {
    const left = 1 - (performance.now() - start) / limit;
    const bar = $('#tbar');
    if (bar) bar.style.width = Math.max(0, left * 100) + '%';
    if (left <= 0) { clearInterval(p.timer); onEnd(); }
  }, 50);
}

const GAMES = {
  runes(p) {
    const el = $('#task');
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Remember</div><div class="runes-show">${p.puzzle.seq.join(' ')}</div></div>`;
    setTimeout(() => {
      if (S.play !== p) return;
      p.picked = [];
      const draw = () => {
        el.innerHTML = `<div class="sheet task-screen"><div class="where">Tap them in order</div>
          <div class="picked">${p.picked.join(' ') || '&nbsp;'}</div>
          <div class="cells c4">${p.puzzle.symbols.map((s) => `<button class="cell rune" data-rune="${s}">${s}</button>`).join('')}</div></div>`;
        el.querySelectorAll('[data-rune]').forEach((b) => b.addEventListener('click', () => {
          if (p.sent) return;
          p.picked.push(b.dataset.rune);
          if (p.picked.length >= 4) submitSolo(p.picked); else draw();
        }));
      };
      draw();
    }, p.puzzle.showMs);
  },
  candles(p) {
    const el = $('#task');
    const lit = new Set(p.puzzle.cells);
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Count the lit candles</div>
      <div class="cells c5">${Array.from({ length: 25 }, (_, i) => `<div class="cell ${lit.has(i) ? 'lit' : ''}">${lit.has(i) ? '🕯️' : ''}</div>`).join('')}</div></div>`;
    setTimeout(() => {
      if (S.play !== p) return;
      el.innerHTML = `<div class="sheet task-screen"><div class="where">How many were lit?</div>
        <div class="cells c4" style="margin-top:40px">${p.puzzle.options.map((n) => `<button class="cell" data-n="${n}">${n}</button>`).join('')}</div></div>`;
      el.querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => submitSolo(Number(b.dataset.n))));
    }, p.puzzle.showMs);
  },
  lamps(p) {
    const el = $('#task');
    const seq = [];
    const start = performance.now();
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Light them 1 to 9</div>
      <div class="timer-bar"><div id="tbar" style="width:100%"></div></div>
      <div class="cells c3">${p.puzzle.layout.map((n) => `<button class="cell" data-lamp="${n}" style="font-size:34px">${n}</button>`).join('')}</div></div>`;
    el.querySelectorAll('[data-lamp]').forEach((b) => b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (p.sent || b.classList.contains('on')) return;
      const n = Number(b.dataset.lamp);
      seq.push(n);
      b.classList.add('on');
      b.textContent = '🔥';
      if (n !== seq.length) return submitSolo({ seq, ms: performance.now() - start });
      if (seq.length === 9) submitSolo({ seq, ms: performance.now() - start });
    }));
    timerBar(p, p.puzzle.limitMs, () => submitSolo({ seq, ms: p.puzzle.limitMs + 5000 }));
  },
  well(p) {
    const el = $('#task');
    const z = p.puzzle.zone;
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Stop the bucket in the band</div>
      <div class="well"><div class="zone" style="bottom:${z * 100}%;height:14%"></div><div class="bucket" id="bucket" style="bottom:0"></div></div>
      <button class="big" id="stopbtn">Stop</button></div>`;
    const start = performance.now();
    let pos = 0;
    const step = () => {
      if (p.sent || S.play !== p) return;
      pos = Math.min(1, (performance.now() - start) / 1000 * p.puzzle.speed);
      const b = $('#bucket');
      if (b) b.style.bottom = `calc(${pos * 100}% - ${pos * 14}px)`;
      if (pos >= 1) return submitSolo(1);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    $('#stopbtn').addEventListener('pointerdown', (e) => { e.preventDefault(); submitSolo(pos); });
  },
  garlic(p) {
    const el = $('#task');
    const vamp = S.st.me.team === 'vampires';
    const picked = new Set();
    const start = performance.now();
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Tap all the garlic</div>
      <div class="timer-bar"><div id="tbar" style="width:100%"></div></div>
      <div class="cells c4">${p.puzzle.cells.map((c, i) => `<button class="cell ${vamp && c === 'garlic' ? 'off' : ''}" data-i="${i}" ${vamp && c === 'garlic' ? 'disabled' : ''}>${ITEM_EMOJI[c] || '?'}</button>`).join('')}</div>
      <button id="donebtn">Done</button></div>`;
    el.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => {
      if (p.sent) return;
      const i = Number(b.dataset.i);
      if (picked.has(i)) { picked.delete(i); b.classList.remove('on'); } else { picked.add(i); b.classList.add('on'); }
    }));
    $('#donebtn').addEventListener('click', () => submitSolo({ picked: [...picked], ms: performance.now() - start }));
    timerBar(p, p.puzzle.limitMs, () => submitSolo({ picked: [...picked], ms: p.puzzle.limitMs + 5000 }));
  },
};

// ---------- clicks ----------

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || b.tagName === 'INPUT' || b.tagName === 'SELECT') return;
  const a = b.dataset.act;
  switch (a) {
    case 'create': case 'join': {
      const name = $('#name').value.trim();
      if (!name) return toast('Enter your name first.', 'error');
      localStorage.setItem('thirst-name', name);
      try {
        const j = a === 'create' ? await post('/api/create', { name }) : await post('/api/join', { name, game: $('#code').value.trim() });
        history.replaceState(null, '', '/');
        saveSess({ game: j.game, secret: j.secret });
        connect();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    case 'leave': saveSess(null); closeAll(); return connect();
    case 'kick': return act('kick', { id: b.dataset.id });
    case 'addBot': return act('addBot');
    case 'start': return act('start');
    case 'lobby': return act('lobby');
    case 'cards': return openCards();
    case 'print': return window.print();
    case 'briefed': return act('briefed');
    case 'toggleRole': S.showRole = !S.showRole; return render();
    case 'scan': return openScanner();
    case 'closeScan': return closeScanner();
    case 'dscan': { const j = await act('debugScan', { site: Number(b.dataset.site) }); if (j && j.reply) openTask(j.reply); return; }
    case 'closeTask': return closeTask();
    case 'leaveTask': await act('leaveTask'); return closeTask();
    case 'startSolo': return startSolo();
    case 'beginGroup': return act('beginGroup');
    case 'playGroup': buzz([30]); return act('playGroup');
    case 'bell': return act('bell');
    case 'closeSheet': if (S.hold && S.hold.start) act('leechCancel', {}, true); S.hold = null; return closeSheet();
    case 'leechPick': return openSheet('leech');
    case 'pick': return openSheet(b.dataset.kind);
    case 'leechTarget': S.hold = { target: b.dataset.id }; S.sheet = 'hold'; return renderSheet();
    case 'biteTarget': if (confirm(`Bite ${nameOf(b.dataset.id)}?`)) { await act('bite', { target: b.dataset.id }); closeSheet(); } return;
    case 'cureTarget': await act('cure', { target: b.dataset.id }); return closeSheet();
    case 'stakeTarget': if (confirm(`Stake ${nameOf(b.dataset.id)}? If they are innocent, you die too.`)) { await act('stake', { target: b.dataset.id }); closeSheet(); } return;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.sitename) return act('siteName', { site: Number(el.dataset.sitename), name: el.value });
  if (el.dataset.opt) return act('options', { [el.dataset.opt]: el.value });
  if (el.dataset.act === 'debug') return act('debug', { on: el.checked });
  if (el.dataset.act === 'fast') return act('options', { fast: el.checked });
});

// Live countdowns.
setInterval(() => {
  document.querySelectorAll('[data-cd]').forEach((el) => { el.textContent = mmss(Number(el.dataset.cd) - now()); });
  document.querySelectorAll('[data-up]').forEach((el) => { el.textContent = mmss(now() - Number(el.dataset.up)); });
}, 500);

// Keep a free Render server awake during a game.
setInterval(() => { if (S.sess && !document.hidden) fetch('/healthz', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);

S.sess = loadSess();
connect();
