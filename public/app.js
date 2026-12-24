'use strict';
// Thirst — phone client.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ITEM_EMOJI = { garlic: '🧄', onion: '🧅', rose: '🌹', bone: '🦴', candle: '🕯️', coin: '🪙', key: '🗝️', apple: '🍎', feather: '🪶' };
const DROP = '<svg class="drop" viewBox="0 0 100 100"><path d="M50 8 C50 8 22 46 22 63 a28 28 0 0 0 56 0 C78 46 50 8 50 8 Z" fill="#a3212a"/></svg>';
// A village skyline: onion domes, a bell tower and a crooked roofline under the moon.
const SKYLINE = `<svg class="skyline" viewBox="0 0 400 120" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <circle cx="318" cy="34" r="20" fill="#e9dfc8" opacity=".9"/><circle cx="327" cy="29" r="18" fill="#1a1520"/>
  <g fill="#0b090d">
    <path d="M0 120V92l14-10 14 10v-6l18-14 18 14v34z"/>
    <path d="M60 120V78h10V64c0-10 12-14 12-24 0 10 12 14 12 24v14h10v42z"/><rect x="80.5" y="28" width="3" height="12"/><rect x="77" y="31" width="10" height="2.5"/>
    <path d="M104 120V88l20-16 20 16v32z"/>
    <path d="M140 120V70h12V52c0-13 16-18 16-32 0 14 16 19 16 32v18h12v50z"/><rect x="166.5" y="2" width="3" height="18"/><rect x="161" y="7" width="14" height="2.5"/><rect x="163" y="12" width="10" height="2"/>
    <path d="M196 120V60l14-18 14 18v60z"/><rect x="204" y="70" width="12" height="16" fill="#3b2d1a"/>
    <path d="M224 120V84c0-8 10-11 10-19 0 8 10 11 10 19v36z"/><rect x="232.6" y="54" width="2.8" height="11"/>
    <path d="M244 120V94l16-12 16 12V82l14-10 14 10v38z"/><rect x="256" y="98" width="6" height="7" fill="#c9a55a" opacity=".7"/>
    <path d="M304 120V90l22-14 22 14v30z"/><path d="M348 120V98l12-8 12 8v-8l14-10 14 10v30z"/>
  </g></svg>`;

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

function loadHostSess() { try { return JSON.parse(localStorage.getItem('thirst-host-sess')); } catch { return null; } }
function saveHostSess(s) { S.hostSess = s; try { s ? localStorage.setItem('thirst-host-sess', JSON.stringify(s)) : localStorage.removeItem('thirst-host-sess'); } catch {} }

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
    if (prev && prev.phase !== st.phase) {
      closeAll();
      if (st.phase === 'running') buzz([200]);
      if (st.phase === 'over' && prev.phase === 'running') Sound.play(st.result && st.result.winner === 'vampires' ? 'vampiresWin' : 'humansWin');
    }
    Sound.setActive(st.phase !== 'lobby');
    Sound.setDoom(st.phase === 'running' && st.doomMax ? st.doom / st.doomMax : 0);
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
  const reqs = (st.me && st.me.requests) || [];
  const newReq = reqs.find((r) => !(S.seenReqs || []).includes(r.id));
  if (newReq && !first) { toast(`${newReq.from} asks for your temperature.`, 'good'); buzz([80, 60, 80]); }
  S.seenReqs = reqs.map((r) => r.id);
  const feed = st.feed || [];
  const inbox = st.inbox || [];
  const maxF = feed.reduce((m, e) => Math.max(m, e.id), 0);
  const maxI = inbox.reduce((m, e) => Math.max(m, e.id), 0);
  if (first || st.phase === 'lobby') { S.seenFeed = maxF; S.seenInbox = maxI; return; }
  for (const e of feed) {
    if (e.id <= S.seenFeed) continue;
    if (e.kind === 'death') { toast('☠ ' + e.text, 'death'); buzz([300, 80, 300]); Sound.play('death'); }
    else if (e.kind === 'bell') { toast('🔔 ' + e.text, 'good'); buzz([120, 80, 120, 80, 120]); Sound.play('townBell'); }
    else if (e.kind === 'fail') { toast(e.text, 'error'); Sound.play('fail'); }
    else if (e.kind === 'expired') { toast(e.text, 'error'); Sound.play('expired'); }
    else if (e.kind === 'collab') { toast(e.text, 'info'); Sound.play('groupCall'); }
    else if (e.kind === 'collabdone') { toast(e.text, 'info'); Sound.play('groupDone'); }
    else if (e.kind === 'start') Sound.play('nightFalls');
    else if (e.kind === 'declined') toast(e.text, 'error');
  }
  // Private messages: a plain pop-up that gives nothing away; the text is behind the role tap.
  // They never make a sound, since anyone nearby could hear it.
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

