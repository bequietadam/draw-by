# CONTEXT — draw-by

Two-player online Pictionary ("draw & guess") — vanilla ESM client + express/socket.io
server on :3000, no build step.

<!-- Append-only. Seeded by the planning subagent; step subagents append 1-3 lines per notable
     decision. NEVER rewritten wholesale; a new session reads it and never truncates it. -->

## Key architectural decisions
- (MVP + round-flow, carried forward) GameRoom (server/game.js) is the only mutable binding
  (timers + event dispatch); rules.js stays pure/transport-agnostic. Full inherited list:
  CONTEXT-round-flow.md "Key architectural decisions" + PLAN-round-flow.md Assumptions 1–12.
- (polish) Scoring: points = remaining clock seconds (ceil), computed in rules.endTurn —
  replaces the MVP flat +1; unlimited mode (deadline null) awards 0. Score accumulates
  across rounds within one game (state.score) and resets on a new game.
- (polish) `turn:end` gains `score: [{username, points}×2]` + `points`; `game:left` gains
  `{username}`. `game:end` is unchanged. No new socket event names.
- (polish) The final turn shows a final-score banner instead of the round-flow "no banner,
  straight to lobby" behavior (game:end no longer hides the banner) — revises round-flow
  assumption 5 on purpose.
- (polish) In-game timer control removed entirely (markup + handler + dead CSS); the server
  `timer:set` layer stays — timer choice is lobby-only.
- (polish) Quit notice: client-side lobby toast (`#quit-notice`, ~4s) fed by the existing
  `game:left` payload; Home-click path only — socket disconnect stays silent.
- (polish) Country picker: custom flag-only trigger (`#country-trigger`) + flag/name list
  (`#country-list`) replacing the native select; shared/countries.js stays the single source.

## Naming / API conventions
- Socket events are lowercase colon-names; the client contract lives in main.js
  CONTRACT_EVENTS + the header comments of game.js/handlers.js — update both when adding
  an event (inherited; unchanged this phase — no new events).
- Score payloads are username-keyed `{username, points}` pairs ordered [player0, player1]
  (the client never learns its seat index).
- Flag rendering convention (mirrors ui.js setPlayer): `flagUrl` set → `<img src>`, else the
  emoji `flag` text.
- New DOM ids this phase: `#country-trigger`, `#country-list`, `#quit-notice` (+
  `.username-row` class). Dead ids: `#country-select`, `#next-timer-control`,
  `#next-timer-select`.

## Durable "why"
- Locked polish decisions WITH their rejected alternatives live in PLAN-polish.md
  "Assumptions" (items 1–8) — cross-reference, don't duplicate.
- Inherited locked decisions (round gating, wait-state semantics, event names) live in
  PLAN-round-flow.md "Assumptions" 1–12 — do not re-litigate; the ONE deliberate revision
  is assumption 4 above (final banner), which overrides round-flow assumption 5.
- The server owns ALL timing; clients never drive game state (inherited durable "why").- (polish, step 3) `game:left` username is read from `profiles.get(socket.id)` in the
  `game:leave` handler — socket.id IS the leaver there; `?? ''` fallback mirrors the
  existing idiom at handlers.js:353. `profiles` is a closure Map (handlers.js:160).
- (polish, step 7) `game:end` keeps its `onGameEnd()` callback — the step notes only removed
  `hideRoundBanner()`. IF main.js's `onGameEnd` auto-switches to the lobby, the final-score
  banner would still be hidden by the screen switch; verify during the user's end-of-run review.
- (polish, step 7b) RESOLVES the step 7 flag: main.js's `onGameEnd` no longer calls
  `showScreen('screen-lobby')` — it is a documented NO-OP, so the final-score banner stays
  on the game screen until Home (assumption 4). Home/`game:left` handlers untouched.
- (polish, step 8) `#country-trigger` is intentionally EMPTY in markup (flag content is
  populated by lobby.js in step 9); the select's "options populated at runtime" comment was
  removed with the select since the runtime populate now targets `#country-list`.
- (polish, step 9) Selection state lives in lobby.js closure: `selectedCode` (+ module-level
  `COUNTRY_BY_CODE` Map) and `manualCountry` set true on list-item click — replacing the old
  `<select>` change listener; auto-detect writes only while `!manualCountry`, so semantics match.
- (polish, step 12) `#country-trigger` is a fixed 44×44 square (padding 6px, wobble-b radius
  matching the shared button treatment) overriding the global yellow button bg to --c-surface;
  dropdown li hover uses --c-yellow (the highlight token — no hover-bg pattern existed before).
- (polish, step 12) `.username-row input` got `min-width: 0` alongside flex: 1 (matches the
  existing `#guess-input` precedent); app.css EOF no-trailing-newline invariant preserved.
