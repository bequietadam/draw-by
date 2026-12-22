# PLAN: draw-by — round-flow

> Model budget: ~10 steps, sized for Qwen4-35B-A3B UD-IQ3_XXS (small context) — each step
> touches at most 1 file and 1 logical unit (one event path, one DOM region, one CSS concern).
> Context rule: each step may read **only** the files listed under "Reads".
> Progress mode: status-fields (single-session plan).
> Kickoff parameters: Model Qwen4-35B-A3B UD-IQ3_XXS via local provider; commits
> commit-at-end (NO commits during this phase — one commit when the run completes);
> checkpoints none; capabilities vision:no browser:no network:yes.

## Sources (read in this order)
- none — user request (3 items) + MVP-phase knowledge carried in the kickoff brief
  (architecture verified from HANDOFF; the files below were read during planning).

## Assumptions (locked decisions — non-negotiable on resume)
1. **Server-authoritative round gating.** The "both players clicked next round, or 60s
   auto-advance" wait is tracked by GameRoom (server) — rejected client-side countdown
   timers (clock drift; a disconnected client would stall the room forever; the server
   already owns ALL timing via endsAt/turnTimer). The 60s delay is a server setTimeout
   (unref'd, like turnTimer), overridable via `ROUND_ADVANCE_MS` env (default 60000) so
   smoke.mjs can exercise it in seconds — rejected fixed-untestable 60s in E2E.
2. **turn:end is extended, not replaced.** New fields `reason: 'correct'|'timeout'|'giveup'`
   and `final: boolean` (was this the last turn?) ride the existing turn:end broadcast —
   rejected a new round-end event (turn:end already fires on exactly the three endings;
   a parallel event would duplicate delivery and contract surface).
3. **New events:** inbound `round:next` (no payload, one vote per player per wait) and
   inbound `game:leave`; outbound `game:left` (broadcast to the REMAINING player when one
   hits Home). Rejected reusing socket disconnect for Home (disconnect emits nothing — the
   opponent would be stuck on a dead game screen) and rejected client-only quit (server
   state would linger).
4. **"Deletes the drawing" = both clients `clearRect` on the NEXT `turn:start`.** The
   banner period is the screenshot window; the canvas is wiped when the new round actually
   starts, symmetrically — rejected clearing on click (asymmetric: clicker's canvas empty
   while opponent still sees the drawing, defeating the screenshot purpose). Note: MVP has
   NO canvas clearing at all today (verified: zero clearRect in public/js), so this is
   additive behavior, not a regression.
5. **Banner covers all three round endings** (correct guess → "won"; timeout → "lost";
   unlimited-mode give-up → "lost") because all three now funnel through the same wait.
   `game:end` (final turn) keeps current behavior: no banner, straight to lobby — rejected
   banner-on-game-end (user item 1 is about the next-round flow; game end already exits).
6. **Banner text is role-agnostic** ("Round won — X guessed it!" / "Round lost — time ran
   out!") — rejected per-role personalized text (payload already carries guesserCorrect +
   guesserUsername; role logic would double client state for marginal value).
7. **Home button** = `#home-btn` in `.game-hud` (flex row; `margin-left:auto` puts it right
   of the header content). Click → emit `game:leave` + local `showScreen('screen-lobby')`;
   leaver STAYS CONNECTED (same socket) and can immediately re-match — rejected
   socket.disconnect()+reconnect (reconnect delay, socket-identity churn). Server cleanup
   mirrors the existing disconnect path (abort room, games-map delete both, leavePairing
   both) minus socket removal, then emits `game:left` to the opponent.
8. **Mobile chatbox is CSS-only inside the existing `@media (max-width: 900px)` block:**
   `#guess-form { order: -1; }` (input above feed — `.guess-side` is already
   flex-column, no DOM change) + `#feed { height: 200px; }` (down from 340px, answering
   "chatbox too big") — rejected reordering the DOM in index.html (would change desktop
   too) and rejected JS-driven reflow.
9. **During the wait, the server IGNORES `game:draw` / `game:guess` / `game:giveup`.**
   Critical: rules state has ALREADY advanced to the next round when the wait begins, so a
   stray guess would be checked against the next word and could end round N+1 before it
   starts. Client leaves the guess input enabled; the server is the guard.
10. **No "opponent is ready" sync event.** First clicker sees a disabled "Waiting…" button;
    the 60s bound caps the wait — rejected a ready-sync event (extra protocol surface for
    marginal UX).
11. **`abort()` must also clear the advance timer** (GameRoom.abort already clears
    turnTimer; extend it) so disconnect/leave during the wait silences everything.
12. **No rules.js change.** The round already advances inside rules.applyGuess/tick; the
    wait is purely a GameRoom-level gate (like turnTimer) — rejected adding a 'round-over'
    phase to rules (rules stays pure/transport-agnostic per its header).

## Rules
- NO commits during this phase; one commit at run completion (parent decides).
- No vision/browser: every visual value is encoded concretely in CSS; banner, home button
  and mobile chat results are flagged for USER visual review (final step).
- Every JS step: `node --check <file>` must pass before the step is done.
- Each step reads ONLY its listed files; do not refactor unrelated code.
- Event-name spellings are locked (see Cross-step notes) — steps 3–5, 8 depend on them.

## Step 1 — server/game.js: round-end gating (wait for both, or auto-advance)
- **Goal:** Make GameRoom hold the next `turn:start` behind a both-players-ready wait
  (60s auto-advance) and extend `turn:end` with `reason` + `final`.
- **Reads:** `server/game.js`
- **Writes:** `server/game.js`
- Implementation notes:
  - Constructor gains `advanceDelayMs` (default `60_000`; handlers pass it from env).
  - `#onTurnEnded(before, revealWord, reason)`: emit `turn:end` with added
    `reason` ('correct' from `guess()`, 'timeout' from `tick()`/`#onTimeout()`, 'giveup'
    from `giveUp()`) and `final: s.phase === 'ended'`. If `final` → emit `game:end`
    (unchanged path). Else → enter wait: `this.waitingForNext = true`,
    `this.roundReady = [false, false]`, start unref'd `setTimeout(advanceDelayMs)` →
    `#startTurn()` (auto-advance). Do NOT call `#startTurn()` immediately anymore.
  - New public `markRoundReady(playerIndex)`: only while waiting; sets the slot; when both
    true → clear advance timer, `#startTurn()`. `#startTurn()` resets wait state.
  - Expose `get waitingForNext()` (handlers guard — step 2).
  - `abort()` also clears the advance timer.
- **Acceptance:** `node --check server/game.js` passes;
  `grep -c 'advanceDelayMs\|markRoundReady\|waitingForNext\|reason' server/game.js` ≥ 4;
  code review: turn:end no longer unconditionally leads to turn:start; abort clears the
  advance timer; unlimited mode still schedules no turn timer.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** GameRoom holds the next turn:start behind a both-players-ready wait: `#onTurnEnded` emits turn:end with
  `reason`+`final`; non-final starts an unref'd `advanceDelayMs` (default 60000) timer instead of #startTurn;
  `markRoundReady` votes (both ready → start), `waitingForNext` getter, `abort()` clears the advance timer.

## Step 1b — server/game.js: refresh the round deadline when leaving the wait (defect fix)
- **Goal:** Give round N+1 a fresh full turn duration when the wait ends — rules.js sets the
  NEXT round's deadline at advance time (rules.js:135 `nextTurn`), so a wait of up to 60s would
  otherwise eat into round N+1's time and emit a stale (possibly past) `endsAt` to the clients.
- **Reads:** `server/game.js`
- **Writes:** `server/game.js`
- Implementation notes:
  - In `#startTurn()`, before building `base`: when `s.phase === 'playing'` and the turn is
    timed (`s.timerSeconds !== rules.RULES.UNLIMITED`), refresh:
    `this.state = { ...s, deadline: Date.now() + s.timerSeconds * 1000 }` (shallow copy —
    GameRoom is the sole state owner; rules stay pure, assumption 12 holds).
  - The game's FIRST turn also passes through `#startTurn` — the refresh is harmless and
    consistent there.
  - Unlimited mode: `deadline` stays `null` — no change. `#scheduleTimeout`/`#onTimeout`
    unchanged (the forced tick `tick(this.state.deadline)` now reads a fresh deadline).
- **Acceptance:** `node --check server/game.js` passes;
  `grep -c 'Date.now() + s.timerSeconds' server/game.js` ≥ 1; code review: unlimited path
  unchanged; `turn:start` payload still reads `s.deadline` (now fresh).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `#startTurn()` refreshes `deadline` to `Date.now() + timerSeconds*1000` when phase is
  playing and the turn is timed (shallow copy, GameRoom as sole state owner); unlimited keeps
  `deadline === null`. rules.js and #scheduleTimeout/#onTimeout untouched.

## Step 2 — server/handlers.js: wire round:next / game:leave / wait-phase guards
- **Goal:** Register the new inbound events, guard in-game relays during the wait, and
  pass the auto-advance delay from env.
- **Reads:** `server/handlers.js`
- **Writes:** `server/handlers.js`
- Implementation notes:
  - `socket.on('round:next')`: entry exists && `room.waitingForNext` && sender is in
    `entry.players` && slot not already set → `room.markRoundReady(index)`. Idempotent.
  - `socket.on('game:leave')`: idempotent — `const entry = games.get(socket.id)`; delete
    BOTH players' entries FIRST (so concurrent leaves are no-ops), `entry.room.abort()`,
    `leavePairing(entry)`, emit `game:left` to the other player's socket. No emit to the
    leaver. No-op when no entry (e.g. after natural game end).
  - Guard `game:draw`, `game:guess`, `game:giveup`: early-return when
    `room.waitingForNext` (assumption 9).
  - `startGame`: pass `advanceDelayMs: Number(process.env.ROUND_ADVANCE_MS) || 60_000`
    (non-finite/negative falls back to 60000).
  - Update the file header's inbound/outbound lists.
- **Acceptance:** `node --check server/handlers.js` passes; `grep -c 'round:next'
  server/handlers.js` ≥ 1, same for `game:leave`, `game:left`, `ROUND_ADVANCE_MS`;
  `grep -c 'waitingForNext' server/handlers.js` ≥ 3 (three relay guards).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** handlers.js registers `round:next` (guarded vote → `markRoundReady(index)`, idempotent) and
  `game:leave` (delete both entries first → abort → leavePairing → `game:left` to the other player only);
  `game:draw`/`game:guess`/`game:giveup` early-return during `waitingForNext`; `startGame` passes
  `advanceDelayMs` from `ROUND_ADVANCE_MS` (non-finite/negative → 60000); header event lists updated.

## Step 3 — public/index.html: home button + round banner markup
- **Goal:** Add `#home-btn` to the game header and a hidden `#round-banner` (result text +
  next-round button) to the game screen.
- **Reads:** `public/index.html`
- **Writes:** `public/index.html`
- Implementation notes:
  - In `<header class="game-hud">`, after `#role-badge`:
    `<button id="home-btn" type="button">Home</button>`.
  - Right after `</header>`: `<div id="round-banner" hidden role="alert"
    aria-live="polite"><p id="round-banner-text"></p><button id="next-round-btn"
    type="button">Next round</button></div>`.
  - The banner MUST be a DOM element, not canvas drawing — screenshot.js composites the
    canvas only, so a DOM overlay never pollutes screenshots.
- **Acceptance:** `grep -c 'id="home-btn"' public/index.html` = 1; same for
  `id="round-banner"` and `id="next-round-btn"`; both new elements sit inside the
  `#screen-game` section.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `#home-btn` added after `#role-badge` in `.game-hud`; `#round-banner` (hidden, role=alert,
  aria-live=polite) with `#round-banner-text` + `#next-round-btn` placed right after `</header>` —
  both inside `#screen-game`, matching the file's 2-space/multi-line style.

## Step 4 — public/js/game.js: banner rendering, canvas clear, round:next emit
- **Goal:** Show the won/lost banner on non-final `turn:end`, wipe the canvas on the next
  `turn:start`, and emit `round:next` from the banner button.
- **Reads:** `public/js/game.js`
- **Writes:** `public/js/game.js`
- Implementation notes:
  - `turn:end` handler: if `payload.final` → hide banner (game:end follows). Else show
    `#round-banner`, set `#round-banner-text`:
    `guesserCorrect` → `Round won — ${payload.guesserUsername ?? 'someone'} guessed it!`;
    else `reason === 'timeout'` → `Round lost — time ran out!`; else (giveup) →
    `Round lost — the word was: ${payload.word}` (word also stays in the feed). Reset
    `#next-round-btn`: enabled, label `Next round`.
  - `turn:start` handler: hide the banner AND clear the drawing:
    `ctx.clearRect(0, 0, canvas.width, canvas.height)` (assumption 4 — the "click deletes
    the drawing" moment, symmetric on both clients).
  - `#next-round-btn` click: `net.emit('round:next')`; disable button; label `Waiting…`.
  - `game:end` handler: also hide the banner (safety).
- **Acceptance:** `node --check public/js/game.js` passes;
  `grep -c 'round-banner\|round:next\|clearRect' public/js/game.js` ≥ 3 (each token
  present).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** turn:end shows #round-banner with won/timeout/giveup text (role-agnostic per assumption 6) and resets #next-round-btn; final turns
  hide it. turn:start hides the banner + ctx.clearRect(canvas.width/height). Button click emits round:next then disables → "Waiting…";
  game:end also hides the banner (safety). Header comment documents the new turn:end fields.

## Step 5 — public/js/main.js: home button wiring + game:left handling
- **Goal:** Home emits `game:leave` and returns to lobby; inbound `game:left` (opponent
  quit) also returns to lobby; contract guard knows the new event.
- **Reads:** `public/js/main.js`
- **Writes:** `public/js/main.js`
- Implementation notes:
  - Add `'game:left'` to `CONTRACT_EVENTS`.
  - In `boot()`: `#home-btn` click → `net.emit('game:leave')` +
    `showScreen('screen-lobby')` (leaver stays connected — assumption 7).
  - `net.on('game:left', () => showScreen('screen-lobby'))`.
  - Update the header event→owner map comment (`game:left → main.js`).
- **Acceptance:** `node --check public/js/main.js` passes;
  `grep -c "'game:left'" public/js/main.js` ≥ 2 (CONTRACT_EVENTS + handler);
  `grep -c "game:leave" public/js/main.js` ≥ 1.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `'game:left'` added to CONTRACT_EVENTS; `#home-btn` click emits `game:leave` + returns to lobby
  (leaver stays connected, assumption 7); `net.on('game:left')` returns the remaining player to the lobby;
  header event→owner map documents `game:left → main.js`.

## Step 6 — public/css/app.css: banner overlay + home button styles
- **Goal:** Style `#round-banner` as a centered overlay card and right-align `#home-btn`,
  using existing neo-brutalist tokens.
- **Reads:** `public/css/app.css`
- **Writes:** `public/css/app.css`
- Implementation notes:
  - `#round-banner`: `position: fixed; left: 50%; top: 50%; transform: translate(-50%,
    -50%); z-index: 50;` surface background + `var(--border-w) solid var(--border-color)`
    + wobble radius + `var(--shadow-hard)`, generous padding, `text-align: center`,
    `max-width: 90vw`. (`[hidden]` keeps it invisible by default — ensure
    `#round-banner[hidden] { display: none; }` since `display` rules can override the
    hidden attribute.)
  - `#round-banner p` margin reset; `#next-round-btn` inherits the global `button`
    treatment (app.css:56).
  - `#home-btn`: `margin-left: auto` (pushes it to the right of the flex header) + global
    button styles.
  - No vision available — flag for USER visual review (step 10).
- **Acceptance:** `grep -c '#round-banner\|#home-btn\|#next-round-btn' public/css/app.css`
  ≥ 3; brace balance: `{` count equals `}` count in the file.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `#round-banner` styled as a fixed centered overlay card (z-index 50, surface bg, --border-w/--border-color
  border, --radius-wobble-a, --shadow-hard, 28px/32px padding, text-align center, max-width 90vw) with explicit
  `[hidden]` rule and `p` margin reset; `#home-btn { margin-left: auto; }`. No new tokens; buttons inherit global treatment.

## Step 7 — public/css/app.css: mobile chatbox (input above feed, smaller feed)
- **Goal:** On ≤900px viewports put the guess input directly above the message list and
  shrink the feed height.
- **Reads:** `public/css/app.css`
- **Writes:** `public/css/app.css`
- Implementation notes:
  - Inside the EXISTING `@media (max-width: 900px)` block (currently only
    `.game-main { grid-template-columns: 1fr; }`) add:
    `#guess-form { order: -1; }` (`.guess-side` is already flex-column → input moves above
    feed without DOM changes) and `#feed { height: 200px; }` (from 340px).
  - No vision available — flag for USER visual review (step 10).
- **Acceptance:** the 900px media block contains `order: -1` and `height: 200px`; brace
  balance preserved.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Added `#guess-form { order: -1; }` and `#feed { height: 200px; }` to the existing `@media (max-width: 900px)`
  block; verified `.guess-side` is flex-column and base `#feed` height was 340px. CSS-only (no DOM/JS change);
  brace balance 57/57; result flagged for user visual review (no vision).

## Step 8 — scripts/smoke.mjs: extend E2E for round-flow
- **Goal:** Cover both-click advance, auto-advance, new turn:end fields, and game:leave →
  game:left inside the two-client smoke test.
- **Reads:** `scripts/smoke.mjs`
- **Writes:** `scripts/smoke.mjs`
- Implementation notes:
  - Spawn with `env: { ...process.env, ROUND_ADVANCE_MS: '3000' }` (fast auto-advance).
  - Game 1 turn 1: after `turn:end`, assert `reason === 'correct'` && `final === false`;
    BOTH clients emit `round:next` (immediately — beats the 3s auto-advance; tests the
    both-click path); assert the next `turn:start` arrives. Turns 2–5: rely on
    auto-advance (~3s each). Turn 6: assert `final === true` on `turn:end`, then
    `game:end` (existing check).
  - Game 2: give-up `turn:end` now also asserts `reason === 'giveup'` (word checks stay);
    then both emit `round:next` → assert a second `turn:start` (unlimited mode advance);
    then client A emits `game:leave` → assert client B receives `game:left`.
  - Rate-limit test stays last (timer:set is per-connection; unaffected by game:leave).
  - Expected runtime ≈ +15s over MVP smoke — well inside the 90s watchdog.
- **Acceptance:** `node --check scripts/smoke.mjs` passes.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Smoke spawns server with ROUND_ADVANCE_MS=3000; game 1 turn 1 asserts reason 'correct'/final false then both-click
  round:next (next iteration's nextTurn asserts the new turn:start), turns 2–5 auto-advance, turn 6 asserts final true; game 2
  asserts reason 'giveup', both round:next votes → second turn:start, then game:leave → game:left on client B. Rate-limit last.

## Step 8b — scripts/smoke.mjs: fix stale turn:end copies (defect fix — step 9 BLOCKED)
- **Goal:** The game-1 loop consumed only the guesser's `turn:end` copy, but the server
  broadcasts `turn:end` to BOTH sockets and the guesser alternates each turn — so each
  turn's check read the PREVIOUS turn's stale copy (turn 6 saw `final:false` and failed,
  while the real turn-6 event was correct — `game:end`, which requires `final:true`, passed).
- **Reads:** `scripts/smoke.mjs`
- **Writes:** `scripts/smoke.mjs`
- Implementation notes:
  - Root cause verified by parent: `record().next()` returns the FIRST queued match
    (findIndex+splice); only `t.guesserRec.next('turn:end')` is consumed per turn; the
    non-guesser's recorder accumulates copies; alternating guessers ⇒ turn N consumes
    turn N−1's broadcast. Turn 1 passed (nothing stale queued), turns 2–5 passed
    coincidentally (every copy had guesserCorrect:true).
  - Fix (minimal, game-1 loop ONLY): right after `const t = await nextTurn(recA, recB)`
    — which consumes BOTH `turn:start` copies, so the previous turn's `turn:end` broadcasts
    are already recorded (race-free) — call `recA.clear(); recB.clear();`. Each iteration
    then starts clean and the guesser's `next('turn:end')` reads the CURRENT turn's
    broadcast. The existing `clear()` helper exists for exactly this purpose.
  - Do NOT change game 2's flow (its assertions passed — fresh copies, single turn-end),
    the rate-limit test, or any server code.
- **Acceptance:** `node --check scripts/smoke.mjs` passes AND `npm run smoke` prints
  `SMOKE PASS` and exits 0. This run ALSO satisfies step 9's acceptance — then set step 9's
  Status to DONE with a ≤2-line Summary pointing at this run (no separate re-run).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Game-1 loop: `recA.clear(); recB.clear();` added right after `nextTurn()` (which consumes both `turn:start`
  copies, so the previous turn's `turn:end` broadcasts are already recorded) — each iteration starts clean and the guesser's
  `next('turn:end')` reads the CURRENT turn's broadcast. Game 2/rate-limit/server untouched; `npm run smoke` → SMOKE PASS, exit 0.

## Step 9 — full smoke run
- **Goal:** Verify the whole phase end-to-end on the real server.
- **Reads:** `scripts/smoke.mjs`
- **Writes:** none
- **Acceptance:** `npm run smoke` prints `SMOKE PASS` and exits 0 (all existing checks +
  the new round-flow checks from step 8).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Acceptance met by step 8b's `npm run smoke` run — same command and criteria; no separate re-run
  (SMOKE PASS, exit 0, all 27 checks ok incl. "game 1 turn 6: turn:end final === true").
  Prior diagnosis (kept intact): `npm run smoke` exited 1: FAIL "game 1 turn 6: turn:end final === true". Server is correct
  (game:end fires only on final, and that check passed); smoke.mjs defect — the non-guesser's turn:end copy
  is never consumed, so turn 6's check returned a stale turn-5 copy (final false). Fix belongs in step 8.

## Step 10 — USER visual review (banner, home button, mobile chatbox)
- **Goal:** User visually confirms what no vision in this run can check.
- **Reads:** none
- **Writes:** none
- Instructions for the user:
  1. `npm start`, open two browser windows (or one window + mobile device emulation).
  2. Play a round to TIMER EXPIRY and one to a CORRECT GUESS → banner says lost/won,
     "Next round" requires BOTH clicks, and auto-advances after ~60s if left alone.
  3. Click "Next round" on both sides → old drawing disappears, new round starts.
  4. Click **Home** → back to lobby; Quick match again → a fresh game works.
  5. Narrow viewport (≤900px) → guess input sits ABOVE the message list; feed is smaller.
  Report pass/fail per item; feedback appends new steps (never edits completed ones).
- **Type:** USER-ACTION
- **Status:** DONE
- **Summary:** User visual review approved (2026-12-22): banner, both-click next round, home button,
  and mobile chatbox all confirmed working. No feedback items appended.

## Cross-step notes
- Locked event names: inbound `round:next` (no payload), `game:leave` (no payload);
  outbound `game:left` (no payload). `turn:end` gains `reason` ('correct'|'timeout'|
  'giveup') + `final` (bool). No other payload changes.
- Env override name: `ROUND_ADVANCE_MS` (milliseconds; default 60000; smoke uses 3000).
- Wait-state getter on GameRoom: `waitingForNext` — steps 2 and 8 depend on this name.
- Canvas clear lives in game.js `turn:start` using the existing `ctx` + canvas element
  (CANVAS_W/CANVAS_H are 800×600 but `canvas.width/height` attributes are the source).
- The banner is a fixed-position DOM overlay (step 6) — intentionally NOT drawn on the
  canvas so screenshot.js output is unaffected.
- rules.js, lobby.js, net.js, ui.js, pairing.js, words.js, server/index.js are NOT
  touched by this phase.
- Global `button` styles (app.css ~line 56, incl. `button:disabled`) cover both new
  buttons — do not restyle buttons globally.
