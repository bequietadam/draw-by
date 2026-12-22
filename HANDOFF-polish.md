# HANDOFF — draw-by — polish

Realtime 2-player drawing & guessing game (Node + socket.io, vanilla JS client). Phase: polish — 4 small additions: quit notice for the other player, lobby-only timer, round scoring (winner = time-left points), lobby country flag dropdown. Branch: feat/mvp (user-managed, staying). Status: EXECUTION COMPLETE — all 16 steps (1–15 + 7b) done, final review passed, phase commit 9883d78 made, FINAL GATE closed.

## DONE
- Routing: new objective after round-flow FINAL GATE closed → new named plan set (PLAN-polish.md + CONTEXT-polish.md), status-fields progress mode, work on feat/mvp.
- User confirmations (2026-12-22): stay on feat/mvp; policy = commit-at-end + run all steps without checkpoints (surface only surprises).
- Planning subagent DONE: PLAN-polish.md (385L, 14 IMPLEMENT steps, status-fields) + CONTEXT-polish.md seeded; 8 locked assumptions (quit-notice toast Home-only; timer removal UI-complete, server timer:set stays; points = ceil seconds-left replacing flat +1, unlimited=0; running score on banners + final-score banner; username-keyed pairs; per-game scores; custom flag widget on countries.js; smoke = E2E gate).
- INCIDENT (planning child): runtime reported failed-after-send-message; files verified complete on disk (plan 385L, all steps TODO, budgets honored) → treated DONE, no re-run (failure-table §2).
- Step 1 DONE — server/rules.js: endTurn time-based points (ceil seconds-left, replaces flat +1; unlimited=0; lastResult.points). node --check OK, grep points=8.
- Step 2 DONE — server/game.js: turn:end payload + score (username-keyed pairs) + points; game:end unchanged. node --check OK, grep score=5/points=6. (Child note: an intermediate PLAN edit briefly dropped the step-3 heading; restored immediately — verified intact after.)
- Step 3 DONE — server/handlers.js: game:left emit gains {username} (leaver, ?? '' idiom); ordering untouched; CONTEXT-polish.md +3 lines. node --check OK.
- Step 4 DONE — public/index.html: #next-timer-control block deleted (93 lines); giveup/round-banner/home intact.
- Step 5 DONE — public/js/game.js: next-timer consts + timer:set change handler + header mention deleted; pushFeed import retained. node --check OK, grep next-timer|timer:set = 0.
- Step 6 DONE — public/css/app.css: orphaned #next-timer-control/label/select rules deleted (−21 lines, 54/54 braces); #giveup-btn now last rule.
- Step 7 DONE — public/js/game.js: scoreLine helper; non-final banner appends " +N pts" + running score, un-hides #next-round-btn; final branch shows "Game over — Final: …" (tie variant), hides button; game:end no longer hides banner; CONTEXT-polish.md +1 note.
- STEP 7b ADDED (plan-defect fix, round-flow step 1b precedent): main.js onGameEnd() auto-switches to the lobby (main.js:57-59), which would hide step 7's final-score banner — assumption 4 impossible without the fix. Step 7b: onGameEnd → no-op, banner stays until Home. Also note (accepted wrinkle, no server change): a post-game Home click still emits game:left to the opponent → they get the quit toast + lobby switch; harmless (they'd return to the lobby anyway).

- Step 7b DONE — public/js/main.js: onGameEnd → documented no-op (final-score banner stays until Home); header map updated; step 7 flag resolved in CONTEXT.
- Steps 8–9 DONE — index.html username-row + flag-only trigger markup (country-select gone); lobby.js custom widget logic (COUNTRIES-driven list, renderTrigger, outside-click close, manual override > auto-detect).
- Steps 10–11 DONE — #quit-notice element before </body>; main.js game:left → lobby + "X left the game." toast (4s auto-hide, clearTimeout on back-to-back).
- Steps 12–13 DONE — app.css: country widget block (44×44 trigger, 260px list, flag-img) + #quit-notice fixed toast; braces 63/63; EOF no-newline invariant preserved.
- Step 14 DONE — smoke.mjs: score-shape + guesser points (60 on 60s default), give-up points=0, game:left username='ann' assertions; `npm run smoke` → SMOKE PASS, exit 0, 31 checks. PHASE E2E GATE CLEARED (assumption 8).

- Final review (read-only) DONE: all 15 steps' acceptance met; `npm run smoke` re-run fresh → SMOKE PASS exit 0; locked payloads + dead-id cross-checks clean. ONE DEFECT (risk 1, parent-verified): country dropdown dead — lobby.js:75/158 toggle the `hidden` CLASS but markup uses the `hidden` ATTRIBUTE + `[hidden]{display:none!important}` (app.css:20); NO `.hidden` class rule exists → list hidden forever. Risks 2–3 (no visual verification; unlimited=0 pts by design) → user's end-of-run review, no action.
- STEP 15 ADDED (review-defect fix): lobby.js hidden PROPERTY instead of class toggle.

