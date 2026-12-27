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

import { useSyncExternalStore } from 'react';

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

      {/* === SEAM step 9b — chips / winner-marking / scores / feed are
             appended HERE (markup intentionally not stubbed) === */}

      {/* === SEAM step 10 — interaction (guess input, buttons, canvas
             wiring) is appended HERE (markup intentionally not stubbed) === */}
    </div>
  );
}