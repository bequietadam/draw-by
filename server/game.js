// server/game.js — GameRoom: binds the pure rules engine (server/rules.js) to
// real timers and an onEvent callback (PLAN Step 6).
//
// Transport-agnostic by design: NO socket.io import here — Step 7 handlers wire
// this class to sockets. The rules engine stays pure; GameRoom owns the only
// mutable binding (timers + event dispatch).
//
// Construction:
//   new GameRoom({
//     players: [{ id, username }, { id, username }],  // exactly two, index 0/1
//     timerSeconds,          // RULES.TIMER_OPTIONS value or null (unlimited);
//                            //   passed through to rules.createGame
//     onEvent,               // (name, payload, playerIndex?) — see below
//     seed, words, now,      // optional, forwarded to rules.createGame (tests)
//     timeoutMs,             // optional override of the scheduled delay (tests)
//   })
//   The first `turn:start` fires immediately on construction.
//
// Event targeting (documented decision):
//   onEvent(name, payload)            → broadcast: BOTH players receive it.
//   onEvent(name, payload, playerIndex) → targeted: only player 0 or 1.
//   Word secrecy needs per-player copies, so `turn:start` is emitted TWICE:
//   the drawer's copy carries `word`, the guesser's copy never does.
//   `turn:end` / `game:end` are broadcasts (the giveup word reveal must reach
//   both players).
//
// Event payloads (locked contract, PLAN Cross-step notes):
//   turn:start {role: 'drawer'|'guesser', round, turns, wordLength, endsAt}
//               (+ word on the drawer's copy only; endsAt is epoch ms or null)
//   turn:end   {guesserCorrect, guesserUsername, nextRound,
//               roles: {drawer, guesser}, word?}
//               — roles/nextRound describe the UPCOMING turn (usernames);
//               after the final turn they describe the ended game's last round.
//               `word` present only on the giveup reveal.
//   game:end   {turnsPlayed}
//
// Lifecycle:
//   guess(text)   apply a guess via rules.applyGuess; handles turn transitions.
//   giveUp()      end the current turn via rules.giveUp (drawer, unlimited);
//                 emits turn:end with guesserCorrect:false + word to BOTH.
//   tick(now)     caller-driven clock (default Date.now()); fires the turn-end
//                 flow if the deadline passed. Unlimited mode never expires.
//   abort()       player disconnected: clear all timers, silence the room.
//
// Timers: one setTimeout per turn (timerSeconds * 1000, or `timeoutMs` when
// overridden). Unlimited mode (timerSeconds === null) schedules NO timeout
// timer. All timers are cleared on turn transitions, game end, and abort().

import * as rules from './rules.js';

export class GameRoom {
  constructor({ players, timerSeconds, onEvent, seed, words, now, timeoutMs } = {}) {
    if (!Array.isArray(players) || players.length !== 2) {
      throw new Error('GameRoom requires exactly two players');
    }
    if (!players.every((p) => p && typeof p.id === 'string' && typeof p.username === 'string')) {
      throw new Error('GameRoom players must be {id, username}');
    }
    if (typeof onEvent !== 'function') {
      throw new Error('GameRoom requires an onEvent(name, payload, playerIndex?) callback');
    }
    this.players = players;
    this.onEvent = onEvent;
    this.timerSeconds = timerSeconds;
    this.timeoutMs = timeoutMs; // optional scheduled-delay override (tests)
    this.state = rules.createGame({ words, seed, now, timerSeconds });
    this.turnTimer = null;
    this.aborted = false;
    this.#startTurn();
  }

  // --- event plumbing ----------------------------------------------------

  #emit(name, payload) {
    // Broadcast: no third arg → both players.
    this.onEvent(name, payload);
  }

  #emitTo(name, payload, playerIndex) {
    this.onEvent(name, payload, playerIndex);
  }

  // --- turn flow ----------------------------------------------------------

  #startTurn() {
    const s = this.state;
    const base = {
      role: undefined, // set per copy below
      round: s.round,
      turns: s.totalTurns,
      wordLength: s.wordLength,
      endsAt: s.deadline // epoch ms, or null in unlimited mode
    };
    // Two targeted copies: only the drawer's carries the word.
    this.#emitTo('turn:start', { ...base, role: 'drawer', word: s.word }, s.drawer);
    this.#emitTo('turn:start', { ...base, role: 'guesser' }, s.guesser);
    this.#scheduleTimeout();
  }

  #scheduleTimeout() {
    this.#clearTimer();
    const s = this.state;
    // Unlimited mode (or a missing deadline) schedules NO timeout timer.
    if (s.phase !== 'playing' || s.timerSeconds === rules.RULES.UNLIMITED || s.deadline === null) {
      return;
    }
    const ms = this.timeoutMs ?? s.timerSeconds * 1000;
    this.turnTimer = setTimeout(() => this.#onTimeout(), ms);
    // Never hold the event loop open just for a turn timer.
    if (typeof this.turnTimer.unref === 'function') this.turnTimer.unref();
  }

  #clearTimer() {
    if (this.turnTimer !== null) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  #onTimeout() {
    this.turnTimer = null;
    if (this.aborted || this.state.phase !== 'playing') return;
    // Force the rules check with the state's own deadline so the expiry is
    // deterministic even when `timeoutMs` shortened the real delay.
    this.tick(this.state.deadline ?? Date.now());
  }

  // A turn just ended. `before` is the pre-turn state (for the guesser
  // username); this.state is already the post-advance state.
  #onTurnEnded(before, revealWord) {
    this.#clearTimer();
    const s = this.state;
    const payload = {
      guesserCorrect: s.lastResult ? s.lastResult.guesserCorrect : false,
      guesserUsername: this.players[before.guesser].username,
      nextRound: s.round,
      roles: {
        drawer: this.players[s.drawer].username,
        guesser: this.players[s.guesser].username
      }
    };
    if (revealWord && s.lastResult) payload.word = s.lastResult.word;
    this.#emit('turn:end', payload);
    if (s.phase === 'ended') {
      this.#emit('game:end', { turnsPlayed: s.totalTurns });
    } else {
      this.#startTurn();
    }
  }

  // --- public API ---------------------------------------------------------

  // Apply a guess through the rules engine. Returns true when the guess ended
  // the turn (correct or not is decided by the rules; only a match changes
  // state). Who may guess is enforced by the Step 7 handlers, not here.
  guess(text) {
    if (this.aborted || this.state.phase !== 'playing') return false;
    const before = this.state;
    const next = rules.applyGuess(before, text);
    if (next.round === before.round && next.phase === before.phase) return false;
    this.state = next;
    this.#onTurnEnded(before, false);
    return true;
  }

  // Called for the current drawer (unlimited games): end the turn via
  // rules.giveUp and emit turn:end with guesserCorrect:false + word to BOTH
  // players (broadcast). Returns true when the giveup was applied.
  giveUp() {
    if (this.aborted || this.state.phase !== 'playing') return false;
    const before = this.state;
    this.state = rules.giveUp(before);
    this.#onTurnEnded(before, true);
    return true;
  }

  // Caller-driven clock. Unlimited mode never expires (rules.tick guards it).
  tick(now = Date.now()) {
    if (this.aborted || this.state.phase !== 'playing') return;
    const before = this.state;
    const next = rules.tick(before, now);
    if (next.round === before.round && next.phase === before.phase) return;
    this.state = next;
    this.#onTurnEnded(before, false);
  }

  // Player disconnect: stop every timer and silence the room. No events are
  // emitted from here; later guess/tick/giveUp calls are no-ops.
  abort() {
    this.aborted = true;
    this.#clearTimer();
  }
}