- Step 15 DONE (review-defect fix) — public/js/lobby.js: both class toggles → hidden PROPERTY (open: `countryList.hidden = !countryList.hidden` :158; close: `= true` :75; aria-expanded synced); greps 0/3; node --check OK; CONTEXT +2 lines. Dropdown now opens/closes via the attribute.

## NEXT
- Nothing — FINAL GATE closed. Phase commit 9883d78 ([feat/mvp]) + docs commit (this refresh).
  Remaining user-side items (no loop action): own visual review of toast/banners/widget styling
  (no vision in the loop); push feat/mvp when ready (pushes stay user-managed).

## Exact next step
- None. The loop stops here; resume via NEW-SESSION-PROMPT.md only if new work is requested.

## Decisions & gotchas (≤12 bullets)
- Prior phases read-only context: PLAN.md (mvp) + PLAN-round-flow.md, both gate-closed; their locked decisions are inherited (Assumptions in PLAN-round-flow.md).
- round-flow already added: header home button, game:leave/game:left flow, round-end gating, 60s next-round wait — quit notice builds on the existing leave flow.
- In-game timer-change control exists (mvp step 15b) — this phase REMOVES it; timer selection stays lobby-only.
- shared/countries.js (256 lines) already holds country data — reuse for the flag dropdown; do not invent a second list.
- Smoke test: `npm run smoke` (scripts/smoke.mjs, two clients) — primary acceptance harness.
- No vision ⇒ no visual verification; acceptance via code reading + node --check + grep + smoke run.
- Step budget: Reads ≤2 files (≤~300 lines each), Writes ≤1 file; server/handlers.js is 414 lines — bounded ranges or split steps.
- Commit-at-end: step subagents never commit; parent makes ONE phase commit + one final docs commit.

## Environmental constraints
- public/css/app.css has NO trailing newline at EOF (ends `}` with no `\n`; inherited). Steps 12/13 append CSS — preserve that convention or add `\n` deliberately.

## Open BLOCKED
- none

## Active knobs
- Commits: commit-at-end — Checkpoints: none (run all steps; surface only surprises)
- Model: 35B IQ3_XXS local — Capabilities: vision: no, browser: no, network: yes

## Post-gate UI batch (user-directed, 2026-12-22)
- New work AFTER the FINAL GATE above: 4 small UI tweaks (full list in CONTEXT-polish.md's
  post-gate entry). SMALL ADDITION mode — no plan file; steps 1–2 on feat/mvp.
- Recording convention (user instruction, verbatim): "also you can add these changes to the
  context-polish.md once now and then when it's all done, and a quick update handoff-polish.md
  after each steps." → CONTEXT-polish.md: one batch entry now (done) + one closing line when the
  batch is done; this file: quick refresh after every step.
- Step 1 DONE — commit c44ca61 ([feat/mvp]) step 1: screenshot camera icon + header
  players/home container (public/index.html + public/css/app.css, +25/-3). Inline-SVG camera in
  #screenshot-btn (aria-label, square sizing); .hud-meta container wraps #hud-players + #home-btn
  (flex:1 1 auto) on the pre-existing .game-hud flex-wrap. SMOKE PASS; no JS files touched.
- Step 2 DONE — commit 69b151c ([feat/mvp]) step 2: winner-bold score chips + sub-640px compact
  controls (public/css/app.css + public/js/game.js, +44/-1; ui.js untouched). .player-score 700→400
  (name already regular → both regular now); setChipWinner() toggles a `winner` class (bold name+
  score) hooked ONLY to existing win/lose logic — non-final: payload.guesserUsername when
  guesserCorrect; final: higher score pair, tie → none. FINDING: ui.setPlayer REUSES chips
  (data-slot), so the class is cleared at turn:start and reset-then-marked at turn:end; final-turn
  winner stays marked until Home (intended). @media (max-width: 639px): button + #round/#timer/
  #role-badge padding 4px 14px; #guess-input 8px 12px; #guess-form align-items:center (kept inside
  the query per user phrasing). #screenshot-btn/#country-trigger keep square-icon sizing (id-level
  padding, already compact); color/size pickers excluded (fixed-size widgets). SMOKE PASS;
  node --check OK.
- GOTCHA (updated): app.css NOW ENDS WITH a trailing newline — step 2 deliberately added the
  missing `\n` (verified xxd). The "no trailing newline" note above is historical (steps ≤13 only).
- BATCH COMPLETE 2026-12-22: steps 1–2 DONE (c44ca61, 69b151c) — FINAL GATE closed for the batch.
  User-side items (no loop action): own visual review of the 4 tweaks (no vision in the loop);
  push feat/mvp when ready (pushes stay user-managed).
