# PLAN: drawsome — MVP (multiplayer drawing & guessing game)

> Model budget: 19 steps, sized for Qwen4-35B-A3B UD-IQ3_XXS (small context) — each step touches at most 1 file (plus ≤2 Reads) and 1 logical unit (one module, one CSS concern, one screen).
> Context rule: each step may read **only** the files listed under "Reads".
> Progress mode: **status-fields** (single session) — Status fields are the truth for resume; commits are per-step ledger.
> Kickoff parameters: Model Qwen4-35B-A3B UD-IQ3_XXS via local provider; commits per-step; checkpoints every step; capabilities vision:no browser:no network:yes — no visual verification, acceptance is structural (grep / node / curl / code review).

## Sources (read in this order)
- none (empty repo; all knowledge is internal — socket.io, canvas, Intl API)

## Assumptions (locked decisions — non-negotiable on resume)
- **6 turns total (3 draws per player), 60s per turn, roles swap every turn** — rejected 10+ round marathons (FAILED for anonymous quick-match: no persistence means a long game is unfinishable; short games are the verified recipe for ephemeral pairing).
- **One 60s timer per turn shared by draw+guess; a correct guess ends the turn early** — rejected separate draw/guess timers (FAILED to justify: extra config surface, no gameplay gain; single shared timer is the verified recipe).
- **No letter-reveal hints; word shown to guesser as underscores (length only)** — rejected timed hint policy (FAILED: unspecified in brief and debate-prone; length display is the verified minimum Draw Something behavior).
- **~300 curated single-word lowercase English nouns embedded in `server/words.js`** — rejected remote word API (FAILED: offline/ephemeral requirement; embedded editable list is the verified recipe).
- **Vanilla ESM frontend, zero build step; socket.io client loaded from server-served `/socket.io/socket.io.js`** — rejected bundler (esbuild/vite) (FAILED: contradicts user's "no build step" stack decision; server-served client script is the verified recipe).
- **ESM everywhere (`"type": "module"` in package.json, `.js` modules both sides)** — rejected CommonJS (FAILED: interop tax with frontend `import`; ESM is the verified recipe).
- **express for static serving only; socket.io attached to the same http server; port 3000** — rejected hand-rolled `http.createServer` static handler (FAILED: mime/edge-case bugs; express is the one-dependency verified recipe).
- **Rules engine `server/rules.js` is pure: no socket.io, no timers, no DOM — caller drives ticks and guesses via exported functions** — rejected embedding rules in socket handlers (FAILED: couples transport to logic, blocks future game modes; pure module is the verified recipe for the modularity requirement).
- **Country data lives in `shared/countries.js` (single source: server validates, client dropdown renders); tz→country via `Intl.DateTimeFormat().resolvedOptions().timeZone` + explicit map; Palestine 🇵🇸 hardcoded** — rejected geo-IP API and npm country packages (FAILED: network dependency + Palestine missing from ISO-derived lists; manual list incl. PS is the verified recipe).
- **Screenshot is client-side: offscreen canvas composite (drawing + word + both usernames) → `toDataURL` → `<a download>`** — rejected server-side rendering (FAILED: node-canvas dependency and round-trip for zero benefit; client composite is the verified recipe).
- **Pairing: in-memory FIFO queue for quick match; 5-char room codes from unambiguous alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (no O/0/I/1); rooms/queues dropped when empty or on disconnect** — rejected persistent rooms/redis (FAILED: contradicts no-persistence requirement; in-memory maps are the verified recipe).
- **Guess validation is server-side only (lowercase, trim, strip non-letters); client never trusted** — rejected client-side checking (FAILED: trivially bypassable; server check is the verified recipe).
- **All state in in-memory Maps keyed by socket.id; disconnect removes the player and aborts their game** — rejected session cookies/storage (FAILED: contradicts "no accounts, no persistence"; socket.id maps are the verified recipe).
- **Drawing transport: incremental stroke points (`{x,y}` segments) over socket events, not canvas snapshots** — rejected base64 image chunking (FAILED: bandwidth-heavy and laggy; point strokes are the verified recipe).
- **No test framework: acceptance = grep/node/curl structural checks + `scripts/smoke.mjs` two-client smoke test** — rejected vitest/jest (FAILED: no test suite exists and adding a framework is out of scope; a node script is the verified recipe).
- **No emoji/sticker chat; guess input is the only in-game communication** — rejected Draw Something emoji chat (FAILED: scope creep beyond the brief; guess-only is the verified recipe).
- **First drawer of a game decided by server-side random choice at game start** — rejected "creator always draws first" (FAILED: unfair bias in private rooms; random is the verified recipe).

## Rules (inherited by every step)
- No visual verification anywhere (vision:no): every acceptance check is text-based (grep/node/curl/code review).
- One logical unit per step; ≤1 file written; Reads ≤2 files.
- Event-name contract and stroke format are locked in "Cross-step notes" — steps read them instead of re-inventing.
- Commit after each step: `([branch]) step N: <title>`.
- Never open/inspect images; screenshot feature is verified by code + stats only.

## Step 1 — Scaffold package.json + install socket.io
- **Goal:** Initialize the Node project (ESM) with `socket.io` installed and `start`/`smoke` scripts defined.
- **Reads:** none
- **Writes:** `package.json`
- **Acceptance:** `package.json` contains `"type": "module"`, `"start": "node server/index.js"`, `"smoke": "node scripts/smoke.mjs"`, and a `socket.io` dependency; `node -e "import('socket.io').then(m=>console.log(typeof m.Server))"` prints `function`.
- **Verify:** `node -e "import('socket.io').then(m=>console.log(typeof m.Server))"`
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 2 — shared/countries.js (country dataset + tz resolver, incl. Palestine)
- **Goal:** Create the single source of country data — `{code, name, flag, timezones[]}` for ≥150 countries including Palestine (`PS`, `🇵🇸`) — plus `countryFromTimezone(tz)` resolver.
- **Reads:** none
- **Writes:** `shared/countries.js`
- **Acceptance:** `node --input-type=module -e "import('./shared/countries.js').then(m=>{const ps=m.COUNTRIES.find(c=>c.code==='PS');console.log(m.COUNTRIES.length>=150, ps&&ps.flag==='🇵🇸', m.countryFromTimezone('Europe/Madrid')?.code)})"` prints `true true ES`.
- **Verify:** the node command above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 3 — server/words.js (embedded word list)
- **Goal:** Embed ~300 curated, common, drawable single-word English nouns as `export const WORDS`.
- **Reads:** none
- **Writes:** `server/words.js`
- **Acceptance:** `node --input-type=module -e "import('./server/words.js').then(m=>console.log(m.WORDS.length>=300, new Set(m.WORDS).size===m.WORDS.length, m.WORDS.every(w=>/^[a-z]+$/.test(w))))"` prints `true true true`.
- **Verify:** the node command above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 4 — server/rules.js (pure rules engine)
- **Goal:** Build the transport-independent rules engine: `RULES` config (TURN_SECONDS=60, TURNS=6, WORDS source), `createGame({words, seed})`, and pure functions `pickWord`, `applyGuess(state, text)`, `tick(state, now)`, `advance(state)` that handle scoring state, role swap, and `phase: 'playing'|'ended'` — no socket.io, no timers, no I/O.
- **Reads:** `server/words.js`
- **Writes:** `server/rules.js`
- **Acceptance:** node smoke (heredoc or `node --input-type=module -e ...`) creates a game, applies a correct guess → turn advances + roles swapped; `tick` past deadline → advances; after 6 turns `phase==='ended'`; wrong guess leaves state unchanged; prints `RULES OK`.
- **Verify:** the node smoke command written into the step commit message
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 5 — server/pairing.js (quick match + private rooms)
- **Goal:** Implement in-memory pairing: FIFO `quickMatch(socketId)` queue, `createRoom(socketId)` → 5-char code from the unambiguous alphabet, `joinRoom(socketId, code)`, and `leave(socketId)` cleanup; wrong/unknown codes rejected.
- **Reads:** none
- **Writes:** `server/pairing.js`
- **Acceptance:** node check: two quickMatch calls pair and return both ids; `createRoom` code matches `/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/`; `joinRoom` with that code pairs; unknown code returns null; prints `PAIRING OK`.
- **Verify:** the node check command
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 6 — server/game.js (GameRoom: rules + timers + events)
- **Goal:** Implement `GameRoom` binding `rules.js` state to real timers and an `onEvent(name, payload)` callback: `turn:start` (role, wordLength, round), word revealed only to drawer, `turn:end` (guesserCorrect, next roles), `game:end`; a player disconnect calls `abort()`.
- **Reads:** `server/rules.js`
- **Writes:** `server/game.js`
- **Acceptance:** node check with fake `onEvent`: start → `turn:start` fired with wordLength = word length; drawer sends correct guess via rules → `turn:end` with `guesserCorrect:true`; simulated ticks to timeout also fire `turn:end`; disconnect fires `abort` and clears timers; prints `GAME OK`.
- **Verify:** the node check command
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 7 — server/handlers.js (socket event wiring)
- **Goal:** Wire socket.io events to pairing/game per the Cross-step contract: inbound `profile:set`, `match:quick`, `room:create`, `room:join`, `game:draw`, `game:guess`; outbound `paired`, `room:created`, `turn:start`, `game:stroke`, `game:guess`, `turn:end`, `game:end`; guesses normalized + validated server-side via rules before broadcast.
- **Reads:** `server/game.js`, `server/pairing.js`
- **Writes:** `server/handlers.js`
- **Acceptance:** `node --input-type=module -e "import('./server/handlers.js').then(m=>console.log(typeof m.register))"` prints `function`; `grep -c "game:guess" server/handlers.js` ≥ 1 and `grep -c "match:quick" server/handlers.js` ≥ 1; code review: no guess accepted without server-side normalization.
- **Verify:** the two commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 8 — server/index.js (bootstrap: http + express static + socket.io)
- **Goal:** Start the app: http server on port 3000, express serving `public/` and `/shared`, socket.io attached to the same server, `register(io)` mounted, graceful start log.
- **Reads:** `server/handlers.js`
- **Writes:** `server/index.js`
- **Acceptance:** `node server/index.js &` then `curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/socket.io/socket.io.js` prints `200`; `kill %1`. (Static 404 for `/` is acceptable at this stage.)
- **Verify:** the curl command above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 9 — public/index.html (page structure)
- **Goal:** Create the single HTML page: lobby screen (username input, country dropdown, quick-match button, room create/join UI) and game screen (canvas, color/size controls, guess input, feed, timer, round counter, screenshot button), loading `/socket.io/socket.io.js`, `css/tokens.css`, `css/app.css`, and `js/main.js` as a module.
- **Reads:** none
- **Writes:** `public/index.html`
- **Acceptance:** `grep -c 'id="screen-lobby"' public/index.html` = 1, same for `screen-game`, `canvas`, `guess-input`, `username-input`, `country-select`, `quick-match`, `room-code`; `grep -c 'socket.io/socket.io.js' public/index.html` ≥ 1; `grep -c 'type="module"' public/index.html` ≥ 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 10 — public/css/tokens.css (design tokens)
- **Goal:** Define the neo-brutalist token layer in `:root`: flat bold palette (≥8 colors), 3px border width, hard offset shadows (e.g. `4px 4px 0`), wobbly border-radius values, `--wobble` keyframes, font stacks.
- **Reads:** none
- **Writes:** `public/css/tokens.css`
- **Acceptance:** `grep -c ":root" public/css/tokens.css` ≥ 1; `grep -cE "^\s*--" public/css/tokens.css` ≥ 15; `grep -c "@keyframes wobble" public/css/tokens.css` = 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 11 — public/css/app.css (component styles)
- **Goal:** Style all UI from tokens: screens, cards, thick-bordered buttons with offset hard shadows + hover wobble, lobby form, canvas frame, feed, timer bar, guess input — slightly sketchy feel via wobbly radii/rotation.
- **Reads:** `public/css/tokens.css`
- **Writes:** `public/css/app.css`
- **Acceptance:** `grep -c "var(--" public/css/app.css` ≥ 20; `grep -c "box-shadow" public/css/app.css` ≥ 3; code review: no hardcoded colors outside tokens.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 12 — public/js/net.js (socket client wrapper)
- **Goal:** Wrap the socket.io client: `createNet()` connects to same origin, exposes `on(name, fn)` / `emit(name, payload)` / `disconnect()`, and handles `connect`/`disconnect`/`connect_error` with a status callback.
- **Reads:** none
- **Writes:** `public/js/net.js`
- **Acceptance:** code review + `grep -c "io(" public/js/net.js` ≥ 1; every event name in the file appears in the Cross-step contract; `grep -c "export" public/js/net.js` ≥ 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 13 — public/js/ui.js (DOM helpers)
- **Goal:** Implement DOM helpers used by other modules: `showScreen(id)`, `setPlayer(slot, {username, flag})` (flag emoji next to name), `pushFeed(text)`, `setTimer(fraction)`, `setRound(n)`, `setRole(role)`.
- **Reads:** `public/index.html`
- **Writes:** `public/js/ui.js`
- **Acceptance:** `grep -cE "export (function|const)" public/js/ui.js` ≥ 6; every id referenced exists in `public/index.html` (code review against step 9's ids).
- **Verify:** the grep command + code review
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 14 — public/js/lobby.js (profile + pairing UI)
- **Goal:** Implement lobby behavior: auto-detect country from `Intl.DateTimeFormat().resolvedOptions().timeZone` via `shared/countries.js`, populate the override dropdown from `COUNTRIES` (Palestine included), validate username, and wire quick-match / create-room / join-room buttons to net events.
- **Reads:** `shared/countries.js`, `public/js/net.js`
- **Writes:** `public/js/lobby.js`
- **Acceptance:** `grep -c "resolvedOptions().timeZone" public/js/lobby.js` ≥ 1; `grep -c "COUNTRIES" public/js/lobby.js` ≥ 1; `grep -cE "match:quick|room:create|room:join" public/js/lobby.js` ≥ 3; code review: manual dropdown selection overrides auto-detect.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 15 — public/js/game.js (drawing canvas + guesses)
- **Goal:** Implement the game screen logic: pointer-event drawing that emits `game:draw` stroke segments, color/size pickers, guess input emitting `game:guess`, incoming stroke rendering, role-dependent UI (drawer sees word, guesser sees input), timer/round display hooks.
- **Reads:** `public/js/net.js`
- **Writes:** `public/js/game.js`
- **Acceptance:** `grep -c "pointerdown" public/js/game.js` ≥ 1; `grep -c "pointermove" public/js/game.js` ≥ 1; `grep -c "game:draw" public/js/game.js` ≥ 1; `grep -c "game:guess" public/js/game.js` ≥ 1; code review: local guess also lowercased/trimmed before send.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 16 — public/js/screenshot.js (PNG export)
- **Goal:** Implement `downloadScreenshot({canvas, word, players})`: composite the drawing canvas onto a padded offscreen canvas with the word + both usernames + flags drawn as text, then trigger client-side download via `toDataURL('image/png')` and a temporary `<a download>`.
- **Reads:** `public/js/ui.js`
- **Writes:** `public/js/screenshot.js`
- **Acceptance:** `grep -c "toDataURL('image/png')" public/js/screenshot.js` ≥ 1; `grep -c "download" public/js/screenshot.js` ≥ 1; `grep -c "createElement('a')\|createElement(\"a\")" public/js/screenshot.js` ≥ 1; code review: word and both usernames appear in the composite text.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 17 — public/js/main.js (wiring)
- **Goal:** Wire everything: import net/ui/lobby/game/screenshot, map every server event from the Cross-step contract to the right handler, start the connection on load, and hook the screenshot button.
- **Reads:** `public/js/net.js`, `public/js/game.js`
- **Writes:** `public/js/main.js`
- **Acceptance:** `grep -c "import" public/js/main.js` ≥ 5; `grep -cE "turn:start|game:stroke|game:guess|turn:end|game:end" public/js/main.js` ≥ 5; code review: no unhandled server event from the contract.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 18 — scripts/smoke.mjs (two-client smoke test)
- **Goal:** Write a scripted smoke test using `socket.io-client` that spawns `node server/index.js`, connects two clients, profiles them, quick-matches, plays one full turn (drawer guesses via the guesser client) and asserts `turn:end` with `guesserCorrect:true`, then asserts the game reaches `game:end` after simulated fast turns (or aborts cleanly) — exiting non-zero on any failure.
- **Reads:** `server/handlers.js`
- **Writes:** `scripts/smoke.mjs`
- **Acceptance:** `npm run smoke` exits 0 and prints `SMOKE PASS`.
- **Verify:** `npm run smoke`
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Step 19 — README.md (run + play docs)
- **Goal:** Document: prerequisites, `npm install`, `npm start`, open `http://localhost:3000`, how to play (quick match vs room code), rule summary (6 turns, 60s, roles swap), project layout, and how to edit `server/words.js`.
- **Reads:** `package.json`
- **Writes:** `README.md`
- **Acceptance:** `grep -c "npm start" README.md` ≥ 1; `grep -c "localhost:3000" README.md` ≥ 1; `grep -c "words.js" README.md` ≥ 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** TODO
- **Summary:** —

## Cross-step notes
- **Port:** 3000 everywhere. **Static routes:** `public/` at `/`, `shared/` at `/shared/` (client imports `shared/countries.js` as a module).
- **Socket event contract (locked):**
  - Client→server: `profile:set {username, countryCode}`, `match:quick`, `room:create`, `room:join {code}`, `game:draw {x, y, last: {x, y}|null, color, size}`, `game:guess {text}`.
  - Server→client: `paired {you: {id, username, flag}, opponent: {username, flag}}`, `room:created {code}`, `turn:start {role: 'drawer'|'guesser', round, turns, wordLength, endsAt}`, `game:stroke {x, y, last, color, size, from}`, `game:guess {username, text, correct}`, `turn:end {guesserCorrect, guesserUsername, nextRound, roles: {drawer, guesser}}`, `game:end {turnsPlayed}`.
- **Word secrecy:** word travels only to the drawer (`turn:start` payload for drawer includes `word`; guesser payload has `wordLength` only). Server enforces this in handlers.
- **Rules config (single place):** `server/rules.js` exports `RULES = {TURN_SECONDS: 60, TURNS: 6}` — future modes/modes changes edit this one object.
- **Room-code alphabet:** `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (5 chars, no O/0/I/1).
- **Country payload:** `{code, name, flag}`; flag emoji rendered client-side next to usernames.
- **No persistence anywhere:** Maps keyed by socket.id; disconnect ⇒ leave/abort.
