'use strict';
// Thirst — sounds, synthesised with Web Audio (no audio files).
//
// Every sound here is public: anyone near the phone can hear it. Secret events
// (thirst rising, being bitten or leeched, the leech hold) never make a sound.

const Sound = (() => {
  let ctx = null;
  let master = null;
  let noiseBuf = null;
  let muted = false;
  // Audio only runs during a game. On iPhone home-screen web apps, starting audio
  // on the same tap as a text field can stop the keyboard from opening, and the
  // only text fields are on the start screen and in the lobby.
  let active = false;
  try { muted = localStorage.getItem('thirst-muted') === '1'; } catch {}

  // Browsers only allow audio after a tap, so this runs on a button tap during a game.
  function unlock(e) {
    if (!active) return;
    const tag = e && e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 4;
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.8;
      master.connect(comp).connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
  }
  document.addEventListener('click', unlock, { capture: true, passive: true });

  // Turn audio on when the night begins and fully off again back in the lobby.
  function setActive(on) {
    if (on === active) return;
    active = on;
    if (!on && ctx) {
      clearTimeout(beatTimer); beatTimer = null;
      try { ctx.close(); } catch {}
      ctx = null; master = null;
    }
  }

  const ready = () => ctx && !muted && ctx.state === 'running';
  const T = () => ctx.currentTime;

  function env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function tone(freq, { type = 'sine', at = 0, a = 0.005, d = 1, peak = 0.3, dest = master, detune = 0 } = {}) {
    const t = T() + at;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type; o.frequency.value = freq; o.detune.value = detune;
    env(g, t, a, peak, d);
    o.connect(g).connect(dest);
    o.start(t); o.stop(t + a + d + 0.05);
    return o;
  }
  function noise({ at = 0, a = 0.01, d = 0.3, peak = 0.3, type = 'lowpass', freq = 800, q = 1, sweepTo = null } = {}) {
    const t = T() + at;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + a + d);
    const g = ctx.createGain();
    env(g, t, a, peak, d);
    s.connect(f).connect(g).connect(master);
    s.start(t); s.stop(t + a + d + 0.05);
  }

  // A cast church bell: inharmonic partials that decay at different rates.
  const BELL = [[0.5, 0.5, 1.0], [1, 1, 0.9], [1.19, 0.6, 0.7], [1.56, 0.35, 0.55], [2, 0.3, 0.5], [2.66, 0.18, 0.35], [3.01, 0.12, 0.28]];
  function bell(f0, { at = 0, peak = 0.25, length = 4 } = {}) {
    for (const [ratio, amp, life] of BELL) tone(f0 * ratio, { at, a: 0.004, d: length * life, peak: peak * amp, detune: (Math.random() - 0.5) * 8 });
    noise({ at, a: 0.001, d: 0.05, peak: peak * 0.6, type: 'bandpass', freq: f0 * 4, q: 2 });
  }

  const SFX = {
    // The town bell: three slow tolls.
    townBell() { for (let i = 0; i < 3; i++) bell(196, { at: i * 1.3, peak: 0.28, length: 4.5 }); },
    // A group task appears: one distant toll.
    groupCall() { bell(262, { peak: 0.14, length: 3 }); },
    // Night falls: a wolf howls under a low bell.
    nightFalls() {
      bell(130.8, { peak: 0.22, length: 6 });
      const t = T() + 0.6;
      const o = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoG = ctx.createGain();
      const f = ctx.createBiquadFilter();
      const g = ctx.createGain();
      o.type = 'sawtooth';
      f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 6;
      o.frequency.setValueAtTime(320, t);
      o.frequency.exponentialRampToValueAtTime(560, t + 0.9);
      o.frequency.setValueAtTime(560, t + 1.8);
      o.frequency.exponentialRampToValueAtTime(380, t + 3.2);
      lfo.frequency.value = 5.5; lfoG.gain.value = 9;
      lfo.connect(lfoG).connect(o.frequency);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.5);
      g.gain.setValueAtTime(0.16, t + 2.4);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 3.3);
      o.connect(f).connect(g).connect(master);
      o.start(t); lfo.start(t); o.stop(t + 3.4); lfo.stop(t + 3.4);
    },
    // Someone died: a struck low chord with a dissonant edge.
    death() {
      tone(55, { type: 'triangle', a: 0.01, d: 3, peak: 0.35 });
      tone(58.3, { type: 'triangle', a: 0.01, d: 3, peak: 0.25 });
      tone(82.4, { a: 0.01, d: 2.5, peak: 0.2 });
      bell(98, { peak: 0.2, length: 3 });
      noise({ a: 0.002, d: 0.4, peak: 0.4, freq: 300 });
    },
    // A task was done.
    success() { tone(659, { d: 0.6, peak: 0.16 }); tone(988, { at: 0.09, d: 0.9, peak: 0.13 }); },
    // A task failed: a dull thud and a falling note.
    fail() {
      noise({ a: 0.002, d: 0.25, peak: 0.45, freq: 220 });
      const o = tone(180, { type: 'triangle', a: 0.01, d: 0.6, peak: 0.22 });
      o.frequency.exponentialRampToValueAtTime(90, T() + 0.6);
    },
    // A task left undone: quieter.
    expired() { const o = tone(150, { type: 'triangle', a: 0.01, d: 0.5, peak: 0.12 }); o.frequency.exponentialRampToValueAtTime(100, T() + 0.5); },
    // A group task succeeded: a small handbell flourish.
    groupDone() { [523, 659, 784].forEach((f, i) => bell(f * 2, { at: i * 0.12, peak: 0.08, length: 1.4 })); },
    // Toll the Bells: your bell rings.
    handbell(n = 50) { bell(330 + (100 - n) * 4, { peak: 0.16, length: 2 }); },
    // Light the Icon Lamps / Signal Fires.
    flick() { noise({ a: 0.003, d: 0.12, peak: 0.25, type: 'bandpass', freq: 2500, q: 0.8 }); },
    whoosh() { noise({ a: 0.03, d: 0.5, peak: 0.3, type: 'bandpass', freq: 400, q: 0.7, sweepTo: 2400 }); },
    // Bar the Gate: chains tighten once everyone is holding.
    chains() { for (let i = 0; i < 6; i++) noise({ at: i * 0.06 + Math.random() * 0.03, a: 0.002, d: 0.06, peak: 0.18, type: 'bandpass', freq: 3000 + Math.random() * 2500, q: 6 }); },
    // Holy well: water.
    splash() { noise({ a: 0.01, d: 0.6, peak: 0.25, type: 'lowpass', freq: 1800, sweepTo: 300 }); },
    // Scanning a site.
    click() { tone(1400, { type: 'square', a: 0.001, d: 0.03, peak: 0.05 }); },
    // One heartbeat (lub-dub). Used as the doom rises.
    heartbeat(peak = 0.4) {
      for (const [at, p] of [[0, peak], [0.22, peak * 0.7]]) {
        const o = tone(62, { at, a: 0.008, d: 0.18, peak: p });
        o.frequency.exponentialRampToValueAtTime(40, T() + at + 0.18);
      }
    },
    // Game over.
    humansWin() { [[262, 0], [330, 0.1], [392, 0.2], [523, 0.35]].forEach(([f, at]) => tone(f, { at, a: 0.08, d: 3, peak: 0.12, type: 'triangle' })); bell(523, { at: 0.35, peak: 0.12, length: 4 }); },
    vampiresWin() { [[73.4, 0], [87.3, 0.15], [103.8, 0.3]].forEach(([f, at]) => tone(f, { at, a: 0.2, d: 4, peak: 0.2, type: 'sawtooth' })); this.heartbeat(0.5); },
  };

  function play(name, ...args) {
    if (!ready() || !SFX[name]) return;
    try { SFX[name](...args); } catch {}
  }

  // A slow, quiet heartbeat once the doom meter passes 70%, quickening to the end.
  let beatTimer = null;
  let doomFrac = 0;
  function setDoom(frac) {
    doomFrac = frac;
    if (frac >= 0.7 && !beatTimer) loopBeat();
  }
  function loopBeat() {
    if (doomFrac < 0.7) { beatTimer = null; return; }
    play('heartbeat', 0.15 + (doomFrac - 0.7) * 0.8);
    const gap = 1700 - (doomFrac - 0.7) / 0.3 * 900;
    beatTimer = setTimeout(loopBeat, Math.max(700, gap));
  }

  function setMuted(m) {
    muted = m;
    try { localStorage.setItem('thirst-muted', m ? '1' : '0'); } catch {}
    if (master) master.gain.value = m ? 0 : 0.8;
    if (!m && active) { unlock(); setTimeout(() => play('success'), 50); }
  }

  return { play, setDoom, setMuted, setActive, isMuted: () => muted, unlock };
})();
