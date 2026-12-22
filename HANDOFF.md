# HANDOFF — draw-by, formerly drawsome (phase: mvp) — EXECUTION COMPLETE

One-line: in-browser Draw Something-style 2-player game, vanilla ESM + socket.io, on feat/mvp.
Status: all 21 plan steps done; final review passed (2026-12-22); FINAL GATE closed — loop stopped.

## DONE
- Setup: git init (.gitignore, NEW-SESSION-PROMPT.md).
- PLAN.md revised + approved: 21 steps (+2b), status-fields mode, per-step commits.
- CONTEXT.md seeded.
- Approvals: plan + assumptions locked; stack = vanilla ESM; timer features folded in.
- 2026-12-22: country-scope revision (user-approved): curated autonomous regions + emoji
  territories added; PLAN step 2 extended, step 2b (flag SVGs) inserted.
- Step 1: package.json (ESM) + socket.io ^4.8.4 (commits 3f680f5, 9ca4849).
- Step 2: shared/countries.js — 222 entries (e04aa12, 34a597f). Step 2 recovery: first child
  killed post-write; bookkeeping child closed it.
- Step 2b: 8 flag SVGs in public/flags/ (2b1–2b4: 045d7e4, f86ea1f, 971fd03, 31dbc12;
  bookkeeping 7d33cf6). First 2b child died with zero files → split into 4 sub-steps.
- Step 3: server/words.js — 329 curated nouns (2dcaaf5, d6acdf6).
- Step 4: server/rules.js — pure rules engine, RULES OK (5146014, 5365dbd).
- Step 5: server/pairing.js — FIFO quickMatch + rooms, PAIRING OK (2787bbd, 55892f6).
  Incident: runtime sent a bogus "failed" notice AFTER the child's DONE report; git +
  independent check verified the work — false alarm, step complete.
- Step 6: server/game.js GameRoom — GAME OK (d78d11b). Bogus "failed" notice again;
  verified independently (functional smoke: chained turns, abort clean).
- Step 7a: server/handlers.js timer prefs + rate limiter — HANDLERS 7A OK (1529f67).
- Step 7b: server/handlers.js full event wiring — HANDLERS 7B OK, 29 assertions (f23d8a3,
  ec64988). Note: conflicting timer prefs → "shorter wins (null = ∞)" (child's documented
  tiebreak; one-line change if user prefers otherwise).
- Step 8: server/index.js bootstrap — express ^5.3.0, port 3000, curl 200/200, clean
  shutdown. INCIDENT: two consecutive subagent deaths with ZERO output (no files/commits);
  parent executed this step directly (smallest step: 1 file + 1 install + curl).
- Step 9: public/index.html — all acceptance greps pass (10 ids, timer values, module+
  socket.io loads). INCIDENT continued: third consecutive zero-output subagent death →
  3-strike rule hit → parent executes steps directly for now. Policy: try one subagent per
  NEW step; on another zero-output death, revert to direct execution.
- Step 10: public/css/tokens.css — neo-brutalist :root token layer; greps :root=1,
  vars=27, wobble=1 all pass. Executed directly by parent (user confirmed resume choice).
- Step 11: public/css/app.css — all components styled from tokens; greps var(--)=73,
  box-shadow=8, zero hex colors pass. Executed directly by parent.
- Step 12: public/js/net.js — createNet wrapper + status callback; greps pass,
  `node --check` OK. Executed directly by parent.
- Step 13: public/js/ui.js — 6 DOM helpers, all ids verified; `node --check` OK.
  KNOWN GAP (non-blocking): .player-chip/.player-name/.player-flag classes used by
  setPlayer have no styles in app.css (step 11 committed earlier; chips render
  unstyled). Fix = appended step if user wants; never edit step 11 retroactively.
- Step 14: public/js/lobby.js — initLobby: dropdown + tz auto-detect (manual wins),
  validation, pairing buttons, timer:set/timer:error ban UI; all greps pass.
  Executed directly by parent.
