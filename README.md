# Drawsome

An in-browser, Draw Something–style two-player drawing & guessing game.
Vanilla ES-module client + Node server with [socket.io](https://socket.io/). No database —
all state lives in memory and disappears when players disconnect.

## Requirements

- Modern Node.js (the project uses ESM; `"type": "module"` in package.json).
- Nothing else — dependencies are `express`, `socket.io`, and `socket.io-client`.

## Run it

```bash
npm install   # install dependencies
npm start     # start the server
```

Then open <http://localhost:3000> in your browser. The server listens on port **3000**.

Optional dev smoke test (spawns the server, plays scripted games with two fake clients,
prints `SMOKE PASS` on success):

```bash
npm run smoke
```

## How to play

1. Enter a username and pick a country (your flag shows next to your name).
2. Choose how to play:
   - **Quick match** — you are paired FIFO with the next waiting player.
   - **Room code** — create a room and share its 5-character code (letters/digits
     without ambiguous characters like O/0/I/1); the other player enters it to join.
3. The game alternates **drawer** and **guesser** each turn. The drawer secretly sees a
   word and tries to draw it; the guesser types guesses. First correct guess ends the turn.
4. You can set the turn timer before matchmaking: **30 / 60 / 90 / 210** seconds, or
   **unlimited**. The setting applies to your *next* game, never the one in progress.

## Rules summary

- **6 turns** per game; roles swap every turn (drawer becomes guesser and vice versa).
- **Default timer: 60 seconds** per turn (options: 30 / 60 / 90 / 210, or unlimited).
- Timer changes are rate-limited — spamming `timer:set` earns a temporary ban; the
  server tells you how many ban-seconds remain.
- The word is visible only to the drawer. In unlimited mode the drawer may give up,
  which reveals the word to both players and ends the turn.

## Project layout

```
server/          Node + socket.io backend
  index.js       server bootstrap, static routes, port 3000
  handlers.js    socket event handlers (the event contract)
  game.js        game state machine (turns, rounds, scoring)
  pairing.js     quick-match queue + private room codes
  rules.js       RULES config: timer options, default timer, turn count, rate limits
  words.js       the word list (plain array of nouns)
public/          static client
  index.html     entry page
  css/           stylesheets
  js/            client modules (net, ui, lobby, game, main, screenshot)
  flags/         local flag assets
shared/
  countries.js   country payload shared by client and server
scripts/
  smoke.mjs      scripted two-client smoke test
```

## Editing the word list

Words live in `server/words.js` as a plain JavaScript array of nouns, one string per
entry. Add or remove entries there (e.g. `"octopus",`), then restart the server
(`npm start` again). No other file needs to change — the game picks the words up
automatically on the next game.
