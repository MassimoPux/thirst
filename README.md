# Thirst

A real-life social deduction game set in a gothic Carpathian village, played around a house with phones and QR codes.

One player starts as a vampire. Their thirst never stops rising, and the higher it gets, the more obvious they become. They have to turn other players before they're found, so the infection outlives them. Humans race between sites doing tasks to hold back the doom meter, and earn stakes from group tasks to hunt the vampires down.

## Look

Candlelit parchment cards with red cross-stitch bands like an embroidered rushnyk, icon gold for anything you press, oxblood for danger, a skyline of onion domes under a crescent moon, and Ruslan Display / Old Standard TT lettering.

## Sound

All sounds are synthesised in the browser with Web Audio (`public/sound.js`), so there are no audio files. Every sound is public, because anyone near a phone can hear it: secret events (thirst rising, being bitten or leeched, the leech hold) only vibrate.

- Night falls: a low bell and a wolf's howl
- Town bell: three slow tolls · a group task appears: one distant toll · a group task succeeds: a handbell flourish
- A death: a struck, dissonant low chord · a failed task: a dull thud · a task left undone: a quieter one
- Your own sounds: a chime on success, handbells in Toll the Bells, chains tightening in Bar the Gate, fires in Signal Fires, flames in Light the Icon Lamps, water at the holy well
- Once the doom meter passes 70%, a quiet heartbeat starts, quickening towards the end
- The end: a dawn chord if the humans win, a low dissonant one if the vampires win

Mute from the speaker button on the home screen or in the lobby (remembered per phone). On iPhone the ring/silent switch can also silence it.

## Running it

```
npm start        # http://localhost:3000
npm test         # rules checks + end-to-end server check
node test/sim.js 400 9   # balance simulator: 400 games of 9 players per preset
```

The simulator plays whole games with the real rules engine and simple agents (humans do tasks, ask for temperatures, confess bites and stake their top suspect; vampires leech, bite, sabotage group tasks, refuse when cold and lie about readings). The agents' behaviour is set by `K` at the top of `test/sim.js`; results are a guide to which way balance leans, not exact win rates.

No dependencies: plain Node.js (18+). Deploy to Render as a Web Service with `render.yaml` (the free plan works; the app pings itself during a game to stay awake).

## Files

- `game.js`: the rules engine. All timers, roles, thirst, bites, leeches, stakes and tasks. Decides what each phone is allowed to know.
- `server.js`: HTTP server, with live updates over Server-Sent Events.
- `public/`: the phone app (lobby, role briefing, home, task mini-games, leech hold, spectator mode, game-over timeline, printable QR cards).
- `test/`: rules and end-to-end tests.

## Setting up a game

1. Use the same Site QR cards as False Colours, Infection and Murder Mystery. The game uses 10 sites by default (Site 1–10), and the host can choose anywhere from 5 to 30 in the lobby. If you need to print them, the host can tap **Print QR cards** in the lobby; it prints just the sites in use.
2. In the lobby, the host picks how many sites to use, names each one after where its card is, picks the town square, and picks a length: **Standard** (20–30 min) or **Quick** (15–20 min).
3. Everyone joins with the 4-digit code or the lobby QR. The game **auto-balances for the number of players**: the recommended settings (in **Advanced settings**) update as people join, tuned with the simulator so the humans win about half the time at any size from 5 to 12 (12+ uses the 11-player settings). The host can change any of them; a changed value stays until it is cleared or **Reset all to recommended** is tapped. Changing the length preset resets them.
4. The host starts the night.

**Debug mode** (host, in the lobby) lets you test the whole game alone:

