/**
 * shared/game-core/reduce.js — pure-JS core reducer (PLAN-react-port step 8).
 *
 * applyEvent(state, event, payload, ports, now) covers ALL 11 contract
 * inbound events (doc 04 §1.2) as pure reduction over the step-7 state
 * object (state.js). It MUTATES `state` in place and returns it — the
 * core's single reducer; step 10's createGameCore wraps it in the
 * handle/subscribe/snapshot surface.
 *
 * Ports used inside reduction (doc 04 §2.3):
 *   - feed(text)               — the pushFeed replacement
 *   - focusGuessInput()        — guessInput.focus() (risk 2, UX-critical)
 *   - renderSegments(segs, ctx) — array, no tag = replay through the view's
 *                                renderer (replaySegments clears first —
 *                                pixel-identical); array + {mode:
 *                                'incremental'} = draw segments WITHOUT
 *                                clearing (game:stroke, doc 05 §5 F1);
 *                                null = canvas wipe (turn:start clearRect,
 *                                game.js:419).
 * `emit` is NEVER called from reduction — inbound handlers never emit
 * (verified against game.js:382-759; the only side effects are the three
 * ports above plus DOM writes the view re-derives from the snapshot).
 *
 * `now` = the client receive time (Date.now() at dispatch): captured as
 * `turnStartedAt` whenever a countdown starts (timer fraction denominator,
 * deriveDeadline). The core NEVER owns a timer — countdown is data.
 *
 * RISK 8 (doc 04 §6): the turn:start reduction is ONE ordered sequence in
 * a single switch case — async reset → chip reset → canvas wipe → role
 * assign → gate/button sync AFTER role (15d, via deriveFlags on the
 * post-swap state) → waiting note → badge/focus → countdown → giveup.
 * Never split across per-listener closures (risk 1 — the 15d bug class).
 *
 * Pure ESM: ZERO imports, zero DOM/React/socket references; importable
 * under plain Node (doc 04 §5.1).
 */

/**
 * scoreLine (game.js:345) — the turn:end banner's "alice 2 – bob 5" join.
 * Entry format + ' – ' separator mirror the final-branch inline formatting
 * (game.js:697). NOTE: the original body sat outside step 8's read window
 * (game.js:382-759) — steps 12/13 (read window game.js:340-367 + the
 * stub-diff goldens) verify it byte-for-byte.
 */
function scoreLine(score) {
  if (!Array.isArray(score)) return '';
  return score.map((e) => `${e?.username ?? '?'} ${e?.points ?? 0}`).join(' – ');
}

/**
 * startCountdown (game.js:191-206) — countdown as DATA: the absolute
 * deadline plus the receive-time capture for the timer fraction. The view
 * owns the ticking interval; `state.countdown` stays an opaque null slot
 * (state.js — the core never sets it).
 */
function startCountdown(state, now, endsAt) {
  state.turnEndsAt = endsAt;
  state.turnStartedAt = now;
}

/**
 * stopCountdown — clear the deadline data (∞ display; the view stops its
 * interval and renders ∞ via setTimer).
 */
function stopCountdown(state) {
  state.turnEndsAt = null;
  state.turnStartedAt = null;
}

/**
 * resetAsyncState (game.js:328-336, called by game:end) — clear the async
 * snapshot/guess state on game over. Field set per state.js's async
 * inventory; mirrors the turn:start async reset's fields (game.js:402-413)
 * with null/false targets.
 */
function resetAsyncState(state) {
  state.asyncPhase = null;
  state.guessStarted = false;
  state.asyncEndsAt = null;
  state.pendingReplaySegments = null;
}

/**
 * The core's single reducer. MUTATES and returns `state`.
 *
 * @param {object} state    step-7 core state (createState())
 * @param {string} event    one of the 11 contract events (doc 04 §1.2);
 *                          anything else is a no-op (the screen's other
 *                          events — game:left, room:created, timer:error,
 *                          profile:error — are owned by main.js/App and
 *                          never reach the core)
 * @param {object} payload  the wire payload (wire contract frozen)
 * @param {object} ports    { feed?, focusGuessInput?, renderSegments? }
 * @param {number} now      client receive time (ms epoch)
 * @returns {object} the same (mutated) state object
 */
