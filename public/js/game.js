// game.js — game screen logic (PLAN steps 15a + 15b + round-flow step 4): drawing,
// guesses, role UI, give-up button (drawer + unlimited only), giveup word reveal
// on turn:end, won/lost round banner, canvas wipe on the next turn:start, and
// the round:next vote button, and the sync pause/resume UI (plan step 11:
// room:paused freezes the UI — feed note + countdown stop + inputs disabled;
// game:resumed restores round/role/word/canvas/countdown/inputs).
//
// Async-play (PLAN step 11b + owner decision D-4): `room:snapshot` (async/converted
// games ONLY — live sync games get none) replays the stored current-round `segments`
// through the SAME renderStroke renderer (pixel-identical, no second renderer): the
// guesser watches the drawing, the offline drawer resumes mid-round and continues.
// D-4: ONE timerSeconds per round covers drawing AND guessing — the guess timer
// starts when the guesser clicks "Start round" (`game:startRound`, client→server;
// server guards subPhase==='guessing' + guesser auth). The button shows only for a
// sealed, not-yet-started round (!guessStarted && endsAt === null); the countdown
// runs from `endsAt` (wall-clock epoch ms) on room:updated/room:snapshot; the guess
// input is gated until the round started (button-first — pre-start guesses get only
// the generic correct:false echo, no dedicated feedback). Async rounds NEVER emit
// `turn:end` — resolution arrives as targeted `turn:start` copies / `game:end`
// (server notify seam), which the existing handlers below already cover; step
// 15f adds an ASYNC-only `round:end` note event (result + word) broadcast to
// BOTH players at resolution, BEFORE those copies.
// Step 11c (out-of-plan): the async DRAWER can seal their drawing early — a
// "Submit drawing" button (created in code; index.html is out of scope) emits
// the EXISTING `game:submit` wire event (no payload; server guards async entry
// + subPhase 'drawing' + current-drawer auth). Gated to role 'drawer' +
// asyncPhase 'drawing' — sync games keep asyncPhase null and never see it.
//
// Contract payloads (Cross-step notes):
//   turn:start  {role, round, turns, wordLength, endsAt}   endsAt: null = unlimited
//   game:stroke {x, y, last, color, size, from}
//   game:guess  {username, text, correct}
//   turn:end    {guesserCorrect, guesserUsername, nextRound, roles, word?, reason, final,
//                score, points}
//               reason: 'correct'|'timeout'|'giveup'; final: true on the last turn;
//               score: [{username, points}, {username, points}] (player0/player1 order);
//               also feeds the header chips' .player-score spans (matched by
//               data-username; missing chips/spans are silently skipped);
//               points: points earned this round (0 when nobody guessed)
//   round:end  {reason, word, guesserUsername?}   ASYNC-ONLY (step 15f,
//                out-of-plan): broadcast to BOTH players at async round
//                resolution (correct guess / guessing-phase timeout), BEFORE
//                the next turn:start copies (or the final game:end). reason:
//                'correct'|'timeout'; word = the ENDED round's word — both
//                players learn it at resolution (the only leak point, doc 01
//                §4.5). guesserUsername: the guessing player (correct only).
//                Sync NEVER emits it (turn:end remains sync-only) — the note
//                handler below needs no gating.
//   game:end    {turnsPlayed}

import { pushFeed, setRound, setRole, setTimer } from './ui.js';

const CANVAS_W = 800;
const CANVAS_H = 600;

