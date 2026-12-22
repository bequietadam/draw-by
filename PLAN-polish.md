# PLAN: draw-by — polish

> Model budget: ~14 steps, sized for Qwen4-35B-A3B UD-IQ3_XXS (small context) — each step
> touches at most 1 file and 1 logical unit (one payload field group, one DOM region, one
> CSS concern). server/handlers.js (414 lines) is read via bounded line ranges only.
> Context rule: each step may read **only** the files listed under "Reads".
> Progress mode: status-fields (single-session plan).
> Kickoff parameters: Model Qwen4-35B-A3B UD-IQ3_XXS via local provider; commits
> commit-at-end (step subagents NEVER commit — the parent makes ONE phase commit at the
> end); checkpoints none (run proceeds through all steps); capabilities vision:no
> browser:no network:yes — NO visual verification; acceptance via code reading +
> node --check + grep + `npm run smoke`.

## Sources (read in this order)
- none — user request (4 items, verbatim intent in the kickoff brief) + inherited locked
  decisions from PLAN-round-flow.md (Assumptions 1–12) + HANDOFF-round-flow.md; source
  structure verified during planning (all files listed below were read at plan time).

## Assumptions (locked decisions — non-negotiable on resume)
1. **Quit notice = lobby toast, Home-click path only.** `game:leave` (Home) already aborts
   the room and emits `game:left` to the remaining player (round-flow). Polish extends the
   `game:left` payload with `{username}` (leaver's username, from the profiles map) and the
   remaining player sees a small auto-dismissing toast in the LOBBY ("X left the game.") —
   the screen switch to the lobby stays immediate. Rejected: reusing `#lobby-status`
   (other lobby statuses overwrite it; too subtle for "a small message") and rejected
   notifying on socket disconnect too (user asked about the Home click; the silent-abort
   disconnect path stays untouched — broadening it would change abort semantics).
2. **Timer removal is UI-complete: markup + handler + dead CSS; server `timer:set` STAYS.**
   The in-game `#next-timer-control` (index.html), its change handler + consts (game.js),
   and the now-dead `#next-timer-control`/`#next-timer-select` rules (app.css tail) are all
   removed. The server `timer:set` handler, preference store, rate limiter, and the LOBBY
   timer selector all stay — timer choice is lobby-only after this phase. Rejected: deleting
   the server handler (lobby.js + rate-limit UI depend on it) and rejected leaving the dead
   CSS behind (polish phase = hygiene).
3. **Scoring: points = remaining clock seconds (ceil), REPLACING the MVP flat +1.** On a
   correct guess in a timed game the guesser earns
   `max(0, ceil((deadline − now) / 1000))` points (computed in rules.endTurn, which already
   receives `now`); the flat `+1` (rules.js:92) is replaced. Unlimited mode (deadline
   null): 0 points — no clock, no points. Rejected: keeping +1 alongside time points
   (double-counting) and rejected a fixed bonus for unlimited games (invents a rule the
   user never asked for).
4. **Score display: running score on every end-of-round banner; the FINAL turn shows a
   "Game over — Final score" banner in its place.** turn:end gains
   `score: [{username, points}, {username, points}]` + `points` (earned this round, 0 when
   nobody guessed). Non-final banners append ` +N pts` (when > 0) and the running score.
   The final `turn:end` shows the final-score banner (tie variant) and hides the
   Next-round button; the `game:end` handler no longer hides the banner (user leaves via
   Home). This EXPLICITLY REVISES round-flow assumption 5 ("game:end keeps current behavior:
   no banner, straight to lobby") — the scoring request makes an invisible result
   unacceptable. Rejected: feed-only final line (the feed dies the moment the lobby switch
   happens) and rejected keeping the instant switch (final score would never be seen).
5. **Score payload is username-keyed pairs.** The client never learns its own player index
   (paired/turn events carry no seat index), so `score` carries `{username, points}` pairs
   ordered [player0, player1] — the client renders names without index math. Rejected: bare
   `[p0, p1]` numbers (client cannot tell which side is "me").
6. **Scores persist across rounds within one game; they reset on a new game.** `state.score`
   already accumulates across the 6 rounds; each new GameRoom starts at [0,0]. No
   cross-game/session-cumulative scoreboard. Rejected: session-cumulative scoring (needs
   per-socket server-side memory the user did not ask for; "score the game" = the 6-round
   game).
7. **Country picker = custom widget: flag-only trigger on the username row, flag+name list.**
   Native `<select>` is replaced by a small button showing ONLY the selected flag, right of
   the username input on the same row; opening it shows a scrollable list of flag + country
   name built from `shared/countries.js` (STAYS the single source — no second list). Flag
   rendering mirrors the ui.js setPlayer convention: `flagUrl` set → `<img>`, else the emoji
   `flag`. Selected code lives in a lobby.js variable; validation and timezone auto-detect
   reuse it. Rejected: a styled native select (a collapsed native select always shows the
   full option text — flag-only trigger is impossible without a custom widget).
8. **Smoke run is the phase E2E gate; DOM redesign is code-verified only.** `npm run smoke`
   (extended in step 14 with the new payload assertions) is the acceptance harness; the
   country widget and toast are verified via node --check + grep + code reading. Rejected:
   a USER-ACTION visual step (kickoff says none — the user runs the game themselves at the
   end; visual results are flagged in the final report instead).

## Rules
- NO commits during this phase (commit-at-end); step subagents never commit, never switch
  branches. Checkpoints: none — run all steps.
- No vision/browser: every visual value is encoded concretely in CSS; the country widget,
  toast, and score banners are flagged for the user's own end-of-run review.
- Every JS step: `node --check <file>` must pass before the step is done.
- Each step reads ONLY its listed files; do not refactor unrelated code.
- Event/payload spellings are locked (Cross-step notes) — steps 2, 3, 7, 11, 14 depend on them.
- rules.js stays pure/transport-agnostic (inherited); GameRoom remains the only mutable
  binding (inherited). No new socket event NAMES this phase (the quit notice reuses
  `game:left`; scores ride `turn:end`).

## Step 1 — server/rules.js: time-based scoring (points = seconds left)
- **Goal:** Replace the flat +1-per-correct-guess with points equal to the remaining clock
  seconds, recorded on the state score and on `lastResult`.
- **Reads:** `server/rules.js`
- **Writes:** `server/rules.js`
- Implementation notes:
  - In `endTurn(state, guesserCorrect, now)`: when `guesserCorrect`, compute
    `const points = state.deadline === null ? 0 : Math.max(0, Math.ceil((state.deadline - now) / 1000))`
    and `score[state.guesser] += points` (replacing `+= 1`).
  - `lastResult` gains `points` (same value; 0 when incorrect — keeps the shape uniform for
    game.js step 2).
  - Update the header comment ("Scoring: …" line 15) to describe time-based points;
    unlimited mode awards 0 (assumption 3).
  - Do NOT change `applyGuess`/`tick`/`advance` signatures — they already thread `now`.
- **Verify:** `node --check server/rules.js`
- **Acceptance:** `node --check` passes; `grep -c 'points' server/rules.js` ≥ 3; code
  review: `deadline === null` → 0 points; wrong guess leaves `score` untouched; rules stay
  pure (no timers/IO added).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `endTurn` now awards `points = max(0, ceil((deadline − now)/1000))` (0 when deadline is null) on a correct guess, replacing the flat `+1`; `lastResult` carries `points` (0 when incorrect); header comment updated. Signatures untouched, purity preserved.

## Step 2 — server/game.js: turn:end carries score + points
- **Goal:** Extend the `turn:end` payload with the running score (username-keyed pairs) and
  the points earned this round, for the client banners (step 7).
- **Reads:** `server/game.js`
- **Writes:** `server/game.js`
- Implementation notes:
  - In `#onTurnEnded`'s payload: add
    `score: this.players.map((p, i) => ({ username: p.username, points: s.score[i] }))`
    and `points: s.lastResult ? (s.lastResult.points ?? 0) : 0` (assumptions 4–5).
  - `game:end` stays `{turnsPlayed}` — UNCHANGED (the final banner renders from the
    final `turn:end`'s score; assumption 4).
  - Update the header's payload documentation block (turn:end contract) accordingly.
- **Verify:** `node --check server/game.js`
- **Acceptance:** `node --check` passes; `grep -c 'score' server/game.js` ≥ 2 and
  `grep -c 'points' server/game.js` ≥ 2; code review: game:end payload unchanged.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `#onTurnEnded`'s `turn:end` payload now carries `score: [{username, points}, …]` (player0/player1 order) and `points` from `lastResult.points ?? 0`; header contract doc updated. `game:end` stays `{turnsPlayed}`; node --check passes, grep counts 5/6.

## Step 3 — server/handlers.js: game:left carries the leaver's username
- **Goal:** Extend the `game:left` emit with `{username}` so the remaining player's toast
  can name the quitter (assumption 1).
- **Reads:** `server/handlers.js` (BOUNDED ranges only: lines 59–71 — the round-flow header
  block; lines 382–395 — the `game:leave` handler)
- **Writes:** `server/handlers.js`
- Implementation notes:
  - In the `game:leave` handler: change the remaining-player emit to
    `sockets.get(pid)?.emit('game:left', { username: profiles.get(socket.id)?.username ?? '' })`.
    Nothing else in the handler changes (delete-entries-first, abort, leavePairing order
    stays — locked round-flow behavior).
  - Update the round-flow header comment to note the payload.
- **Verify:** `node --check server/handlers.js`
- **Acceptance:** `node --check` passes; `grep -c "game:left', {" server/handlers.js` ≥ 1;
  code review: the leaver still gets no emit; handler ordering untouched.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `game:left` emit now carries `{username: profiles.get(socket.id)?.username ?? ''}` to the remaining player only; round-flow header comment notes the payload. Delete-first/abort/leavePairing order untouched; leaver gets no emit. node --check passes; grep count 1.

## Step 4 — public/index.html: remove the in-game timer-control markup
- **Goal:** Delete the `#next-timer-control` block from the game screen (timer becomes
  lobby-only — assumption 2).
- **Reads:** `public/index.html`
- **Writes:** `public/index.html`
- Implementation notes:
  - Remove the entire `<div id="next-timer-control">…</div>` block (label + `#next-timer-select`
    with its five options) from `.guess-side`. Everything else on the screen stays.
- **Verify:** —
- **Acceptance:** `grep -c 'next-timer' public/index.html` = 0; the file still contains
  `#giveup-btn`, `#round-banner`, `#home-btn` (untouched regions).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Removed the entire `#next-timer-control` block (label + `#next-timer-select` with its five options) from `.guess-side`; nothing else changed. Acceptance passed: `grep -c 'next-timer'` = 0; `#giveup-btn`, `#round-banner`, `#home-btn` still present.

## Step 5 — public/js/game.js: remove the in-game timer handler
- **Goal:** Delete the `next-timer` consts, the `timer:set` change handler, and the header
  mention (companion to step 4 — assumption 2).
- **Reads:** `public/js/game.js`
- **Writes:** `public/js/game.js`
- Implementation notes:
  - Remove `const nextTimerSelect = $('next-timer-select');` and
    `const nextTimerControl = $('next-timer-control');`.
  - Remove the whole "in-game timer change (step 15b)" block: the `nextTimerControl.title`
    line and the `nextTimerSelect?.addEventListener('change', …)` handler (the only
    `timer:set` emit in this file).
  - Update the header comment (drop "in-game next-game timer control").
- **Verify:** `node --check public/js/game.js`
- **Acceptance:** `node --check` passes; `grep -c 'next-timer\|timer:set' public/js/game.js` = 0.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Removed `nextTimerSelect`/`nextTimerControl` consts, the whole "in-game timer change (step 15b)" block (title line + `change` handler — the file's only `timer:set` emit), and the "in-game next-game timer control" header mention. `node --check` passes; `grep -c 'next-timer\|timer:set'` = 0.

## Step 6 — public/css/app.css: remove dead timer-control styles
- **Goal:** Delete the now-orphaned `#next-timer-control`/`#next-timer-select` rules (tail
  of app.css — assumption 2, rejected-alternative: leaving dead CSS).
- **Reads:** `public/css/app.css` (BOUNDED range: lines 345–370 — the tail rules)
- **Writes:** `public/css/app.css`
- Implementation notes:
  - Remove the `#next-timer-control {…}`, `#next-timer-control label {…}`, and
    `#next-timer-select {…}` rules (the last rules of the file). No other rule changes.
- **Verify:** —
- **Acceptance:** `grep -c 'next-timer' public/css/app.css` = 0; brace balance preserved
  (`{` count equals `}` count; was 57/57 before — the removal drops 3 pairs).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Removed the orphaned `#next-timer-control`, `#next-timer-control label`, and `#next-timer-select` rules from the app.css tail; `#giveup-btn` is now the last rule. Acceptance: `grep -c 'next-timer'` = 0; braces 54/54 (was 57/57, −3 pairs as expected).

## Step 7 — public/js/game.js: score display in banners + final screen
- **Goal:** Show the running score/points on end-of-round banners and a final-score banner
  on the last turn (assumptions 4–6).
- **Reads:** `public/js/game.js`
- **Writes:** `public/js/game.js`
- Implementation notes:
  - Helper `scoreLine(payload.score)`: `a.username a.points – b.username b.points` from
    the two `{username, points}` entries.
  - NON-final `turn:end` branch (existing banner text unchanged otherwise): when
    `payload.points > 0` append ` +${payload.points} pts`; always append
    ` — Score: ${scoreLine}`; also reset `nextRoundBtn.hidden = false` (the final branch
    below hides it).
  - FINAL `turn:end` branch: instead of hiding the banner, SHOW it with text
    `Game over — Final: ${a.username} ${a.points} – ${b.username} ${b.points}` (tie:
    `Game over — it's a tie: ${a.points} – ${b.points}!`), and set
    `nextRoundBtn.hidden = true`.
  - `game:end` handler: REMOVE the `hideRoundBanner()` call (the final banner must stay
    visible until the user clicks Home); keep the feed line and the state resets.
  - Update the header contract comment: turn:end gains `score` + `points`.
- **Verify:** `node --check public/js/game.js`
- **Acceptance:** `node --check` passes; `grep -c 'Score:' public/js/game.js` ≥ 1 and
  `grep -c 'Final' public/js/game.js` ≥ 1; code review: game:end no longer hides the
  banner; the non-final branch un-hides `#next-round-btn`.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Added `scoreLine` helper; non-final banners append ` +N pts` (when >0) + ` — Score: a n – b m` and un-hide `#next-round-btn`; final turn shows `Game over — Final:` (tie variant) banner, hides the button; `game:end` no longer hides the banner; header contract documents `score`+`points`. node --check passes; greps 1/1.

## Step 7b — public/js/main.js: game:end stays on the game screen (final banner visible)
- **Goal:** Honor assumption 4: at game end the final-score banner must stay visible until
  the user clicks Home — so `onGameEnd()` must NOT switch to the lobby screen. (Plan-defect
  fix, round-flow step 1b precedent — required for step 7's feature to behave correctly;
  flagged by step 7's child in CONTEXT-polish.md: main.js:57-59 auto-switches screens.)
- **Reads:** `public/js/main.js`
- **Writes:** `public/js/main.js`
- Implementation notes:
  - `initGame(net, { onGameEnd() { showScreen('screen-lobby'); } })` → the callback becomes
    a NO-OP with a comment: the final-score banner (rendered by game.js on the final
    `turn:end`) stays on screen; the user leaves via Home (Home already emits
    `game:leave` + `showScreen('screen-lobby')`, main.js:74-77 — unchanged).
  - Update the header event→owner map line 16 to: `game:end → game.js (feed + final-score
    banner stays until Home)`.
  - Do NOT touch the `game:left` handler (step 11 owns it) or the Home button handler.
- **Verify:** `node --check public/js/main.js`
- **Acceptance:** `node --check` passes; code review: `onGameEnd` contains no `showScreen`
  call; the Home button handler is unchanged.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `initGame`'s `onGameEnd` callback is now a documented NO-OP (no `showScreen` call) — the final-score banner stays until Home; header map line updated; Home + `game:left` handlers untouched. `node --check` passes.

## Step 8 — public/index.html: country picker markup
- **Goal:** Replace the Country label + native select with a username-row containing the
  input and a flag-only dropdown trigger (assumption 7).
- **Reads:** `public/index.html`
- **Writes:** `public/index.html`
- Implementation notes:
  - Remove `<label for="country-select">Country</label>` and the `<select id="country-select">…</select>`.
  - Wrap the username input in a row and add the widget:
    `<div class="username-row"><input id="username-input" …unchanged attrs…>
    <div class="country-widget"><button id="country-trigger" type="button"
    aria-haspopup="listbox" aria-expanded="false" aria-label="Pick a country"></button>
    <ul id="country-list" role="listbox" hidden></ul></div></div>`
  - Keep the `<label for="username-input">Username</label>` above the row; keep all other
    lobby fields (timer, quick match, room UI, status) untouched.
- **Verify:** —
- **Acceptance:** `grep -c 'id="country-trigger"' public/index.html` = 1; same for
  `id="country-list"` and `class="username-row"`; `grep -c 'country-select' public/index.html` = 0.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Removed Country label + native `#country-select` (incl. its runtime-populate comment); wrapped the
  username input in `.username-row` with a `.country-widget` containing `#country-trigger` (flag-only button,
  listbox ARIA) and hidden `#country-list`. All acceptance greps pass (1/1/1/0).

## Step 9 — public/js/lobby.js: country widget logic
- **Goal:** Drive the flag-only trigger + flag/name list from `shared/countries.js`, keeping
  validation and timezone auto-detect working (assumption 7).
- **Reads:** `public/js/lobby.js`, `shared/countries.js` (BOUNDED: lines 1–15 — entry shape
  `{code, name, flag, flagUrl, timezones}` only)
- **Writes:** `public/js/lobby.js`
- Implementation notes:
  - Replace `countrySelect` with `let selectedCode = ''`. `populateCountries()` builds
    `#country-list` items from COUNTRIES: `<li role="option" data-code="…">` containing a
    flag element (`flagUrl` → `<img class="flag-img" src alt="">`; else emoji `<span>` from
    `flag`) + the country name text.
  - `renderTrigger()`: trigger shows ONLY the selected flag (same flagUrl/emoji rule,
    empty when nothing selected).
  - Trigger click: toggle `#country-list.hidden` + `aria-expanded`; a document click
    listener closes the list when the click lands outside `.country-widget`.
  - List item click: set `selectedCode`, `manualCountry = true`, `renderTrigger()`,
    `aria-selected` on the chosen option, close the list.
  - `validateProfile()`: `countryCode = selectedCode` (empty → "Pick a country." — same
    status text). `autoDetectCountry()`: sets `selectedCode` + `renderTrigger()` when no
    manual choice yet. Remove all `countrySelect` references.
- **Verify:** `node --check public/js/lobby.js`
- **Acceptance:** `node --check` passes; `grep -c 'country-select' public/js/lobby.js` = 0;
  `grep -c 'country-trigger' public/js/lobby.js` ≥ 1; code review: auto-detect + manual
  override semantics preserved.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Replaced `countrySelect` with `selectedCode` + custom widget: `#country-list`
  built from COUNTRIES (flagUrl→img else emoji + name), flag-only `#country-trigger`, outside
  click closes. Auto-detect/manual-override semantics preserved via `manualCountry`.

## Step 10 — public/index.html: quit-notice toast element
- **Goal:** Add the small status element the quit notice renders into (assumption 1).
- **Reads:** `public/index.html`
- **Writes:** `public/index.html`
- Implementation notes:
  - Add `<div id="quit-notice" role="status" aria-live="polite" hidden></div>` immediately
    before `</body>` (outside both screens — visible regardless of the active screen).
- **Verify:** —
- **Acceptance:** `grep -c 'id="quit-notice"' public/index.html` = 1.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Added `<div id="quit-notice" role="status" aria-live="polite" hidden></div>` immediately before `</body>`, outside both screens. Acceptance: `grep -c 'id="quit-notice"'` = 1.

## Step 11 — public/js/main.js: game:left → lobby + toast
- **Goal:** When the opponent quits, return to the lobby AND show "X left the game." (assumption 1).
- **Reads:** `public/js/main.js`
- **Writes:** `public/js/main.js`
- Implementation notes:
  - Extend the existing handler: `net.on('game:left', (payload = {}) => { showScreen('screen-lobby'); … })`
    — set `#quit-notice` text to
    `` `${payload?.username ?? 'Your opponent'} left the game.` ``, unhide it, and hide it
    again after ~4000ms via `setTimeout` (keep a module-scope handle and
    `clearTimeout` any previous one so back-to-back quits restart the timer).
  - `game:left` is already in CONTRACT_EVENTS — no contract change.
  - Update the header event→owner map comment (`game:left → main.js (back to lobby + quit toast)`).
- **Verify:** `node --check public/js/main.js`
- **Acceptance:** `node --check` passes; `grep -c 'quit-notice' public/js/main.js` ≥ 1;
  `grep -c "game:left" public/js/main.js` ≥ 2 (CONTRACT_EVENTS + handler).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** `game:left` handler now switches to the lobby and shows the `#quit-notice` toast (`"${payload?.username ?? 'Your opponent'} left the game."`), auto-hidden after 4000ms; module-scope `quitNoticeTimer` + `clearTimeout` restarts it on back-to-back quits. Header map updated; CONTRACT_EVENTS unchanged. `node --check` passes; greps 2/5.

## Step 12 — public/css/app.css: country widget styles
- **Goal:** Style the username row + flag-only trigger + flag/name dropdown with existing
  neo-brutalist tokens (assumption 7; no vision — values encoded concretely).
- **Reads:** `public/css/app.css` (BOUNDED range: lines 85–145 — `.lobby-panel` block for
  tokens/patterns)
- **Writes:** `public/css/app.css`
- Implementation notes:
  - `.username-row { display: flex; align-items: center; gap: 10px; }` with the input
    `flex: 1` (keep the existing `.lobby-panel input` border treatment).
  - `.country-widget { position: relative; }`.
  - `#country-trigger`: compact square button (surface bg, `var(--border-w) solid
    var(--border-color)`, wobble radius, `font-size: 1.3rem` for the emoji, small padding,
    `line-height: 1`).
  - `#country-list`: `position: absolute; right: 0; top: calc(100% + 6px); z-index: 40;
    width: 260px; max-height: 260px; overflow-y: auto;` surface bg + solid border +
    wobble radius + `var(--shadow-hard)`; `list-style: none; margin: 0; padding: 4px;`.
    Items: flex row, gap, padding 6px 8px, cursor pointer, hover background.
  - `.flag-img { height: 1em; width: auto; vertical-align: middle; }` (SVG flags keep
    aspect ratio). `[hidden]` stays covered by the global rule.
- **Verify:** —
- **Acceptance:** `grep -c '#country-trigger\|#country-list\|\.username-row' public/css/app.css`
  ≥ 3; brace balance preserved.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Appended `.username-row`/`.country-widget`/`#country-trigger` (44×44 square,
  surface bg, wobble-b)/`#country-list` (absolute 260px dropdown, wobble-a, shadow-hard,
  li hover --c-yellow)/`.flag-img` — all existing tokens; EOF invariant preserved.

## Step 13 — public/css/app.css: quit-notice toast styles
- **Goal:** Style `#quit-notice` as a small fixed toast card (assumption 1).
- **Reads:** `public/css/app.css`
- **Writes:** `public/css/app.css`
- Implementation notes:
  - `#quit-notice { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
    z-index: 60; }` + surface bg, `var(--border-w) solid var(--border-color)`, wobble
    radius, `var(--shadow-hard)`, padding 10px 18px, font-size 0.95rem, `text-align: center`,
    `max-width: 90vw`. The global `[hidden] { display: none !important; }` covers the
    default state (verify it exists; do not re-add a redundant rule).
- **Verify:** —
- **Acceptance:** `grep -c '#quit-notice' public/css/app.css` ≥ 1; brace balance preserved.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Appended `#quit-notice` toast rule: fixed, bottom-center (left 50% / translateX(-50%), bottom 28px, z-index 60), surface bg + solid border + wobble-a radius + shadow-hard, 10px 18px padding, 0.95rem, centered, max-width 90vw. Global `[hidden]` rule verified present (line 20); no redundant rule. EOF no-trailing-newline invariant preserved; braces 63/63.

## Step 14 — scripts/smoke.mjs: extend assertions + full smoke run (phase E2E gate)
- **Goal:** Cover the new payload contract (game:left username, turn:end score/points)
  inside the two-client smoke test and run the full suite.
- **Reads:** `scripts/smoke.mjs`
- **Writes:** `scripts/smoke.mjs`
- Implementation notes:
  - Game 1 turn 1 (timed, 60s default): assert `Array.isArray(end.score) &&
    end.score.length === 2 && end.score.every(e => typeof e?.points === 'number' &&
    typeof e?.username === 'string')`; the entry whose `username === end.guesserUsername`
    has `points > 0`; the other entry has `points === 0`.
  - Game 2 give-up `turn:end`: assert `endA.points === 0 && endB.points === 0`
    (unlimited — assumption 3).
  - `game:leave` check: capture the payload —
    `const left = await recB.next('game:left')` — assert `left?.username === 'ann'`
    (client A is 'ann').
  - Everything else (turn order, round:next flow, rate-limit test last) unchanged.
- **Verify:** `node --check scripts/smoke.mjs` AND `npm run smoke`
- **Acceptance:** `node --check` passes AND `npm run smoke` prints `SMOKE PASS`, exit 0.
  This run doubles as the phase-wide E2E gate (assumption 8).
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Smoke test now asserts the new payload contract: turn 1 `score` shape + guesser `points > 0` (got 60) vs non-guesser `0`, give-up `points === 0` both sides, `game:left` `username === 'ann'`. `node --check` passes; `npm run smoke` prints SMOKE PASS, exit 0 — phase E2E gate cleared.

## Step 15 — public/js/lobby.js: country list open/close via the `hidden` property (review-defect fix)
- **Goal:** Make the dropdown actually open and close: toggle the `hidden` PROPERTY (which
  reflects to the attribute), not a `hidden` CLASS. The markup uses the `hidden` attribute
  (index.html:27) and only `[hidden]{display:none!important}` (app.css:20) exists — there is
  NO `.hidden` class rule — so the class toggles were visual no-ops and the attribute was
  never removed → the list stayed hidden forever (final review risk 1, parent-verified:
  lobby.js:75 + lobby.js:158).
- **Reads:** `public/js/lobby.js`
- **Writes:** `public/js/lobby.js`
- Implementation notes:
  - `closeCountryList()` (~line 75): `countryList.classList.add('hidden')` →
    `countryList.hidden = true`.
  - Trigger click (~line 158): `const hidden = countryList.classList.toggle('hidden');
    countryTrigger.setAttribute('aria-expanded', String(!hidden));` →
    `countryList.hidden = !countryList.hidden;
    countryTrigger.setAttribute('aria-expanded', String(!countryList.hidden));`.
  - Do NOT touch index.html or app.css (the initial `hidden` attribute + the global
    `[hidden]` rule are correct as-is). Keep aria-expanded sync on both paths; the
    outside-click path closes via closeCountryList() already.
- **Verify:** `node --check public/js/lobby.js`
- **Acceptance:** `node --check` passes;
  `grep -c "classList.toggle('hidden'\|classList.add('hidden')" public/js/lobby.js` = 0;
  `grep -c 'countryList.hidden' public/js/lobby.js` ≥ 2; code review: open AND close paths
  set the property.
- **Type:** IMPLEMENT
- **Status:** DONE
- **Summary:** Both class toggles replaced with `hidden` PROPERTY toggles: `closeCountryList()` sets `countryList.hidden = true`; trigger click does `countryList.hidden = !countryList.hidden` with aria-expanded synced from the new value on both paths. Outside-click still closes via `closeCountryList()`; index.html/app.css untouched. node --check passes; class-toggle grep = 0; `countryList.hidden` grep = 3.

## Cross-step notes
- Locked payload shapes (steps 2, 3, 7, 11, 14 depend on them):
  - `game:left {username}` — username of the leaver (step 3).
  - `turn:end` gains `score: [{username, points}, {username, points}]` (player0/player1
    order) + `points: number` (earned this round; 0 on timeout/giveup/unlimited) (step 2).
  - `game:end` stays `{turnsPlayed}` — NO change (final banner renders from the final
    turn:end's score).
- No new socket event names; `main.js` CONTRACT_EVENTS unchanged.
- Dead ids after this phase: `#country-select`, `#next-timer-control`, `#next-timer-select`
  (steps 4, 6, 8, 9 must leave zero references). New ids: `#country-trigger`,
  `#country-list`, `#username-row` (class), `#quit-notice`.
- Flag rendering convention (mirrors ui.js `setPlayer`): `flagUrl` set → `<img src>`,
  else the emoji `flag` text.
- `shared/countries.js` stays the single country source; `server/rules.js` stays pure;
  GameRoom remains the only mutable binding (inherited locked decisions).
- NOT touched by this phase: server/index.js, server/pairing.js, server/words.js,
  public/js/net.js, public/js/ui.js, public/js/screenshot.js, public/css/tokens.css.
- The final-score banner hides `#next-round-btn`; the non-final banner branch must un-hide
  it (step 7) so the NEXT game's first round works.