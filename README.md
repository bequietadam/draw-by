# draw-by

A real-time, two-player drawing & guessing game in the browser. One player draws a secret
word, the other tries to guess it — then you swap roles. Built with a vanilla ES-module
client and a Node + [socket.io](https://socket.io) server. No accounts, no database: rooms
and games live in memory — a sync game pauses when a player disconnects and can be resumed
(an async room idles out after 24 hours).

## Requirements

- Modern Node.js (the project is ESM — `"type": "module"` in package.json).
- Nothing else. Dependencies: `express`, `socket.io` (plus `socket.io-client` for the
  automated test).

## Run it

```bash
npm install   # install dependencies
npm start     # start the server on port 3000
```

Then open <http://localhost:3000> in your browser (two tabs, two players, or two devices on
the same network).

Automated smoke tests (each spawns the server, plays scripted games with fake clients, and
exits 0 on success):

```bash
node scripts/smoke-sync.js    # sync gameplay regression (83 assertions)
node scripts/smoke-async.js   # async turn-based rounds (28 assertions)
node scripts/smoke-modes.js   # mode flows: async rooms, rejoin, pause/resume, destroy
npm run smoke                 # legacy MVP smoke (scripts/smoke.mjs)
```

## How to play

1. **Profile** — enter a username (max 20 chars) and pick your country or territory; your
   flag shows next to your name for both players.
2. **Pick your mode** — **Sync** (live, real-time) or **Async** (turn-based). The lobby
   selector applies to both quick match and room codes and is remembered per device.
3. **Get matched** — choose one:
   - **Quick match** — you join a per-mode FIFO queue and are paired with the next waiting
     player.
   - **Private room** — create a room and share its 5-character code (no ambiguous
     characters — the alphabet excludes O/0/I/1); the other player enters it to join.
     The URL carries the code (`/?room=CODE`) — opening such a URL auto-rejoins that room
     for the same device.
4. **Timer preference (optional)** — before matchmaking, pick **30 / 60 / 90 / 210** seconds
   per turn or **unlimited (∞)**. The setting applies to your *next* game, never the one in
   progress. If both players disagree, the shorter timer wins.
5. **During the game**:
   - The **drawer** sees the secret word and draws it on the canvas (color picker + brush
     size 2–40). The **guesser** sees only the word's length and types guesses.
   - Guesses are matched case-insensitively with surrounding whitespace trimmed.
   - **Screenshot** button — saves a PNG snapshot of the current board, players and flags.
   - In unlimited mode the drawer also gets a **Give up & reveal word** button.

## Game modes

- **Sync** — the classic live game: both players present, real-time stroke relay, per-turn
  countdown. A mid-game disconnect pauses the game and allows resume (see Rules).
- **Async** — pairing happens live (both players present at match time), then EVERY round
  is turn-based: the drawer draws (the strokes are recorded), the other player starts the
  round whenever they like, replays the recording and guesses. No live pressure; the room
  waits indefinitely (24-hour idle TTL is the only close mechanism).

## Rules

- **6 turns** per game; **roles swap every turn** (drawer becomes guesser and vice versa).
- **The word is secret.** Only the drawer receives it; the guesser gets the word length
  only. The server enforces this — the word never travels to the guesser.
- **Turn timer.** Default 60 seconds per turn, or your preferred option. The first correct
  guess ends the turn immediately. Under the hood the rules engine awards the guesser +1
  point for a correct guess (the MVP UI does not display scores yet).
- **Timeout.** If the timer runs out with no correct guess, the turn ends without a point
  and roles swap.
- **Unlimited mode (∞).** No per-turn countdown. The drawer may give up at any time, which
  reveals the word to *both* players and ends the turn without a point.
- **Timer rate limit.** At most 10 timer changes per rolling 30-second window. The 11th
  change triggers a 60-second ban; a second violation escalates to a 30-minute ban (held at
  30 minutes from then on). While banned, every `timer:set` is rejected with the remaining
  ban seconds, which the lobby displays.
- **Disconnect — sync mode.** The game PAUSES: the remaining player is notified (`room:paused`),
  inputs freeze, and the room waits indefinitely. The disconnected player can rejoin from the
  same device/browser (identity-aware, or via the `/?room=CODE` URL) and resume the same game
  with the board replayed. If the other player leaves too (Home, or both sockets close), the
  game is destroyed.
- **Disconnect — async mode.** Rounds are turn-based and already survive disconnects; the
  room idles out after 24 hours.
- **Memory only.** Everything lives in server memory — a server restart loses all rooms,
  games and pause states.

## Project layout

```
server/          Node + socket.io backend
  index.js       server bootstrap, static routes, port 3000
  handlers.js    socket event handlers (the event contract)
  game.js        game state machine + caller-driven clock (pause/resume for sync)
  pairing.js     per-mode FIFO queues + private room codes
  asyncRound.js  async rounds: recording replay + guess resolution
  roomStore.js   in-memory room store (24h idle TTL)
  rules.js       pure rules engine: turns, scoring, rate-limit constants
  words.js       the word list (plain array of nouns)
public/          static client
  index.html     entry page
  css/           tokens.css (design tokens) + app.css (components)
  js/            client modules (net, ui, lobby, game, screenshot, device, main)
  flags/         hand-made flag SVGs for regions without emoji flags
shared/
  countries.js   country/territory list + flags — single source for client and server
scripts/
  smoke.mjs      legacy MVP two-client smoke test
  smoke-sync.js  sync regression suite (83 assertions)
  smoke-async.js async round suite (28 assertions)
  smoke-modes.js mode flows: async rooms, rejoin, pause/resume, destroy
```

## Editing the word list

Words live in `server/words.js` as a plain JavaScript array of nouns, one string per entry.
Add or remove entries there (e.g. `"octopus",`), then restart the server (`npm start`
again). No other file needs to change — the next game picks the words up automatically.

## Flags & countries

The country list in `shared/countries.js` covers UN member states plus a few territories
and sub-national regions (Catalonia, Scotland, Wales, …). Regions without a Unicode flag
emoji use a local SVG from `public/flags/`; everything else renders as an emoji. To add a
country, extend that one file — client and server both read it.