- Step 15a: public/js/game.js part 1 — drawing (pointer events, canvas coord
  mapping), stroke rendering, guesses (trim+lowercase), role UI, countdown with
  endsAt−receivedAt fraction; unlimited → "∞" no bar. Greps + syntax pass.
  Executed directly by parent.
- Step 15b: game.js part 2 — giveup button (drawer+unlimited only), in-game
  next-timer control (next-game-only), turn:end word reveal. Greps + syntax pass.
  Executed directly by parent.
- Step 16: public/js/screenshot.js — token-colored composite, Promise.all flag
  loading, <a download>. Greps + syntax pass. Executed directly by parent.
- Step 16b (OUT-OF-PLAN, user-approved): server/handlers.js sendPaired now sends
  flagUrl for both sides (profiles Map already stored it). Fake-io test: all four
  assertions true (catalonia flagUrl, null emoji flag, opponent null flagUrl,
  opponent emoji). Commit carries the honest marker.

- Step 17: public/js/main.js — wiring + event→owner map + onAny coverage guard;
  screenshot hook. Includes a small ADDITIVE enabler in game.js (currentWord
  tracking + `word` getter — step 17's Reads include game.js; recorded here for
  honesty). Greps + syntax pass. Executed directly by parent.

- Step 18: scripts/smoke.mjs — two-client smoke test (timed 6-turn game + unlimited
  giveup-reveal game + 11×timer:set rate limit, both cheap extras included). WIP from an
  interrupted attempt was finished; one real WIP bug found & fixed (event recorder never
  cleared between games → stale turn:end leaked into game 2 assertions). `npm run smoke`
  SMOKE PASS exit 0 — verified by child AND re-run by parent. Commit 9ca130a.

- Step 19: README.md — prerequisites, install/start/smoke, how to play (quick match vs room
  code), rules summary, layout, editing words.js. All 3 acceptance greps pass (npm start=2,
  localhost:3000=1, words.js=2). Commit bdcf520. PLAN has no TODO steps left.

- Final review (read-only subagent, 2026-12-22): ALL steps' acceptance re-verified green —
  `npm run smoke` SMOKE PASS exit 0, RULES/PAIRING/GAME OK, all greps + node --check pass,
  21 commits, tree clean. Review risks (non-blocking): (1) zero visual verification — flag
  SVGs/CSS/screenshot composite unreviewed; .player-chip/.player-name/.player-flag unstyled
  (known step-13 gap); (2) smoke covers happy paths only — room:create/join, mid-game
  disconnect, drawer/guesser enforcement, stroke relay untested live; (3) minor: handlers.js
  comment claims clients ignore own strokes by `from` but game.js renders all echoes (harmless);
  client username cap 20 vs server 30.

- 2026-12-22 (OUT-OF-PLAN, user-approved): repo MOVED to
  ~/Documents/deepseek-harness/drawsome/drawsome/ (nested folder; .git + history intact,
  node_modules excluded from the move and reinstalled there via the npm-cache workaround;
  `npm run smoke` re-verified SMOKE PASS exit 0 at the new path). Outer drawsome/ now holds
  only the nested repo + a leftover node_modules (deletable, regenerable).

- Post-gate user-directed round (2026-12-22, user request): README rewritten — fuller rules
  (timeout behavior, scoring caveat, rate-limit ladder, unlimited/giveup, disconnect), how-to-
  play detail, flags/countries section. ALL "Draw Something"/"drawsome" mentions removed from
  README (0 hits, case-insensitive). Facts verified against code before writing (scoring exists
  in rules.js but is NOT displayed in the UI; rate-limit ladder 10/30s → 60s ban → 30min).
  Step-19 acceptance greps still pass.

## NEXT
- none — FINAL GATE closed. Possible follow-ups (user-decided, new steps/phases): visual
  review of flags + UI, extra smoke coverage (room codes, disconnects), release cut.

