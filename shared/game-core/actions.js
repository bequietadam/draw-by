/**
 * shared/game-core/actions.js — the 8 guarded outbound actions
 * (PLAN-react-port step 9; doc 04 §2.4:153-161).
 *
 * createActions({ getState, emit, feed }) returns the action surface step
 * 10's createGameCore exposes: every method GUARDS internally (guards
 * moved verbatim from the game.js click/submit handlers) and only then
 * calls ports.emit — the view can never emit an illegal action.
 *
 * Guard sources (public/js/game.js windows 170-181, 209-219, 241-251,
 * 277-294, 363-367):
 *   sendGuess      game.js:176  `asyncPhase === 'guessing' && !guessStarted` → return
 *                              (D-4 belt-and-braces second lock behind the
 *                              disabled guess input; then trim/lowercase +
 *                              empty-check — game.js:177-179)
 *   giveUp         game.js:216  `role !== 'drawer' || turnEndsAt !== null` → return
 *   startRound     game.js:248  button-hidden guard mirroring syncStartRoundBtn
 *                              (game.js:242-244) == deriveFlags().showStartRoundBtn
 *   submitDrawing  game.js:283-284  button-hidden guard (== showSubmitBtn)
 *                              + belt-and-braces `role !== 'drawer' ||
 *                              asyncPhase !== 'drawing'`
 *   voteNextRound  game.js:363-366  no explicit guard — the button disables
 *                              itself after the first click; the core models
 *                              that as nextRoundVotePending (§3.4 item 3):
 *                              an already-pending vote is a strict no-op.
 *   begin/move/endStroke  doc 04 §2.4:159-161 — role-guarded; beginStroke
 *                              seeds lastPoint and emits `last: null`;
 *                              moveStroke chains `last = lastPoint` (the
 *                              `drawing` flag gates pointermove emits,
 *                              state.js:49); endStroke CLEARS drawing/
 *                              lastPoint and does NOT emit (doc 04:161
 *                              mentions no emit, unlike begin/move — the
 *                              final point was already sent by the last
 *                              moveStroke; game.js:131-136).
 *
 * Optimistic VIEW state (button hides, 'Waiting…' label, guess-input
 * clear/focus) is NOT core state — doc 04 §3.4 item 3 / risk 4: the view
 * re-derives from every snapshot and never latches. The core-side flags
 * are only nextRoundVotePending (voteNextRound) and locallySealed
 * (submitDrawing — doc 04 §3.4 item 2, the step-18a side effects;
 * reduce.js clears it on the next targeted turn:start / room:snapshot).
 *
 * submitDrawing reproduces the step-18a side effects of game.js:288-293:
 * stop the countdown + null the deadline (countdown is DATA — state.js:
 * nulling turnEndsAt/turnStartedAt stops the view's interval and renders
 * ∞; setTimer(null) is view-owned), push the feed note, set locallySealed.
 *
 * State is MUTATED in place (the step-8 reduce.js convention); step 10's
 * getState() boundary freezes the snapshot. Pure ESM: imports only
 * ./state.js (deriveFlags) — zero DOM/React/socket references.
 */

import { deriveFlags } from './state.js';

/**
 * Build the 8 guarded outbound actions.
 *
 * @param {object} deps
 * @param {() => object} deps.getState        the live mutable core state
 * @param {(name: string, payload?: object) => void} deps.emit
 *                                           ports.emit → net.emit (wire
 *                                           contract frozen: names +
 *                                           payload shapes unchanged)
 * @param {(text: string) => void} [deps.feed]
 *                                           ports.feed → pushFeed (only
 *                                           submitDrawing uses it)
 * @returns {{
 *   startRound: () => void,
 *   submitDrawing: () => void,
 *   sendGuess: (text: string) => void,
 *   giveUp: () => void,
 *   voteNextRound: () => void,
 *   beginStroke: (pt: {x: number, y: number, color: string, size: number}) => void,
 *   moveStroke: (pt: {x: number, y: number, color: string, size: number}) => void,
 *   endStroke: () => void,
 * }}
 */
