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
//     advanceDelayMs,        // optional round-end wait length, ms (default
//                            //   60_000); handlers pass ROUND_ADVANCE_MS from env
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
//   turn:end   {guesserCorrect, guesserUsername, nextRound, reason, final,
//               roles: {drawer, guesser}, word?, score, points}
//               — roles/nextRound describe the UPCOMING turn (usernames);
//               after the final turn they describe the ended game's last round.
//               `word` present only on the giveup reveal.
//               `score`: running score as [{username, points}, {username,
//               points}] in player0/player1 order; `points`: earned this round
//               (0 when nobody scored). Both feed the client banners (step 7).
//               `reason`: 'correct'|'timeout'|'giveup' (why the turn ended);
//               `final`: was this the last turn? final → game:end follows
//               (no round wait); otherwise the room waits for both players.
//   game:end   {turnsPlayed}
//
// Lifecycle:
//   guess(text)   apply a guess via rules.applyGuess; handles turn transitions.
//   giveUp()      end the current turn via rules.giveUp (drawer, unlimited);
//                 emits turn:end with guesserCorrect:false + word to BOTH.
//   tick(now)     caller-driven clock (default Date.now()); fires the turn-end
//                 flow if the deadline passed. Unlimited mode never expires.
//   markRoundReady(playerIndex) round-end wait vote (one per player per wait);
//                 when BOTH players are ready the next turn starts immediately.
//   get waitingForNext() true while the room holds the next turn behind the
//                 both-ready wait (auto-advance timer pending).
//   abort()       player disconnected: clear all timers, silence the room.
//   pause()       freeze in place (A4): sets the paused flag and clears the
//                 turn/advance timers; guess/tick/giveUp/markRoundReady are
//                 no-ops while paused (X4 fence — the handler-side relay
//                 fence is step 5). Emits nothing; idempotent.
//   resume()      unfreeze (X2: the ABSOLUTE deadline survives the pause):
//                 future deadline → timer re-armed for the remaining ms,
//                 past deadline → resolved as a timeout via tick(now),
//                 unlimited → no timer. Returns 'resumed' |
//                 'expired-resolved' | 'ended' (ended = game over or
//                 aborted). A resume during the round-end wait restarts it
//                 fresh (vote slots reset, full advanceDelayMs re-armed).
//
// Timers: one setTimeout per turn (timerSeconds * 1000, or `timeoutMs` when
// overridden), plus one unref'd round-advance timer during the round-end wait
// (advanceDelayMs, default 60_000 — auto-advances when nobody votes).
// Unlimited mode (timerSeconds === null) schedules NO timeout timer.
// All timers are cleared on turn transitions, game end, and abort().

import * as rules from './rules.js';

export class GameRoom {
  #waiting = false; // round-end wait: true while both-ready votes are pending

  constructor({ players, timerSeconds, onEvent, seed, words, now, timeoutMs, advanceDelayMs = 60_000 } = {}) {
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
    this.advanceDelayMs = advanceDelayMs; // round-end wait length (ms)
    this.state = rules.createGame({ words, seed, now, timerSeconds });
    this.turnTimer = null;
    this.advanceTimer = null; // pending round auto-advance (round-end wait)
    this.roundReady = [false, false]; // round:next votes during the wait
    this.aborted = false;
    this.paused = false; // pause()/resume() freeze flag (step 4; additive)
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
    // Leaving the round-end wait (auto-advance fired or both players ready).
    this.#clearAdvanceTimer();
    this.#waiting = false;
    this.roundReady = [false, false];
    let s = this.state;
    // Step 1b: rules.nextTurn (rules.js:135) sets the NEXT round's deadline
    // when the turn advanced, so a round-end wait of up to 60s would otherwise
    // eat into round N+1's time and emit a stale (possibly past) endsAt.
    // Give this round a fresh full turn duration. Unlimited mode keeps
    // deadline === null. Shallow copy — GameRoom is the sole state owner,
    // rules stay pure (assumption 12). Harmless on the game's first turn.
    if (s.phase === 'playing' && s.timerSeconds !== rules.RULES.UNLIMITED) {
      s = { ...s, deadline: Date.now() + s.timerSeconds * 1000 };
      this.state = s;
    }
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

  #clearAdvanceTimer() {
    if (this.advanceTimer !== null) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
  }

