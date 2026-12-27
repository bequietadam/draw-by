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
    renderSegments: (segments) => {
      segments === null ? clearCanvas() : replaySegments(segments);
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
  applySnapshot(core.getState()); // initial call — replicates game.js:239/275

  return {
    get role() { return core.getState().role; },
    get word() { return core.getState().word; },
  };
}