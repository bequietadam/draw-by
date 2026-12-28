// web/src/game-client.js — core binding + mount/unmount lifecycle
// (PLAN-react-port step 5; A10).
//
// Binds the extracted game-core (shared/game-core/index.js) to the socket
// singleton (web/src/socket.js), mirroring the old client's initGame
// listener block (public/js/game.js:382-759):
//   - EXACTLY the 11 contract events from research doc 04 §1.2 (NOT the
//     game.js-only set) are registered, each forwarded 1:1 into the core's
//     single inbound dispatcher core.handle(event, payload);
//   - the core's five ports (doc 04 §2.3 — emit/feed/focusGuessInput/
//     renderSegments/now, per the core self-reference) are wired here;
//   - focusGuessInput / renderSegments are settable view-callback seams
//     (the view registers its real handlers via the returned client);
//   - feed is a small subscribeable buffer: pushFeed-style append from the
//     core (mirrors public/js/ui.js:61-68 pushFeed), views subscribe;
//   - mount() === createGameClient(): registers the 11 listeners and
//     returns the client handle; client.dispose() unregisters ALL
//     listeners (socket.off per event) so unmount leaks nothing.
//
// MODE-AGNOSTIC (reuses prior-plan step 19): all 11 events register now;
// views gate per mode in later phases.
//
// Module import is side-effect free: no listeners are registered and no
// core instance is built until createGameClient()/mount() is called.

import { createGameCore } from '@game-core';
import socket from './socket.js';

/**
 * The 11 inbound contract events (research doc 04 §1.2:47-61 — the
 * listeners registered inside the old client's initGame). NOT taken from
 * game.js's broader net.on set: the five non-game events (game:left,
 * room:created, timer:error, profile:error, plus room:error) are owned by
 * App/lobby and never reach the core (shared/game-core/index.js:166-169).
 * `paired` IS one of the 11 (confirmed by the core self-reference).
 */
export const CONTRACT_EVENTS = Object.freeze([
  'paired',
  'turn:start',
  'game:stroke',
  'game:guess',
  'room:snapshot',
  'room:updated',
  'room:paused',
  'game:resumed',
  'turn:end',
  'round:end',
  'game:end',
]);

/**
 * The feed port as a small subscribeable buffer (doc 04 §2.3:132 — the
 * core's feed call sites replace pushFeed 1:1; legacy pushFeed appended
 * one text line per call, public/js/ui.js:61-68).
 *
 * Shape:
 *   - push(text)      — append a feed line (called by the core);
 *   - subscribe(fn)   — register a line listener; returns unsubscribe;
 *   - getLines()      — full history as a fresh array (for views that
 *                       render the whole feed on mount/restore).
 */
function createFeedBuffer() {
  const lines = [];
  const subscribers = new Set();
  return {
    push(text) {
      const line = String(text ?? '');
      lines.push(line);
      // Copy first: a listener may unsubscribe mid-notify.
      for (const listener of [...subscribers]) listener(line);
    },
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('feed.subscribe(listener): listener must be a function');
      }
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    getLines() {
      return [...lines];
    },
  };
}

/**
 * Create (and mount) one game client: builds the core with the wired
 * ports, registers the 11 contract-event listeners, and returns the
 * client handle. This is the A10 mount half of the lifecycle; the
 * returned handle's dispose() is the unmount half.
 *
 * @returns {{
 *   core: object,
 *   getStableState: () => object,
 *   feed: { push: (text: string) => void,
 *           subscribe: (listener: (text: string) => void) => () => void,
 *           getLines: () => string[] },
 *   setFocusGuessHandler: (fn: (() => void) | null) => void,
 *   setRenderSegmentsHandler:
 *     (fn: ((segments: object[] | null, ctx?: object) => void) | null) => void,
 *   dispose: () => void,
 * }}
 */