  #onTimeout() {
    this.turnTimer = null;
    if (this.aborted || this.paused || this.state.phase !== 'playing') return;
    // Force the rules check with the state's own deadline so the expiry is
    // deterministic even when `timeoutMs` shortened the real delay.
    this.tick(this.state.deadline ?? Date.now());
  }

  // A turn just ended. `before` is the pre-turn state (for the guesser
  // username); this.state is already the post-advance state. `reason` is
  // 'correct' | 'timeout' | 'giveup' — why the turn ended.
  #onTurnEnded(before, revealWord, reason) {
    this.#clearTimer();
    const s = this.state;
    const payload = {
      guesserCorrect: s.lastResult ? s.lastResult.guesserCorrect : false,
      guesserUsername: this.players[before.guesser].username,
      nextRound: s.round,
      roles: {
        drawer: this.players[s.drawer].username,
        guesser: this.players[s.guesser].username
      },
      reason,
      final: s.phase === 'ended',
      // Running score (player0/player1 order, username-keyed) + points earned
      // this round — the client banners render them (step 7; assumptions 4–5).
      score: this.players.map((p, i) => ({ username: p.username, points: s.score[i] })),
      points: s.lastResult ? (s.lastResult.points ?? 0) : 0
    };
    if (revealWord && s.lastResult) payload.word = s.lastResult.word;
    this.#emit('turn:end', payload);
    if (payload.final) {
      this.#emit('game:end', { turnsPlayed: s.totalTurns });
    } else {
      // Non-final: hold the next turn:start behind a both-players-ready wait
      // that auto-advances after advanceDelayMs. The timer is unref'd like the
      // turn timer, and abort() clears it (assumption 11).
      this.#waiting = true;
      this.roundReady = [false, false];
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null;
        if (this.aborted) return; // a fired timer survives clearTimeout
        this.#startTurn(); // auto-advance
      }, this.advanceDelayMs);
      if (typeof this.advanceTimer.unref === 'function') this.advanceTimer.unref();
    }
  }

  // --- public API ---------------------------------------------------------

  // Apply a guess through the rules engine. Returns true when the guess ended
  // the turn (correct or not is decided by the rules; only a match changes
  // state). Who may guess is enforced by the Step 7 handlers, not here.
  guess(text) {
    if (this.aborted || this.paused || this.state.phase !== 'playing') return false;
    const before = this.state;
    const next = rules.applyGuess(before, text);
    if (next.round === before.round && next.phase === before.phase) return false;
    this.state = next;
    this.#onTurnEnded(before, false, 'correct');
    return true;
  }

  // Called for the current drawer (unlimited games): end the turn via
  // rules.giveUp and emit turn:end with guesserCorrect:false + word to BOTH
  // players (broadcast). Returns true when the giveup was applied.
  giveUp() {
    if (this.aborted || this.paused || this.state.phase !== 'playing') return false;
    const before = this.state;
    this.state = rules.giveUp(before);
    this.#onTurnEnded(before, true, 'giveup');
    return true;
  }

  // Caller-driven clock. Unlimited mode never expires (rules.tick guards it).
  tick(now = Date.now()) {
    if (this.aborted || this.paused || this.state.phase !== 'playing') return;
    const before = this.state;
    const next = rules.tick(before, now);
    if (next.round === before.round && next.phase === before.phase) return;
    this.state = next;
    this.#onTurnEnded(before, false, 'timeout');
  }

  // True while the room holds the next turn behind the round-end wait (the
  // Step 2 handlers use this to guard in-game relays during the wait).
  get waitingForNext() {
    return this.#waiting;
  }

  // Round-end wait vote (inbound round:next, wired in Step 2): only while
  // waitingForNext. Sets this player's slot; when BOTH slots are set the
  // advance timer is cleared and the next turn starts immediately.
  // Idempotent per wait; returns true when the vote was accepted.
  markRoundReady(playerIndex) {
    if (this.aborted || this.paused || !this.#waiting) return false;
    if (playerIndex !== 0 && playerIndex !== 1) return false;
    this.roundReady[playerIndex] = true;
    if (this.roundReady[0] && this.roundReady[1]) {
      this.#clearAdvanceTimer();
      this.#startTurn();
    }
    return true;
  }

  // Player disconnect: stop every timer and silence the room. No events are
  // emitted from here; later guess/tick/giveUp/markRoundReady calls are no-ops.
  abort() {
    this.aborted = true;
    this.#clearTimer();
    this.#clearAdvanceTimer();
  }

  // --- pause / resume (step 4 — additive; the handlers wire these in step 5)

  // Freeze IN PLACE (A4): the entry + this GameRoom stay in the in-memory
  // games Map; set the paused flag and clear BOTH timers. While paused the
  // in-game mutators (guess/tick/giveUp/markRoundReady) are no-ops (X4
  // fence). Emits nothing — the handlers emit `room:paused` themselves
  // (step 5). Idempotent; unused by handlers until step 5.
  pause() {
    this.paused = true;
    this.#clearTimer();
    this.#clearAdvanceTimer();
  }

  // Unfreeze (A4/X2): re-arm from the ABSOLUTE deadline preserved in state —
  // a fresh full turn window is deliberately NOT handed out (time advantage).
  // Returns 'resumed' (timer re-armed / round-end wait restarted / unlimited
  // mode has no timer), 'expired-resolved' (the past deadline was resolved as
  // a timeout via tick() and the turn-end flow ran), or 'ended' (game already
  // over or room aborted — nothing to resume).
  resume() {
    if (this.aborted || this.state.phase === 'ended') return 'ended';
    if (!this.paused) return 'resumed'; // idempotent
    this.paused = false;
    const s = this.state;
    if (this.#waiting) {
      // Paused during the round-end wait: restart it fresh — vote slots
      // cleared (a pre-pause vote does not carry into the resumed wait) and
      // the full advanceDelayMs re-armed.
      this.roundReady = [false, false];
      this.#clearAdvanceTimer();
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null;
        if (this.aborted || this.paused) return; // a fired timer survives clearTimeout
        this.#startTurn(); // auto-advance
      }, this.advanceDelayMs);
      if (typeof this.advanceTimer.unref === 'function') this.advanceTimer.unref();
      return 'resumed';
    }
    // Playing: unlimited mode keeps deadline === null — no timer to re-arm.
    if (s.timerSeconds === rules.RULES.UNLIMITED || s.deadline === null) {
      return 'resumed';
    }
    const remaining = s.deadline - Date.now();
    if (remaining <= 0) {
      // Past deadline: resolve immediately as a timeout (X2). paused was
      // cleared first so the fence does not block this tick(); the normal
      // turn-end flow runs (turn:end + round wait, or game:end when final).
      this.tick(s.deadline);
      return this.state.phase === 'ended' ? 'ended' : 'expired-resolved';
    }
    // Future deadline: re-arm the turn timer for the REMAINING ms only.
    this.#clearTimer();
    this.turnTimer = setTimeout(() => this.#onTimeout(), remaining);
    if (typeof this.turnTimer.unref === 'function') this.turnTimer.unref();
    return 'resumed';
  }
}