- **Bots:** add as many as you like. Untick **Bots act on their own** and they stay idle, apart from playing their part in group tasks.
- **Pick roles in the lobby:** for example, make yourself the vampire, or a bot the Priest. Anyone left on "Random role" is dealt as usual.
- **Play as any bot:** tap **Play as** and your phone takes that bot's seat, so you can do its tasks, leech, bite, stake or ring the bell as that bot. The bot stops acting on its own while you control it. **Back to me** returns you to your own seat.
- **Shortcuts:** start a leech event now, add a solo task, add doom, set a vampire's thirst (0, 50 or 90%), make a vampire ready to turn, make a bitten player turn now, give anyone a stake, kill anyone, or have a bot do a task and pass or fail it.
- **Also:** fake scans for every site in use, spawn any group task with two bots already in it, fast timers (×4), and a panel showing everyone's role, thirst and bites, plus the full timeline.

Bots tell you what they'd say out loud in group tasks, such as their grave mark or the colour of their fire.

## Rules in the app

- **Roles:** one Vampire, one Hunter (starts with a stake), one Priest, everyone else Human.
- **Wins:** humans win when no vampires or bitten players are left. Vampires win at parity (bitten players count as human) or when the doom meter fills.
- **Thirst** rises constantly. The starting vampire thirsts more slowly than anyone they turn (1.5× on Standard, 1.4× on Quick), so they have time to pass the torch. Symptoms by stage: falling body temperature, corrupted task inputs, and garlic tasks they can't do.
- **Body temperature is private.** You always see your own. To see someone else's, tap **Ask** next to their name; if they share, only you see the reading. Refusing, or not answering within 20 s, is announced to everyone. One request at a time, then a cooldown (45 s Standard, 30 s Quick). Readings can be lied about, so a reading you heard second-hand is only as good as the person telling you.
- **Leech events** come privately at intervals. The vampire picks anyone and holds for 12 s (10 s on Quick) to pause their thirst. The victim is not told: they can only notice by their own temperature dropping for a while. No leeching the same person twice in a row.
- **Turning** has a long cooldown. The bitten player is told, but not by whom, and turns when the bite window ends unless the Priest blesses them. Turning raises the sire's thirst by 10%.
- **Stakes:** staking a vampire or a bitten player kills only them. Staking an innocent kills both. Vampires can use stakes too. Roles are revealed on death.
- **Solo tasks** spawn at random sites: Trace the Wards (memory), Count the Vigil (counting), Light the Icon Lamps (speed), Draw from the Holy Well (timing; leaves you cold) and Braid the Garlic (vampires can't). A second player who scans watches instead. A failed task names the doer publicly. Failed or expired tasks add 1 doom.
- **Group tasks** need 3–4 players at one site. Success gives a stake to a random human in the group (bitten players are less likely; vampires never). Failure adds 3 doom and the announcement narrows down who was involved, without saying why. Five kinds, never the same twice in a row:
  - **Toll the Bells** (silent ordering): everyone has a secret bell number and taps in ascending order without talking, with one spare life. A failure names who played out of order.
  - **Copy the Grave Marks** (description): a scribe sees a page of 12 grave marks; everyone else reads the mark on their gravestone out loud and the scribe copies each one. Sometimes two people secretly share a mark. A failure names the readers whose marks didn't match, and the scribe.
  - **Bar the Gate** (synchronised hold): everyone holds a chain, split into left and right, and lets go together when the bar drops (1.5 s window). A failure names the chain that slipped.
  - **Signal Fires** (stations): watchman and keeper pairs (or one watchman and two keepers with 3 people). The watchman calls a fire's colour; the keeper lights it, three in a row, 8 s each. A failure names the pair.
  - **The Candle Tithe** (secret contribution): everyone secretly holds 3–7 church candles and gives what they choose; the total must reach 80% of all candles. Only the total is revealed.
- **Corrupted input** reaches group tasks too: a vampire's number, rune, flame or cue can be shown wrong, and their taps or gifts can be scrambled.
- **Town bell:** anyone can ring it to call everyone to the town square. Nobody has to come.
- **Dead players** spectate and see everyone's roles.

All timers are in `PRESETS` at the top of `game.js`; the per-size balance is `SIZE_TUNING` (the starting vampire's slowdown, and multipliers on the doom meter and turning cooldown).