export function createGameClient() {
  // --- view-callback registry (doc 04 §2.3:133-135) ---------------------
  // The core receives late-bound wrappers at creation time; the view
  // assigns the real handlers through the setters below. Optional-chained
  // so a missing handler can never crash the core.
  let focusGuessHandler = null;
  let renderSegmentsHandler = null;

  const feedBuffer = createFeedBuffer();

  const core = createGameCore({
    // The core's ONLY outbound channel (doc 04 §2.3:131).
    emit: (name, payload) => socket.emit(name, payload),
    // pushFeed-style append into the buffer; views subscribe (above).
    feed: (text) => feedBuffer.push(text),
    // Guesser focus seam (game.js:251, 463 → view focuses #guess-input).
    focusGuessInput: () => {
      focusGuessHandler?.();
    },
    // Canvas seam: array = replay, null = clear, {mode:'incremental'} =
    // draw without clearing (doc 04 §2.3:134-135; doc 05 §5 F1).
    renderSegments: (segments, ctx) => {
      renderSegmentsHandler?.(segments, ctx);
    },
    // `now` is intentionally NOT passed — the core defaults to Date.now
    // (shared/game-core/index.js:132); inject via ports if deterministic
    // tests ever need it.
  });

  // --- view-side snapshot cache (doc 08 §3 option B — fix F4) --------------
  // The core's getState() returns a FRESH deep-frozen snapshot on every call
  // (shared/game-core/index.js:139-141 — takeSnapshot rebuilds + freezes each
  // time; the core is LOCKED, so the cache lives here in the adapter).
  // useSyncExternalStore compares snapshots with Object.is and re-renders on
  // every "change": an uncached getSnapshot loops into "Maximum update depth
  // exceeded" → root unmount → blank page (doc 08 §1). This wrapper is
  // INSTANCE-SCOPED — a closure per createGameClient call: App creates /
  // disposes one client per game session, so a module-global cache would
  // leak the previous session's snapshot. Logic: JSON-compare each fresh
  // snapshot against the last returned one — equal → return the cached
  // reference (stable identity, no re-render); else store + return the fresh
  // one. Snapshots are small, deep-frozen, JSON-safe plain data, and the
  // core itself uses the same JSON compare as its change detector
  // (index.js:99-101), so the comparison is exact. `subscribe` stays the
  // core's own stable closure (index.js:148-156) — GameScreen passes it
  // through untouched.
  let cachedSnapshot = null;
  function getStableState() {
    const fresh = core.getState();
    if (cachedSnapshot !== null && JSON.stringify(fresh) === JSON.stringify(cachedSnapshot)) {
      return cachedSnapshot;
    }
    cachedSnapshot = fresh;
    return fresh;
  }

  // --- the 11 contract-event registrations (doc 04 §1.2) -----------------
  // Explicit one-per-line bindings mirroring the old client's initGame
  // block. Each listener reference is kept so dispose() removes precisely
  // its own registrations via socket.off(name, listener).
  const bound = {};

  bound.paired = (payload) => core.handle('paired', payload);
  socket.on('paired', bound.paired);

  bound['turn:start'] = (payload) => core.handle('turn:start', payload);
  socket.on('turn:start', bound['turn:start']);

  bound['game:stroke'] = (payload) => core.handle('game:stroke', payload);
  socket.on('game:stroke', bound['game:stroke']);

  bound['game:guess'] = (payload) => core.handle('game:guess', payload);
  socket.on('game:guess', bound['game:guess']);

  bound['room:snapshot'] = (payload) => core.handle('room:snapshot', payload);
  socket.on('room:snapshot', bound['room:snapshot']);

  bound['room:updated'] = (payload) => core.handle('room:updated', payload);
  socket.on('room:updated', bound['room:updated']);

  bound['room:paused'] = (payload) => core.handle('room:paused', payload);
  socket.on('room:paused', bound['room:paused']);

  bound['game:resumed'] = (payload) => core.handle('game:resumed', payload);
  socket.on('game:resumed', bound['game:resumed']);

  bound['turn:end'] = (payload) => core.handle('turn:end', payload);
  socket.on('turn:end', bound['turn:end']);

  bound['round:end'] = (payload) => core.handle('round:end', payload);
  socket.on('round:end', bound['round:end']);

  bound['game:end'] = (payload) => core.handle('game:end', payload);
  socket.on('game:end', bound['game:end']);

  /**
   * Unmount (A10): unregister ALL 11 listeners and clear the view-callback
   * slots, so unmount leaks nothing. Safe to call more than once (socket
   * .off with an already-removed listener is a no-op).
   */
  function dispose() {
    for (const name of CONTRACT_EVENTS) {
      socket.off(name, bound[name]);
    }
    focusGuessHandler = null;
    renderSegmentsHandler = null;
  }

  return {
    // The core instance: handle/getState/subscribe + the 8 guarded actions
    // (shared/game-core/index.js:191-203). The React view layer drives
    // rendering from core.subscribe(snapshot) (useSyncExternalStore, A9).
    core,
    // Cached getState wrapper for useSyncExternalStore (fix F4, doc 08 §3
    // option B): stable reference identity between real state changes,
    // fresh object on every change. The raw core.getState would loop
    // (doc 08 §1); GameScreen pairs this with core.subscribe.
    getStableState,
    feed: feedBuffer,
    setFocusGuessHandler(fn) {
      focusGuessHandler = typeof fn === 'function' ? fn : null;
    },
    setRenderSegmentsHandler(fn) {
      renderSegmentsHandler = typeof fn === 'function' ? fn : null;
    },
    dispose,
  };
}

/**
 * A10 lifecycle alias: mount() === createGameClient(). Kept as a named
 * export because the plan/goal name the lifecycle entry point mount();
 * both names refer to the same function.
 */
export const mount = createGameClient;