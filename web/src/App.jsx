// App.jsx — sync-scoped app shell (PLAN-react-mvp step 11; rooms wiring step 15).
//
// Owns EXACTLY 6 socket events (the non-game owner map): paired, room:created,
// room:error, game:left, timer:error, profile:error. Every other game:* event
// flows through game-client (A10); game:resumed is async scope (Phase C) —
// never registered here. Screen state machine: view-local 'lobby' | 'game'.
//
// URL room-code sync landed in step 15 (A8): URLSearchParams +
// history.replaceState — NO react-router, ever.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import socket from './socket.js';
import { createGameClient } from './game-client.js';
import LobbyScreen from './LobbyScreen';
import { GameScreen } from './GameScreen';

const TOAST_MS = 4000; // main.js:151 — quit toast auto-dismiss ~4s

// Deep-link room-code shape (main.js:61 — CODE_RE is module-private there, so
// duplicated): 5 chars from the unambiguous alphabet (A5).
const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;

export default function App() {
  const [view, setView] = useState('lobby'); // 'lobby' | 'game'
  const [toast, setToast] = useState(null);
  const [statusText, setStatusText] = useState(null); // room:error → lobby status (step 15)
  // round-2 FIX-join (doc 10 §3 Fix 2): creator waiting overlay — set at
  // room:created, cleared at paired/onGameLeft/Home.
  const [waitingCode, setWaitingCode] = useState(null);
  const clientRef = useRef(null);
  const toastTimerRef = useRef(null);

  // Deep-link ?room=CODE (main.js:61-63 verbatim): validate the param once at
  // mount; the one-shot auto-rejoin it queues lives in the effect below (A5).
  const [urlRoomCode] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('room');
    return param && CODE_RE.test(param) ? param : null;
  });

  const showToast = useCallback((text) => {
    setToast(text);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  // A10 lifecycle: dispose the active game client (idempotent).
  const disposeClient = useCallback(() => {
    if (clientRef.current) {
      clientRef.current.dispose();
      clientRef.current = null;
    }
  }, []);

  useEffect(() => {
    // paired → switch to the game screen.
    // A5 URL sync (main.js:92-94): `paired` carries the room code — reflect it
    // in the URL via replaceState (no history entry: back/forward never
    // re-triggers a rejoin). Player chips stay out of scope (sync scope).
    // round-2 FIX-join (doc 10 §3 Fix 1): create the client ONLY when none is
    // live. Disposing+swapping here froze the creator's GameScreen — the ref
    // mutation never re-renders, and setView('game') eager-bails out when the
    // view is already 'game'.
    const onPaired = (payload) => {
      if (payload?.code) {
        history.replaceState(null, '', `/?room=${encodeURIComponent(payload.code)}`);
      }
      if (!clientRef.current) {
        // quick-match / deep-link join / post-Home: no live client — create it.
        // The view transition (lobby→game) re-renders GameScreen with it.
        clientRef.current = createGameClient();
      }
      // Room flow: the client created at room:created is ALREADY live and its
      // core handles 'paired' (reduce.js:105-109: opponentUsername + pairedMode)
      // → notify → GameScreen re-renders. Do NOT dispose/swap here.
      setWaitingCode(null); // joiner arrived — drop the waiting overlay (Fix 2)
      setView('game');
    };

    // room:created → switch to the game screen carrying the room code (step 15):
    // same replaceState sync as paired (main.js:92-94 pattern), plus the client,
    // so the game screen mounts with its client intact (A10 invariant).
    const onRoomCreated = (payload) => {
      const code = payload?.code ?? null;
      if (code) {
        history.replaceState(null, '', `/?room=${encodeURIComponent(code)}`);
      }
      disposeClient(); // safety: never leave a stale client behind
      clientRef.current = createGameClient();
      setWaitingCode(code); // round-2 FIX-join (doc 10 §3 Fix 2): waiting overlay
      setView('game');
    };

    // game:left → opponent hit Home (transcribes main.js:144-153): dispose the
    // client, return to the lobby, and show the quit toast carrying the leaver's
    // username; auto-dismiss after ~4s. Back-to-back quits restart the timer.
    // Wording: user's exact phrasing "«username» left" (round-2 bug round,
    // user decision ~00:38) — replaces the legacy trailing sentence.
    const onGameLeft = (payload = {}) => {
      disposeClient();
      setWaitingCode(null); // round-2 FIX-join: leave the waiting state
      setView('lobby');
      showToast(`${payload?.username ?? 'Your opponent'} left`);
    };

    // timer:error → toast (legacy lobby.js ban countdown; sync scope surfaces a
    // toast instead).
    const onTimerError = () => {
      showToast('Timer error — please wait before matching again.');
    };

    // profile:error → toast (legacy lobby.js status message; sync scope toast).
    const onProfileError = () => {
      showToast('Profile error — please check your profile and retry.');
    };

    // room:error → lobby status (step 15; main.js:165-166): the rejoin attempt
    // failed. FIXED legacy text — payload {reason:'not-found'|'full'}
    // (handlers.js:1044,1068) is not differentiated in the status line,
    // mirroring the legacy handler (which ignores its payload too).
    const onRoomError = () => {
      setStatusText("Couldn't rejoin — room not found/full");
    };

    // Deep-link auto-rejoin (main.js:74-79): the FIRST 'connect' status queues
    // EXACTLY ONE room:join {code} (A5 — socket.io orders per connection, so
    // the server resolves identity before the join). socket.js is the raw
    // socket.io-client singleton → native 'connect' event (the dev coverage
    // guard only fires on incoming server packets, so this is warning-free).
    let autoJoinEmitted = false;
    const onConnect = () => {
      if (urlRoomCode && !autoJoinEmitted) {
        autoJoinEmitted = true;
        socket.emit('room:join', { code: urlRoomCode });
      }
    };

    socket.on('paired', onPaired);
    socket.on('room:created', onRoomCreated);
    socket.on('room:error', onRoomError);
    socket.on('game:left', onGameLeft);
    socket.on('timer:error', onTimerError);
    socket.on('profile:error', onProfileError);
    socket.on('connect', onConnect);

    return () => {
      socket.off('paired', onPaired);
      socket.off('room:created', onRoomCreated);
      socket.off('room:error', onRoomError);
      socket.off('game:left', onGameLeft);
      socket.off('timer:error', onTimerError);
      socket.off('profile:error', onProfileError);
      socket.off('connect', onConnect);
      clearTimeout(toastTimerRef.current);
      disposeClient(); // A10: dispose on unmount
    };
  }, [disposeClient, showToast, urlRoomCode]);

  // onQuickMatch(profile, {mode}) — same pattern: profile:set THEN match:quick
  // {mode}, in that exact order. Pairing events without a stored profile are
  // ignored by the server (handlers.js:999-1005), so both emits are required;
  // mode rides the match:quick payload (legacy lobby.js:153-163 sendProfileThen).
  const handleQuickMatch = useCallback((profile, { mode } = {}) => {
    setStatusText(null);
    socket.emit('profile:set', profile);
    socket.emit('match:quick', { mode });
  }, []);

  // onTimerChange(seconds|null): main.js has no timer wiring for the sync scope
  // (legacy timer logic lives in lobby.js) → no-op per spec.
  const handleTimerChange = useCallback(() => {}, []);

  // onCreateRoom(profile, {mode}) — LobbyScreen (step 14) owns the form; the
  // WIRE lives here (A10): profile:set THEN room:create {mode}, in that exact
  // order. A fresh attempt supersedes a stale room:error status.
  const handleCreateRoom = useCallback((profile, { mode } = {}) => {
    setStatusText(null);
    socket.emit('profile:set', profile);
    socket.emit('room:create', { mode });
  }, []);

  // onJoinRoom(profile, {code}) — same pattern: profile:set THEN room:join {code}.
  const handleJoinRoom = useCallback((profile, { code } = {}) => {
    setStatusText(null);
    socket.emit('profile:set', profile);
    socket.emit('room:join', { code });
  }, []);

  // onHome — Home button (doc 09 §2, out-of-plan user-approved): transcribes
  // legacy main.js:133-139 + Q3 disposal. Mode-agnostic: ALWAYS emit
  // game:leave (server no-ops for async — doc 09 §2.2 step 2; do not
  // "improve"). replaceState clears the ?room= deep link (A5, main.js:137).
  // disposeClient() per Q3 (user-approved). No zombie-interval replication:
  // setView('lobby') unmounts GameScreen; its effect cleanup kills the
  // countdown (spec §2.3 mapping 3).
  const handleHome = useCallback(() => {
    socket.emit('game:leave');            // main.js:134 — no payload
    history.replaceState(null, '', '/');  // main.js:137 — A5 URL clear
    disposeClient();                      // Q3: user-approved
    setWaitingCode(null);                 // round-2 FIX-join: clear waiting state
    setView('lobby');
  }, [disposeClient]);

  return (
    // Legacy page shell (public/index.html:13-16): <main> is the page wrapper;
    // the lobby section carries #screen-lobby + the h1#lobby-title and the
    // game section carries #screen-game + the h1#game-title.visually-hidden
    // (index.html:63-64) that app.css scopes (app.css:47-53, 83-87). F5
    // restored the game branch's section shell; the lobby branch (8033606)
    // is untouched.
    <main>
      {view === 'game' ? (
        <section id="screen-game" aria-labelledby="game-title">
          <h1 id="game-title" className="visually-hidden">Game</h1>
          <GameScreen client={clientRef.current} onHome={handleHome} />
          {view === 'game' && waitingCode && (
            <div className="waiting-overlay" role="status">
              <p className="waiting-title">Waiting for the other player…</p>
              <p>Room code: <strong className="waiting-code">{waitingCode}</strong></p>
              <p>Share the code — or send the link in your address bar (?room={waitingCode}).</p>
            </div>
          )}
        </section>
      ) : (
        <section id="screen-lobby" aria-labelledby="lobby-title">
          <h1 id="lobby-title">draw-by</h1>
          <LobbyScreen
            onQuickMatch={handleQuickMatch}
            onTimerChange={handleTimerChange}
            onCreateRoom={handleCreateRoom}
            onJoinRoom={handleJoinRoom}
            statusText={statusText}
          />
        </section>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}