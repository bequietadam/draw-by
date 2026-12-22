# draw-by

A real-time, two-player drawing & guessing game in the browser. One player draws a secret
word, the other tries to guess it — then you swap roles. Built with a vanilla ES-module
client and a Node + [socket.io](https://socket.io) server. No accounts, no database: rooms
and games live in memory and disappear when players disconnect.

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

Automated two-client smoke test (spawns the server, plays scripted games with fake clients,
prints `SMOKE PASS` and exits 0 on success):

```bash
npm run smoke
```

## How to play

1. **Profile** — enter a username (max 20 chars) and pick your country or territory; your
   flag shows next to your name for both players.
2. **Get matched** — choose one:
   - **Quick match** — you join a FIFO queue and are paired with the next waiting player.
   - **Private room** — create a room and share its 5-character code (no ambiguous
     characters — the alphabet excludes O/0/I/1); the other player enters it to join.
3. **Timer preference (optional)** — before matchmaking, pick **30 / 60 / 90 / 210** seconds
   per turn or **unlimited (∞)**. The setting applies to your *next* game, never the one in
   progress. If both players disagree, the shorter timer wins.
4. **During the game**:
   - The **drawer** sees the secret word and draws it on the canvas (color picker + brush
     size 2–40). The **guesser** sees only the word's length and types guesses.
   - Guesses are matched case-insensitively with surrounding whitespace trimmed.
   - **Screenshot** button — saves a PNG snapshot of the current board, players and flags.
   - In unlimited mode the drawer also gets a **Give up & reveal word** button.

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
- **Disconnect = leave.** There is no persistence anywhere; if a player disconnects, the
  game aborts cleanly for the other player.

## Project layout

```
server/          Node + socket.io backend
  index.js       server bootstrap, static routes, port 3000
  handlers.js    socket event handlers (the event contract)
  game.js        game state machine + caller-driven clock
  pairing.js     quick-match queue + private room codes
  rules.js       pure rules engine: turns, scoring, rate-limit constants
  words.js       the word list (plain array of nouns)
public/          static client
  index.html     entry page
  css/           tokens.css (design tokens) + app.css (components)
  js/            client modules (net, ui, lobby, game, screenshot, main)
  flags/         hand-made flag SVGs for regions without emoji flags
shared/
  countries.js   country/territory list + flags — single source for client and server
scripts/
  smoke.mjs      scripted two-client smoke test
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