export function applyEvent(state, event, payload, ports, now) {
  const p = payload ?? {};
  const { feed, focusGuessInput, renderSegments } = ports || {};

  switch (event) {
    // ---- paired (game.js:382-385) -----------------------------------------
    // Captures the match's async awareness; the lobby→game screen switch
    // itself is owned by main.js/App (owner map main.js:7-28), not the core.
    case 'paired': {
      if (p.opponent?.username) state.opponentUsername = p.opponent.username;
      if (p.mode === 'async' || p.mode === 'sync') state.pairedMode = p.mode;
      break;
    }

    // ---- turn:start (game.js:387-474) — RISK 8: ONE ORDERED SEQUENCE ------
    case 'turn:start': {
      // 1. hideRoundBanner() (game.js:388) — the new turn clears the banner.
      state.banner = null;
      // §3.4 item 2: a targeted turn:start supersedes a local seal.
      state.locallySealed = false;
      // Optimistic round:next wait is over — the new round supersedes it
      // (§3.4 item 3 / risk 4: the view re-derives, never latches).
      state.nextRoundVotePending = false;
      // 2. Step 15c: snapshot async awareness BEFORE the reset branch —
      // asyncPhase !== null means this game already carried async state
      // (a prior seal's room:updated, or a room:snapshot). Sync games keep
      // asyncPhase null forever, so the 15c note can NEVER fire there.
      const wasAsync = state.asyncPhase !== null;
      // 3. Async reset (steps 11b/17): a new round supersedes any
      // sealed/waiting guessing state — async rounds resolve via targeted
      // turn:start copies (they never emit turn:end). BOTH signals kept
      // (risk 5): the branch fires on asyncPhase !== null (mid-game async,
      // including the removed-conversion race net) OR pairedMode ===
      // 'async' (a FRESH async game's round 1, where asyncPhase is still
      // null — 15c2 coverage). Sync games (neither signal) are untouched.
      if (state.asyncPhase !== null || state.pairedMode === 'async') {
        state.asyncPhase = 'drawing';
        state.guessStarted = false;
        state.asyncEndsAt = null;
        // 16a: a superseded round's stored replay must not leak into the
        // next round's ack.
        state.pendingReplaySegments = null;
      }
      // 4. Chip reset (risk 3 / polish step 2, game.js:414-416): clear the
      // previous round's winner marking — chips are reused, never rebuilt.
      // STATE, not DOM: the view re-applies it from the snapshot; the
      // turnToken bump is the per-turn reset signal (A12).
      state.winnerUsername = null;
      state.turnToken += 1;
      // 5. Canvas wipe (assumption 4, game.js:417-419): the banner period
      // is the screenshot window — wipe the old drawing when the new round
      // starts (symmetric on both clients). renderSegments(null) = clear.
      renderSegments?.(null);
      // 6. Role assign (game.js:420-423). Step 15d: the gate/button sync
      // MUST happen AFTER this — an async seat swap (round:next → fresh
      // turn:start) would compute visibility with the STALE pre-swap role.
      state.role = p.role ?? null;
      // Word secrecy (doc 04 §2.1): currentWord is set ONLY on drawer paths.
      state.currentWord = state.role === 'drawer' ? (p.word ?? null) : null;
      state.round = p.round ?? 1;
      state.status = 'in-round';
      // 7. Gate/button sync AFTER role (15d, game.js:424-438) — the core
      // stores NO button visibility: deriveFlags() re-derives all five
      // flags + the gate from the post-swap state (risk 1: the 15d bug
      // class dies with per-listener closures). setRole/setRound DOM writes
      // are view-owned renders of role/round.
      // 8. Step 15c/15c2 (game.js:439-458): ASYNC-ONLY waiting note for the
      // GUESSER — while the opponent (drawer) is drawing, the guesser's
      // canvas stays blank (async games relay NO live strokes; the
      // recording arrives only at seal), so name WHO they are waiting for.
      // Gate: async-per-paired-mode + role 'guesser'. wasAsync is KEPT as
      // an OR-fallback, deliberately NOT redundant: the removed sync→async
      // conversion left a defensive race net — paired can carry 'sync'
      // while the game runs async, and only asyncPhase reveals it.
      if (state.role === 'guesser' && (state.pairedMode === 'async' || wasAsync)) {
        feed?.(`Waiting for ${state.opponentUsername ?? 'the other player'}'s drawing…`);
      }
      // 9. Badge/focus (game.js:459-464) — the drawer is the only one who
      // ever sees the word (badge renders from currentWord — view-owned);
      // everyone else gets guesser focus (risk 2: UX-critical keyboard
      // flow, invisible to state → the port).
      if (state.role === 'drawer') {
        // roleBadge.textContent = `Draw: ${p.word}` — view renders from state.
      } else {
        focusGuessInput?.();
      }
      // 10. Countdown (game.js:465-472) — data, not a timer.
      if (p.endsAt === null || p.endsAt === undefined) {
        // unlimited: no countdown bar, ∞ display (ui.setTimer handles it).
        stopCountdown(state);
      } else {
        startCountdown(state, now, p.endsAt); // startCountdown sets turnEndsAt
      }
      // 11. Giveup sync (game.js:473) — derived: showGiveup = drawer &&
      // endsAt === null && !paused. Nothing to store.
      break;
    }

    // ---- game:stroke (game.js:476-478) ------------------------------------
    // renderStroke(payload) — ONE stroke, drawn INCREMENTALLY. The core
    // forwards the segment data through the render port (doc 04 §4: core
    // knows data, view owns mechanics). The view must render it WITHOUT
    // clearing per stroke (renderStroke semantics) — the step-13 stub-diff
    // ctx log is the proof. Payload is a single segment or an array; the
    // {mode:'incremental'} tag (doc 05 §5 F1) marks stroke-context so the
    // view renders renderStroke per segment WITHOUT clearing.
    case 'game:stroke': {
      renderSegments?.(Array.isArray(p) ? p : [p], { mode: 'incremental' });
      break;
    }

    // ---- game:guess (game.js:480-483) -------------------------------------
    // Feed line + ✅ mark — no state change.
    case 'game:guess': {
      const mark = p.correct ? ' ✅' : '';
      feed?.(`${p.username ?? '?'}: ${p.text ?? ''}${mark}`);
      break;
    }

    // ---- room:snapshot (game.js:493-546) — async-only reconnect restore ---
    // Live sync games never get a snapshot. Replays the stored current-round
    // recording (stash-or-render, 16a), restores role/round/word (word
    // drawer-only), countdown per phase. Field names: the snapshot carries
    // `deadline` while room:updated carries guesserView's `endsAt` — accept
    // both; `guessStarted` is absent on snapshots (treated as false). Word
    // secrecy (doc 01 §4.5): the word is NEVER read on the guesser path.
    case 'room:snapshot': {
      if (!p || p.mode !== 'async') return state; // safety: async records only
      // 15c2: the guard above proves this snapshot is async-only (the
      // reconnect path) — feed the waiting-note gate's async flag.
      state.pairedMode = 'async';
      // §3.4 item 2: a targeted room:snapshot clears the local seal.
      state.locallySealed = false;
      state.asyncPhase = typeof p.phase === 'string' ? p.phase : null;
      state.guessStarted = p.guessStarted === true;
      state.asyncEndsAt = typeof p.endsAt === 'number' ? p.endsAt
        : (typeof p.deadline === 'number' ? p.deadline : null);
      if (p.role === 'drawer' || p.role === 'guesser') state.role = p.role;
      state.round = p.round ?? 1;
      state.status = 'in-round';
      state.currentWord = state.role === 'drawer' && typeof p.word === 'string'
        ? p.word
        : null;
      // Drawer badge: view renders from currentWord — no core action.
      // 16a / doc 04 §3.2 — stash-vs-render: a sealed-but-NOT-started
      // guessing snapshot must NOT render the drawing (the guesser only
      // gets the Start-round button); the segments are STORED for that
      // click's ack (which carries no segments). Every other case replays
      // immediately through the SAME renderer (drawer resume mid-draw,
      // in-progress guessing round).
      const guessingNotStarted = state.asyncPhase === 'guessing'
        && !state.guessStarted && state.asyncEndsAt === null;
      if (Array.isArray(p.segments)) {
        if (guessingNotStarted) state.pendingReplaySegments = p.segments;
        else renderSegments?.(p.segments);
      }
      if (state.asyncPhase === 'drawing') {
        // Drawer resume: continue drawing under the preserved wall-clock
        // deadline (null = unlimited → no countdown, give-up available).
        if (typeof state.asyncEndsAt === 'number') startCountdown(state, now, state.asyncEndsAt);
        else stopCountdown(state);
        if (state.role === 'guesser') feed?.('Drawing in progress — watch the canvas.');
      } else if (state.asyncPhase === 'guessing') {
        // "Your turn — watch and guess" + the D-4 gate/button. The
        // countdown runs only once the guess timer started (endsAt non-null
        // ⇒ started + timed).
        feed?.('Your turn — watch and guess.');
        if (state.guessStarted && typeof state.asyncEndsAt === 'number') {
          startCountdown(state, now, state.asyncEndsAt);
          const left = Math.max(0, Math.ceil((state.asyncEndsAt - now) / 1000));
          feed?.(`Guess time: ${left}s.`);
        } else {
          stopCountdown(state);
        }
      }
      // syncStartRoundBtn/syncSubmitBtn/syncGuessGate (game.js:543-545) —
      // derived flags, nothing to store.
      break;
    }

    // ---- room:updated (game.js:552-595) — async guesser notifies ----------
    // Two shapes (handlers.js): seal → {phase:'guessing', ...guesserView,
    // segments}; startRound → guesserView {round, wordLength, score,
    // endsAt, guessStarted} (no phase field). Drives the D-4 countdown +
    // button + gate.
    case 'room:updated': {
      if (!p) return state;
      // Step 18b: drawer notification — guesser started the round.
      if (p.drawerNotify) {
        const name = p.username ?? 'The other player';
        feed?.(`${name} is guessing…`);
        return state;
      }
      const isGuessNotify = p.phase === 'guessing'
        || typeof p.guessStarted === 'boolean';
      if (!isGuessNotify) return state; // not an async guesser notify — ignore
      if (typeof p.phase === 'string') state.asyncPhase = p.phase;
      if (typeof p.guessStarted === 'boolean') state.guessStarted = p.guessStarted;
      if ('endsAt' in p) {
        state.asyncEndsAt = typeof p.endsAt === 'number' ? p.endsAt : null;
      }
      if (typeof p.round === 'number') state.round = p.round;
      // 16a / doc 04 §3.2 — the TWO-PHASE COMMIT: the seal carries the
      // just-finalized recording — it must NOT render yet (the guesser
      // only gets the Start-round button), so STORE it; the startRound ack
      // ({guessStarted, endsAt}, NO segments) is the trigger to replay the
      // stored recording through the SAME renderer, then clear the stash.
      // A post-start notify that carries segments (defensive) replays
      // immediately while keeping the stash (game.js:573-575 verbatim).
      if (Array.isArray(p.segments)) {
        state.pendingReplaySegments = p.segments;
        if (state.guessStarted) renderSegments?.(p.segments);
      } else if (state.guessStarted && state.pendingReplaySegments) {
        renderSegments?.(state.pendingReplaySegments);
        state.pendingReplaySegments = null;
      }
      if (state.asyncPhase === 'guessing') {
        if (state.guessStarted && typeof state.asyncEndsAt === 'number') {
          // countdown driven by endsAt (D-4) — ack-driven, no timer duplication.
          startCountdown(state, now, state.asyncEndsAt);
        } else {
          stopCountdown(state);
        }
        if (state.guessStarted) feed?.('Round started — guess!');
      }
      // syncStartRoundBtn/syncSubmitBtn/syncGuessGate (game.js:592-594) —
      // derived flags, nothing to store.
      break;
    }

    // ---- room:paused (game.js:603-610) — sync freeze ----------------------
    // Server → the REMAINING player when the sync counterpart disconnects
    // (X1): feed note, countdown stopped + timer cleared (∞ display),
    // inputs disabled. The canvas is left as-is (the server rejects
    // game:draw/game:guess while paused — X4; the resume replay rebuilds
    // the drawing from the cumulative `:rec` recording).
    case 'room:paused': {
      feed?.(`Paused — ${p.username ?? 'the other player'} disconnected…`);
      stopCountdown(state); // turnEndsAt=null + timer cleared (game.js:605-607)
      // §3.4 item 4: the explicit paused flag — deriveFlags disables the
      // guess input (guessInputEnabled) and hides giveup (showGiveup) on
      // EVERY snapshot (risk 4: re-derived, never latched). The old code's
      // direct giveupBtn.disabled=true is view-owned rendering (note: the
      // old pause keeps giveup VISIBLE+DISABLED — step 12/13 must match).
      state.paused = true;
      state.status = 'paused';
      break;
    }

    // ---- game:resumed (game.js:618-658) — sync resume, BOTH players -------
    // {code, waiting, round, turns, wordLength, endsAt, segments, word?} —
    // `word` ONLY on the drawer's copy (turn:start word-secrecy
    // discipline); `segments` = the cumulative `:rec` recording (both
    // copies). `role` is NOT in the payload — the local role is unchanged
    // across a pause (turns never advance while frozen).
    case 'game:resumed': {
      // Re-enable everything room:paused froze — ROLE-AWARE (step 15b)
      // comes free from the derivation: a resumed drawer's answer field
      // stays disabled (guessInputEnabled requires role !== 'drawer');
      // giveup re-enables via showGiveup.
      state.paused = false;
      if (p.waiting === true) {
        // Round-end wait: the turn already ended — no countdown. The
        // Next-round button re-shows from the surviving banner (kind
        // 'round', set by the non-final turn:end — the old handler also
        // leaves the banner untouched here, game.js:626-634).
        state.status = 'in-round';
        feed?.('Resumed — waiting for the next round.');
        return state;
      }
      // Mid-game resume: restore round/role, word (drawer-only), canvas,
      // timer. setRole DOM write — view-owned render of the local role.
      if (typeof p.round === 'number') state.round = p.round;
      state.status = 'in-round';
      // Word secrecy: payload.word exists ONLY on the drawer's copy — read
      // it only when the LOCAL role is drawer (never on the guesser path).
      if (state.role === 'drawer' && typeof p.word === 'string') {
        state.currentWord = p.word;
        // roleBadge.textContent — view renders from currentWord.
      }
      // Canvas restore: the cumulative recording replays through the SAME
      // renderer (renderSegments clears first — pixel-identical).
      if (Array.isArray(p.segments)) renderSegments?.(p.segments);
      if (typeof p.endsAt === 'number') {
        startCountdown(state, now, p.endsAt); // absolute deadline (X2)
      } else {
        // unlimited: no countdown bar, ∞ display (same shape as turn:start).
        stopCountdown(state);
      }
      // syncGiveup (game.js:656) — derived.
      feed?.('Resumed — game on.');
      break;
    }

    // ---- turn:end (game.js:660-725) — sync turn resolution ----------------
    case 'turn:end': {
      stopCountdown(state); // game.js:661-662
      state.currentWord = null; // game.js:663
      // game.js:664 hides the giveup button — the turn is over, nothing to
      // give up. NOTE: showGiveup is DERIVED (drawer && endsAt === null &&
      // !paused) and this handler nulls endsAt, so a pure re-derivation
      // would re-show it for an unlimited-turn drawer — step 12/13 must
      // keep the event-driven hide (see CONTEXT-react-port.md step 8 note).
      if (p.guesserCorrect) {
        feed?.(`${p.guesserUsername ?? 'Someone'} guessed it! ✅`);
      } else {
        feed?.('No one guessed it this turn.');
      }
      // giveup reveal (step 15b): word is broadcast to BOTH players.
      if (p.word) feed?.(`The word was: ${p.word}`);
      // H4 (header-additions): feed turn:end's score into the core roster.
      // The old code matched chips by dataset.username and SILENTLY SKIPPED
      // chips it couldn't match — a DOM-specific guard; the core roster
      // UPSERTS so scores are never lost (A12 requires complete players/
      // scores in the snapshot; step 10/12 seed the roster from pairing).
      for (const e of p.score ?? []) {
        if (!e || !e.username) continue;
        let player = state.players.find((pl) => pl.username === e.username);
        if (!player) {
          player = { username: e.username, score: 0 };
          state.players.push(player);
        }
        player.score = e.points ?? 0;
      }
      // Round-flow (step 4) + polish step 7 (assumption 4): won/lost banner
      // with the running score on non-final turns; on the FINAL turn the
      // banner shows the final score and stays visible until Home. The
      // banner is STATE: { kind, text, winnerUsername } — the view renders
      // it; kind 'round' also drives the Next-round button's visibility
      // (hidden on 'final'; game:resumed-waiting relies on its survival).
      if (p.final) {
        const [a, b] = Array.isArray(p.score) ? p.score : [];
        // Winner marking (user item 1): higher score wins; tie → no marking.
        const winner = a && b && a.points !== b.points
          ? (a.points > b.points ? a.username : b.username)
          : null;
        state.winnerUsername = winner;
        let text;
        if (a && b && a.points === b.points) {
          text = `Game over — it's a tie: ${a.points} – ${b.points}!`;
        } else {
          text = `Game over — Final: ${a?.username ?? '?'} ${a?.points ?? 0} – ${b?.username ?? '?'} ${b?.points ?? 0}`;
        }
        state.banner = { kind: 'final', text, winnerUsername: winner };
        state.status = 'game-over';
      } else {
        // Winner marking (user item 1): the guesser wins the round when
        // correct; otherwise clear (timeout/giveup → nobody wins).
        const winner = p.guesserCorrect ? (p.guesserUsername ?? null) : null;
        state.winnerUsername = winner;
        let text;
        if (p.guesserCorrect) {
          text = `Round won — ${p.guesserUsername ?? 'someone'} guessed it!`;
        } else if (p.reason === 'timeout') {
          text = 'Round lost — time ran out!';
        } else {
          // giveup — word also stays in the feed above.
          text = `Round lost — the word was: ${p.word}`;
        }
        if (p.points > 0) text += ` +${p.points} pts`;
        text += ` — Score: ${scoreLine(p.score)}`;
        state.banner = { kind: 'round', text, winnerUsername: winner };
      }
      break;
    }

    // ---- round:end (game.js:737-746) — ASYNC-only feed note (15f) ---------
    // The async resolution paths (game:guess correct branch / sweepResolve
    // timeout) broadcast round:end {reason, word, guesserUsername?} to BOTH
    // players BEFORE the next turn:start copies (or the final game:end).
    // FEED-ONLY via the existing pushFeed pattern: no timers, NO banner/
    // button side effects — async advances automatically, so the sync
    // turn:end round-banner / Next-round flow stays sync-only. GATING:
    // none needed — sync games NEVER receive this event.
    case 'round:end': {
      const word = typeof p.word === 'string' ? p.word : null;
      if (p.reason === 'correct') {
        feed?.(
          `Round over — ${p.guesserUsername ?? 'Someone'} guessed it!${word ? ` The word was ${word}` : ''}`
        );
      } else {
        feed?.(`Round over — time's up.${word ? ` The word was ${word}` : ''}`);
      }
      break;
    }

    // ---- game:end (game.js:748-759) — game over, both modes ---------------
    case 'game:end': {
      stopCountdown(state); // game.js:749
      state.role = null; // game.js:750
      state.currentWord = null; // game.js:752
      resetAsyncState(state); // 11b: clear snapshot/guess state (game over)
      // giveupBtn.hidden = true (game.js:754) — derived: role=null makes
      // showGiveup false on the next snapshot.
      state.status = 'game-over';
      // polish step 7 (assumption 4): NO banner clear here — the final-score
      // banner set on the final turn:end stays visible until Home.
      feed?.(`Game over — ${p.turnsPlayed ?? '?'} turns played.`);
      // onGameEnd() (game.js:758) — the old callback has no port in the
      // reducer's contract; it surfaces as the status transition to
      // 'game-over' (step 10's createGameCore watches the snapshot).
      break;
    }

    default:
      // Not one of the 11 contract events — no-op (defensive).
      break;
  }
  return state;
}