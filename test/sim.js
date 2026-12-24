'use strict';
// Balance simulator for Thirst. Not part of `npm test`.
//
//   node test/sim.js [games=400] [players=9]
//
// Plays whole games with the real rules engine (thirst, leeching, turning,
// temperatures, task spawns and timeouts, doom, stakes, wins). Players are
// simple agents, so treat results as a guide to where balance leans, not truth:
//
// Humans walk to tasks and do them (90% honest success), answer temperature
// requests, ask suspects for theirs, share readings honestly, confess bites
// some of the time, and stake their top suspect once the evidence is strong.
// Vampires leech at most events, bite when ready, sabotage group tasks, avoid
// garlic, refuse temperature requests once cold, and lie about readings.
const { Game, PRESETS, GROUP_TYPES, CORRUPT, stageOf } = require('../game');

const SEC = 1000;
const r = Math.random;
const between = (a, b) => a + r() * (b - a);
const pick = (a) => a[Math.floor(r() * a.length)];

// Agent behaviour knobs (the assumptions behind every result).
const K = {
  soloSuccess: 0.9,         // honest solo task success
  walk: [15, 35],           // seconds to reach a site
  soloTime: [15, 30],       // seconds to do a solo task
  groupHonest: { ordering: 0.8, describe: 0.85, hold: 0.85, stations: 0.9, tithe: 1 },
  groupTime: [30, 60],
  vampSabotage: 0.65,       // chance a vampire in a group task sabotages it
  vampJoinsGroup: 0.7,
  vampLeech: 0.85,          // leeches at a thirst event
  askEvery: [90, 160],      // seconds between a human's temperature requests
  vampRefuseWhenCold: 0.8,  // at stage 2+ (noticeably cold)
  vampFrame: 0.4,           // vampire lies that a human read cold
  confess: 0.45,            // bitten human tells everyone (so the Priest can cure)
  trustClaim: 0.6,          // weight on someone else's claimed reading
  stakeAt: 5,               // suspicion needed to stake...
  stakeMargin: 1.5,         // ...and this far ahead of the next suspect
  wFail: 1, wGroup: 2, wRefuse: 2.5, wCold: 2, wWarm: -1,
};