- Batch knobs: Commits per-step — Checkpoints every step — HANDOFF-polish refresh after each step
  (user-directed). The polish-phase knobs above remain the record for that closed phase.

## Round 2 — user feedback (2026-12-22, post-gate UI batch)
- New user tweaks after batch 1 closed; SMALL ADDITION steps 3–5 on feat/mvp, same knobs
  (per-step commits, checkpoint per step, HANDOFF refresh per step; CONTEXT-polish entry at
  round end per the user's batch-1 convention).
- Round 2 items: (a) `.draw-controls` padding 0 10px + `.hud-players` padding 0 5px; (b) font-size
  system — normal: ALL text 1.15em / labels 0.95em; <640px: text 1em / labels 0.9em; color+size
  picker labels AND chat/feed messages at LABEL size; (c) <640px: #room-code padding 4px 12px,
  #country-trigger 36×36, #timer-select compact padding; country-trigger radius = the lobby
  inputs' exact value (user: "simple uniform radius like other inputs" — the inputs actually use
  the irregular `10px 14px 12px 16px / 14px 10px 16px 12px`; copied verbatim per user intent);
  (d) lobby room-ui restructure: Create room alone on line 1; Join + "Room code" label + input on
  line 2 below it, input to the right of Join.
- User Q&A decisions: font system covers all texts except labels (display title/heading keeps its
  clamp size — flagged as a decision for the user's visual review); lobby tweaks are <640px ONLY;
  trigger radius matches the inputs.
- Step 3 DONE — commit 3fbe7d0 ([feat/mvp]) step 3: container paddings + sub-640 lobby controls +
  trigger radius (app.css +13/-6): .hud-players 0 5px (:229), .draw-controls 0 10px (:318); media
  block += #room-code 4px 12px / #country-trigger 36×36 / #timer-select 8px 12px (it's a <select> —
  the button rule never matched; user's own observation); trigger radius copied verbatim from
  .lobby-panel input/select (:113) with a matching comment. Braces 76/76; SMOKE PASS.
- ENVIRONMENT GOTCHA: port 3000 was held by a STALE dev server (PID 73257, pre-round-flow build,
  attached to /dev/ttys005) → smoke EADDRINUSE + false timeouts vs stale code. USER stopped it
  manually (do not kill processes — ask). Port is hardcoded (server/index.js:11, smoke.mjs:24);
  ps/lsof are sandbox-blocked in this environment.
- Trailing-newline CORRECTION: app.css had NO trailing newline at step-3 start despite step 2's
  report; step 3 appended one — file is 495 lines ending `}\n`. Treat "ends with newline" as the
  current truth.
- INCIDENT (step 4 child): runtime reported failed-after-send-message; verified DONE on disk
  (commit 965e136 at branch tip, tree clean, acceptance greps match the child's report — 9×
  1.15em, label 0.95em/0.9em, braces 86/86, trailing newline) → treated DONE, no re-run
  (failure-table §2; same pattern as the planning-phase INCIDENT above).
- Step 4 DONE — commit 965e136 ([feat/mvp]) step 4: font-size system — 1.15em/0.95em normal,
  1em/0.9em below 640 (app.css +34/-11, now 518 lines). Body base kept 16px; em used everywhere
  (rendered 18.4px/15.2px normal, 16px/14.4px <640); only compounding case was #home-btn inside
  .game-hud → explicit 1em guard (:217). Media block carries all 1em/0.9em counterparts (id-level
  where specificity demands). Braces 86/86; SMOKE PASS.
- Step 4 visual-review FLAGS (no vision): h1 display clamp kept (heading, not body text);
  #country-trigger 1.3rem flag glyph kept; .flag-img height:1em scales with #country-list li
  1.15em (flags ~16→18.4px normal); #quit-notice grew 15.2→18.4px (was 0.95rem — now TEXT per
  "all texts"); #lobby-status min-height / #room-code letter-spacing / #timer min-width scale
  with their font-size (em-based, declarations untouched).
- Step 5 DONE — commit 83c6b9c ([feat/mvp]) step 5: lobby room-ui — create on first line,
  join+room-code on second (index.html + app.css, +15/-6): .room-ui → flex column (Create alone
  on line 1); new .join-row (flex, wrap, gap 10px) holds Join + "Room code" label + input in
  order. Wrap added for ~320px viewports (line 2 ≳280px vs ~250px inner panel width). Ids intact,
  lobby.js untouched. Braces 87/87; SMOKE PASS.
- ROUND 2 COMPLETE 2026-12-23: steps 3–5 DONE (3fbe7d0, 965e136, 83c6b9c) — FINAL GATE closed
  for round 2; CONTEXT-polish.md carries the round-2 closing entry (user convention).
  User-side items (no loop action): own visual review (esp. the step-4 flags: title clamp kept,
  toast/flag-glyph scaling, quit-notice now 18.4px); push feat/mvp when ready (pushes stay
  user-managed).