- (polish, step 13) `#quit-notice` toast uses `--radius-wobble-a` (card-style, matching
  `#country-list`; wobble-b is reserved for buttons) and z-index 60 (above the country
  dropdown's 40); default-hidden via the existing global `[hidden]` rule (app.css:20).
- (polish, step 14) Smoke score assertions key the guesser entry off `end.guesserUsername`
  (verified present in the live turn:end payload — guesser scored 60 pts on turn 1);
  `game:left` username assertion confirms step 3's payload end-to-end. Phase E2E gate passed.
- (polish, step 15) Convention: show/hide UI via the `hidden` PROPERTY (reflects to the attribute;
  global `[hidden]` rule app.css:20) — never a `.hidden` class (no such rule); lobby.js now property-based.
- (polish, FINAL GATE) Phase EXECUTION COMPLETE 2026-12-22: 16/16 steps (1–15 + 7b) DONE; final
  review passed (all acceptance met, smoke re-run fresh SMOKE PASS 31 checks); step 15 fixed the
  review-found dropdown defect; phase commit 9883d78 on feat/mvp (commit-at-end). Visuals unverified
  (no vision) — flagged for the user's own review.

## Post-gate UI batch (user-directed, 2026-12-22)
- Four small UI tweaks requested AFTER the polish FINAL GATE: (1) screenshot button → camera icon
  only; (2) scores regular-weight like the names — only the winner bold (name AND score); (3)
  screens <640px: badges+buttons padding 4px 14px, #guess-form align-items:center (send button was
  growing to fit the container), input padding 8px 12px; (4) header: player names+scores and the
  Home button in ONE container that wraps as a unit to a full-width second line when they don't
  fit on one line. Mode: SMALL ADDITION, steps 1–2 on feat/mvp, per-step commits + checkpoint per
  step (batch knobs).
- Recording convention per user (verbatim): "also you can add these changes to the
  context-polish.md once now and then when it's all done, and a quick update handoff-polish.md
  after each steps." → this file: one batch entry now + one closing line when the batch is done;
  HANDOFF-polish.md: quick refresh after every step.
- (post-gate UI batch, step 1) Camera icon: inline SVG (stroke=currentColor) inside
  #screenshot-btn with aria-label="Screenshot"; square icon sizing (padding 10px); screenshot.js
  does not reference the button text. Header container: new .hud-meta div wraps #hud-players +
  #home-btn as one flex item (flex:1 1 auto) riding the pre-existing .game-hud flex-wrap:wrap;
  Home right via margin-left:auto, chips left. Commit c44ca61; SMOKE PASS; no JS touched;
  index.html (like app.css) ends WITHOUT a trailing newline — preserved.
- (post-gate UI batch, COMPLETE 2026-12-22) Step 2 (commit 69b151c): .player-score 700→400 so the
  score matches the name's regular weight; `winner` class on chips (bold name AND score) toggled by
  setChipWinner() from the EXISTING win/lose logic only — non-final: guesserUsername when
  guesserCorrect; final: higher score pair, tie → none. Cleared at turn:start because ui.setPlayer
  REUSES chips across rounds (data-slot); final-turn winner stays marked until Home (intended).
  @media (max-width: 639px): button + #round/#timer/#role-badge padding 4px 14px, #guess-input
  8px 12px, #guess-form align-items:center; square icon buttons and color/size pickers
  intentionally excluded. SMOKE PASS. Batch FINAL GATE closed — visuals await the user's own
  review (no vision in the loop). app.css now ends WITH a trailing newline (step 2 added it).

## Post-gate round 2 — user feedback (2026-12-23)
- User follow-ups after batch 1: (a) .draw-controls padding 0 10px + .hud-players padding 0 5px;
  (b) font-size system; (c) sub-640 lobby controls (#room-code 4px 12px, #country-trigger 36×36,
  #timer-select 8px 12px — it's a <select>, the button rule never matched) + country-trigger
  radius copied verbatim from .lobby-panel input/select ("simple uniform radius like other
  inputs" — the inputs' actual irregular value 10px 14px 12px 16px / …); (d) lobby room-ui
  restructure. Steps 3–5, commits 3fbe7d0 / 965e136 / 83c6b9c on feat/mvp.
- Font system (step 4): body base kept 16px; em everywhere — normal: ALL text 1.15em, labels
  0.95em (user Q&A: "all texts apart from labels"); <640px: 1em / 0.9em; Color/Size labels and
  #feed chat messages at LABEL size. Only compounding case: #home-btn inside .game-hud → explicit
  1em guard. Exceptions kept (flagged for the user's visual review): h1 display clamp (heading),
  #country-trigger 1.3rem flag glyph; side effects: .flag-img height:1em and #quit-notice scale
  with their font-size.
- room-ui restructure (step 5): .room-ui → flex column (Create room alone on line 1); new
  .join-row (flex, wrap, gap 10px) holds Join + "Room code" label + input in order (user: label+
  input "to the right of the Join Room button", the pair "occupy a line below the Create Room
  button"). Wrap added for ~320px viewports (line 2 ≳280px vs ~250px inner panel width).
- ROUND 2 FINAL GATE closed 2026-12-23. Visuals await the user's review (no vision in the loop);
  pushes stay user-managed. Port 3000 gotcha (stale dev server blocks smoke) lives in
  HANDOFF-polish.md round-2 section.
