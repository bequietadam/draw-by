# CONTEXT — drawsome

A "Draw Something"-style in-browser 2-player drawing & guessing game: Node.js + socket.io server, vanilla-JS (no build step) frontend, ephemeral in-memory state, neo-brutalist UI.

<!-- Append-only. Seeded by the planning subagent; step subagents append 1-3 lines per notable
     decision. NEVER rewritten wholesale; a new session reads it and never truncates it.
     ~100 lines is a guideline, not a cap — it extends to 150+ as the project grows. -->

## Key architectural decisions
- Rules engine (`server/rules.js`) is pure — no socket.io/timers/DOM — so future game modes and rule changes never touch the transport (PLAN Assumptions).
- `shared/countries.js` is the single country source for both server validation and the client dropdown; Palestine 🇵🇸 hardcoded (missing from ISO-derived lists).
- socket.io client script served by the server at `/socket.io/socket.io.js`; no bundler, ESM everywhere.
- Express serves static files only; socket.io shares the same http server (port 3000).

## Naming / API conventions
- Socket events locked in PLAN "Cross-step notes": `profile:set`, `match:quick`, `room:create`, `room:join`, `game:draw`, `game:guess` (in); `paired`, `room:created`, `turn:start`, `game:stroke`, `game:guess`, `turn:end`, `game:end` (out).
- ESM only (`"type": "module"`); one module per file; frontend modules under `public/js/`, server under `server/`, shared data under `shared/`.

## Durable "why"
- No accounts/persistence/leaderboards by product decision — everything in Maps keyed by socket.id; disconnect aborts the game.
- No visual verification (vision:no model) — acceptance is grep/node/curl structural checks + `scripts/smoke.mjs`; never claim a feature "looks right".
- Locked decisions with rejected alternatives live in PLAN.md "Assumptions" — cross-reference, don't re-litigate.

