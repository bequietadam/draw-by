// web/src/GameScreen.jsx — PLAN-react-port step 9a (part 1a).
// SKELETON ONLY: store wiring + three display elements (round / timer /
// role badge). NO chips / winner-marking / scores / feed markup yet —
// step 9b APPENDS those to this file; step 10 appends interaction.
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

import { useSyncExternalStore, useRef } from 'react';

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
  // [{username, score}], winnerUsername, turnToken; feed buffer (core owns
  // the text — the view never writes feed entries).
  const { players, winnerUsername, turnToken, feed } = state;
  const playerList = Array.isArray(players) ? players : [];
  const feedEntries = Array.isArray(feed) ? feed : [];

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

      {/* e. FEED — rendered from the snapshot's feed buffer. Core owns the
             text (no double-write): the view never pushes/rewrites feed
             entries (legacy pushFeed, game.js:665-671 — entries arrive in
             the buffer already formatted). */}
      <ul className="gs-feed" data-testid="gs-feed">
        {feedEntries.map((entry, i) => (
          <li className="gs-feed-item" data-testid="gs-feed-item" key={i}>
            {entry}
          </li>
        ))}
      </ul>

      {/* === SEAM step 10 — interaction (guess input, buttons, canvas
             wiring) is appended HERE (markup intentionally not stubbed) === */}
    </div>
  );
}