function runGame(preset, nPlayers, k = K) {
  const T0 = 1e12;
  const g = new Game('SIM', T0);
  g.preset = preset;
  for (let i = 0; i < nPlayers; i++) g.addPlayer(`P${i}`);
  g.start(T0);
  const P = [...g.players.values()];
  const A = new Map(P.map((p) => [p.id, { busyUntil: 0, plan: null, nextAsk: T0 + between(...k.askEvery) * SEC, confessed: false }]));
  const sus = new Map(P.map((p) => [p.id, 0])); // shared town suspicion (public evidence)
  const own = new Map(P.map((p) => [p.id, new Map()])); // each player's private evidence
  const seenEvents = new Set();
  const stats = { turns: 0, wrongStakes: 0, rightStakes: 0, cures: 0, firstVampireDiedAt: null, turnsByStarter: 0, turnedStaked: 0 };
  const starter = P.find((p) => p.role === 'vampire');
  let now = T0;

  const living = () => P.filter((p) => p.alive);
  const add = (id, v) => sus.set(id, (sus.get(id) || 0) + v);
  const score = (viewer, id) => (sus.get(id) || 0) + (own.get(viewer.id).get(id) || 0);
  const busy = (p) => A.get(p.id).busyUntil > now;
  const setBusy = (p, s) => { A.get(p.id).busyUntil = now + s * SEC; };

  // Read new public events into town suspicion.
  function readNews() {
    for (const e of g.events) {
      if (seenEvents.has(e.id)) continue;
      seenEvents.add(e.id);
      if (!e.pub) continue;
      if (e.kind === 'fail' && e.blame) for (const id of e.blame) add(id, e.weight);
      if (e.kind === 'declined') { const q = P.find((p) => e.text.startsWith(p.name + ' ')); if (q) add(q.id, k.wRefuse); }
    }
  }

  // Group tasks: gather, then an outcome with sabotage and corruption.
  function tickGroups() {
    for (const task of [...g.tasks.values()].filter((t) => t.kind === 'collab')) {
      if (!task.sim) {
        task.sim = { arrive: new Map() };
        const free = living().filter((p) => !busy(p) && !p.taskId && (p.team === 'humans' || r() < k.vampJoinsGroup));
        for (const p of free.sort(() => r() - 0.5).slice(0, 4)) {
          task.sim.arrive.set(p.id, now + between(20, 45) * SEC);
          setBusy(p, 200);
        }
      }
      for (const [id, t] of task.sim.arrive) {
        const p = g.get(id);
        if (p.alive && now >= t && !task.members.includes(id) && !task.begunAt && task.members.length < 4) {
          try { g.openSite(p, task.site, now); } catch { setBusy(p, 0); }
        }
      }
      const arrived = task.members.filter((id) => g.get(id).alive);
      if (!task.begunAt && arrived.length >= 3 && [...task.sim.arrive.values()].every((t) => now >= t + 5 * SEC)) {
        g.beginGroup(task, now);
        task.sim.endAt = now + 4 * SEC; // settle before the game's own clocks (8 s fire signals) run out
      }
      if (task.begunAt && !task.sim.endAt) task.sim.endAt = now + 4 * SEC; // began by itself when the fourth arrived
      if (task.begunAt && now >= task.sim.endAt && g.tasks.has(task.id)) {
        const members = task.members.filter((id) => g.get(id).alive);
        let ok = r() < k.groupHonest[task.type];
        let culprit = null;
        for (const id of members) {
          const q = g.get(id);
          if (q.team !== 'vampires') continue;
          g.updateThirst(q, now);
          if (r() < k.vampSabotage || r() < CORRUPT[stageOf(q.thirst)]) { ok = false; culprit = id; }
        }
        // Who a failure points at: the tithe names nobody; the others a pair or a side.
        let blame = [];
        if (!ok && task.type !== 'tithe') {
          const pivot = culprit || pick(members);
          const others = members.filter((id) => id !== pivot).sort(() => r() - 0.5);
          blame = [pivot, others[0]].filter(Boolean);
        } else if (!ok) blame = members;
        g.finishCollab(task, ok, now, ok ? null : 'sim');
        const e = g.events[g.events.length - 1];
        if (!ok && e.kind === 'fail') { e.blame = blame; e.weight = k.wGroup / blame.length; }
        for (const id of task.members) setBusy(g.get(id), 0);
      }
    }
  }

  function tickSolo(p) {
    const a = A.get(p.id);
    if (a.plan) {
      const task = g.tasks.get(a.plan.taskId);
      if (!task || task.doer && task.doer !== p.id) { a.plan = null; return; }
      if (a.plan.stage === 'walk' && now >= a.plan.at) {
        try { g.openSite(p, task.site, now); g.startSolo(p, now); } catch { a.plan = null; return; }
        if (task.doer !== p.id) { g.leaveTask(p, now, { silent: true }); a.plan = null; return; }
        a.plan = { taskId: task.id, stage: 'doing', at: now + between(...k.soloTime) * SEC };
      } else if (a.plan.stage === 'doing' && now >= a.plan.at) {
        let ok = r() < k.soloSuccess;
        if (p.team === 'vampires') { g.updateThirst(p, now); if (r() < CORRUPT[stageOf(p.thirst)]) ok = false; }
        g.finishSolo(task, p, ok, now);
        if (!ok) { const e = g.events[g.events.length - 1]; e.blame = [p.id]; e.weight = k.wFail; }
        a.plan = null;
        setBusy(p, between(3, 10));
      }
      return;
    }
    const claimed = new Set([...A.values()].map((x) => x.plan && x.plan.taskId).filter(Boolean));
    const open = [...g.tasks.values()].filter((t) => t.kind === 'solo' && !t.doer && !claimed.has(t.id) && !(t.garlic && p.team === 'vampires'));
    if (open.length && r() < (p.team === 'vampires' ? 0.5 : 0.9)) {
      const t = open.sort((x, y) => x.expiresAt - y.expiresAt)[0];
      a.plan = { taskId: t.id, stage: 'walk', at: now + between(...k.walk) * SEC };
    }
  }

  function tickVampire(v) {
    if (v.leech && !v.leech.holdStart && r() < 0.2) {
      if (r() < k.vampLeech) {
        const targets = living().filter((q) => q.team === 'humans' && q.id !== v.lastLeechTarget);
        if (targets.length) {
          const q = pick(targets);
          g.leechStart(v, q.id, now);
          v.simLeechEnd = now + PRESETS[g.preset].leechHold;
        }
      } else v.leech = null;
    }
    if (v.simLeechEnd && now >= v.simLeechEnd) { try { g.leechEnd(v, now); } catch {} v.simLeechEnd = null; }
    if (now >= v.turnReadyAt && r() < 0.05) {
      const targets = living().filter((q) => q.team === 'humans' && !q.bitten).sort((x, y) => score(x, x.id) - score(y, y.id));
      if (targets.length) {
        const q = targets[Math.floor(r() * Math.min(3, targets.length))];
        g.bite(v, q.id, now);
        stats.turns++;
        if (v === starter) stats.turnsByStarter++;
        if (r() < k.confess) A.get(q.id).confessAt = now + between(5, 30) * SEC;
      }
    }
  }

  function tickHuman(h) {
    const a = A.get(h.id);
    // Confess a bite: the Priest cures if they can.
    if (h.bitten && a.confessAt && now >= a.confessAt) {
      a.confessAt = null;
      const priest = living().find((q) => q.role === 'priest' && q.team === 'humans');
      if (priest && now >= priest.priestReadyAt) { g.cure(priest, h.id, now); stats.cures++; }
    }
    // Ask the most suspicious player you haven't read recently.
    if (now >= a.nextAsk && !g.tempRequests.some((x) => x.from === h.id)) {
      a.nextAsk = now + between(...k.askEvery) * SEC;
      const others = living().filter((q) => q.id !== h.id).sort((x, y) => score(h, y.id) - score(h, x.id) + (r() - 0.5) * 3);
      if (others.length) { try { g.askTemp(h, others[0].id, now); } catch {} }
    }
    // Stake the top suspect once the evidence is strong enough.
    if (h.stakes > 0 && r() < 0.1) {
      const ranked = living().filter((q) => q.id !== h.id).map((q) => [q, score(h, q.id)]).sort((x, y) => y[1] - x[1]);
      if (ranked.length && ranked[0][1] >= k.stakeAt && ranked[0][1] - (ranked[1] ? ranked[1][1] : 0) >= k.stakeMargin) {
        const q = ranked[0][0];
        const guilty = q.team === 'vampires' || !!q.bitten;
        g.stake(h, q.id, now);
        if (guilty) stats.rightStakes++; else stats.wrongStakes++;
        if (q === starter && stats.firstVampireDiedAt == null) stats.firstVampireDiedAt = now - T0;
        if (q.team === 'vampires' && q !== starter) stats.turnedStaked++;
      }
    }
  }

  // Answer temperature requests, then spread the reading (vampires lie).
  function tickRequests() {
    for (const req of [...g.tempRequests]) {
      if (now < req.at + 5 * SEC) continue;
      const q = g.get(req.to);
      const p = g.get(req.from);
      let share = true;
      if (q.team === 'vampires') { g.updateThirst(q, now); share = !(stageOf(q.thirst) >= 2 && r() < k.vampRefuseWhenCold); }
      g.answerTemp(q, req.id, share, now);
      if (share && p.readings[q.id]) {
        const temp = p.readings[q.id].temp;
        const cold = temp < 36.2;
        own.get(p.id).set(q.id, (own.get(p.id).get(q.id) || 0) + (cold ? k.wCold : k.wWarm) * (1 - k.trustClaim));
        // The asker tells everyone. Vampires cover for each other, and sometimes frame humans.
        let claimCold = cold;
        if (p.team === 'vampires') claimCold = q.team === 'vampires' ? false : (cold || r() < k.vampFrame);
        add(q.id, (claimCold ? k.wCold : k.wWarm) * k.trustClaim);
      }
    }
  }

  while (g.phase === 'running' && now < T0 + 3 * 3600 * SEC) {
    now += SEC;
    g.tick(now);
    if (g.phase !== 'running') break;
    readNews();
    tickRequests();
    tickGroups();
    for (const p of living()) {
      if (g.phase !== 'running') break;
      if (!p.alive) continue; // staked earlier this second
      if (p.team === 'vampires') tickVampire(p); else tickHuman(p);
      if (p.alive && g.phase === 'running' && !busy(p) && !(p.simLeechEnd)) tickSolo(p);
    }
  }
  const res = g.result || { winner: 'none', text: 'timeout' };
  const cause = res.winner === 'humans' ? 'staked all' : /doom/.test(res.text) ? 'doom' : /equal/.test(res.text) ? 'parity' : 'timeout';
  const completedTurns = P.filter((p) => p.turnedAt).length;
  // Diagnostics for games where someone turned.
  const turnedAlive = P.filter((p) => p.turnedAt && p.alive);
  const humansAlive = P.filter((p) => p.alive && p.team === 'humans');
  stats.endStakesHeld = humansAlive.reduce((s, p) => s + p.stakes, 0);
  stats.turnedThirstAtEnd = turnedAlive.length ? Math.max(...turnedAlive.map((p) => { g.updateThirst(p, now); return p.thirst; })) : null;
  stats.turnedRank = turnedAlive.length ? (() => { const ranked = P.filter((q) => q.alive).sort((a, b) => (sus.get(b.id) || 0) - (sus.get(a.id) || 0)); return ranked.indexOf(turnedAlive[0]) + 1; })() : null;
  stats.turnedScore = turnedAlive.length ? (sus.get(turnedAlive[0].id) || 0) : null;
  stats.groupsDone = g.events.filter((e) => e.kind === 'collabdone').length;
  stats.groupsFailed = g.events.filter((e) => e.kind === 'fail' && /group/.test(e.text)).length;
  return { winner: res.winner, cause, minutes: (now - T0) / 60000, doom: g.doom, doomMax: g.doomMax, completedTurns, ...stats };
}

