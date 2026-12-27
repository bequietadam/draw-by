// draw-by game adapter — core wiring + snapshot→DOM; view mechanics added in 12b.

import { pushFeed, setRound, setRole, setTimer } from './ui.js';
import { createGameCore } from '../../shared/game-core/index.js'; // RELATIVE (A3)

const CANVAS_W = 800; // game.js:53
const CANVAS_H = 600; // game.js:54

export function initGame(net, { onGameEnd } = {}) {
  const $ = (id) => document.getElementById(id);
  const canvas = $('canvas');
  const guessForm = $('guess-form');
  const guessInput = $('guess-input');
  const roleBadge = $('role-badge');
  const giveupBtn = $('giveup-btn');
  const roundBanner = $('round-banner');
  const roundBannerText = $('round-banner-text');
  const nextRoundBtn = $('next-round-btn');
  const startRoundBtn = $('start-round-btn'); // index.html:102
  const submitBtn = $('submit-drawing-btn'); // index.html:103
  const timerEl = $('timer');

  const ctx = canvas ? canvas.getContext('2d') : null;
  if (ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  // --- inbound stroke rendering (moved verbatim from game.js:139–167) --------
  // NOTE: game.js has NO standalone clearCanvas (spec↔code mismatch); this body
  // is taken verbatim from replaySegments' guard + clearRect (game.js:161–162).
  function clearCanvas() {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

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
  function replaySegments(segments) {
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const seg of Array.isArray(segments) ? segments : []) {
      if (!seg || typeof seg.x !== 'number' || typeof seg.y !== 'number') continue;
      renderStroke(seg);
    }
  }

  // polish step 2 (user item 1): mark the winner's chip with a .winner class
  // (CSS bolds name + score inside it). Passing null (or a non-matching name)
  // clears the class from ALL chips. Moved verbatim from game.js:352–361.
  function setChipWinner(username) {
    for (const chip of document.querySelectorAll('.player-chip')) {
      chip.classList.toggle('winner', Boolean(username) && chip.dataset.username === username);
    }
  }

  const core = createGameCore({
    emit: (name, payload) => net.emit(name, payload),
    feed: pushFeed,
    focusGuessInput: () => guessInput.focus(),
    // doc 05 §5 F1: context dispatch — the port's 2nd arg distinguishes
    // stroke-context (game:stroke, reduce.js:199) from replay-context.
    renderSegments: (segments, ctxOpts) => {
      if (segments === null) {
        clearCanvas(); // reduce.js:146 — clear context
      } else if (ctxOpts?.mode === 'incremental') {
        // game:stroke — renderStroke per segment, NO clear (game.js:476–478)
        for (const seg of segments) renderStroke(seg);
      } else {
        replaySegments(segments); // replay-context — clear + replay
      }
    },
    now: Date.now,
  });

  let lastTurnToken = null; // per-turn chip-reset token (snapshot.turnToken)

  function applySnapshot(s) {
    // a. round counter — number guard
    if (typeof s.round === 'number' && Number.isFinite(s.round)) setRound(s.round);
    // b. role badge
    setRole(s.role);
    // c. word badge — old expression `Draw: ${word}` (game.js:509); s.word is
    //    drawer-only by core derivation, so the truthy guard mirrors the role check
    if (roleBadge && s.word) roleBadge.textContent = `Draw: ${s.word}`;
    // d. round banner
    if (roundBanner) roundBanner.hidden = !s.banner;
    if (roundBannerText && s.banner) roundBannerText.textContent = s.banner.text;
    // e. next-round button — visible per banner.kind === 'round'; the Waiting…
    //    state follows nextRoundVotePending (divergence 1: no re-enable on resume)
    if (nextRoundBtn) {
      nextRoundBtn.hidden = s.banner?.kind !== 'round';
      nextRoundBtn.disabled = Boolean(s.nextRoundVotePending);
      nextRoundBtn.textContent = s.nextRoundVotePending ? 'Waiting…' : 'Next round';
    }
    // f. start-round / submit buttons
    if (startRoundBtn) startRoundBtn.hidden = !s.showStartRoundBtn;
    if (submitBtn) submitBtn.hidden = !s.showSubmitBtn;
    // g. giveup button — reproduces the turn:end event-driven hide (reduce.js:390–394)
    if (giveupBtn) {
      giveupBtn.hidden = s.paused ? false : (!s.showGiveup || s.banner !== null);
      giveupBtn.disabled = Boolean(s.paused);
    }
    // h. chips — reseed the winner marking when the turn token changes; the
    //    first applySnapshot call primes the baseline token
    if (s.turnToken !== lastTurnToken) {
      lastTurnToken = s.turnToken;
      setChipWinner(s.winnerUsername);
    }
    // i. scores → header chips' .player-score spans (dataset matching, mirrors
    //    the old turn:end score write, game.js:676–682)
    for (const pl of s.players ?? []) {
      const chip = [...document.querySelectorAll('.player-chip')].find(
        (c) => c.dataset.username === pl?.username
      );
      const scoreEl = chip?.querySelector('.player-score');
      if (scoreEl) scoreEl.textContent = String(pl?.score ?? 0);
    }
    // j. timer — mirrors the old tick expression (game.js:196–201); snapshot
    //    key is deadline.endsAt per shared/game-core/index.js (spec's "s.endsAt")
    const endsAt = s.deadline && typeof s.deadline.endsAt === 'number' ? s.deadline.endsAt : null;
    if (endsAt === null) {
      setTimer(null);
    } else {
      const startedAt =
        s.deadline && typeof s.deadline.startedAt === 'number' ? s.deadline.startedAt : Date.now();
      const remainingMs = endsAt - Date.now();
      const remaining = Math.max(0, remainingMs / 1000);
      if (timerEl) timerEl.textContent = `${Math.ceil(remaining)}s`;
      const durationMs = Math.max(1, endsAt - startedAt);
      setTimer(remainingMs / durationMs);
    }
    // k. guess gate AS-IS — old DOM behavior is the truth (step 25 re-derives)
    if (guessForm) guessForm.hidden = !s.guessFormVisible;
    if (guessInput) guessInput.disabled = !s.guessInputEnabled;
  }

  // --- server events: EXACTLY the 11 contract events -------------------------
  net.on('paired', (payload = {}) => core.handle('paired', payload));
  net.on('turn:start', (payload = {}) => core.handle('turn:start', payload));
  net.on('game:stroke', (payload = {}) => core.handle('game:stroke', payload));
  net.on('game:guess', (payload = {}) => core.handle('game:guess', payload));
  net.on('room:snapshot', (payload = {}) => core.handle('room:snapshot', payload));
  net.on('room:updated', (payload = {}) => core.handle('room:updated', payload));
  net.on('room:paused', (payload = {}) => core.handle('room:paused', payload));
  net.on('game:resumed', (payload = {}) => core.handle('game:resumed', payload));
  net.on('turn:end', (payload = {}) => core.handle('turn:end', payload));
  net.on('round:end', (payload = {}) => core.handle('round:end', payload));
  net.on('game:end', (payload = {}) => {
    core.handle('game:end', payload);
    onGameEnd(); // game.js:758 timing — callback AFTER the core handles it
  });

  core.subscribe(applySnapshot);
  // NOTE (doc 05 §5 F2): NO init applySnapshot — the old init program has NO
  // state writes. The only init DOM writes besides the canvas ctx setup are
  // the two hidden writes (game.js:239/275), interleaved with the listener
  // registrations below. subscribe() fires on mutation only, never at init.

  // === step 12b: view-owned mechanics (pointer / click / countdown / guess) ===

  // --- coordinate mapping: CSS-scaled canvas → 800×600 space (game.js:95–101;
  //     NOT moved by 12a's canvas block — added here, verbatim) --------------
  function toCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * CANVAS_W),
      y: Math.round(((e.clientY - rect.top) / rect.height) * CANVAS_H),
    };
  }

  const colorPicker = $('color-picker'); // currentBrush inputs (game.js:103–108)
  const sizePicker = $('size-picker');

  function currentBrush() {
    return {
      color: colorPicker?.value ?? '#111111',
      size: Number(sizePicker?.value ?? 6),
    };
  }

  // --- outbound drawing (game.js:111–136 bodies, rewired to core actions; the
  //     old role/drawing/lastPoint guards + stroke state are core-owned —
  //     beginStroke/moveStroke/endStroke guard internally, view forwards only)
  canvas?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    const { x, y } = toCanvasCoords(e);
    const { color, size } = currentBrush();
    core.beginStroke({ x, y, color, size });
  });

  canvas?.addEventListener('pointermove', (e) => {
    e.preventDefault();
    const { x, y } = toCanvasCoords(e);
    const { color, size } = currentBrush();
    core.moveStroke({ x, y, color, size });
  });

  const endStrokeHandler = () => core.endStroke();
  canvas?.addEventListener('pointerup', endStrokeHandler);
  canvas?.addEventListener('pointercancel', endStrokeHandler);

  // --- click handlers, in the OLD INIT PROGRAM order with the two hidden
  //     writes interleaved (doc 05 §5 F2; old mutations 6–12):
  //     guess-form submit (old 6, game.js:170-equiv) → giveup (old 7, :215) →
  //     hidden write start-round (:239, old 8) → start-round click (:247, old 9)
  //     → hidden write submit (:275, old 10) → submit click (:282, old 11) →
  //     next-round click (:363, old 12). Guards + optimistic side effects live
  //     in the core actions; dead JS-created-button fallbacks stay DROPPED. ----
  guessForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = (guessInput?.value ?? '').trim().toLowerCase();
    core.sendGuess(text);
    guessInput.value = '';
  });
  giveupBtn?.addEventListener('click', () => core.giveUp());
  startRoundBtn.hidden = true; // game.js:239 — init hidden write (old seq 8)
  startRoundBtn?.addEventListener('click', () => core.startRound());
  submitBtn.hidden = true; // game.js:275 — init hidden write (old seq 10)
  submitBtn?.addEventListener('click', () => core.submitDrawing());
  nextRoundBtn?.addEventListener('click', () => core.voteNextRound());

  // --- countdown (game.js:184–206 lifecycle; deadline read from CORE state —
  //     s.deadline.endsAt/startedAt per the 12a binding correction; the tick
  //     expression is the same as applySnapshot §j) --------------------------
  let countdown = null; // game.js:78 — setInterval handle for the current turn

  function stopCountdown() {
    if (countdown) {
      clearInterval(countdown);
      countdown = null;
    }
  }

  function startCountdown() {
    stopCountdown(); // replace any prior interval — old lifecycle (game.js:192)
    const tick = () => {
      const s = core.getState();
      const endsAt =
        s.deadline && typeof s.deadline.endsAt === 'number' ? s.deadline.endsAt : null;
      if (endsAt === null) {
        setTimer(null); // no deadline — mirrors applySnapshot §j's null branch
        return;
      }
      const startedAt =
        s.deadline && typeof s.deadline.startedAt === 'number' ? s.deadline.startedAt : Date.now();
      const remainingMs = endsAt - Date.now();
      const remaining = Math.max(0, remainingMs / 1000);
      if (timerEl) timerEl.textContent = `${Math.ceil(remaining)}s`;
      const durationMs = Math.max(1, endsAt - startedAt);
      setTimer(remainingMs / durationMs);
      // NOTE: the old tick cleared the interval at expiry (game.js:202); this
      // interval is PERSISTENT — the deadline is core data and the 12a net.on
      // LOCK forbids the event hook that would restart it. A null deadline
      // stops the text writes above instead (setTimer(null)).
    };
    tick();
    countdown = setInterval(tick, 250);
  }
  // NOTE (doc 05 §5 F2): startCountdown() is NOT called at init — the old init
  // program has NO timer writes (the immediate tick below is suppressed). F4
  // (13b-iii) wires start/stop to deadline transitions; per the 12a net.on
  // LOCK, the restart trigger must be internal, not a new event hook.

  return {
    get role() { return core.getState().role; },
    get word() { return core.getState().word; },
  };
}