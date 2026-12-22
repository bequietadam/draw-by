// game.js — game screen logic, part 1 (PLAN step 15a): drawing, guesses, role UI.
// Part 2 (step 15b) will extend this file: #giveup-btn wiring, the in-game
// next-game timer control, and the giveup word reveal on turn:end.
//
// Contract payloads (Cross-step notes):
//   turn:start  {role, round, turns, wordLength, endsAt}   endsAt: null = unlimited
//   game:stroke {x, y, last, color, size, from}
//   game:guess  {username, text, correct}
//   turn:end    {guesserCorrect, guesserUsername, nextRound, roles, word?}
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

  // --- server events -------------------------------------------------------
  net.on('turn:start', (payload = {}) => {
    role = payload.role ?? null;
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
      startCountdown(payload.endsAt);
    }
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
    if (payload.guesserCorrect) {
      pushFeed(`${payload.guesserUsername ?? 'Someone'} guessed it! ✅`);
    } else {
      pushFeed('No one guessed it this turn.');
    }
    // NOTE: the giveup word reveal (payload.word) is handled in step 15b.
  });

  net.on('game:end', (payload = {}) => {
    stopCountdown();
    role = null;
    pushFeed(`Game over — ${payload.turnsPlayed ?? '?'} turns played.`);
    if (onGameEnd) onGameEnd();
  });

  return {
    get role() {
      return role;
    },
  };
}