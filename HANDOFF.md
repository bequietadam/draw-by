# HANDOFF — drawsome (phase: mvp)

One-line: in-browser Draw Something-style 2-player game, vanilla ESM + socket.io, on feat/mvp.

## DONE
- Setup: git init (.gitignore, NEW-SESSION-PROMPT.md).
- PLAN.md revised + approved: 21 steps, status-fields mode, per-step commits.
- CONTEXT.md seeded.
- Approvals: plan + assumptions locked; stack = vanilla ESM; timer features folded in.
- 2026-12-22: country-scope revision (user-approved): curated autonomous regions + emoji
  territories added; PLAN step 2 extended, step 2b (flag SVGs) inserted. This docs commit
  also lands HANDOFF.md (was untracked).

## NEXT
- Step 1: scaffold package.json + install socket.io.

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
- Step 2b1 — public/flags/catalonia.svg + scotland.svg (see PLAN.md Step 2b).

## Open BLOCKED
- none.