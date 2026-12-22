# HANDOFF — draw-by, phase: round-flow

One-line: round-end won/lost banner + both-click/60s next-round gating, header home button,
mobile chatbox fix. Branch: feat/mvp. Status: EXECUTION COMPLETE — all 10 steps done (step 10
user-approved 2026-12-22), final review passed, FINAL GATE closed, single phase commit made.

## DONE
- Routing: new objective on the gate-closed MVP repo → BIG FEATURE, new named set
  (PLAN-round-flow.md + CONTEXT-round-flow.md), status-fields progress mode.
- User confirmations (2026-12-22): "timer is off" = timer RAN OUT/EXPIRED; work on feat/mvp
  (fast-forwarded to main — now 1 commit ahead of origin; pushes stay user-managed);
  policy = commit-at-end + no checkpoints (surface only surprises).
- Planning subagent wrote PLAN-round-flow.md (10 steps: 9 IMPLEMENT + 1 USER-ACTION visual
  review; 12 locked assumptions w/ rejected alternatives) + seeded CONTEXT-round-flow.md.
  Verified: 288 lines, step budgets honored, smoke-extension step included.

- Step 1 DONE (server round-gating in server/game.js): advanceDelayMs ctor param,
  #onTurnEnded reason/final, wait state + unref'd auto-advance, markRoundReady, waitingForNext
  getter, abort clears advance timer. node --check OK, grep 17≥4.
- DEFECT found by parent code-reading after step 1 (child also flagged it): rules.js:135
  `nextTurn` sets the NEXT round's deadline at ADVANCE time → the up-to-60s wait eats into
  round N+1's time and emits a stale/past `endsAt` to clients (broken countdown + early
  forced-tick expiry). FIX = appended step 1b: refresh deadline in `#startTurn` when leaving
  the wait (game.js only; rules.js untouched — assumption 12 holds). Not user-blocking:
  required for the planned feature to behave correctly.

- Step 1b DONE (defect fix): #startTurn refreshes deadline when timed+playing
  (`Date.now() + s.timerSeconds * 1000`, shallow copy); unlimited keeps null; rules.js untouched.
- Step 2 DONE (server/handlers.js): round:next vote (guards → markRoundReady, slot-dedup via
  room idempotency); game:leave (delete BOTH entries first → abort → leavePairing → game:left
  to non-leaver only, socket stays); waitingForNext guards on draw/guess/giveup; ROUND_ADVANCE_MS
  (Number.isFinite && >= 0, else 60000 — 0 kept valid). greps 3/3/4/2/5 all pass.
- Step 3 DONE (public/index.html): #home-btn after #role-badge in .game-hud; #round-banner
  (hidden, role=alert, aria-live) + #round-banner-text + #next-round-btn after </header>;
  both inside #screen-game. greps =1/1/1.
- Step 4 DONE (public/js/game.js): banner text per guesserCorrect/timeout/giveup (verbatim
  strings from plan); turn:start hides banner + clearRect (additive — MVP had zero clears);
  next-round click → round:next + disabled "Waiting…"; game:end hides banner (safety).
- Step 5 DONE (public/js/main.js): 'game:left' in CONTRACT_EVENTS; #home-btn → game:leave +
  showScreen('screen-lobby'); net.on('game:left') → lobby; event→owner map updated. Note:
  net.emit/net.on API surface code-unverified (net.js outside step Reads) — step 9 smoke is
  the first real exercise.

- Step 6 DONE (app.css): #round-banner fixed-center overlay card (tokens, wobble radius
  --radius-wobble-a, [hidden]{display:none}), #home-btn{margin-left:auto}. Braces 55/55.
- Step 7 DONE (app.css): 900px media block += #guess-form{order:-1} + #feed{height:200px};
  preconditions verified (.guess-side flex-column, base 340px). Braces 57/57.
- Step 8 DONE (smoke.mjs): ROUND_ADVANCE_MS=3000 spawn; turn-1 reason/final + both-click
  round:next; turns 2–5 auto-advance; turn 6 final check; game 2 giveup reason + round:next
  advance + game:leave→game:left; rate-limit last. node --check OK.
- Step 9 BLOCKED → DIAGNOSED: `npm run smoke` exit 1, FAIL "game 1 turn 6: turn:end final ===
  true". NOT a phase defect — server correct (game:end requires final:true and passed). Smoke
  harness defect (step 8): only the guesser's turn:end copy is consumed; broadcast goes to
  BOTH; alternating guessers ⇒ turn N check reads turn N−1's stale copy (verified: next() =
  first queued match). FIX = appended step 8b: recA.clear()+recB.clear() right after nextTurn()
  in the game-1 loop. 8b's smoke run doubles as step 9's acceptance.

- Step 8b DONE (smoke.mjs): recA.clear()+recB.clear() right after nextTurn() in the game-1
  loop (separate lines, 4-line comment; existing between-game clears untouched). `npm run
  smoke` → SMOKE PASS exit 0, all checks incl. turn-6 final:true (review counted 26 ok
  lines; the 8b report's "27" was a harmless miscount). Step 9 closed by this run.
- Final review (read-only, 2026-12-22): ALL steps' acceptance re-verified green (smoke PASS
  exit 0, node --check, all greps); cross-cutting invariants (a)-(f) verified by code
  reading; only the 7 Writes-list files modified. Loose ends (non-blocking): step 10 visual
  review pending; feed not cleared between games (pre-existing, out of scope).
- Parent verified: 7 source files modified (game.js, handlers.js, index.html, js/game.js,
  main.js, app.css, smoke.mjs); 3 process files untracked; no commits (commit-at-end).

- Step 10 DONE: user visual review approved (2026-12-22) — banner, both-click next round,
  home button, mobile chatbox all confirmed. No feedback items.
- FINAL GATE closed: HANDOFF/CONTEXT refreshed to execution-complete; ONE phase commit
  (commit-at-end policy) containing the 7 source files + 3 process files.

## NEXT
- none — FINAL GATE closed. Follow-ups if the user wants: feed-clear-between-games polish,
  release cut, push to origin (user-managed).

## Decisions & gotchas
- COMMIT POLICY: commit-at-end — NO intermediate commits this phase; plan/handoff files stay
  untracked until the single final commit. HANDOFF is the progress safety net — never skip a
  refresh (cadence: steps 5, 8, gate; plus any surprise).
- Branch: feat/mvp (user-managed), 1 commit ahead of origin/feat/mvp.
- Model: Qwen4-35B-A3B UD-IQ3_XXS, small context, vision:no browser:no network:yes.
  No visual verification — banner/home/mobile results flagged for user review (step 10).
- ENVIRONMENT: npm default cache root-owned → `npm install --cache /tmp/npm-cache-drawsome`.
- PATH: repo root = ~/Documents/deepseek-harness/drawsome/draw-by — run all commands there.
- LOCKED event names (steps 2–5, 8 depend): inbound `round:next`, `game:leave`;
  outbound `game:left`; `turn:end` gains `reason` ('correct'|'timeout'|'giveup') + `final`;
  env override `ROUND_ADVANCE_MS` (default 60000, smoke uses 3000).
- Not touched by this phase: rules.js, lobby.js, net.js, ui.js, pairing.js, words.js,
  server/index.js.

## Exact next step
- none — FINAL GATE closed; loop stopped. Awaiting user direction.

## Open BLOCKED
- none.