export function createActions({ getState, emit, feed }) {
  /**
   * startRound — guesser starts the guess timer on a sealed-but-not-
   * started async round. Guard: game.js:248 (`if (startRoundBtn.hidden)
   * return;` — mirrors syncStartRoundBtn, game.js:242-244) ==
   * role==='guesser' && gate===SEALED_NOT_STARTED via deriveFlags.
   * Optimistic hide + guessInput.focus() (game.js:250-251) are view-owned.
   */
  function startRound() {
    if (!deriveFlags(getState()).showStartRoundBtn) return;
    emit('game:startRound'); // no payload per contract (game.js:249)
  }

  /**
   * submitDrawing — async drawer submits the sealed drawing. Guards:
   * game.js:283-284 (button-hidden guard == showSubmitBtn + the
   * belt-and-braces role/phase check). Then the step-18a side effects
   * (game.js:288-293): stop the countdown, null the deadline, feed note,
   * set locallySealed. The optimistic hide (game.js:287) is view-owned.
   */
  function submitDrawing() {
    const state = getState();
    if (!deriveFlags(state).showSubmitBtn) return; // game.js:283
    if (state.role !== 'drawer' || state.asyncPhase !== 'drawing') return; // game.js:284
    emit('game:submit'); // no payload — server handler takes no arguments (game.js:286)
    // Step 18a (game.js:288-293; doc 04 §3.4 item 2): stop the countdown
    // + null the deadline — countdown is DATA (state.js), so nulling
    // endsAt/startedAt stops the view's interval and renders ∞
    // (setTimer(null) is view-owned). Mirrors reduce.js's stopCountdown.
    state.turnEndsAt = null;
    state.turnStartedAt = null;
    feed?.('Drawing sealed — waiting for guesser to start');
    // The server only notifies the GUESSER — locallySealed keeps the
    // drawer UI honest until the next targeted turn:start/room:snapshot
    // (reduce.js clears it; doc 04 §3.4 item 2).
    state.locallySealed = true;
  }

  /**
   * sendGuess — guard: game.js:176 (D-4 belt-and-braces: during a
   * sealed-but-not-started async round the guess input is disabled AND
   * this second lock rejects pre-start guesses). Then the verbatim
   * trim/lowercase + empty-check (game.js:177-178); the emitted text is
   * the normalized one (game.js:179). Clearing guessInput.value
   * (game.js:180) is view-owned — the view clears its own input.
   */
  function sendGuess(text) {
    const state = getState();
    if (state.asyncPhase === 'guessing' && !state.guessStarted) return; // game.js:176
    const t = String(text ?? '').trim().toLowerCase();
    if (!t) return; // game.js:178
    emit('game:guess', { text: t }); // game.js:179
  }

  /**
   * giveUp — guard verbatim from game.js:216 (`role !== 'drawer' ||
   * turnEndsAt !== null` → timed/non-drawer). The optimistic
   * giveupBtn.hidden (game.js:218) is view-owned — the view re-derives
   * showGiveup from every snapshot (doc 04 §3.4 item 3 / risk 4). NOTE:
   * the click guard has NO `!paused` term (unlike deriveFlags'
   * showGiveup) — verbatim wins; pause-disabling is the view's input
   * gating.
   */
  function giveUp() {
    const state = getState();
    if (state.role !== 'drawer' || state.turnEndsAt !== null) return; // game.js:216
    emit('game:giveup'); // no payload per contract (game.js:217)
  }

  /**
   * voteNextRound — emits round:next (game.js:364). game.js:363-366 has
   * no explicit guard (the button disables itself + shows 'Waiting…');
   * the core models that as nextRoundVotePending (doc 04 §3.4 item 3):
   * an already-pending vote is a strict no-op, so the double-click can
   * never emit twice. reduce.js clears the flag on the next turn:start.
   */
  function voteNextRound() {
    const state = getState();
    if (state.nextRoundVotePending) return;
    state.nextRoundVotePending = true; // mirrors disabled=true + 'Waiting…' (game.js:365-366)
    emit('round:next'); // no payload per contract (game.js:364)
  }

  /**
   * beginStroke — role-guarded (doc 04 §2.4:159); seeds lastPoint and
   * emits the segment start with `last: null` (server-side chaining).
   * `drawing` gates POINTERMOVE only (state.js:49) — a second
   * pointerdown is not rejected here (mirrors the pointerdown handler,
   * doc 04:159 says role-guarded only).
   */
  function beginStroke(pt) {
    const state = getState();
    if (state.role !== 'drawer') return;
    const p = pt ?? {};
    state.drawing = true;
    state.lastPoint = { x: p.x, y: p.y }; // seed (state.js:50: {x, y})
    emit('game:stroke', { x: p.x, y: p.y, color: p.color, size: p.size, last: null });
  }

  /**
   * moveStroke — role-guarded AND gated by `drawing` (state.js:49:
   * "gates pointermove emit"). Chains `last = lastPoint` (doc 04
   * §2.4:160), then advances lastPoint to the current point so the next
   * segment chains from here.
   */
  function moveStroke(pt) {
    const state = getState();
    if (state.role !== 'drawer' || !state.drawing) return;
    const p = pt ?? {};
    emit('game:stroke', { x: p.x, y: p.y, color: p.color, size: p.size, last: state.lastPoint });
    state.lastPoint = { x: p.x, y: p.y }; // chain: next segment's `last`
  }

  /**
   * endStroke — pointer up: clears drawing/lastPoint (doc 04 §2.4:161,
   * game.js:131-136). NO emit — unlike begin/move, doc 04 mentions no
   * emit here; the final point was already sent by the last moveStroke
   * (the server's `last` chaining carries it). Guard: a pointer that is
   * not down is a strict no-op (no state change).
   */
  function endStroke() {
    const state = getState();
    if (!state.drawing) return;
    state.drawing = false;
    state.lastPoint = null;
  }

  return { startRound, submitDrawing, sendGuess, giveUp, voteNextRound, beginStroke, moveStroke, endStroke };
}