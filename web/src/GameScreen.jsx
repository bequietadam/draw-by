// web/src/GameScreen.jsx — PLAN-react-port step 9a (part 1a) + 9b.
// Store wiring + display elements: round / timer / role badge / chips /
// winner-marking / scores / feed markup. Step 10 appends interaction.
//
// Store wiring (A9): useSyncExternalStore over the core's own
// subscribe/getState. Handle shape per web/src/game-client.js:185-198 —
// the core instance lives at client.core (handle/getState/subscribe +
// the 8 guarded actions), so GameScreen takes the client handle as its
// `client` prop and wires the core directly. Client-only app: no server
// snapshot path, no getServerSnapshot. No event-listener registration in
// the view (A10) — the core owns inbound events; this view only reads
// state.
//
// Secrecy rule: the word renders ONLY when role === 'drawer'.
// Derived values are re-derived from the snapshot inline every render
// (research doc 04 §3.5) — never latched; no local state or memo hooks.

import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import DrawCanvas from './DrawCanvas';

export function GameScreen({ client }) {
  // A9: the core IS the store — subscribe/getState come straight off the
  // handle. Both references are stable per client (created once by
  // mount()), which useSyncExternalStore requires.
  const state = useSyncExternalStore(client.core.subscribe, client.core.getState);

  // Inline snapshot reads — recomputed EVERY render, never latched.
  // Field names per the step-9a spec (round / deadline / role / word).
  const { round, deadline, role, word } = state;

  // Timer: pure snapshot read of deadline.endsAt vs now (doc 04:225 —
  // countdown is data, the view ticks). deadline (or endsAt) null →
  // render nothing. The ticking interval is step 10's job.
  const endsAt = deadline?.endsAt ?? null;
  const remainingSec =
    endsAt != null ? Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)) : null;
  const timerText = remainingSec != null ? `${remainingSec}s` : null;

  // === step 9b (part 1b) derived values — same inline-every-render rule ===
  // Chip/winner/score fields per the core snapshot contract: players
  // [{username, score}], winnerUsername, turnToken. The feed is NOT on the
  // snapshot — it lives on the client handle as a subscribeable buffer
  // (web/src/game-client.js:50-102), consumed below.
  const { players, winnerUsername, turnToken } = state;
  const playerList = Array.isArray(players) ? players : [];

  // Feed re-render trigger: subscribe to the client's feed buffer and bump
  // a reducer counter on every push; render client.feed.getLines() at render
  // time (single source of truth — no local copy of the lines). Not
  // useSyncExternalStore: getLines() returns a fresh array each call, so
  // Object.is would never stabilize. The buffer is core-owned; the view
  // never writes feed text.
  const [, forceFeed] = useReducer((n) => n + 1, 0);
  useEffect(() => client.feed.subscribe(() => forceFeed()), [client]);

  // Winner-marking lifecycle (transcribed from the legacy turn:end handler,
  // public/js/game.js:660-694, plus the turn:start clear): chips CLEAR when
  // turnToken changes (turn:start) and MARK from winnerUsername (turn:end);
  // the mark then persists within the turn (legacy setChipWinner latched
  // until the next turn:start). Change detection uses a ref — NOT state or
  // memo hooks, and no latched display value: only the previous snapshot's
  // tokens are remembered, to detect change.
  const prevTokensRef = useRef({ turnToken: null, winnerUsername: undefined });
  const turnTokenChanged = turnToken !== prevTokensRef.current.turnToken;
  const winnerChanged = winnerUsername !== prevTokensRef.current.winnerUsername;
  prevTokensRef.current = { turnToken, winnerUsername };
  // Mark for THIS render: a turnToken change clears the mark (turn:start)
  // unless the same snapshot also changed winnerUsername (turn:end); within
  // a turn the mark persists. Tie → winnerUsername null → no chip marked
  // (legacy: higher score wins; tie → no marking, game.js:688-692).
  const markedUsername =
    turnTokenChanged && !winnerChanged ? null : winnerUsername;

  // === step 10a (part 2a) — interaction-layer state + wiring ===
  // Guess input value: VIEW-OWNED state (display text only — NOT a derived
  // flag, so it never conflicts with the inline-re-derive rule).
  const [guessValue, setGuessValue] = useState('');

  // Canvas imperative handle: DrawCanvas's useImperativeHandle exposes
  // renderSegments(segments); the core replays stored segments through it.
  const canvasRef = useRef(null);

  // Register the core's renderSegments handler against the mounted canvas
  // (game-client.js setRenderSegmentsHandler); unregister on cleanup.
  useEffect(() => {
    client.setRenderSegmentsHandler((segments) =>
      canvasRef.current?.renderSegments(segments),
    );
    return () => client.setRenderSegmentsHandler(null);
  }, [client]);

  // Guess submit: preventDefault, then MIRROR the core's guard — phase
  // 'guessing' without guessStarted → the core would reject, so return
  // WITHOUT clearing (watchlist (f): old text must survive a guard failure).
  // Empty/whitespace-only → no send. sendGuess() returns undefined, so
  // passing the mirror check IS the pass signal → clear only after it.
  function handleGuessSubmit(e) {
    e.preventDefault();
    if (state.async?.phase === 'guessing' && !state.async.guessStarted) return;
    const normalized = guessValue.trim().toLowerCase();
    if (!normalized) return;
    client.core.sendGuess(guessValue);
    setGuessValue('');
  }

  return (
    <div className="game-screen" data-testid="game-screen">
      {/* a. ROUND counter */}
      <div className="gs-round" data-testid="gs-round">
        Round {round}
      </div>

      {/* b. TIMER text — nothing rendered while deadline/endsAt is null */}
      <div className="gs-timer" data-testid="gs-timer">
        {timerText}
      </div>

      {/* c. ROLE badge — the word is DRAWER-ONLY (secrecy rule) */}
      <div className="gs-role" data-testid="gs-role">
        {role === 'drawer' ? word : null}
      </div>

      {/* d. PLAYER CHIPS — rendered from the snapshot's players (the list
             is NEVER rebuilt). Score re-derived from the snapshot every
             render (legacy wrote turn:end scores into each chip's
             .player-score span, game.js:672-682; `?? 0` default matches
             game.js:681). Winner marking per markedUsername above
             (legacy setChipWinner, game.js:686-692). */}
      <ul className="gs-players" data-testid="gs-players">
        {playerList.map((p) => (
          <li
            key={p.username}
            data-testid="gs-chip"
            data-username={p.username}
            className={
              markedUsername === p.username
                ? 'gs-chip gs-chip--winner'
                : 'gs-chip'
            }
          >
            <span className="gs-chip-name">{p.username}</span>
            <span className="gs-chip-score" data-testid="gs-chip-score">
              {p.score ?? 0}
            </span>
          </li>
        ))}
      </ul>

      {/* e. FEED — rendered from client.feed.getLines() (the buffer lives
             on the client handle, not the snapshot). Core-owned text
             (no double-write): the view never pushes/rewrites feed entries
             (legacy pushFeed, game.js:665-671 — entries arrive in the
             buffer already formatted). */}
      <ul className="gs-feed" data-testid="gs-feed">
        {client.feed.getLines().map((entry, i) => (
          <li className="gs-feed-item" data-testid="gs-feed-item" key={i}>
            {entry}
          </li>
        ))}
      </ul>

      {/* === SEAM step 10 — interaction (FILLED in 10a: canvas wiring,
             guess form, action buttons, banner + next-round) === */}

      {/* f. DRAW CANVAS — imperative mount; canDraw mirrors the game.js:112
             role guard (the core ALSO guards legality). Outbound segments
             {x,y,last,color,size} pass straight into the guarded core
             actions; inbound replay arrives via the renderSegments handler
             registered above. */}
      <DrawCanvas
        ref={canvasRef}
        canDraw={role === 'drawer'}
        onStrokeStart={(seg) => client.core.beginStroke(seg)}
        onStrokeMove={(seg) => client.core.moveStroke(seg)}
        onStrokeEnd={() => client.core.endStroke()}
      />

      {/* g. GUESS FORM — rendered only when the snapshot says
             guessFormVisible; input gated by guessInputEnabled (both
             re-derived EVERY render, never latched). Value is view-owned
             (guessValue above); submit mirrors the core guard before
             sending — see handleGuessSubmit. */}
      {state.guessFormVisible ? (
        <form
          className="gs-guess-form"
          data-testid="gs-guess-form"
          onSubmit={handleGuessSubmit}
        >
          <input
            type="text"
            data-testid="gs-guess-input"
            value={guessValue}
            onChange={(e) => setGuessValue(e.target.value)}
            disabled={!state.guessInputEnabled}
            autoComplete="off"
          />
          <button type="submit" data-testid="gs-guess-send">
            Send
          </button>
        </form>
      ) : null}

      {/* h. ACTION BUTTONS — visibility re-derived from the snapshot flags
             every render (showStartRoundBtn / showSubmitBtn / showGiveup);
             never latched. Each onClick delegates to the guarded core
             action (the core re-guards and notifies the snapshot). */}
      <div className="gs-actions" data-testid="gs-actions">
        {state.showStartRoundBtn ? (
          <button
            type="button"
            data-testid="gs-start-round"
            onClick={() => client.core.startRound()}
          >
            Start round
          </button>
        ) : null}
        {state.showSubmitBtn ? (
          <button
            type="button"
            data-testid="gs-submit"
            onClick={() => client.core.submitDrawing()}
          >
            Submit
          </button>
        ) : null}
        {state.showGiveup ? (
          <button
            type="button"
            data-testid="gs-giveup"
            onClick={() => client.core.giveUp()}
          >
            Give up
          </button>
        ) : null}
      </div>

      {/* i. BANNER + NEXT-ROUND — banner text renders while the snapshot
             banner is non-null. Next-round button visible ONLY when
             banner.kind === 'round' ('final' → none); disabled + 'Waiting…'
             while nextRoundVotePending (re-derived every render). */}
      {state.banner ? (
        <div className="gs-banner" data-testid="gs-banner">
          {state.banner.text}
        </div>
      ) : null}
      {state.banner?.kind === 'round' ? (
        <button
          type="button"
          data-testid="gs-next-round"
          disabled={state.nextRoundVotePending}
          onClick={() => client.core.voteNextRound()}
        >
          {state.nextRoundVotePending ? 'Waiting…' : 'Next round'}
        </button>
      ) : null}
    </div>
  );
}