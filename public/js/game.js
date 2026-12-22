// game.js — game screen logic (PLAN steps 15a + 15b + round-flow step 4): drawing,
// guesses, role UI, give-up button (drawer + unlimited only), giveup word reveal
// on turn:end, won/lost round banner, canvas wipe on the next turn:start, and
// the round:next vote button.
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
    net.emit('game:draw', { x, y, last: null, color, size });
  });

  canvas?.addEventListener('pointermove', (e) => {
    if (!drawing || role !== 'drawer') return;
    e.preventDefault();
    const { x, y } = toCanvasCoords(e);
    const { color, size } = currentBrush();
    net.emit('game:draw', { x, y, last: lastPoint, color, size });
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

  // --- outbound guesses (normalized before send) --------------------------
  guessForm?.addEventListener('submit', (e) => {
    e.preventDefault();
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
  net.on('turn:start', (payload = {}) => {
    hideRoundBanner();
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

  net.on('game:end', (payload = {}) => {
    stopCountdown();
    role = null;
    turnEndsAt = null;
    currentWord = null;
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