function summarise(label, results) {
  const n = results.length;
  const pct = (f) => `${Math.round(results.filter(f).length / n * 100)}%`;
  const avg = (f) => (results.reduce((s, x) => s + f(x), 0) / n);
  const mins = results.map((x) => x.minutes).sort((a, b) => a - b);
  const q = (p) => mins[Math.floor(p * (n - 1))].toFixed(1);
  const turnsDist = [0, 1, 2].map((t) => `${t}${t === 2 ? '+' : ''}: ${pct((x) => (t === 2 ? x.turnsByStarter >= 2 : x.turnsByStarter === t))}`).join(', ');
  console.log(`\n== ${label} (${n} games) ==`);
  console.log(`Humans win ${pct((x) => x.winner === 'humans')} | Vampires win ${pct((x) => x.winner === 'vampires')} (doom ${pct((x) => x.cause === 'doom')}, parity ${pct((x) => x.cause === 'parity')}) | unfinished ${pct((x) => x.cause === 'timeout')}`);
  console.log(`Length: median ${q(0.5)} min (middle half ${q(0.25)}–${q(0.75)})`);
  console.log(`Turns by the starting vampire: ${turnsDist} (avg ${avg((x) => x.turnsByStarter).toFixed(2)}); all turns per game ${avg((x) => x.turns).toFixed(2)}`);
  console.log(`Stakes per game: right ${avg((x) => x.rightStakes).toFixed(2)}, wrong ${avg((x) => x.wrongStakes).toFixed(2)} | cures ${avg((x) => x.cures).toFixed(2)} | final doom ${avg((x) => x.doom / x.doomMax * 100).toFixed(0)}%`);
  return results;
}

if (require.main === module) {
  const games = Number(process.argv[2]) || 400;
  const players = Number(process.argv[3]) || 9;
  for (const preset of ['standard', 'quick']) {
    summarise(`${PRESETS[preset].label}, ${players} players`, Array.from({ length: games }, () => runGame(preset, players)));
  }
}

module.exports = { runGame, summarise, K };