// While someone is typing in a text field, don't redraw: on iPhone a redraw
// closes the keyboard. The redraw happens as soon as they leave the field.
function typing() {
  const el = document.activeElement;
  return !!el && el.tagName === 'INPUT' && el.type !== 'checkbox' && $('#app').contains(el);
}
document.addEventListener('focusout', () => {
  setTimeout(() => { if (S.pendingRender && !typing()) { S.pendingRender = false; render(); } }, 0);
});

function render() {
  if (typing() && S.st && S.st.phase === 'lobby') { S.pendingRender = true; return; }
  S.pendingRender = false;
  const app = $('#app');
  const focus = document.activeElement && document.activeElement.id && app.contains(document.activeElement)
    ? { id: document.activeElement.id, value: document.activeElement.value, pos: document.activeElement.selectionStart } : null;
  const st = S.st;
  let html;
  if (!S.sess) html = viewStart();
  else if (!st) html = '<div class="title"><p class="muted" style="margin-top:80px">Lighting the candles…</p></div>';
  else if (st.phase === 'lobby') html = viewLobby(st);
  else if (st.phase === 'over') html = viewOver(st);
  else if (st.spectator) html = viewSpectator(st);
  else if (!st.me.briefed) html = viewBriefing(st);
  else html = viewHome(st);
  if (S.hostSess && S.sess) {
    html = `<div class="card blood dbg-banner"><div class="row"><span><b>Debug:</b> you are playing as ${esc(st && st.me ? st.me.name : 'a bot')}</span>
      <button class="small" style="flex:0 0 auto" data-act="backHost">Back to me</button></div></div>` + html;
  }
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
  <div class="title">${SKYLINE}<h1>Thirst</h1><div class="tag">A village in the Carpathians · One of you is not human</div></div>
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
  <div class="title small-title">${SKYLINE}<h1>Thirst</h1></div>
  <div class="card center">
    <div class="small muted">Game code</div>
    <div class="code">${esc(st.game)}</div>
    <div class="invite-qr" id="invite"></div>
  </div>
  <div class="card">
    <h3 style="margin-top:0;color:var(--muted)">Players (${st.players.length})</h3>
    <ul class="list">${st.players.map((p) => `<li><span>${esc(p.name)}${p.host ? ' <span class="chip">host</span>' : ''}${p.bot ? ' <span class="chip">bot</span>' : ''}</span>
      <span class="row" style="flex:0 0 auto;gap:6px">${host && st.debug ? `<select class="role-pick" data-drole="${p.id}">${[['', 'Random role'], ['vampire', 'Vampire'], ['hunter', 'Hunter'], ['priest', 'Priest'], ['human', 'Human']].map(([v, l]) => `<option value="${v}"${(p.forcedRole || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : ''}${host && !p.host ? `<button class="small ghost" data-act="kick" data-id="${p.id}">Remove</button>` : ''}</span></li>`).join('')}</ul>
    ${host && st.debug ? '<p class="small muted">Debug: pick roles to test a situation, or leave them random.</p>' : ''}
    <p class="small muted">Needs at least ${st.minPlayers} players. 6–9 is best.</p>
  </div>
  <div class="card">
    <label for="preset">Length</label>
    <select id="preset" data-opt="preset"${host ? '' : ' disabled'}>${st.presets.map((p) => `<option value="${p.key}"${p.key === st.preset ? ' selected' : ''}>${esc(p.label)}</option>`).join('')}</select>
    <label for="sites">Number of sites</label>
    <select id="sites" data-opt="sites"${host ? '' : ' disabled'}>${Array.from({ length: st.siteLimits[1] - st.siteLimits[0] + 1 }, (_, i) => st.siteLimits[0] + i).map((n) => `<option value="${n}"${n === st.siteCount ? ' selected' : ''}>${n} sites (Site 1–${n})</option>`).join('')}</select>
    <label for="square">Town square (where the bell calls people)</label>
    <select id="square" data-opt="townSquare"${host ? '' : ' disabled'}>${st.siteNames.map((_, i) => `<option value="${i + 1}"${i + 1 === st.townSquare ? ' selected' : ''}>${esc(siteName(i + 1))}</option>`).join('')}</select>
    <details class="adv"${S.advOpen ? ' open' : ''}>
      <summary>Advanced settings</summary>
      <p class="small muted">Recommended for ${st.tunedFor} players: tuned so the humans win about half the time. They update as people join, until you change them.${host ? ' Clear a box to go back to the recommended value.' : ''}</p>
      ${st.settings.map((x) => `<div class="setting"><label for="set-${x.key}">${esc(x.label)} <span class="unit">(${esc(x.unit)})</span></label>
        <input id="set-${x.key}" type="number" inputmode="decimal" data-setting="${x.key}" min="${x.min}" max="${x.max}" step="${x.step}" value="${x.value ?? ''}" placeholder="${x.recommended}"${host ? '' : ' disabled'}>
        ${x.value != null ? `<span class="small muted">changed · recommended ${x.recommended}</span>` : ''}</div>`).join('')}
      ${host && st.settings.some((x) => x.value != null) ? '<button class="ghost" data-act="resetSettings">Reset all to recommended</button>' : ''}
    </details>
    <h3 style="color:var(--muted)">Sites</h3>
    <p class="small muted">${host ? 'Name each site after where its card is. These are the same Site 1–30 QR cards as False Colours, Infection and Murder Mystery.' : 'Where each site is.'}</p>
    <div class="grid2">${sites}</div>
  </div>
  ${host ? `
  <div class="card">
    <label class="check"><input type="checkbox" data-act="debug" ${st.debug ? 'checked' : ''}> Debug mode (bots, fake scans)</label>
    ${st.debug ? `
      <label class="check"><input type="checkbox" data-act="fast" ${st.fast ? 'checked' : ''}> Fast timers (everything ×4 quicker)</label>
      <label class="check"><input type="checkbox" data-act="auto" ${st.botsAuto ? 'checked' : ''}> Bots act on their own</label>
      <div style="height:8px"></div><button class="ghost" data-act="addBot">Add a bot</button>` : ''}
    <button class="ghost" data-act="cards">Print QR cards</button>
    <div style="height:6px"></div>
    <button class="big" data-act="start">Start the night</button>
  </div>` : '<p class="center muted">Waiting for the host to start…</p>'}
  <button class="ghost" data-act="mute">${Sound.isMuted() ? '🔇 Sound is off' : '🔊 Sound is on'}</button>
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
  human: 'Keep the village alive until dawn. Do tasks to hold back the doom, and find the vampire before the curse spreads.',
  hunter: 'You carry a stake of hawthorn. Drive it into someone you are sure is a vampire. If they were innocent, you die with them.',
  priest: 'If someone confesses they were bitten, bless them before they turn and the curse is lifted.',
  vampire: 'Turn the living when you are ready, leech someone when the thirst rises, and quietly let the village fall. Your thirst never stops rising.',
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

// A reading someone shared with you: the temperature and how long ago.
function readingHtml(r) {
  const ago = Math.max(0, Math.round((now() - r.at) / 60000));
  return `<span class="temp${r.temp < 36.2 ? ' cold' : ''}">${r.temp.toFixed(1)}°</span> <span class="small muted">${ago ? `${ago}m ago` : 'just now'}</span>`;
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
  const canAsk = !me.asking && t >= me.askReadyAt;
  const playerRows = st.players.map((p) => {
    let right = '';
    if (p.alive && p.id === me.id) right = tempHtml({ temp: me.temp });
    else if (p.alive && p.temp != null) right = tempHtml(p); // debug host sees everyone
    else if (p.alive) {
      right = `${p.reading ? readingHtml(p.reading) + ' ' : ''}${me.asking === p.id
        ? '<span class="small muted">asking…</span>'
        : `<button class="small ghost ask" data-act="askTemp" data-id="${p.id}" ${canAsk ? '' : 'disabled'}>Ask</button>`}`;
    }
    return `<li class="${p.alive ? '' : 'dead'}">
    <span class="nm">${esc(p.name)}${p.id === me.id ? ' <span class="chip">you</span>' : ''}${p.role ? ` <span class="small muted">${esc(p.role)}</span>` : ''}</span>
    <span>${right}</span></li>`;
  }).join('');
  const requests = (me.requests || []).map((r) => `<div class="card dark request">
    <b>${esc(r.from)}</b> asks for your temperature. <span class="small muted">${cd(r.expiresAt)}</span>
    <p class="small muted" style="margin:4px 0 8px">If you refuse or don't answer, everyone is told.</p>
    <div class="row"><button data-act="answerTemp" data-id="${r.id}" data-accept="1">Share</button><button class="ghost" data-act="answerTemp" data-id="${r.id}">Refuse</button></div></div>`).join('');
  const debug = st.debug && st.isHost ? viewDebug(st) : '';
  return `
  <div class="topbar">
    <div><div class="small muted">${esc(st.presetLabel)}</div><div class="who">${esc(me.name)}</div></div>
    <div class="small muted" style="text-align:right"><button class="small ghost mute" data-act="mute" aria-label="Sound on or off">${Sound.isMuted() ? '🔇' : '🔊'}</button><br>Night <span class="mono" data-up="${st.startedAt}">${mmss(t - st.startedAt)}</span></div>
  </div>
  ${doomHtml(st)}
  ${requests}
  ${alert}
  ${st.task && !S.taskOpen ? `<button class="danger" data-act="reopenTask">Return to ${esc(st.task.name)} at ${esc(st.task.siteName)}</button>` : ''}
  <button class="big" data-act="scan">Scan a site</button>
  ${roleCard(st)}
  <div class="card dark"><h3 style="margin-top:0">Tasks</h3>${taskRows(st)}</div>
  <div class="card dark"><h3 style="margin-top:0">Townsfolk</h3><ul class="list">${playerRows}</ul>
    <p class="small muted">Your temperature is private. Ask someone to share theirs: only you will see it.${!canAsk && !me.asking && me.askReadyAt > t ? ` You can ask again in ${cd(me.askReadyAt)}.` : ''}</p></div>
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
  const t = now();
  const sites = Array.from({ length: st.siteCount || 10 }, (_, i) => `<button class="small ghost" data-act="dscan" data-site="${i + 1}">${i + 1}</button>`).join(' ');
  const cmd = (c, label, extra = '') => `<button class="small ghost" data-act="dcmd" data-cmd="${c}"${extra}>${label}</button>`;
  const rows = st.players.map((p) => {
    const id = ` data-id="${p.id}"`;
    const vamp = p.team === 'vampires';
    const btns = [];
    if (p.alive && p.bot) btns.push(`<button class="small" data-act="playAs"${id}>Play as</button>`);
    if (p.alive && p.bot) btns.push(cmd('botTask', 'Task ✓', id + ' data-ok="1"'), cmd('botTask', 'Task ✗', id));
    if (p.alive && vamp) {
      btns.push(cmd('thirst', 'Thirst 0', id + ' data-value="0"'), cmd('thirst', '50', id + ' data-value="50"'), cmd('thirst', '90', id + ' data-value="90"'));
      if (p.turnReadyAt > t) btns.push(cmd('readyTurn', 'Ready to turn', id));
    }
    if (p.alive && p.bitten) btns.push(cmd('turnNow', 'Turn now', id));
    if (p.alive) btns.push(cmd('stake', '+ Stake', id), cmd('kill', 'Kill', id));
    return `<li style="display:block"><div><b>${esc(p.name)}</b>${p.controlled ? ' <span class="chip">you control</span>' : ''} <span class="small muted">${esc(p.role || '')}${p.thirst != null ? ` · thirst ${p.thirst}%` : ''}${p.bitten ? ` · bitten, turns ${cd(p.bitten.turnsAt)}` : ''}${p.stakes ? ` · ${p.stakes} stake` : ''}${p.alive ? '' : ' · dead'}</span></div>
      <div class="dbg-btns">${btns.join(' ')}</div></li>`;
  }).join('');
  return `<div class="card dark"><h3 style="margin-top:0">Debug</h3>
    <label class="check" style="color:inherit"><input type="checkbox" data-act="auto" ${st.botsAuto ? 'checked' : ''}> Bots act on their own</label>
    <p class="small muted">Off: bots only play their part in group tasks. Bots you are playing as never act on their own.</p>
    <div class="dbg-btns">${cmd('leechNow', 'Leech event now')} ${cmd('spawnSolo', 'New solo task')} ${cmd('doom', '+3 doom', ' data-n="3"')}</div>
    <p class="small muted" style="margin-top:12px">Pretend to scan a site:</p><div class="dbg-btns">${sites}</div>
    <p class="small muted" style="margin-top:12px">Spawn a group task (two bots join it):</p>
    <div class="dbg-btns">${['ordering', 'describe', 'hold', 'stations', 'tithe'].map((k) => `<button class="small ghost" data-act="dgroup" data-type="${k}">${k}</button>`).join(' ')}</div>
    <h3>Everyone</h3><ul class="list">${rows}</ul>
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
  Sound.play('click');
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
  S.openTaskId = null;
  $('#task').hidden = false;
  renderTask();
}
function closeTask() {
  if (S.play && S.play.timer) clearInterval(S.play.timer);
  S.holdUI = null; S.descSel = null; S.titheN = null;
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
    } else if (r && r.taskId && S.openTaskId == null) {
      el.innerHTML = '<div class="sheet task-screen"><p class="muted" style="margin-top:80px">Opening…</p></div>';
    } else {
      const lr = st.lastResult && st.lastResult.taskId === S.openTaskId ? st.lastResult : null;
      S.holdUI = null;
      el.innerHTML = lr
        ? `<div class="sheet task-screen"><div class="result-big ${lr.ok ? 'ok' : 'bad'}">${lr.ok ? 'Done' : 'Failed'}</div>
            <p class="muted">${esc(lr.text ? lr.text.charAt(0).toUpperCase() + lr.text.slice(1) + '.' : '')}</p>
            <p class="muted small">${lr.ok ? 'A stake went to one of the humans in your group, in secret.' : 'Everyone has been told.'}</p>
            <button data-act="closeTask">Close</button></div>`
        : `<div class="sheet task-screen"><h2 style="margin-top:20px">The task has ended</h2><p class="muted">Check the news for how it went.</p><button data-act="closeTask">Close</button></div>`;
    }
    return;
  }
  S.openTaskId = t.id;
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
  // Group tasks.
  if (!t.begunAt) {
    S.holdUI = null;
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p class="muted">${TASK_HELP[t.type] || ''}</p>
      <div class="card dark"><b>${t.members.length} / ${t.max}</b> here: ${esc(t.members.join(', '))}</div>
      <p class="small muted">Needs ${t.min}–${t.max}. Expires in ${cd(t.expiresAt)}.</p>
      <button class="big" data-act="beginGroup" ${t.members.length < t.min ? 'disabled' : ''}>Begin</button>
      <button class="ghost" data-act="leaveTask">Leave</button></div>`;
    return;
  }
  const foot = `<p class="small muted">${cd(t.endsAt)} left</p>`;
  GROUP_UI[t.type](el, t, t.game || {}, head, foot);
}

const FLAME_HEX = { red: '#c62f2f', blue: '#2f63c6', green: '#2f9a4a', white: '#f2efe6', gold: '#d9a62b', violet: '#7d3fb8' };
const groupAct = (data) => act('group', { data });

const GROUP_UI = {
  ordering(el, t, g, head, foot) {
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p class="muted small">No talking. Ring when you think yours is the lowest bell still to toll.</p>
      <div class="small muted" style="margin-top:14px">Your bell</div>
      <div class="big-num">${g.myNumber}</div>
      <button class="big" data-act="groupPlay" ${g.iPlayed ? 'disabled' : ''}>${g.iPlayed ? 'Rung' : '🔔 Ring'}</button>
      <p class="small">Rung: ${esc(g.played.join(', ') || 'no one yet')}</p>
      <p class="small muted">Spare chances: ${Math.max(0, g.lives)}</p>
      ${g.mistakes.length ? `<p class="small red">Out of turn: ${esc(g.mistakes.join('; '))}</p>` : ''}${foot}</div>`;
  },

  describe(el, t, g, head, foot) {
    if (!g.isLeader) {
      el.innerHTML = `<div class="sheet task-screen">${head}
        <p class="muted">Read the mark on your gravestone out loud to <b>${esc(g.leader)}</b>, the scribe. Describe it; don't show your screen or draw it.</p>
        <div class="gravestone"><span>${esc(g.myRune)}</span></div>${foot}</div>`;
      return;
    }
    const sel = g.describers.find((d) => d.id === S.descSel) ? S.descSel : (g.describers.find((d) => !d.pick) || g.describers[0]).id;
    S.descSel = sel;
    const rows = g.describers.map((d) => `<button class="ghost ${d.id === sel ? 'sel' : ''}" data-act="descSel" data-id="${d.id}" style="display:flex;justify-content:space-between${d.id === sel ? ';box-shadow:0 0 0 2px var(--gold)' : ''}">
      <span>${esc(d.name)}${d.botRune ? ` <span class="small muted">(bot: ${esc(d.botRune)})</span>` : ''}</span><span style="font-size:26px">${d.pick ? esc(d.pick) : '?'}</span></button>`).join('');
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p class="muted small">You are the scribe. Tap a person, listen to their reading, then tap the mark you think it is.</p>
      <div class="pick-list">${rows}</div>
      <div class="cells c4">${g.grid.map((r) => `<button class="cell rune" data-act="descRune" data-rune="${esc(r)}">${esc(r)}</button>`).join('')}</div>
      <button class="big" data-act="descSubmit" ${g.describers.every((d) => d.pick) ? '' : 'disabled'}>Done</button>${foot}</div>`;
  },

  // Drawn once per task; later updates only touch the text, so a press in progress survives.
  hold(el, t, g, head, foot) {
    if (!S.holdUI || S.holdUI.taskId !== t.id || !$('#syncbtn')) {
      S.holdUI = { taskId: t.id, down: false };
      // (the chain button is drawn once; see below)
      el.innerHTML = `<div class="sheet task-screen">${head}
        <p class="muted small">Hold your chain. When the bar drops, everyone lets go at once.</p>
        <p id="syncside"></p>
        <div class="hold-btn" id="syncbtn"><span id="synctxt">Hold</span></div>
        <p id="syncstatus" class="muted"></p><div id="syncfoot"></div></div>`;
      const btn = $('#syncbtn');
      btn.addEventListener('pointerdown', (e) => { e.preventDefault(); if (S.holdUI.released) return; S.holdUI.down = true; btn.classList.add('holding'); groupAct({ move: 'down' }); });
      const up = () => { if (!S.holdUI || !S.holdUI.down) return; S.holdUI.down = false; btn.classList.remove('holding'); if (S.holdUI.armed) S.holdUI.released = true; groupAct({ move: 'up' }); };
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, up);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    if (g.armed && !S.holdUI.armed) Sound.play('chains');
    Object.assign(S.holdUI, { armed: g.armed, cueAt: g.cueAt, released: S.holdUI.released || g.iReleased });
    $('#syncside').innerHTML = `You hold the <b>${esc(g.side)}</b> chain. Left: ${esc(g.sides.left.join(', '))} · Right: ${esc(g.sides.right.join(', '))}`;
    $('#syncstatus').textContent = g.iReleased ? 'You let go. Waiting for the others…' : g.armed ? 'Everyone is holding. Wait for the bar…' : `${g.holding} of ${g.total} holding`;
    $('#syncfoot').innerHTML = foot;
  },

  stations(el, t, g, head, foot) {
    if (g.watching || g.done) {
      el.innerHTML = `<div class="sheet task-screen">${head}<p class="muted" style="margin-top:30px">Your fire is lit. Waiting for the others…</p>${foot}</div>`;
      return;
    }
    const info = `<p class="small">Fire ${g.pair} of ${g.pairs} · signal ${g.round} of ${g.rounds} · ${cd(g.deadline)}</p>`;
    if (g.isSpotter) {
      el.innerHTML = `<div class="sheet task-screen">${head}${info}
        <p class="muted">You are the watchman. Call this fire's colour to ${esc(g.actors.join(' and '))}.</p>
        <div class="signal" style="--c:${FLAME_HEX[g.flame]}"><div></div></div>
        <div class="result-big" style="text-transform:capitalize">${esc(g.flame)}</div>${foot}</div>`;
      return;
    }
    el.innerHTML = `<div class="sheet task-screen">${head}${info}
      <p class="muted">You are the keeper. Listen to ${esc(g.spotter)} and light the colour they call.${g.botCall ? ` <span class="small">(bot calls: ${esc(g.botCall)})</span>` : ''}</p>
      ${g.answered ? '<p style="margin:40px 0">Lit. Waiting for the next signal…</p>' : `<div class="cells c3">${g.flames.map((f) => `<button class="cell" data-act="flame" data-flame="${f}" style="background:${FLAME_HEX[f]};color:${f === 'white' || f === 'gold' ? '#1b1418' : '#fff'};font-size:15px;text-transform:capitalize">${f}</button>`).join('')}</div>`}${foot}</div>`;
  },

  tithe(el, t, g, head, foot) {
    if (g.myGift != null) {
      el.innerHTML = `<div class="sheet task-screen">${head}<p style="margin-top:30px">You gave <b>${g.myGift}</b> ${g.myGift === 1 ? 'candle' : 'candles'}.</p>
        <p class="muted">${g.gave} of ${g.total} have given. The group needs ${g.target} in total.</p>${foot}</div>`;
      return;
    }
    const n = S.titheN != null && S.titheN <= g.myTokens ? S.titheN : g.myTokens;
    S.titheN = n;
    el.innerHTML = `<div class="sheet task-screen">${head}
      <p>You carry <b>${g.myTokens}</b> church candles. The tithe is <b>${g.target}</b>.</p>
      <p class="muted small">Only the total is counted. ${g.gave} of ${g.total} have given.</p>
      <div class="cells c4">${Array.from({ length: g.myTokens + 1 }, (_, i) => `<button class="cell ${i === n ? 'on' : ''}" data-act="titheN" data-n="${i}">${i}</button>`).join('')}</div>
      <button class="big" data-act="titheGive">Give ${n}</button>${foot}</div>`;
  },
};

// The hold task's cue runs on the phone's clock (synced to the server).
setInterval(() => {
  const h = S.holdUI;
  const txt = $('#synctxt');
  if (!h || !txt) return;
  const go = h.armed && h.cueAt && now() >= h.cueAt;
  const label = h.released ? 'Released' : go ? 'LET GO!' : h.down ? 'Holding…' : 'Hold';  // the bar has dropped
  if (txt.textContent !== label) {
    txt.textContent = label;
    if (label === 'LET GO!') buzz([150]);
  }
  $('#syncbtn').style.background = go && !h.released ? 'var(--gold)' : '';
  $('#syncbtn').style.color = go && !h.released ? 'var(--ink)' : '';
}, 40);

const TASK_HELP = {
  runes: 'Four warding sigils are carved over the door. They show for 3 seconds; then trace them in the same order.',
  candles: 'The vigil candles flicker for a moment. Count how many were lit.',
  lamps: 'Light the lamps before the icons in order, 1 to 9, before the draught puts them out. One wrong lamp fails it.',
  well: 'Haul the bucket and stop it inside the marked band. The holy water is ice cold, and so will you be.',
  garlic: 'Pick out every bulb of garlic, and nothing else, to braid over the doors. Then tap Done.',
  ordering: 'Each of you is given a bell. Without a word, ring yours when you think it is the lowest still to toll.',
  describe: 'One of you is the scribe, with a page of grave marks. Everyone else reads the mark on their gravestone out loud, and the scribe copies each one.',
  hold: 'Everyone takes hold of a chain. When the bar drops, everyone lets go at once. Let go early or late and your chain slips.',
  stations: 'Watchmen see a signal fire on the far hill and call out its colour. Their keeper lights the same colour here, three fires in a row.',
  tithe: 'Each of you secretly carries some church candles. Give as many as you choose. Only the total is counted, and it must reach the tithe.',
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
  if (S.play.result.ok) Sound.play('success'); // a failure sounds for everyone via the news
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
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Remember the wards</div><div class="runes-show">${p.puzzle.seq.join(' ')}</div></div>`;
    setTimeout(() => {
      if (S.play !== p) return;
      p.picked = [];
      const draw = () => {
        el.innerHTML = `<div class="sheet task-screen"><div class="where">Trace them in order</div>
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
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Light them, 1 to 9</div>
      <div class="timer-bar"><div id="tbar" style="width:100%"></div></div>
      <div class="cells c3">${p.puzzle.layout.map((n) => `<button class="cell lamp" data-lamp="${n}">${n}</button>`).join('')}</div></div>`;
    el.querySelectorAll('[data-lamp]').forEach((b) => b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (p.sent || b.classList.contains('on')) return;
      const n = Number(b.dataset.lamp);
      seq.push(n);
      b.classList.add('on');
      b.innerHTML = `<span class="lit-flame"></span>${n}`;
      Sound.play('flick');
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
    $('#stopbtn').addEventListener('pointerdown', (e) => { e.preventDefault(); Sound.play('splash'); submitSolo(pos); });
  },
  garlic(p) {
    const el = $('#task');
    const vamp = S.st.me.team === 'vampires';
    const picked = new Set();
    const start = performance.now();
    el.innerHTML = `<div class="sheet task-screen"><div class="where">Pick out the garlic</div>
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
    case 'leave': saveSess(null); saveHostSess(null); closeAll(); Sound.setActive(false); return connect();
    case 'kick': return act('kick', { id: b.dataset.id });
    case 'addBot': return act('addBot');
    case 'start': return act('start');
    case 'lobby': return act('lobby');
    case 'cards': return openCards();
    case 'print': return window.print();
    case 'briefed': Sound.play('nightFalls'); return act('briefed'); // the first tap of the night turns sound on
    case 'toggleRole': S.showRole = !S.showRole; return render();
    case 'scan': return openScanner();
    case 'closeScan': return closeScanner();
    case 'dscan': { const j = await act('debugScan', { site: Number(b.dataset.site) }); if (j && j.reply) openTask(j.reply); return; }
    case 'dgroup': return act('debugGroup', { groupType: b.dataset.type });
    case 'resetSettings': return act('resetSettings');
    case 'dcmd': return act('debugCmd', { cmd: b.dataset.cmd, id: b.dataset.id, ok: !!b.dataset.ok, value: b.dataset.value, n: b.dataset.n });
    case 'playAs': {
      const j = await act('debugAs', { id: b.dataset.id });
      if (!j || !j.reply) return;
      closeAll();
      saveHostSess(S.hostSess || S.sess);
      saveSess({ game: S.sess.game, secret: j.reply.secret });
      S.showRole = true;
      return connect();
    }
    case 'backHost': {
      await act('debugRelease', {}, true);
      closeAll();
      saveSess(S.hostSess);
      saveHostSess(null);
      S.showRole = false;
      return connect();
    }
    case 'closeTask': closeTask(); return render();
    case 'reopenTask': return openTask({ site: S.st.task.site, taskId: S.st.task.id });
    case 'leaveTask': await act('leaveTask'); return closeTask();
    case 'startSolo': return startSolo();
    case 'beginGroup': return act('beginGroup');
    case 'groupPlay': buzz([30]); Sound.play('handbell', S.st.task?.game?.myNumber); return groupAct({});
    case 'descSel': S.descSel = b.dataset.id; return renderTask();
    case 'descRune': if (S.descSel) { const who = S.descSel; S.descSel = null; await groupAct({ move: 'assign', who, rune: b.dataset.rune }); } return;
    case 'descSubmit': return groupAct({ move: 'submit' });
    case 'flame': buzz([30]); Sound.play('whoosh'); return groupAct({ flame: b.dataset.flame });
    case 'mute': Sound.setMuted(!Sound.isMuted()); return render();
    case 'titheN': S.titheN = Number(b.dataset.n); return renderTask();
    case 'titheGive': return groupAct({ amount: S.titheN });
    case 'bell': return act('bell');
    case 'askTemp': return act('askTemp', { target: b.dataset.id });
    case 'answerTemp': return act('answerTemp', { id: Number(b.dataset.id), accept: !!b.dataset.accept });
    case 'closeSheet': if (S.hold && S.hold.start) act('leechCancel', {}, true); S.hold = null; return closeSheet();
    case 'leechPick': return openSheet('leech');
    case 'pick': return openSheet(b.dataset.kind);
    case 'leechTarget': S.hold = { target: b.dataset.id }; S.sheet = 'hold'; return renderSheet();
    case 'biteTarget': if (confirm(`Bite ${nameOf(b.dataset.id)}?`)) { await act('bite', { target: b.dataset.id }); closeSheet(); } return;
    case 'cureTarget': await act('cure', { target: b.dataset.id }); return closeSheet();
    case 'stakeTarget': if (confirm(`Stake ${nameOf(b.dataset.id)}? If they are innocent, you die too.`)) { await act('stake', { target: b.dataset.id }); closeSheet(); } return;
  }
});

document.addEventListener('toggle', (e) => { if (e.target.classList && e.target.classList.contains('adv')) S.advOpen = e.target.open; }, true);

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.sitename) return act('siteName', { site: Number(el.dataset.sitename), name: el.value });
  if (el.dataset.setting) return act('setting', { key: el.dataset.setting, value: el.value === '' ? null : Number(el.value) });
  if (el.dataset.opt) return act('options', { [el.dataset.opt]: el.value });
  if (el.dataset.act === 'debug') return act('debug', { on: el.checked });
  if (el.dataset.act === 'fast') return act('options', { fast: el.checked });
  if (el.dataset.act === 'auto') return act('debugAuto', { on: el.checked });
  if (el.dataset.drole) return act('debugRole', { id: el.dataset.drole, role: el.value || null });
});

// Live countdowns.
setInterval(() => {
  document.querySelectorAll('[data-cd]').forEach((el) => { el.textContent = mmss(Number(el.dataset.cd) - now()); });
  document.querySelectorAll('[data-up]').forEach((el) => { el.textContent = mmss(now() - Number(el.dataset.up)); });
}, 500);

// Keep a free Render server awake during a game.
setInterval(() => { if (S.sess && !document.hidden) fetch('/healthz', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);

S.sess = loadSess();
S.hostSess = loadHostSess();
if (S.hostSess && (!S.sess || S.hostSess.game !== S.sess.game)) saveHostSess(null);
connect();

// Same as False Colours: opens instantly from the home screen, even while a sleeping free server wakes.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
