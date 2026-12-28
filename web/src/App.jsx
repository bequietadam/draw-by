// App.jsx — sync-scoped app shell (PLAN-react-mvp step 11).
//
// Owns EXACTLY 5 socket events (the non-game owner map): paired, room:created,
// game:left, timer:error, profile:error. Every other game:* event flows through
// game-client (A10); game:resumed is async scope (Phase C) — never registered here.
// Screen state machine: view-local 'lobby' | 'game'.
//
// Deferred (NOT this step): URL room-code sync + react-router (A8) land in
// Phase B step 15.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import socket from './socket.js';
import { createGameClient } from './game-client.js';
import LobbyScreen from './LobbyScreen';
import { GameScreen } from './GameScreen';

const TOAST_MS = 4000; // main.js:151 — quit toast auto-dismiss ~4s

export default function App() {
  const [view, setView] = useState('lobby'); // 'lobby' | 'game'
  const [toast, setToast] = useState(null);
  const clientRef = useRef(null);
  const toastTimerRef = useRef(null);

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
    // paired → create the game client and switch to the game screen.
    // (URL sync + player chips are deferred/out of scope here.)
    const onPaired = () => {
      disposeClient(); // safety: never leave a stale client behind
      clientRef.current = createGameClient();
      setView('game');
    };

    // room:created → no-op placeholder (Phase B step 15 surfaces the room code).
    const onRoomCreated = () => {};

    // game:left → opponent hit Home (transcribes main.js:144-153): dispose the
    // client, return to the lobby, and show the quit toast carrying the leaver's
    // username; auto-dismiss after ~4s. Back-to-back quits restart the timer.
    const onGameLeft = (payload = {}) => {
      disposeClient();
      setView('lobby');
      showToast(`${payload?.username ?? 'Your opponent'} left the game.`);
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

    socket.on('paired', onPaired);
    socket.on('room:created', onRoomCreated);
    socket.on('game:left', onGameLeft);
    socket.on('timer:error', onTimerError);
    socket.on('profile:error', onProfileError);

    return () => {
      socket.off('paired', onPaired);
      socket.off('room:created', onRoomCreated);
      socket.off('game:left', onGameLeft);
      socket.off('timer:error', onTimerError);
      socket.off('profile:error', onProfileError);
      clearTimeout(toastTimerRef.current);
      disposeClient(); // A10: dispose on unmount
    };
  }, [disposeClient, showToast]);

  // onQuickMatch: LobbyScreen already emits profile:set + match:quick internally;
  // the App-side handler is a no-op placeholder.
  const handleQuickMatch = useCallback(() => {}, []);

  // onTimerChange(seconds|null): main.js has no timer wiring for the sync scope
  // (legacy timer logic lives in lobby.js) → no-op per spec.
  const handleTimerChange = useCallback(() => {}, []);

  return (
    <div className="app-root">
      {view === 'game' ? (
        <GameScreen client={clientRef.current} />
      ) : (
        <LobbyScreen
          onQuickMatch={handleQuickMatch}
          onTimerChange={handleTimerChange}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}