## Step log (notable decisions)
- Step 1: socket.io pinned at ^4.8.4 (npm latest 4.x); npm default cache had root-owned files, installs need `--cache /tmp/npm-cache-drawsome` (or fix ~/.npm ownership).
- Step 2: `shared/countries.js` = 222 entries; codes are ISO 3166-1 alpha-2 for sovereign/observer states, Group A regions use ISO 3166-2 subdivision codes (e.g. ES-CT, GB-SCT) with `flagUrl` SVGs; Group B emoji territories keep alpha-2 codes (PR, GL, …). `countryFromTimezone(tz)` resolves tz → entry.
- Step 2 recovery note: implementation subagent was killed after writing the file but before committing; bookkeeping subagent re-ran acceptance, committed, and closed the step — file itself was untouched.
- Step 2b: 8 flag SVGs (catalonia, basque-country, galicia, scotland, wales, brittany, sicily, sardinia) hand-authored as stylized approximations in 4 sub-steps (2b1–2b4, 2 SVGs each) after the first child exhausted context; all viewBox="0 0 3 2", plain geometry, no external refs. Sicily/Sardinia shapes + Galician band direction + Breton stripe order are best-effort — pending user visual review.
- Step 3: `server/words.js` = 329 unique words (≥300 target), 17 commented category groups; near-duplicate concepts pruned (e.g. no desk+table, hill+mountain, sea+ocean, jungle+forest, cap+hat, pan+pot, stove+oven, noodle+pasta pairs); editable single array literal — README step should mention editing it.
- Step 4: rules engine immutability convention — all exported functions return NEW state objects (shallow copy + updated fields), input never mutated; no-ops (wrong guess, ended-game calls) return structurally identical copies. `state.words` shared by reference, read-only.
- Step 4: seeding — mulberry32 PRNG carried as integer `state.rngState` (no closures); seeded games (word order + first drawer) replay deterministically; unseeded games get a random seed. `createGame`/`advance`/`applyGuess` accept optional `now` for deterministic tests (default Date.now()).
- Step 5: `server/pairing.js` is a module-level singleton (named exports `quickMatch`/`createRoom`/`joinRoom`/`leave`); `quickMatch` returns `[first, second]` (FIFO) once ≥2 wait or null; `createRoom`/`joinRoom` pull a waiting player out of the queue.
- Step 5: room lifecycle — a room is NOT destroyed when pairing completes; it lives until the last player `leave()`s (empty rooms deleted ⇒ stale codes always dead). Game end routes through the same leave() cleanup path.
- Step 6: `GameRoom` (`server/game.js`) — `new GameRoom({players:[{id,username}×2], timerSeconds, onEvent, seed?, words?, now?, timeoutMs?})`; first `turn:start` fires on construction; methods `guess(text)`/`giveUp()`/`tick(now)`/`abort()`. Unlimited (timerSeconds null) schedules NO timer and `turn:start.endsAt === null`.
- Step 6: word-reveal targeting — `onEvent(name, payload, playerIndex?)`; playerIndex omitted = broadcast to both. `turn:start` emitted twice (targeted): drawer's copy carries `word`, guesser's never does; `turn:end` (incl. giveup word reveal) and `game:end` are broadcasts. Optional `timeoutMs` ctor option overrides the scheduled delay (test hook only; deadline math still from rules state).
- Step 7a: `server/handlers.js` timer layer — helpers `createRateLimiter(now?)` / `createTimerPreferenceStore()` / `isValidTimerSeconds(s)` + `register(io, {now}?)` returning `{prefs, limiters}` for 7b/tests. Ladder: violation #1 → 60s ban, #2 (during/after) → 1800s, ≥3 hold (attempts inside an active ban never extend it).
- Step 7a: invalid seconds policy — silently ignored (not stored, no `timer:error` since that event is reserved for bans, does not consume the rate-limit window). Valid: 30|60|90|210|null.
- Step 7b: games tracked as `Map<socketId, {room, players:[idA,idB]}>` — BOTH socket ids map to the same entry; `game:end`/disconnect run the same cleanup (pairing.leave both + games-map removal; disconnect also `room.abort()`).
- Step 7b: profile rejection policy — invalid username/countryCode → `profile:error {reason}` (chosen error emit; `timer:error` stays reserved for bans); pairing events without a stored profile are ignored. Game timer: unset pref → DEFAULT 60; conflicting prefs → shorter wins (null = ∞).
- Step 8: bootstrap — express ^5.3.0 (ESM import), port 3000; `public/` at `/`, `shared/` at `/shared`; socket.io attached to the same http server; `register(io)`; SIGINT/SIGTERM graceful close. Executed directly by the parent after two zero-output subagent deaths (see HANDOFF).
- Step 9: public/index.html element-id inventory for later steps — screen-lobby / screen-game (hidden attr), username-input, country-select (EMPTY; main.js populates from shared/countries.js), timer-select + next-timer-select (Unlimited = value "null" → parse to null; 60 selected), quick-match, room-create / room-code / room-join, canvas (800×600), color-picker, size-picker, guess-form / guess-input, feed, round, timer, role-badge, screenshot-btn, giveup-btn (hidden attr; drawer+unlimited only), lobby-status. Executed directly by parent (3-strike zero-output streak).
- Step 10: token names app.css (step 11) must consume — colors `--c-bg/--c-surface/--c-ink/--c-red/--c-orange/--c-yellow/--c-green/--c-blue/--c-purple/--c-pink/--c-muted`; structure `--border-w` (3px) + `--border-color`, wobbly radii `--radius-wobble-a/b/c` + `--radius-pill`; shadows `--shadow-hard-sm/--shadow-hard/--shadow-hard-lg` (all `0` blur, ink); type `--font-display` (comic stack) + `--font-body`; motion `--wobble-dur/--wobble-ease` + `@keyframes wobble` (smooth loop, ends at 0% pose); timer states `--timer-ok/warn/danger`. No component selectors in tokens.css.
- Step 11: timer-bar contract for ui.js (step 13) `setTimer(fraction)` — set `#timer` style property `--timer-fraction` (0..1, bar width) and attribute `data-state` = `ok` (>50%) | `warn` (20–50%) | `danger` (≤20%); `#timer::after` in app.css renders the bar with `--timer-ok/warn/danger`. Buttons already wobble on hover via CSS; JS need not add classes. `[hidden] { display:none !important }` is in app.css — `hidden` attribute works on all elements.
- Step 12: `public/js/net.js` exports `createNet({onStatus})` → `{socket, on(name,fn), emit(name,payload), disconnect(), id()}`; onStatus(state) with state ∈ `connected|disconnected|error` (detail = reason/message). Throws if the global `io` is missing. Game-event wiring lives in main.js (step 17), not here.
- Step 13: `public/js/ui.js` exports showScreen(id)/setPlayer(slot,profile)/pushFeed(text)/setTimer(fraction)/setRound(n)/setRole(role). setTimer drives the step-11 bar contract (data-state ok >0.5 / warn 0.2–0.5 / danger ≤0.2; null → "∞"). setPlayer creates `<span class="player-chip" data-slot="you|opponent">` inside `.game-hud` (classes currently UNSTYLED — see HANDOFF known gap).
- Step 14: `public/js/lobby.js` exports `initLobby(net, {onPaired, onRoomCreated})` → `{setStatus}`. Emits profile:set before match:quick/room:create/room:join (server requires profile for pairing); room code uppercased + regex-checked client-side (server still validates). timer:error ban: selector disabled, 1s countdown interval, auto re-enable. Imports `/shared/countries.js` by absolute path (served route).
