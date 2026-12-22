# CONTEXT — draw-by

Two-player online Pictionary ("draw & guess") — vanilla ESM client + express/socket.io
server on :3000, no build step.

<!-- Append-only. Seeded by the planning subagent; step subagents append 1-3 lines per notable
     decision. NEVER rewritten wholesale; a new session reads it and never truncates it. -->

## Key architectural decisions
- (MVP, carried forward) `server/game.js` GameRoom is the only mutable binding (timers +
  event dispatch); `server/rules.js` stays pure/transport-agnostic. Round-flow's
  both-ready-or-auto-advance wait lives in GameRoom too — rejected a rules.js phase change.
- (MVP) Word secrecy: `turn:start` emitted twice (targeted copies); only the drawer's
  copy carries `word`. `turn:end`/`game:end` are broadcasts.
- (MVP) One shared turn timer per game; shorter preference wins (null = ∞); unlimited
  mode schedules no timer. All timers unref'd and cleared on abort/disconnect.
- (MVP) Server normalizes + validates guesses before broadcasting; `timer:set` is
  rate-limited; smoke.mjs (two simulated clients) is the E2E gate.
- (round-flow) Server-authoritative round gating: `turn:end` gains `reason` + `final`;
  new events `round:next` (inbound vote), `game:leave` (inbound quit), `game:left`
  (outbound to the remaining player). `ROUND_ADVANCE_MS` env overrides the 60s
  auto-advance (smoke uses 3000).
- (round-flow) While the room waits for next-round votes, `game:draw`/`game:guess`/
  `game:giveup` are ignored — rules state already advanced to the next round.

## Naming / API conventions
- Socket events are lowercase colon-names (`turn:start`, `game:guess`, `round:next`,
  `game:leave`, `game:left`); the client contract lives in `main.js` CONTRACT_EVENTS +
  the header comments of `game.js`/`handlers.js` — update both when adding an event.
- Payloads are plain objects; targeted vs broadcast via `onEvent`'s optional third arg
  (playerIndex).
- CSS: neo-brutalist tokens (tokens.css), wobble radii, global `button` treatment in
  app.css (~line 56, incl. `:disabled`) — new buttons inherit it.

## Durable "why"
- The server owns ALL timing (endsAt, turnTimer, advance timer); clients never drive
  game state — rejected client-side countdowns (drift, disconnect stalls).
- Locked round-flow decisions WITH their rejected alternatives live in
  PLAN-round-flow.md "Assumptions" (items 1–12) — cross-reference, don't duplicate.
- (round-flow, step 1) `waitingForNext` is a getter backed by private `#waiting` — the plan's literal
  `this.waitingForNext = true` would collide with the getter; steps 2/8 read it via the getter.
- (round-flow, step 1) `markRoundReady` returns true when a vote is accepted; the auto-advance callback re-checks `aborted` (a fired timer survives clearTimeout).
- (round-flow, step 1b) Deadline refresh uses a shallow copy before `base` in `#startTurn()`; `const s`
  became `let s` because the refresh reassigns it (acceptance grep needs literal `Date.now() + s.timerSeconds`).
- (round-flow, step 1b) `#startTurn` also runs on construction, so the FIRST round's deadline is re-set to
  a fresh full duration there too — harmless/consistent per step notes; no special-casing added.
- (round-flow, step 2) `round:next` handler does NOT inspect GameRoom internals: the "slot not already set"
  condition is delegated to `markRoundReady()` idempotency (step 1 contract: returns true when accepted).
- (round-flow, step 2) `advanceDelayMs` uses `Number.isFinite(ms) && ms >= 0 ? ms : 60000` — keeps ROUND_ADVANCE_MS=0
  (instant advance) per the plan's "non-finite/negative falls back" wording; the literal `|| 60_000` would drop 0.
- (round-flow, step 3) `#round-banner` written multi-line (p + button on own lines) to match index.html's
  existing style; the plan's compact one-liner was a width-wrap artifact — acceptance greps are format-agnostic.
- (round-flow, step 4) Banner text is literal per plan: guesserCorrect → won; else timeout → ran out; else giveup uses
  `payload.word` verbatim (no fallback). clearRect guarded by `if (ctx)`, canvas.width/height attrs as source;
  game.js header comment now documents turn:end reason/final (same-file scope only).
- (round-flow, step 5) Home wiring uses `net.emit`/`net.on` exactly per the step notes; net.js is outside step 5's
  Reads, so that API surface is code-unverified here — the step 9 smoke run is its first real exercise.
- (round-flow, step 6) "Wobble radius" resolved to existing `--radius-wobble-a` (lobby-panel precedent); card uses
  `--shadow-hard` per notes. `#round-banner[hidden]` rule is redundant (global `[hidden]` already has
  `display:none !important`) but added per plan; `#next-round-btn` got no rules — inherits global button treatment.
  Visual result needs USER review (step 10).
- (round-flow, step 7) Assumption-8 preconditions verified before editing: `.guess-side` is flex-column, base `#feed`
  height was 340px, 900px block held only `.game-main`. Both rules added verbatim; reorder relies on existing
  flex-column (no DOM change). Visual result needs USER review (step 10).
- (round-flow, step 8) Turn 1's both-click "next turn:start arrives" assertion is the NEXT loop iteration's `nextTurn()`
  (no separate wait — avoids double-consuming); `game:left` is asserted positively on client B only (no negative
  leaver check, which would surface as a confusing outer-catch timeout).
- (round-flow, step 9) Smoke FAILED at "game 1 turn 6: turn:end final === true" — server is correct (game:end only fires
  on final, and that check passed); smoke.mjs defect: the non-guesser's broadcast turn:end copy is never consumed, so
  `next('turn:end')` on the guesser's recorder returns a STALE copy (turn 6 check got turn 5's, final false). Fix in step 8.
- (round-flow, step 8b) Stale-copy fix: `recA.clear(); recB.clear();` right after `nextTurn()` in the game-1 loop —
  `nextTurn` consumes BOTH turn:start copies and the previous turn's turn:end broadcasts (sent to both sockets before
  turn:start) are already recorded, so the clear is race-free; game 2/rate-limit/server untouched.
- (round-flow, final) Phase COMPLETE 2026-12-22: all 10 steps done (step 10 user-approved), final review passed,
  FINAL GATE closed, single phase commit per commit-at-end policy. Known non-blocking loose end: feed is not
  cleared between games (pre-existing, outside phase scope).
