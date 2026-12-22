# PLAN: drawsome — MVP (multiplayer drawing & guessing game)

> Model budget: 21 steps (19 base + 2 splits: 7a/7b, 15a/15b), sized for Qwen4-35B-A3B UD-IQ3_XXS (small context) — each step touches at most 1 file (plus ≤2 Reads) and 1 logical unit (one module, one CSS concern, one screen).
> Context rule: each step may read **only** the files listed under "Reads".
> Progress mode: **status-fields** (single session) — Status fields are the truth for resume; commits are per-step ledger.
> Kickoff parameters: Model Qwen4-35B-A3B UD-IQ3_XXS via local provider; commits per-step; checkpoints every step; capabilities vision:no browser:no network:yes — no visual verification, acceptance is structural (grep / node / curl / code review).

## Sources (read in this order)
- none (empty repo; all knowledge is internal — socket.io, canvas, Intl API)

## Assumptions (locked decisions — non-negotiable on resume)
- **6 turns total (3 draws per player), 60s per turn, roles swap every turn** — rejected 10+ round marathons (FAILED for anonymous quick-match: no persistence means a long game is unfinishable; short games are the verified recipe for ephemeral pairing).
- **Selectable turn timer: 30s / 60s / 90s / 210s / unlimited (no time limit), default 60s; one timer per turn shared by draw+guess; a correct guess ends the turn early. Changes apply only to the NEXT game — the server stores the preference per connection and applies it when that player's next game starts (settable before matchmaking or anytime)** — rejected fixed 60s timer (FAILED: user decision to make it selectable), rejected separate draw/guess timers (FAILED: extra config surface, no gameplay gain), rejected mid-game timer changes (FAILED: exploitable clock manipulation; next-game-only is the verified recipe).
- **Timer preference is server-side state: in-memory Map keyed by socket.id (no persistence), stored, rate-limited, and applied by the server** — rejected client-only preference (localStorage) (FAILED: server must enforce the rate limit and apply at game start; client values are spoofable; server-side Map is the verified recipe).
- **Punitive rate limit on `timer:set`, server-enforced per connection: 10 changes within a 30-second window → 1-minute ban on further changes; the next violation → 30-minute ban; further violations keep the 30-minute ban; client receives `timer:error` carrying the remaining ban seconds and displays it** — rejected soft/debounced limiting (FAILED: user explicitly chose punitive escalation; server-enforced per-connection ban with an error event is the verified recipe).
- **Unlimited mode: no turn deadline; the drawer gets a "give up / reveal word" button that ends the turn with `guesserCorrect:false` and reveals the word to BOTH players** — rejected auto-advance timers in unlimited mode (FAILED: no deadline exists by definition) and rejected silent giveup (FAILED: the decision requires the word revealed to both so the game can continue).
- **Timer selector lives in the lobby (both players); the game screen carries only a compact "applies to next game" timer-change control** — rejected a primary in-game selector (FAILED: lobby is the pre-game surface and matches next-game-only semantics; lobby selector is the verified recipe).
- **No letter-reveal hints; word shown to guesser as underscores (length only)** — rejected timed hint policy (FAILED: unspecified in brief and debate-prone; length display is the verified minimum Draw Something behavior).
- **~300 curated single-word lowercase English nouns embedded in `server/words.js`** — rejected remote word API (FAILED: offline/ephemeral requirement; embedded editable list is the verified recipe).
- **Vanilla ESM frontend, zero build step; socket.io client loaded from server-served `/socket.io/socket.io.js`** — rejected bundler (esbuild/vite) (FAILED: contradicts user's "no build step" stack decision; server-served client script is the verified recipe).
- **ESM everywhere (`"type": "module"` in package.json, `.js` modules both sides)** — rejected CommonJS (FAILED: interop tax with frontend `import`; ESM is the verified recipe).
- **express for static serving only; socket.io attached to the same http server; port 3000** — rejected hand-rolled `http.createServer` static handler (FAILED: mime/edge-case bugs; express is the one-dependency verified recipe).
- **Rules engine `server/rules.js` is pure: no socket.io, no timers, no DOM — caller drives ticks and guesses via exported functions** — rejected embedding rules in socket handlers (FAILED: couples transport to logic, blocks future game modes; pure module is the verified recipe for the modularity requirement).
- **Country data lives in `shared/countries.js` (single source: server validates, client dropdown renders), covering ALL UN member states + VA + PS + XK + EH (~199 entries, user decision); tz→country via `Intl.DateTimeFormat().resolvedOptions().timeZone` + explicit map; Palestine 🇵🇸 hardcoded** — rejected geo-IP API and npm country packages (FAILED: network dependency + Palestine missing from ISO-derived lists; manual list incl. PS is the verified recipe); rejected "≥150 popular countries" (FAILED: leaves players' countries missing — full-UN scope is the verified recipe).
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
- **Status:** DONE
- **Summary:** package.json scaffolded (ESM, `start`/`smoke` scripts); socket.io ^4.8.4 installed via `--cache /tmp/npm-cache-drawsome` (default npm cache had root-owned files). Acceptance check prints `function`.

## Step 2 — shared/countries.js (country dataset + tz resolver, incl. Palestine + curated regions)
- **Goal:** Create the single source of country data — `{code, name, flag, flagUrl, timezones[]}` covering ALL UN member states + observers Vatican (`VA`) + Palestine (`PS`, `🇵🇸`) + Kosovo (`XK`) + Western Sahara (`EH`) (~199 entries) — plus `countryFromTimezone(tz)` resolver. **Scope revision (user-approved 2026-12-22):** also add curated sub-national/territory entries in two groups — **Group A** (no Unicode flag emoji; `flag: null`, `flagUrl: '/flags/<slug>.svg'`, codes = ISO 3166-2): ES-CT Catalonia, ES-PV Basque Country, ES-GA Galicia, GB-SCT Scotland, GB-WLS Wales, FR-BRE Brittany, IT-SIC Sicily, IT-SAR Sardinia — and **Group B** (dependent/territory entries that DO have Unicode emoji; emoji in `flag`, `flagUrl: null`): PR, GL, FO, IM, JE, GG, GI, AX, GU, AS, VI, BM, KY, FK, NC, PF. Politically contested entities excluded (Northern Ireland Ulster Banner, Northern Cyprus, Somaliland, Tibet, etc.). Group A timezones mirror the parent state; Group B uses own tz where distinct.
- **Reads:** none
- **Writes:** `shared/countries.js`
- **Acceptance:** `node --input-type=module -e "import('./shared/countries.js').then(m=>{const codes=new Set(m.COUNTRIES.map(c=>c.code));const ps=m.COUNTRIES.find(c=>c.code==='PS');const ca=m.COUNTRIES.find(c=>c.code==='ES-CT');const pr=m.COUNTRIES.find(c=>c.code==='PR');const miss=['TL','BT','MD','ER','TV','KI','PW','NR','MH','FM','MC','SM','LI','AD','XK','EH','ES-CT','ES-PV','ES-GA','GB-SCT','GB-WLS','FR-BRE','IT-SIC','IT-SAR','PR','GL','FO','IM','JE','GG','GI','AX','GU','AS','VI','BM','KY','FK','NC','PF'].filter(c=>!codes.has(c));console.log(m.COUNTRIES.length>=220, ps&&ps.flag==='🇵🇸', ca&&ca.flag===null&&ca.flagUrl==='/flags/catalonia.svg', pr&&pr.flag==='🇵🇷'&&pr.flagUrl===null, m.countryFromTimezone('Europe/Madrid')?.code, miss.length===0)})"` prints `true true true true ES true` (sovereign spot-checks: Timor-Leste, Bhutan, Moldova, Eritrea, Pacific islands, microstates, Kosovo, Western Sahara; + region/territory presence checks).
- **Verify:** the node command above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `shared/countries.js` ships 222 entries = 198 sovereign/observer states + 8 Group A custom-SVG regions (ISO 3166-2 codes, `flag: null` + `flagUrl: '/flags/<slug>.svg'`) + 16 Group B emoji territories; flag/flagUrl contract per Cross-step notes. Exports `countryFromTimezone(tz)` resolver (tz → entry, tz lists per entry). Acceptance one-liner prints `true true true true ES true`.

## Step 2b — public/flags/*.svg (custom flag assets for Group A regions)
- **Goal:** Hand-author 8 simple, recognizable SVG flags under `public/flags/`: `catalonia.svg`, `basque-country.svg`, `galicia.svg`, `scotland.svg`, `wales.svg`, `brittany.svg`, `sicily.svg`, `sardinia.svg`. Plain vector renditions from well-known flag descriptions (stripes, crosses, simple charges) — no external images, no tracing, viewBox `0 0 3 2`.
- **Reads:** `shared/countries.js` (Group A entries only, for slugs)
- **Writes:** the 8 SVG files above — **≤1-file rule waived for this step** (user-approved scope revision; honest marker in HANDOFF).
- **Acceptance:** `ls public/flags/*.svg | wc -l` prints `8` and `for f in public/flags/*.svg; do head -c 4 "$f" | grep -q '<svg'; done && echo ok` prints `ok`. No visual verification (vision:no) — user reviews the assets visually when convenient; shapes are hand-written from documented flag descriptions.
- **Verify:** the commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** 8 hand-authored SVGs in public/flags/ (viewBox 0 0 3 2, plain geometry). Split into sub-steps 2b1–2b4 after the first child ran out of room; descriptions pre-supplied in kickoffs. Awaiting the user's visual review (no vision in loop).

## Step 3 — server/words.js (embedded word list)
- **Goal:** Embed ~300 curated, common, drawable single-word English nouns as `export const WORDS`.
- **Reads:** none
- **Writes:** `server/words.js`
- **Acceptance:** `node --input-type=module -e "import('./server/words.js').then(m=>console.log(m.WORDS.length>=300, new Set(m.WORDS).size===m.WORDS.length, m.WORDS.every(w=>/^[a-z]+$/.test(w))))"` prints `true true true`.
- **Verify:** the node command above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `server/words.js` exports `WORDS` with 329 unique lowercase single-word nouns in 17 commented category groups (animals, food, household, clothing, vehicles, nature, buildings, professions, tools, music, sports, body, tech). Near-duplicate concepts excluded (one entry per concept); acceptance prints `true true true`.

## Step 4 — server/rules.js (pure rules engine)
- **Goal:** Build the transport-independent rules engine: `RULES` config (`TIMER_OPTIONS: [30, 60, 90, 210]`, `DEFAULT_TIMER_SECONDS: 60`, `UNLIMITED: null`, `TURNS: 6`, WORDS source), `createGame({words, seed, timerSeconds})` (timerSeconds ∈ TIMER_OPTIONS or `null`; invalid/missing → default 60), and pure functions `pickWord`, `applyGuess(state, text)`, `tick(state, now)`, `advance(state)`, `giveUp(state)` that handle scoring state, role swap, and `phase: 'playing'|'ended'` — no socket.io, no timers, no I/O. In unlimited mode (`timerSeconds === null`) `tick` never expires a turn; `giveUp(state)` ends the current turn with `guesserCorrect: false`.
- **Reads:** `server/words.js`
- **Writes:** `server/rules.js`
- **Acceptance:** node smoke (heredoc or `node --input-type=module -e ...`) creates a game, applies a correct guess → turn advances + roles swapped; `tick` past deadline → advances; after 6 turns `phase==='ended'`; wrong guess leaves state unchanged; `createGame({timerSeconds: null})` → `tick` far past any deadline does NOT advance; `giveUp(state)` → turn ends with `guesserCorrect:false`; `RULES.TIMER_OPTIONS` deep-equals `[30,60,90,210]` and `RULES.DEFAULT_TIMER_SECONDS === 60`; prints `RULES OK`.
- **Verify:** the node smoke command written into the step commit message
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `server/rules.js` ships `RULES` (incl. `TIMER_RATE_LIMIT`) + `createGame` + pure `pickWord`/`applyGuess`/`tick`/`advance`/`giveUp`; immutable convention (functions return new state), mulberry32 PRNG in `state.rngState` for seeded determinism, `lastResult` carries the giveup word reveal. Smoke (in commit body) prints `RULES OK`.

## Step 5 — server/pairing.js (quick match + private rooms)
- **Goal:** Implement in-memory pairing: FIFO `quickMatch(socketId)` queue, `createRoom(socketId)` → 5-char code from the unambiguous alphabet, `joinRoom(socketId, code)`, and `leave(socketId)` cleanup; wrong/unknown codes rejected.
- **Reads:** none
- **Writes:** `server/pairing.js`
- **Acceptance:** node check: two quickMatch calls pair and return both ids; `createRoom` code matches `/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/`; `joinRoom` with that code pairs; unknown code returns null; prints `PAIRING OK`.
- **Verify:** the node check command
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `server/pairing.js` module-level singleton: FIFO `quickMatch` → `[first, second]` or null; `createRoom` → unique 5-char code (crypto randomInt, retry on collision); `joinRoom` validates the locked pattern, returns `{host, guest}` or null; `leave` cleans queue+room, returns whether anything was removed. Lifecycle: room NOT destroyed on pairing completion — destroyed when the last player leaves (stale codes dead). Smoke in commit body prints `PAIRING OK`.

## Step 6 — server/game.js (GameRoom: rules + timers + events)
- **Goal:** Implement `GameRoom` binding `rules.js` state to real timers and an `onEvent(name, payload)` callback, constructed with a per-game timer config (`timerSeconds` passed in at game start — the connecting players' stored preference; `null` = unlimited → no timeout timer scheduled, `turn:start` carries `endsAt: null`): `turn:start` (role, wordLength, round, endsAt), word revealed only to drawer, `turn:end` (guesserCorrect, next roles, and `word` on giveup), `game:end`; `giveUp()` (called for the current drawer) ends the turn via `rules.giveUp` and emits `turn:end` with `guesserCorrect:false` + `word` to BOTH players; a player disconnect calls `abort()`.
- **Reads:** `server/rules.js`
- **Writes:** `server/game.js`
- **Acceptance:** node check with fake `onEvent`: start → `turn:start` fired with wordLength = word length; drawer sends correct guess via rules → `turn:end` with `guesserCorrect:true`; simulated ticks to timeout also fire `turn:end`; game created with `timerSeconds: null` schedules no timeout (tick storm fires nothing) and `turn:start.endsAt === null`; `giveUp()` fires `turn:end` with `guesserCorrect:false` and the word delivered to both players' events; disconnect fires `abort` and clears timers; prints `GAME OK`.
- **Verify:** the node check command
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `server/game.js` exports `GameRoom` — transport-agnostic (no socket.io): rules state + one setTimeout per turn, `turn:start` emitted as two targeted copies (drawer carries `word`), `turn:end`/`game:end` broadcast, `giveUp()` reveals the word to both, `abort()` clears timers + silences. onEvent(name, payload, playerIndex?) — playerIndex omitted = broadcast. Acceptance (commit body) prints `GAME OK`.

## Step 7a — server/handlers.js part 1 (timer preference store + punitive rate limiter)
- **Goal:** Create `server/handlers.js` exporting `register(io)` with the timer preference layer only: per-connection in-memory Map (socket.id → seconds|null, applied when that player's next game starts; settable before matchmaking), and the `timer:set {seconds}` handler with the punitive server-enforced rate limiter — 10 changes within a 30-second window → 1-minute ban on further changes; the next violation → 30-minute ban; further violations keep the 30-minute ban (values from `RULES.TIMER_RATE_LIMIT`). Banned connections receive `timer:error {remainingSeconds}`; valid changes are stored only (never applied to a running game).
- **Reads:** none
- **Writes:** `server/handlers.js`
- **Acceptance:** `node --input-type=module -e "import('./server/handlers.js').then(m=>console.log(typeof m.register))"` prints `function`; `grep -c "timer:set" server/handlers.js` ≥ 1 and `grep -c "timer:error" server/handlers.js` ≥ 1; code review: rolling 30s window counts changes, ban escalates 60s → 1800s and holds at 1800s, and no stored preference can affect a game already in progress.
- **Verify:** the two commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `server/handlers.js` exports `register(io)` + testable factories (`createRateLimiter`, `createTimerPreferenceStore`, `isValidTimerSeconds`): prefs Map socket.id→seconds|null (stored only, never applied to running games), punitive limiter per RULES.TIMER_RATE_LIMIT — 11th change in 30s window → 60s ban, next violation (during/after) → 1800s, further violations hold; `timer:error {remainingSeconds}` on blocked attempts. Invalid seconds silently ignored (documented; not stored, no window consumption). Functional check prints `HANDLERS 7A OK`.

## Step 7b — server/handlers.js part 2 (full event wiring + game:giveup)
- **Goal:** Extend `server/handlers.js` with the rest of the Cross-step contract: inbound `profile:set`, `match:quick`, `room:create`, `room:join`, `game:draw`, `game:guess`, `game:giveup`; outbound `paired`, `room:created`, `turn:start`, `game:stroke`, `game:guess`, `turn:end`, `game:end`; guesses normalized + validated server-side via rules before broadcast; each new game is created with both players' stored timer preferences (next-game-only); `game:giveup` accepted only from the current drawer of an unlimited game and routed to `GameRoom.giveUp()`.
- **Reads:** `server/game.js`, `server/pairing.js`
- **Writes:** `server/handlers.js`
- **Acceptance:** `node --input-type=module -e "import('./server/handlers.js').then(m=>console.log(typeof m.register))"` prints `function`; `grep -c "game:guess" server/handlers.js` ≥ 1, `grep -c "match:quick" server/handlers.js` ≥ 1, `grep -c "game:giveup" server/handlers.js` ≥ 1; code review: no guess accepted without server-side normalization; giveup rejected for non-drawers and for timed games; new games read both players' stored timer preference.
- **Verify:** the commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Full Cross-step wiring in `server/handlers.js` (7a helpers intact): profile (reject → `profile:error`, pairing requires profile), quick match/rooms → `paired`/`room:created`, guess normalization + rules.applyGuess validation before broadcast, giveup drawer-only/unlimited-only → `GameRoom.giveUp()`, disconnect/game:end cleanup. Game timer: unset pref → 60, conflict → shorter wins. Fake-io check prints `HANDLERS 7B OK` (29 checks, in commit body).

## Step 8 — server/index.js (bootstrap: http + express static + socket.io)
- **Goal:** Start the app: http server on port 3000, express serving `public/` and `/shared`, socket.io attached to the same server, `register(io)` mounted, graceful start log.
- **Reads:** `server/handlers.js`
- **Writes:** `server/index.js`
- **Acceptance:** `node server/index.js &` then `curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/socket.io/socket.io.js` prints `200`; `kill %1`. (Static 404 for `/` is acceptable at this stage.)
- **Verify:** the curl command above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** server/index.js — express ^5.3.0, http+socket.io on port 3000, `public/` at `/`, `shared/` at `/shared`, register(io), graceful SIGINT/SIGTERM. Curl checks: /socket.io/socket.io.js 200, /shared/countries.js 200. Executed directly by parent after two zero-output subagent deaths.

## Step 9 — public/index.html (page structure)
- **Goal:** Create the single HTML page: lobby screen (username input, country dropdown, quick-match button, room create/join UI, timer selector `<select id="timer-select">` with options 30/60/90/210/Unlimited and 60 selected by default) and game screen (canvas, color/size controls, guess input, feed, timer, round counter, screenshot button, plus a hidden `give-up / reveal word` button `<button id="giveup-btn">` shown only to the drawer in unlimited mode, and a compact next-game timer-change control), loading `/socket.io/socket.io.js`, `css/tokens.css`, `css/app.css`, and `js/main.js` as a module.
- **Reads:** none
- **Writes:** `public/index.html`
- **Acceptance:** `grep -c 'id="screen-lobby"' public/index.html` = 1, same for `screen-game`, `canvas`, `guess-input`, `username-input`, `country-select`, `quick-match`, `room-code`, `timer-select`, `giveup-btn`; `grep -cE 'value="30"|value="60"|value="90"|value="210"' public/index.html` ≥ 4; `grep -c 'socket.io/socket.io.js' public/index.html` ≥ 1; `grep -c 'type="module"' public/index.html` ≥ 1; code review: timer option for unlimited maps to `null` and 60 is the preselected default.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/index.html — lobby (username, empty country-select filled at runtime, quick-match, room UI, timer-select 30/60/90/210/Unlimited with 60 selected, Unlimited=value "null") + game screen (canvas, color/size controls, guess form, feed, HUD round/timer/role, hidden giveup-btn, next-game timer control); socket.io + module loads. Executed directly by parent after three consecutive zero-output subagent deaths.

## Step 10 — public/css/tokens.css (design tokens)
- **Goal:** Define the neo-brutalist token layer in `:root`: flat bold palette (≥8 colors), 3px border width, hard offset shadows (e.g. `4px 4px 0`), wobbly border-radius values, `--wobble` keyframes, font stacks.
- **Reads:** none
- **Writes:** `public/css/tokens.css`
- **Acceptance:** `grep -c ":root" public/css/tokens.css` ≥ 1; `grep -cE "^\s*--" public/css/tokens.css` ≥ 15; `grep -c "@keyframes wobble" public/css/tokens.css` = 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/css/tokens.css — :root layer: 11-color flat palette (cream bg, ink, red/orange/yellow/green/blue/purple/pink + muted), --border-w 3px, 3 wobbly radii + pill, 3 hard shadows (2/4/6px 0 ink), display+body font stacks, --wobble-dur/ease, timer bar state colors, `@keyframes wobble` (smooth-looping jitter). Greps: :root=1, vars=27, wobble=1. Executed directly by parent.

## Step 11 — public/css/app.css (component styles)
- **Goal:** Style all UI from tokens: screens, cards, thick-bordered buttons with offset hard shadows + hover wobble, lobby form, canvas frame, feed, timer bar, guess input — slightly sketchy feel via wobbly radii/rotation.
- **Reads:** `public/css/tokens.css`
- **Writes:** `public/css/app.css`
- **Acceptance:** `grep -c "var(--" public/css/app.css` ≥ 20; `grep -c "box-shadow" public/css/app.css` ≥ 3; code review: no hardcoded colors outside tokens.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/css/app.css — full component styling from tokens: base/reset, wobble-on-hover buttons (press = translate + shadow shrink), lobby panel card, HUD chips (round/timer/role), countdown bar via `--timer-fraction` + `data-state` on `#timer::after`, canvas frame + draw controls, feed, guess form, giveup, next-timer control; responsive 2-col→1-col at 900px. Greps: var(--) = 73, box-shadow = 8, hex colors = 0 (only `#feed` selector false-positive). Executed directly by parent.

## Step 12 — public/js/net.js (socket client wrapper)
- **Goal:** Wrap the socket.io client: `createNet()` connects to same origin, exposes `on(name, fn)` / `emit(name, payload)` / `disconnect()`, and handles `connect`/`disconnect`/`connect_error` with a status callback.
- **Reads:** none
- **Writes:** `public/js/net.js`
- **Acceptance:** code review + `grep -c "io(" public/js/net.js` ≥ 1; every event name in the file appears in the Cross-step contract; `grep -c "export" public/js/net.js` ≥ 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/net.js — `createNet({onStatus})`: same-origin `io()`, guards missing client script, status callback for connect/disconnect/connect_error; returns `{socket, on, emit, disconnect, id}`. Contract event names documented in header comment only (main.js maps them). Greps: io(=1, export=1; `node --check` OK. Executed directly by parent.

## Step 13 — public/js/ui.js (DOM helpers)
- **Goal:** Implement DOM helpers used by other modules: `showScreen(id)`, `setPlayer(slot, {username, flag, flagUrl})` (flag next to name: `<img src=flagUrl>` when `flagUrl` set, else emoji text), `pushFeed(text)`, `setTimer(fraction)`, `setRound(n)`, `setRole(role)`.
- **Reads:** `public/index.html`
- **Writes:** `public/js/ui.js`
- **Acceptance:** `grep -cE "export (function|const)" public/js/ui.js` ≥ 6; every id referenced exists in `public/index.html` (code review against step 9's ids).
- **Verify:** the grep command + code review
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/ui.js — showScreen/setPlayer (flagUrl→img else emoji, per contract)/pushFeed (textContent, autoscroll)/setTimer (--timer-fraction + data-state ok/warn/danger; null→"∞")/setRound/setRole; 6 exports; all ids verified against index.html; `node --check` OK. Known gap: .player-chip/.player-name/.player-flag classes unstyled (step 11 predates them) — candidate for a later styling pass. Executed directly by parent.

## Step 14 — public/js/lobby.js (profile + pairing UI)
- **Goal:** Implement lobby behavior: auto-detect country from `Intl.DateTimeFormat().resolvedOptions().timeZone` via `shared/countries.js`, populate the override dropdown from `COUNTRIES` (Palestine included), validate username, wire quick-match / create-room / join-room buttons to net events, and wire the timer selector: on change emit `timer:set {seconds}` (`null` for Unlimited, next-game-only semantics noted in UI); on `timer:error {remainingSeconds}` show the remaining ban and disable the selector until it expires.
- **Reads:** `shared/countries.js`, `public/js/net.js`
- **Writes:** `public/js/lobby.js`
- **Acceptance:** `grep -c "resolvedOptions().timeZone" public/js/lobby.js` ≥ 1; `grep -c "COUNTRIES" public/js/lobby.js` ≥ 1; `grep -cE "match:quick|room:create|room:join" public/js/lobby.js` ≥ 3; `grep -c "timer:set" public/js/lobby.js` ≥ 1; `grep -c "timer:error" public/js/lobby.js` ≥ 1; code review: manual dropdown selection overrides auto-detect; selector defaults to 60 and is disabled while a ban is active.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/lobby.js — `initLobby(net, {onPaired, onRoomCreated})`: dropdown from COUNTRIES (flag emoji as text), tz auto-detect via countryFromTimezone with permanent manual override, profile validation, quick/create/join buttons (profile:set then action; code regex-validated), timer:set next-game-only emits, timer:error ban UI (disable + live countdown + re-enable), profile:error/paired/room:created handlers. Greps: tz=1, COUNTRIES=2, pairing=4, timer:set=2, timer:error=1; syntax OK. Executed directly by parent.

## Step 15a — public/js/game.js part 1 (drawing + guesses + role UI)
- **Goal:** Implement the game screen logic: pointer-event drawing that emits `game:draw` stroke segments, color/size pickers, guess input emitting `game:guess`, incoming stroke rendering, role-dependent UI (drawer sees word, guesser sees input), timer/round display hooks — `turn:start.endsAt === null` (unlimited) renders no countdown bar / shows "∞" instead.
- **Reads:** `public/js/net.js`
- **Writes:** `public/js/game.js`
- **Acceptance:** `grep -c "pointerdown" public/js/game.js` ≥ 1; `grep -c "pointermove" public/js/game.js` ≥ 1; `grep -c "game:draw" public/js/game.js` ≥ 1; `grep -c "game:guess" public/js/game.js` ≥ 1; code review: local guess also lowercased/trimmed before send; unlimited mode renders no countdown.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/game.js part 1 — `initGame(net, {onGameEnd})`: pointer-event drawing (coords mapped CSS→800×600, incremental `game:draw` segments with last point), inbound stroke rendering (dots for taps), guess form (trim+lowercase before `game:guess`), turn:start role UI (drawer word on role-badge, guesser focus), countdown via endsAt−receivedAt fraction → ui.setTimer; unlimited (endsAt null) → no interval, "∞", no bar. Greps: pointerdown/pointermove/game:draw/game:guess all ≥1; syntax OK. Executed directly by parent.

## Step 15b — public/js/game.js part 2 (give-up button + timer-change control)
- **Goal:** Extend `public/js/game.js`: wire `#giveup-btn` (visible to the drawer only while the game is unlimited) to emit `game:giveup`; add the compact game-screen timer-change control emitting `timer:set {seconds}` labelled "applies to next game"; handle the giveup `turn:end` word reveal (show the revealed word to both players).
- **Reads:** `public/js/net.js`
- **Writes:** `public/js/game.js`
- **Acceptance:** `grep -c "game:giveup" public/js/game.js` ≥ 1; `grep -c "timer:set" public/js/game.js` ≥ 1; code review: giveup button hidden for the guesser and for timed games; timer control states next-game-only semantics.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** game.js part 2 — #giveup-btn wired (visible drawer+unlimited only via syncGiveup; click-guarded; hidden on turn:end/game:end), #next-timer-select emits timer:set with next-game-only title + feed note, turn:end word reveal broadcast to both. Greps: game:giveup=1, timer:set=1; syntax OK. Executed directly by parent.

## Step 16 — public/js/screenshot.js (PNG export)
- **Goal:** Implement `downloadScreenshot({canvas, word, players})`: composite the drawing canvas onto a padded offscreen canvas with the word + both usernames + flags (emoji as text; entries with `flagUrl` drawn from `new Image()` loaded via Promise.all before compositing), then trigger client-side download via `toDataURL('image/png')` and a temporary `<a download>`.
- **Reads:** `public/js/ui.js`
- **Writes:** `public/js/screenshot.js`
- **Acceptance:** `grep -c "toDataURL('image/png')" public/js/screenshot.js` ≥ 1; `grep -c "download" public/js/screenshot.js` ≥ 1; `grep -c "createElement('a')\|createElement(\"a\")" public/js/screenshot.js` ≥ 1; code review: word and both usernames appear in the composite text.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/screenshot.js — `downloadScreenshot({canvas, word, players})`: token colors via getComputedStyle, flagUrl images pre-loaded via Promise.all (emoji fallback), padded composite (word header + player band + bordered canvas + caption), toDataURL('image/png') → temporary <a download>. Greps: toDataURL=2, download=6, createElement('a')=1; syntax OK. Executed directly by parent.

## Step 16b — server/handlers.js paired payload flagUrl (OUT-OF-PLAN, user-approved 2026-12-22)
- **Goal:** Add `flagUrl` to both `you` and `opponent` in the `paired` payload (profiles Map already stores it) so Group A custom-SVG players render flags client-side and the screenshot export can fetch them.
- **Reads:** server/handlers.js (sendPaired)
- **Writes:** server/handlers.js (2 additive lines + comment)
- **Acceptance:** fake-io check — Catalonia player pairs with ES player; `paired.you.flagUrl === '/flags/catalonia.svg'`, `paired.you.flag === null`, `paired.opponent.flagUrl === null`, `paired.opponent.flag === '🇪🇸'`; all four print true.
- **Type:** FIX (out-of-plan)
- **Status:** DONE
- **Summary:** sendPaired now emits flagUrl for both sides (`?? null`). Fake-io functional test prints all four true.

## Step 17 — public/js/main.js (wiring)
- **Goal:** Wire everything: import net/ui/lobby/game/screenshot, map every server event from the Cross-step contract to the right handler — including `timer:error` (surface remaining ban seconds) and the giveup `turn:end` word reveal — start the connection on load, and hook the screenshot button.
- **Reads:** `public/js/net.js`, `public/js/game.js`
- **Writes:** `public/js/main.js`
- **Acceptance:** `grep -c "import" public/js/main.js` ≥ 5; `grep -cE "turn:start|game:stroke|game:guess|turn:end|game:end" public/js/main.js` ≥ 5; `grep -c "timer:error" public/js/main.js` ≥ 1; code review: no unhandled server event from the contract (incl. `timer:error`).
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** public/js/main.js — imports net/ui/lobby/game/screenshot (5); event→owner map (one line per contract event) + CONTRACT_EVENTS set + onAny coverage guard (unhandled events warned, never swallowed); onPaired → screen-game + player chips; onGameEnd → lobby; screenshot hook uses game.word getter (small additive enabler in game.js: currentWord tracking + getter, recorded in HANDOFF). Greps: import=5, events=7, timer:error=2; syntax OK. Executed directly by parent.

## Step 18 — scripts/smoke.mjs (two-client smoke test)
- **Goal:** Write a scripted smoke test using `socket.io-client` that spawns `node server/index.js`, connects two clients, profiles them, quick-matches, plays one full turn (drawer guesses via the guesser client) and asserts `turn:end` with `guesserCorrect:true`, then asserts the game reaches `game:end` after simulated fast turns (or aborts cleanly) — exiting non-zero on any failure. If cheap, add: (a) client A fires 11 `timer:set` in one second → assert a `timer:error {remainingSeconds > 0}` arrives; (b) a second game started with A's stored unlimited preference (`timer:set {seconds: null}` before matchmaking) → `turn:start.endsAt === null`, then A (drawer) emits `game:giveup` → assert `turn:end` with `guesserCorrect:false` and the word revealed to both.
- **Reads:** `server/handlers.js`
- **Writes:** `scripts/smoke.mjs`
- **Acceptance:** `npm run smoke` exits 0 and prints `SMOKE PASS`; if the cheap extras were added, the script also covers timer:set rejection (`timer:error`) and the giveup flow.
- **Verify:** `npm run smoke`
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `scripts/smoke.mjs` spawns the server, plays a full 6-turn timed game (guesses from the drawer's `turn:start.word`, asserts `turn:end.guesserCorrect` + `game:end.turnsPlayed:6`), then an unlimited game (both `timer:set null` → `endsAt:null`, drawer `game:giveup` → `turn:end` with `guesserCorrect:false` + word to both), then the 11×`timer:set` rate limit → `timer:error{remainingSeconds:60}`. Recorder clears events between games (stale `turn:end` copies otherwise leak into game 2). `npm run smoke` → `SMOKE PASS`, exit 0, server SIGTERM'd, port 3000 free.

## Step 19 — README.md (run + play docs)
- **Goal:** Document: prerequisites, `npm install`, `npm start`, open `http://localhost:3000`, how to play (quick match vs room code), rule summary (6 turns, 60s, roles swap), project layout, and how to edit `server/words.js`.
- **Reads:** `package.json`
- **Writes:** `README.md`
- **Acceptance:** `grep -c "npm start" README.md` ≥ 1; `grep -c "localhost:3000" README.md` ≥ 1; `grep -c "words.js" README.md` ≥ 1.
- **Verify:** the grep commands above
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** README.md at repo root: requirements (modern Node/ESM, no engines field in package.json), `npm install`/`npm start`/port 3000, `npm run smoke` one-liner, how to play (quick match vs room code), rules (6 turns, 60s default, 30/60/90/210/unlimited, roles swap, timer rate-limit, giveup reveal), project layout tree, words.js editing guide. Commit bdcf520; greps: npm start=2, localhost:3000=1, words.js=2.

## Cross-step notes
- **Port:** 3000 everywhere. **Static routes:** `public/` at `/`, `shared/` at `/shared/` (client imports `shared/countries.js` as a module).
- **Socket event contract (locked):**
  - Client→server: `profile:set {username, countryCode}`, `match:quick`, `room:create`, `room:join {code}`, `game:draw {x, y, last: {x, y}|null, color, size}`, `game:guess {text}`, `timer:set {seconds: 30|60|90|210|null}` (`null` = unlimited; applies to the NEXT game only, never the current one), `game:giveup` (no payload; drawer only, unlimited games).
  - Server→client: `paired {you: {id, username, flag}, opponent: {username, flag}}`, `room:created {code}`, `turn:start {role: 'drawer'|'guesser', round, turns, wordLength, endsAt}` (`endsAt: null` in unlimited mode), `game:stroke {x, y, last, color, size, from}`, `game:guess {username, text, correct}`, `turn:end {guesserCorrect, guesserUsername, nextRound, roles: {drawer, guesser}, word?}` (`word` present only on a giveup reveal), `game:end {turnsPlayed}`, `timer:error {remainingSeconds}` (rate-limit ban; client shows the remaining ban seconds).
- **Word secrecy:** word travels only to the drawer (`turn:start` payload for drawer includes `word`; guesser payload has `wordLength` only). Server enforces this in handlers. Exception: on `game:giveup` in unlimited mode, `turn:end` carries `word` and both players see the reveal.
- **Rules config (single place):** `server/rules.js` exports `RULES = {TIMER_OPTIONS: [30, 60, 90, 210], DEFAULT_TIMER_SECONDS: 60, UNLIMITED: null, TURNS: 6, TIMER_RATE_LIMIT: {WINDOW_MS: 30000, MAX_CHANGES: 10, BAN_MS: 60000, ESCALATED_BAN_MS: 1800000}}` — timer options + default live here; future modes edit this one object.
- **Timer preference storage:** per-connection in-memory Map in handlers (socket.id → seconds|null); read when a player's next game is created; never mutated for a running game.
- **Room-code alphabet:** `23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (5 chars, no O/0/I/1).
- **Country payload:** `{code, name, flag, flagUrl}`; rendering rule (all client modules): if `flagUrl` is set → `<img src=flagUrl>` next to the username, else the `flag` emoji as text. Applies to lobby, in-game player slots, and screenshot export.
- **No persistence anywhere:** Maps keyed by socket.id; disconnect ⇒ leave/abort.
