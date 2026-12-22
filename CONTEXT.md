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