## Decisions & gotchas
- Checkpoint policy (user, verbatim intent): do NOT checkpoint after every step — only surface
  something when it is unexpected or genuinely requires user review. Run steps continuously.
- Countries = local module `shared/countries.js`, hand-written array (no npm/API), imported
  locally by both client and server. Single source, zero duplication. NOT inlined.
- Country scope (REVISED 2026-12-22, user-approved — replaces "sovereign states only"): ALL UN
  member states + VA + PS + XK + EH (~199) PLUS curated sub-national/territory entries.
  Group A (no Unicode emoji → custom SVG in step 2b): ES-CT Catalonia, ES-PV Basque, ES-GA
  Galicia, GB-SCT Scotland, GB-WLS Wales, FR-BRE Brittany, IT-SIC Sicily, IT-SAR Sardinia
  (`flag: null`, `flagUrl: '/flags/<slug>.svg'`). Group B (emoji territories): PR, GL, FO, IM,
  JE, GG, GI, AX, GU, AS, VI, BM, KY, FK, NC, PF. Contested entities excluded (NI Ulster Banner,
  N. Cyprus, Somaliland, Tibet…). Palestine 🇵🇸 hardcoded.
- Step 2b inserted (flag SVG assets) — ≤1-file rule waived for that step only (user-approved).
- Payload contract extended: `{code, name, flag, flagUrl}`; render img when flagUrl set, else
  emoji text (affects steps 13 + 16).
- Branch: feat/mvp (user-managed). Commits: `([feat/mvp]) step N: <title>`.
- PATH (since 2026-12-22): repo root = ~/Documents/deepseek-harness/drawsome/draw-by/ —
  all commands (npm start, npm run smoke, git) run from there, not the outer wrapper.
- REPO/BRANCH (2026-12-22, user-managed): user created github.com/bequietadam/draw-by, pushed,
  and merged feat/mvp into a new `main`. Active branch is now **main**; feat/mvp still exists
  at 20e725f. Pushes/releases stay user-managed (P41).
- NAME (2026-12-22, OUT-OF-PLAN, user-approved): project renamed drawsome → draw-by (hyphen
  intentional). Inner folder drawsome/ → draw-by/; wrapper folder stays drawsome/. Updated:
  package.json/lock name, index.html title+heading, screenshot footer+download prefix,
  console logs, words.js comment, README title, NEW-SESSION-PROMPT. PLAN.md/CONTEXT.md keep
  the old name as historical record (never rewritten). Git history keeps old messages.
- Model: Qwen4-35B-A3B UD-IQ3_XXS, small context, vision:no browser:no network:yes.
  No visual verification — acceptance is grep/node/curl/code-review only.
- One logical unit per step, ≤1 file written, Reads ≤2 files.

- ENVIRONMENT: npm default cache ~/.npm is root-owned → EPERM on all npm commands. Workaround
  (proven in step 1): `npm install --cache /tmp/npm-cache-drawsome`. User may `sudo chown` ~/.npm.
- ENVIRONMENT: parent web_search returns HTTP 402 (insufficient balance, DeepSeek endpoint) as of
  2026-12-22 — parent cannot do web lookups; flag descriptions are pre-supplied in 2b kickoffs
  instead. Uncertain details (Breton stripe order) noted for the user's visual review.

- STEP 2b split (2026-12-22): first 2b child ran out of room with zero files written → split
  into 2b1 (catalonia+scotland), 2b2 (basque+galicia), 2b3 (wales+brittany), 2b4 (sicily+sardinia);
  descriptions pre-supplied in each kickoff to avoid research context burn.

## Exact next step
- none — FINAL GATE closed (final review passed + docs commit abf08c6). Repo now lives at
  ~/Documents/deepseek-harness/drawsome/drawsome/. Loop stopped; awaiting user direction.

## Flag review (pending user, non-blocking)
- The 8 Group A SVGs are stylized approximations (no vision in loop). User visual review of
  public/flags/*.svg is pending; fixes would be a new appended step, never an edit of 2b.

## Open BLOCKED
- none.