export function initGame(net, { onGameEnd } = {}) {
  const $ = (id) => document.getElementById(id);
  const canvas = $('canvas');
  const colorPicker = $('color-picker');
  const sizePicker = $('size-picker');
  const guessForm = $('guess-form');
  const guessInput = $('guess-input');
  const roleBadge = $('role-badge');
  const giveupBtn = $('giveup-btn');
  const roundBanner = $('round-banner');
  const roundBannerText = $('round-banner-text');
  const nextRoundBtn = $('next-round-btn');

  const ctx = canvas ? canvas.getContext('2d') : null;
  if (ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  let role = null;          // 'drawer' | 'guesser'
  let drawing = false;      // local pointer is down
  let lastPoint = null;     // last emitted point (canvas coords)
  let countdown = null;     // setInterval handle for the current turn
  let turnEndsAt = null;    // ms epoch, null = unlimited
  let turnStartedAt = 0;    // client receive time, for the fraction denominator
  let currentWord = null;   // drawer's word for the current turn (screenshot hook)

  // --- async-play (step 11b / D-4) state -----------------------------------
  let asyncPhase = null;    // async record subPhase: 'drawing'|'guessing'|'done'
                            // (null = sync game / no async state yet)
  let guessStarted = false; // D-4: the guesser has started the guess timer
  let asyncEndsAt = null;   // async deadline (epoch ms | null) — snapshot's
                            // `deadline` / room:updated's `endsAt`
  let pendingReplaySegments = null; // D-4 (step 16a): a SEALED-but-not-started
                            // async recording stored WITHOUT rendering — the
                            // guesser's Start-round click ack (room:updated
                            // {guessStarted, endsAt}, no segments) replays it.

  // --- coordinate mapping: CSS-scaled canvas → 800×600 space ------------
  function toCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * CANVAS_W),
      y: Math.round(((e.clientY - rect.top) / rect.height) * CANVAS_H),
    };
  }

  function currentBrush() {
    return {
      color: colorPicker?.value ?? '#111111',
      size: Number(sizePicker?.value ?? 6),
    };
  }

  // --- outbound drawing (incremental stroke segments) --------------------
  canvas?.addEventListener('pointerdown', (e) => {
    if (role !== 'drawer') return; // guessers cannot draw
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    drawing = true;
    const { x, y } = toCanvasCoords(e);
    lastPoint = { x, y };
    const { color, size } = currentBrush();
    net.emit('game:stroke', { x, y, last: null, color, size });
  });

  canvas?.addEventListener('pointermove', (e) => {
    if (!drawing || role !== 'drawer') return;
    e.preventDefault();
    const { x, y } = toCanvasCoords(e);
    const { color, size } = currentBrush();
    net.emit('game:stroke', { x, y, last: lastPoint, color, size });
    lastPoint = { x, y };
  });

  const endStroke = () => {
    drawing = false;
    lastPoint = null;
  };
  canvas?.addEventListener('pointerup', endStroke);
  canvas?.addEventListener('pointercancel', endStroke);

  // --- inbound stroke rendering ------------------------------------------
  function renderStroke({ x, y, last, color, size }) {
    if (!ctx) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.beginPath();
    if (last) {
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(x, y);
    } else {
      // single tap → dot
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.01, y);
    }
    ctx.stroke();
  }

  // --- async replay (step 11b): stored segments → the SAME renderStroke -----
  // Stored segments are {x, y, last, color, size} — shape-compatible with the
  // live game:stroke payload, so replay is pixel-identical (no second renderer).
  // Server-side, `:rec` is truncated at round RESOLUTION, so a delivered segment
  // list covers the CURRENT round only — replay all of it after a clearRect wipe.
  function replaySegments(segments) {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const seg of Array.isArray(segments) ? segments : []) {
      if (!seg || typeof seg.x !== 'number' || typeof seg.y !== 'number') continue;
      renderStroke(seg);
    }
  }

  // --- outbound guesses (normalized before send) --------------------------
  guessForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    // D-4 button-first: during a sealed-but-not-started async round the guess
    // input is disabled (syncGuessGate) — this guard is the belt-and-braces
    // second lock (the server rejects pre-start guesses with a plain
    // correct:false echo; v1 has no dedicated pre-start feedback).
    if (asyncPhase === 'guessing' && !guessStarted) return;
    const text = (guessInput?.value ?? '').trim().toLowerCase();
    if (!text) return;
    net.emit('game:guess', { text });
    guessInput.value = '';
  });

  // --- countdown ----------------------------------------------------------
  function stopCountdown() {
    if (countdown) {
      clearInterval(countdown);
      countdown = null;
    }
  }

  function startCountdown(endsAt) {
    stopCountdown();
    turnEndsAt = endsAt;
    turnStartedAt = Date.now();
    const durationMs = Math.max(1, endsAt - turnStartedAt);
    const tick = () => {
      const remainingMs = turnEndsAt - Date.now();
      const remaining = Math.max(0, remainingMs / 1000);
      const timerEl = $('timer');
      if (timerEl) timerEl.textContent = `${Math.ceil(remaining)}s`;
      setTimer(remainingMs / durationMs);
      if (remainingMs <= 0) stopCountdown();
    };
    tick();
    countdown = setInterval(tick, 250);
  }

  // --- give-up button (step 15b): drawer only, unlimited games only -------
  function syncGiveup() {
    if (!giveupBtn) return;
    const show = role === 'drawer' && turnEndsAt === null;
    giveupBtn.hidden = !show;
  }

  giveupBtn?.addEventListener('click', () => {
    if (role !== 'drawer' || turnEndsAt !== null) return; // guard: timed/non-drawer
    net.emit('game:giveup'); // no payload per contract
    giveupBtn.hidden = true;
  });

  // --- async "Start round" button (step 11b / D-4) ---------------------------
  // The guesser starts the guess timer — ONE timerSeconds per round covers
  // drawing AND guessing: click → `game:startRound` (no payload; the server
  // guards subPhase==='guessing' + guesser auth) → room:updated {guessStarted,
  // endsAt} drives the countdown + button + gate. Shown ONLY for a sealed,
  // not-yet-started async guessing round (!guessStarted && endsAt === null).
  // index.html is outside this step's write scope, so the button is created
  // here when the page doesn't already provide one (text/DOM only — no assets).
  let startRoundBtn = $('start-round-btn');
  if (!startRoundBtn) {
    startRoundBtn = document.createElement('button');
    startRoundBtn.id = 'start-round-btn';
    startRoundBtn.type = 'button';
    startRoundBtn.textContent = 'Start round';
    const anchor = guessForm ?? roundBanner;
    if (anchor?.parentElement) anchor.parentElement.insertBefore(startRoundBtn, anchor);
    else document.body?.appendChild(startRoundBtn);
  }
  startRoundBtn.hidden = true;

  function syncStartRoundBtn() {
    const show = role === 'guesser' && asyncPhase === 'guessing'
      && !guessStarted && asyncEndsAt === null;
    startRoundBtn.hidden = !show;
  }

  startRoundBtn.addEventListener('click', () => {
    if (startRoundBtn.hidden) return; // state guard (mirrors syncStartRoundBtn)
    net.emit('game:startRound'); // no payload per contract
    startRoundBtn.hidden = true; // optimistic — room:updated re-syncs
    guessInput?.focus();
  });

  // --- async "Submit drawing" button (step 11c) ------------------------------
  // Early "send it" for the ASYNC drawer: click → `game:submit` (no payload —
  // the server handler takes none; it guards async entry + record subPhase
  // 'drawing' + current-drawer auth, so guessers/timed-out/double submits are
  // server-side no-ops). Shown ONLY to the async drawer while their drawing
  // phase is active (role==='drawer' && asyncPhase==='drawing'); sync games
  // keep asyncPhase===null, so the button never appears there. Post-submit:
  // optimistic hide (the seal's room:updated targets the GUESSER — the next
  // targeted turn:start / room:snapshot re-syncs). index.html is outside this
  // step's write scope, so the button is created here when the page doesn't
  // already provide one (text/DOM only — no assets).
  let submitBtn = $('submit-drawing-btn');
  if (!submitBtn) {
    submitBtn = document.createElement('button');
    submitBtn.id = 'submit-drawing-btn';
    submitBtn.type = 'button';
    submitBtn.textContent = 'Submit drawing';
    const anchor = giveupBtn ?? guessForm ?? roundBanner;
    if (anchor?.parentElement) anchor.parentElement.insertBefore(submitBtn, anchor);
    else document.body?.appendChild(submitBtn);
  }
  submitBtn.hidden = true;

  function syncSubmitBtn() {
    const show = role === 'drawer' && asyncPhase === 'drawing';
    submitBtn.hidden = !show;
  }

  submitBtn.addEventListener('click', () => {
    if (submitBtn.hidden) return; // state guard (mirrors syncSubmitBtn)
    if (role !== 'drawer' || asyncPhase !== 'drawing') return; // belt-and-braces
    net.emit('game:submit'); // no payload — server handler takes no arguments
    submitBtn.hidden = true; // optimistic — next turn:start/snapshot re-syncs
    // Step 18a (out-of-plan, user-approved): the server seals the drawing but
    // only notifies the GUESSER — stop the countdown locally so it doesn't keep
    // running visually while the round awaits the guesser (mirrors room:paused).
    stopCountdown();
    turnEndsAt = null;
    setTimer(null);
    pushFeed('Drawing sealed — waiting for guesser to start');
  });

  function syncGuessGate() {
    // Step 15b (out-of-plan, user-approved): the DRAWER's answer field is
    // DISABLED in BOTH sync and async modes (the server rejects drawer guesses
    // — those guards stay as defense-in-depth). Single source of truth for the
    // input's enabled state, called from every path that sets it: turn:start
    // (role assignment, both modes + role swap), room:snapshot, room:updated,
    // game:resumed. GUESSERS keep it enabled, subject to the D-4 async gate:
    // disabled during a sealed-but-not-started round. Step 19b (out-of-plan,
    // user-approved): ALSO toggles the whole form's visibility here —
    // hidden while role === 'drawer', visible for guessers (see below).
    const blocked = role === 'drawer'
      || (asyncPhase === 'guessing' && !guessStarted);
    if (guessInput) guessInput.disabled = blocked;
    // Step 19b (out-of-plan, user-approved): HIDE the whole guess FORM
    // (input + Send button) while the local player is the DRAWER — both
    // sync and async modes. GUESSERS keep the form visible (an async
    // guesser waiting on the drawer's drawing stays visible-but-disabled
    // per 15b — only role === 'drawer' hides). Hiding via the `hidden`
    // attribute is sufficient despite `#guess-form { display: flex }`
    // (app.css) because app.css ALSO has a global `[hidden] { display:
    // none !important; }` (top of file), which wins over that author
    // display rule. The action buttons (#start-round-btn /
    // #submit-drawing-btn) live OUTSIDE the form (index.html) and are
    // untouched. Every syncGuessGate call site re-syncs visibility on
    // each role change: turn:start (after `role = payload.role`, incl.
    // the round:next seat swap), room:snapshot, room:updated,
    // game:resumed, and resetAsyncState (game:end → role = null → visible
    // again). Returning to the lobby (game:leave → showScreen) hides the
    // whole game screen; the next game's turn:start re-syncs — no gap.
    if (guessForm) guessForm.hidden = role === 'drawer';
  }

  function resetAsyncState() {
    asyncPhase = null;
    guessStarted = false;
    asyncEndsAt = null;
    pendingReplaySegments = null; // 16a: game over → no stored replay survives
    syncStartRoundBtn();
    syncSubmitBtn(); // 11c: game over → submit button off
    syncGuessGate();
  }

  // --- round banner + next-round vote (round-flow step 4) -------------------
  function hideRoundBanner() {
    if (roundBanner) roundBanner.hidden = true;
  }

  // polish step 7 (assumptions 4–5): running-score line "a n – b m" from
  // turn:end's score pairs [{username, points}, {username, points}].
  function scoreLine(score) {
    const [a, b] = Array.isArray(score) ? score : [];
    const name = (p) => p?.username ?? '?';
    const pts = (p) => p?.points ?? 0;
    return `${name(a)} ${pts(a)} – ${name(b)} ${pts(b)}`;
  }

  // polish step 2 (user item 1): mark the winner's chip with a .winner class
  // (CSS bolds name + score inside it). Passing null (or a non-matching name)
  // clears the class from ALL chips — so every turn:end resets the previous
  // marking. Chips are reused across rounds by ui.setPlayer (never rebuilt),
  // so this per-turn reset is what keeps the marking round-scoped.
  function setChipWinner(username) {
    for (const chip of document.querySelectorAll('.player-chip')) {
      chip.classList.toggle('winner', Boolean(username) && chip.dataset.username === username);
    }
  }

  nextRoundBtn?.addEventListener('click', () => {
    net.emit('round:next'); // no payload per contract
    nextRoundBtn.disabled = true;
    nextRoundBtn.textContent = 'Waiting…';
  });

  // --- server events -------------------------------------------------------
  // Step 15c (out-of-plan): capture the opponent's username for the async
  // waiting note. Step 15c2 (out-of-plan): ALSO capture `mode` — the paired
  // payload {you, opponent:{username}, code, mode} (handlers.js sendPaired)
  // ALWAYS arrives before the first turn:start (startGame sends the paired
  // copies first), so the game mode is known BEFORE any client-side async
  // marker (asyncPhase) can exist — that is what gives the waiting note full
  // round-1 coverage in a FRESH async game. main.js keeps its own `lastPair`
  // copy for the player chips; this is game.js's LOCAL copy — no
  // cross-file plumbing needed.
  let opponentUsername = null;
  let pairedMode = null; // 'sync' | 'async' from `paired` (15c2); room:snapshot
                         // (async-only, reconnect) also sets 'async' (15c2)
  net.on('paired', (payload = {}) => {
    if (payload?.opponent?.username) opponentUsername = payload.opponent.username;
    if (payload?.mode === 'async' || payload?.mode === 'sync') pairedMode = payload.mode;
  });

  net.on('turn:start', (payload = {}) => {
    hideRoundBanner();
    // Step 15c: snapshot the async awareness BEFORE the reset branch below —
    // asyncPhase !== null means this game already carried async state (a
    // prior seal's room:updated, or a room:snapshot). Sync games keep
    // asyncPhase null forever, so the 15c note can NEVER fire there.
    // Step 15c2: the waiting-note gate below ORs this with pairedMode ===
    // 'async' (the paired-carried mode) — see the note site.
    const wasAsync = asyncPhase !== null;
    // Async-play step 11b: a new round supersedes any sealed/waiting guessing
    // state — async rounds resolve via targeted turn:start copies (they never
    // emit turn:end). Step 17 (out-of-plan): the gate also ORs in
    // pairedMode === 'async' so the FIRST round of a fresh async game (where
    // asyncPhase is still null) enters this branch. Sync games are identified
    // by pairedMode !== 'async' AND asyncPhase === null → untouched.
    if (asyncPhase !== null || pairedMode === 'async') {
      asyncPhase = 'drawing';
      guessStarted = false;
      asyncEndsAt = null;
      pendingReplaySegments = null; // 16a: a superseded round's stored replay
                                    // must not leak into the next round's ack
      // Step 15d (out-of-plan): the button sync MOVED below the role
      // reassignment — at this point `role` is still the PREVIOUS round's
      // role, so an async seat swap (round:next → fresh turn:start) would
      // compute button visibility with the stale role. See the
      // syncStartRoundBtn/syncSubmitBtn calls after `role = payload.role`.
    }
    // polish step 2 (user item 1): clear the previous round's winner marking
    // when a new round starts (ui.setPlayer reuses chips, never rebuilds them)
    setChipWinner(null);
    // assumption 4: the banner period is the screenshot window — wipe the old
    // drawing when the new round actually starts (symmetric on both clients).
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    role = payload.role ?? null;
    currentWord = role === 'drawer' ? (payload.word ?? null) : null;
    setRound(payload.round ?? 1);
    setRole(role);
    // Step 15b (out-of-plan): apply the answer-field gate ONCE the new role is
    // known — drawer → disabled, guesser → enabled (sync AND async; also covers
    // the round:next role swap, which arrives as a fresh turn:start).
    syncGuessGate();
    // Step 15d (out-of-plan, user-approved): sync button visibility AFTER the
    // role reassignment above. 11b's async branch used to run these pre-swap,
    // so an async seat swap computed them with the STALE role — a swapped-in
    // async drawer could miss the Submit button (and the guesser the wrong
    // Start-round state) until the next room:snapshot/room:updated. Both modes:
    // sync games keep asyncPhase null → both compute hidden (no-op, matches
    // their initial state); async games get the correct new-role visibility.
    // The D-4 gate inside syncStartRoundBtn (asyncPhase/guessStarted) is
    // unchanged — only the CALL SITE moved.
    syncStartRoundBtn();
    syncSubmitBtn(); // 11c: submit shown iff drawer && drawing phase (new role)
    // Step 15c (out-of-plan): ASYNC-ONLY waiting note for the GUESSER — while
    // the opponent (drawer) is drawing, the guesser's canvas stays blank
    // (async games relay NO live strokes; the recording arrives only at seal),
    // so name WHO they are waiting for. Gate: async-per-paired-mode + role
    // 'guesser' — the drawing phase just began. No note lifecycle (no
    // timer/clearing): the feed simply carries the note, same pattern as the
    // room:paused note below.
    // COVERAGE (step 15c2 FIXED the 15c round-1 gap): `paired` now carries
    // `mode` and paired ALWAYS precedes the first turn:start, so a FRESH
    // async game's guesser gets the note from ROUND 1 (pairedMode ===
    // 'async') — whichever seat they hold; the mode knowledge is
    // seat-agnostic. `wasAsync` is KEPT as an OR-fallback, deliberately NOT
    // redundant: the old 9b sync→async conversion is REMOVED (game-modes A6),
    // but startGame's async branch still runs for a sync-mode entry when a
    // socket is absent (defensive race net) — there paired carries 'sync'
    // while the game runs async, and only asyncPhase reveals it. Dropping
    // wasAsync would silently lose that coverage.
    if (role === 'guesser' && (pairedMode === 'async' || wasAsync)) {
      pushFeed(`Waiting for ${opponentUsername ?? 'the other player'}'s drawing…`);
    }
    if (role === 'drawer') {
      // the drawer is the only one who ever sees the word
      if (roleBadge && payload.word) roleBadge.textContent = `Draw: ${payload.word}`;
    } else {
      guessInput?.focus();
    }
    if (payload.endsAt === null || payload.endsAt === undefined) {
      // unlimited: no countdown bar, show ∞ (ui.setTimer handles it)
      stopCountdown();
      turnEndsAt = null;
      setTimer(null);
    } else {
      startCountdown(payload.endsAt); // sets turnEndsAt
    }
    syncGiveup();
  });

  net.on('game:stroke', (payload = {}) => {
    renderStroke(payload);
  });

  net.on('game:guess', (payload = {}) => {
    const mark = payload.correct ? ' ✅' : '';
    pushFeed(`${payload.username ?? '?'}: ${payload.text ?? ''}${mark}`);
  });

  // ---- async-play step 11b: room:snapshot (async/converted games ONLY) -----
  // Live sync games never get a snapshot. Replays the stored current-round
  // `segments` through renderStroke (guesser watches; offline drawer resumes
  // mid-draw and continues), restores role/round/word (drawer-only), and arms
  // the D-4 Start Round button + guess gate. Field names: the snapshot carries
  // `deadline` while room:updated carries guesserView's `endsAt` — accept both;
  // `guessStarted` is absent on snapshots (treated as false). Word secrecy
  // (doc 01 §4.5): the word is NEVER read on the guesser path.
  net.on('room:snapshot', (payload = {}) => {
    if (!payload || payload.mode !== 'async') return; // safety: async records only
    pairedMode = 'async'; // 15c2: the guard above proves this snapshot is
                          // async-only (reconnect path) — feed the note gate's
                          // async flag (paired already covers fresh games)
    asyncPhase = typeof payload.phase === 'string' ? payload.phase : null;
    guessStarted = payload.guessStarted === true;
    asyncEndsAt = typeof payload.endsAt === 'number' ? payload.endsAt
      : (typeof payload.deadline === 'number' ? payload.deadline : null);
    if (payload.role === 'drawer' || payload.role === 'guesser') role = payload.role;
    setRound(payload.round ?? 1);
    setRole(role);
    currentWord = role === 'drawer' && typeof payload.word === 'string'
      ? payload.word
      : null;
    if (role === 'drawer' && currentWord && roleBadge) {
      roleBadge.textContent = `Draw: ${currentWord}`;
    }
    // Replay the stored recording through the LIVE renderer (pixel-identical).
    // D-4 (step 16a): a sealed-but-NOT-started guessing snapshot must NOT
    // render the drawing — the guesser only gets the Start-round button, and
    // the segments are STORED for that click's ack (which carries no segments).
    // Every other case replays immediately as before: drawer resume mid-draw,
    // and an in-progress guessing round (guessStarted true / endsAt set — the
    // snapshot's `deadline`/`endsAt` above already resolved into asyncEndsAt).
    const guessingNotStarted = asyncPhase === 'guessing'
      && !guessStarted && asyncEndsAt === null;
    if (Array.isArray(payload.segments)) {
      if (guessingNotStarted) pendingReplaySegments = payload.segments;
      else replaySegments(payload.segments);
    }
    if (asyncPhase === 'drawing') {
      // Drawer resume: continue drawing under the preserved wall-clock deadline
      // (null = unlimited → no countdown, give-up available).
      if (typeof asyncEndsAt === 'number') startCountdown(asyncEndsAt);
      else { stopCountdown(); turnEndsAt = null; setTimer(null); }
      syncGiveup();
      if (role === 'guesser') pushFeed('Drawing in progress — watch the canvas.');
    } else if (asyncPhase === 'guessing') {
      // "Your turn — watch and guess" + the D-4 gate/button. The countdown runs
      // only once the guess timer started (endsAt non-null ⇒ started + timed).
      pushFeed('Your turn — watch and guess.');
      if (guessStarted && typeof asyncEndsAt === 'number') {
        startCountdown(asyncEndsAt);
        const left = Math.max(0, Math.ceil((asyncEndsAt - Date.now()) / 1000));
        pushFeed(`Guess time: ${left}s.`);
      } else {
        stopCountdown(); turnEndsAt = null; setTimer(null);
      }
    }
    syncStartRoundBtn();
    syncSubmitBtn(); // 11c: async drawer resume → submit shown iff drawing phase
    syncGuessGate();
  });

  // ---- async-play step 11b: room:updated (guesser-only async notifies) -----
  // Two shapes (handlers.js): seal → {phase:'guessing', ...guesserView,
  // segments}; startRound → guesserView {round, wordLength, score, endsAt,
  // guessStarted} (no phase field). Drives the D-4 countdown + button + gate.
  net.on('room:updated', (payload = {}) => {
    if (!payload) return;
    // Step 18b: drawer notification — guesser started the round
    if (payload.drawerNotify) {
      const name = payload.username ?? 'The other player'
      pushFeed(`${name} is guessing…`);
      return;
    }
    const isGuessNotify = payload.phase === 'guessing'
      || typeof payload.guessStarted === 'boolean';
    if (!isGuessNotify) return; // not an async guesser notify — ignore
    if (typeof payload.phase === 'string') asyncPhase = payload.phase;
    if (typeof payload.guessStarted === 'boolean') guessStarted = payload.guessStarted;
    if ('endsAt' in payload) {
      asyncEndsAt = typeof payload.endsAt === 'number' ? payload.endsAt : null;
    }
    if (typeof payload.round === 'number') setRound(payload.round);
    // The seal carries the just-finalized recording — D-4 (step 16a): it must
    // NOT render yet (the guesser only gets the Start-round button), so STORE
    // it; the startRound ack replays it. A post-start notify that carries
    // segments (defensive) replays immediately.
    if (Array.isArray(payload.segments)) {
      pendingReplaySegments = payload.segments;
      if (guessStarted) replaySegments(payload.segments);
    } else if (guessStarted && pendingReplaySegments) {
      // startRound ack ({guessStarted, endsAt}, no segments — handlers.js
      // guesserView): render the stored recording NOW through the SAME
      // replaySegments the game:resumed/reconnect path uses. The countdown
      // below is already ack-driven (endsAt) — no timer duplication.
      replaySegments(pendingReplaySegments);
      pendingReplaySegments = null;
    }
    if (asyncPhase === 'guessing') {
      if (guessStarted && typeof asyncEndsAt === 'number') {
        startCountdown(asyncEndsAt); // countdown driven by endsAt (D-4)
      } else {
        stopCountdown(); turnEndsAt = null; setTimer(null);
      }
      if (guessStarted) pushFeed('Round started — guess!');
    }
    syncStartRoundBtn();
    syncSubmitBtn(); // 11c: no-op for guessers (role gate) — mirrors syncStartRoundBtn
    syncGuessGate();
  });

  // ---- sync pause/resume (plan step 11) ------------------------------------
  // room:paused {code, username} (server → the REMAINING player when the sync
  // counterpart disconnects, X1): FREEZE the UI — feed note, countdown stopped
  // + timer cleared (∞ display), inputs disabled. The canvas is left as-is:
  // the server rejects game:stroke/game:guess while paused (X4) and the resume
  // replay rebuilds the drawing from the cumulative `:rec` recording.
  net.on('room:paused', (payload = {}) => {
    pushFeed(`Paused — ${payload.username ?? 'the other player'} disconnected…`);
    stopCountdown();
    turnEndsAt = null;
    setTimer(null);
    if (guessInput) guessInput.disabled = true;
    if (giveupBtn) giveupBtn.disabled = true;
  });

  // game:resumed (server → BOTH players on resume, X1/X2):
  //   {code, waiting, round, turns, wordLength, endsAt, segments, word?}
  // `word` ONLY on the drawer's copy (turn:start word-secrecy discipline);
  // `segments` = the cumulative `:rec` recording (both copies). `role` is NOT
  // in the payload — the local `role` is unchanged across a pause (turns never
  // advance while frozen), so it is re-applied from local state.
  net.on('game:resumed', (payload = {}) => {
    // Re-enable everything room:paused froze — ROLE-AWARE (step 15b,
    // out-of-plan): a resumed DRAWER's answer field stays disabled; only a
    // resumed GUESSER gets it back. (game:resumed is the sync path — async
    // games never pause, so asyncPhase is null and the D-4 clause is inert.)
    syncGuessGate();
    if (giveupBtn) giveupBtn.disabled = false;
    if (payload.waiting === true) {
      // Round-end wait: restore the vote button (mirrors turn:end's non-final
      // branch) + feed note. No countdown — the turn already ended.
      if (nextRoundBtn) {
        nextRoundBtn.hidden = false;
        nextRoundBtn.disabled = false;
        nextRoundBtn.textContent = 'Next round';
      }
      pushFeed('Resumed — waiting for the next round.');
      return;
    }
    // Mid-game resume: restore round/role, word (drawer-only), canvas, timer.
    if (typeof payload.round === 'number') setRound(payload.round);
    setRole(role);
    // Word secrecy: payload.word exists ONLY on the drawer's copy — read it
    // only when the LOCAL role is drawer (never on the guesser path).
    if (role === 'drawer' && typeof payload.word === 'string') {
      currentWord = payload.word;
      if (roleBadge) roleBadge.textContent = `Draw: ${payload.word}`;
    }
    // Canvas restore: the cumulative recording replays through the SAME
    // renderStroke renderer (replaySegments clears first — pixel-identical).
    if (Array.isArray(payload.segments)) replaySegments(payload.segments);
    if (typeof payload.endsAt === 'number') {
      startCountdown(payload.endsAt); // sets turnEndsAt (X2: absolute deadline)
    } else {
      // unlimited: no countdown bar, show ∞ (same shape as turn:start)
      stopCountdown();
      turnEndsAt = null;
      setTimer(null);
    }
    syncGiveup();
    pushFeed('Resumed — game on.');
  });

  net.on('turn:end', (payload = {}) => {
    stopCountdown();
    turnEndsAt = null;
    currentWord = null;
    if (giveupBtn) giveupBtn.hidden = true;
    if (payload.guesserCorrect) {
      pushFeed(`${payload.guesserUsername ?? 'Someone'} guessed it! ✅`);
    } else {
      pushFeed('No one guessed it this turn.');
    }
    // giveup reveal (step 15b): word is broadcast to BOTH players
    if (payload.word) pushFeed(`The word was: ${payload.word}`);
    // header-additions (H4): feed turn:end's score into the header chips'
    // .player-score spans. Dataset matching (not a CSS attribute selector)
    // avoids escaping issues with odd usernames; missing chips/spans are
    // silently skipped.
    for (const e of payload.score ?? []) {
      const chip = [...document.querySelectorAll('.player-chip')].find(
        (c) => c.dataset.username === e?.username
      );
      const scoreEl = chip?.querySelector('.player-score');
      if (scoreEl) scoreEl.textContent = String(e?.points ?? 0);
    }
    // round-flow (step 4) + polish step 7 (assumption 4): won/lost banner with
    // the running score on non-final turns; on the FINAL turn the banner shows
    // the final score instead and stays visible until the user clicks Home.
    if (payload.final) {
      const [a, b] = Array.isArray(payload.score) ? payload.score : [];
      // winner marking (user item 1): higher score wins; tie → no marking
      const winner = a && b && a.points !== b.points
        ? (a.points > b.points ? a.username : b.username)
        : null;
      setChipWinner(winner);
      let text;
      if (a && b && a.points === b.points) {
        text = `Game over — it's a tie: ${a.points} – ${b.points}!`;
      } else {
        text = `Game over — Final: ${a?.username ?? '?'} ${a?.points ?? 0} – ${b?.username ?? '?'} ${b?.points ?? 0}`;
      }
      if (roundBanner) roundBanner.hidden = false;
      if (roundBannerText) roundBannerText.textContent = text;
      if (nextRoundBtn) nextRoundBtn.hidden = true;
    } else {
      // winner marking (user item 1): the guesser wins the round when correct;
      // otherwise clear (timeout/giveup → nobody wins the round)
      setChipWinner(payload.guesserCorrect ? payload.guesserUsername : null);
      if (roundBanner) roundBanner.hidden = false;
      let text;
      if (payload.guesserCorrect) {
        text = `Round won — ${payload.guesserUsername ?? 'someone'} guessed it!`;
      } else if (payload.reason === 'timeout') {
        text = 'Round lost — time ran out!';
      } else {
        // giveup — word also stays in the feed above
        text = `Round lost — the word was: ${payload.word}`;
      }
      if (payload.points > 0) text += ` +${payload.points} pts`;
      text += ` — Score: ${scoreLine(payload.score)}`;
      if (roundBannerText) roundBannerText.textContent = text;
      if (nextRoundBtn) {
        nextRoundBtn.hidden = false; // un-hide (the final branch hides it)
        nextRoundBtn.disabled = false;
        nextRoundBtn.textContent = 'Next round';
      }
    }
  });

  // Step 15f (out-of-plan, user-approved): ASYNC round-end note — the async
  // resolution paths (game:guess correct branch / sweepResolve timeout)
  // broadcast `round:end` {reason, word, guesserUsername?} to BOTH players
  // BEFORE the next turn:start copies (or the final game:end). FEED-ONLY via
  // the existing pushFeed pattern: the note persists while the next round
  // starts (no timers), and there are NO banner/button side effects — async
  // advances automatically, so the sync turn:end round-banner / Next-round
  // flow above stays sync-only. GATING: none needed — sync games NEVER
  // receive this event (the server emits it only on async paths), so sync
  // behavior is unchanged by construction.
  net.on('round:end', (payload = {}) => {
    const word = typeof payload.word === 'string' ? payload.word : null;
    if (payload.reason === 'correct') {
      pushFeed(
        `Round over — ${payload.guesserUsername ?? 'Someone'} guessed it!${word ? ` The word was ${word}` : ''}`
      );
    } else {
      pushFeed(`Round over — time's up.${word ? ` The word was ${word}` : ''}`);
    }
  });

  net.on('game:end', (payload = {}) => {
    stopCountdown();
    role = null;
    turnEndsAt = null;
    currentWord = null;
    resetAsyncState(); // async-play 11b: clear snapshot/guess state (game over)
    if (giveupBtn) giveupBtn.hidden = true;
    // polish step 7 (assumption 4): NO hideRoundBanner() here — the final-score
    // banner set on the final turn:end stays visible until the user clicks Home.
    pushFeed(`Game over — ${payload.turnsPlayed ?? '?'} turns played.`);
    if (onGameEnd) onGameEnd();
  });

  return {
    get role() {
      return role;
    },
    // Drawer's current word (null for guessers / between turns) — consumed by
    // main.js's screenshot hook (step 17 enabler; already in client memory).
    get word() {
      return currentWord;
    },
  };
}