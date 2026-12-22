// main.js — wiring (PLAN step 17)
// Imports every client module, starts the connection, and guarantees full
// coverage of the locked server→client contract: each event below is owned by
// exactly one module (lobby.js or game.js), and the onAny guard warns when a
// server event arrives that is NOT in the contract.
//
// Event → owner map:
//   paired        → lobby.js  (hook onPaired → screen switch + player chips)
//   room:created  → lobby.js  (hook onRoomCreated → show the room code)
//   timer:error   → lobby.js  (ban countdown; selector disabled until expiry)
//   profile:error → lobby.js  (status message)
//   turn:start    → game.js   (role UI, drawer word, countdown or ∞)
//   game:stroke   → game.js   (render remote/local stroke segments)
//   game:guess    → game.js   (feed line, ✅ on correct)
//   turn:end      → game.js   (feed + giveup word reveal to both)
//   game:end      → game.js   (feed + final-score banner stays until Home)
//   game:left     → main.js   (back to lobby + quit toast)

import { createNet } from './net.js';
import { showScreen, setPlayer, pushFeed } from './ui.js';
import { initLobby } from './lobby.js';
import { initGame } from './game.js';
import { downloadScreenshot } from './screenshot.js';

const CONTRACT_EVENTS = new Set([
  'paired', 'room:created', 'turn:start', 'game:stroke', 'game:guess',
  'turn:end', 'game:end', 'timer:error', 'profile:error', 'game:left',
]);

// Module-scope handle for the quit-notice toast timer (step 11): back-to-back
// quits clear the previous timeout so the toast timer restarts.
let quitNoticeTimer = null;

function boot() {
  const net = createNet({
    onStatus(state, detail) {
      if (state === 'disconnected') {
        pushFeed('Connection lost — trying to reconnect…');
      } else if (state === 'error') {
        console.warn('[draw-by] socket error:', detail);
      }
    },
  });

  let lastPair = null; // {you, opponent} from the latest paired payload

  initLobby(net, {
    onPaired(payload) {
      lastPair = payload ?? null;
      showScreen('screen-game');
      setPlayer('you', payload?.you);
      setPlayer('opponent', payload?.opponent);
      pushFeed(`Matched with ${payload?.opponent?.username ?? 'a player'}!`);
    },
    onRoomCreated() {
      // lobby.js already surfaced the code in #room-code; wait for `paired`.
    },
  });

  const game = initGame(net, {
    // NO-OP (PLAN-polish step 7b / assumption 4): the final-score banner rendered
    // by game.js on the final `turn:end` stays on the game screen until the user
    // clicks Home (Home already emits `game:leave` + switches screens, above).
    onGameEnd() {},
  });

  // Screenshot hook: composite word (drawer) + both players (flags per contract).
  document.getElementById('screenshot-btn')?.addEventListener('click', () => {
    downloadScreenshot({
      canvas: document.getElementById('canvas'),
      word: game.word ?? null,
      players: lastPair ? [lastPair.you, lastPair.opponent].filter(Boolean) : [],
    });
  });

  // Home button: leave the current game and return to the lobby. The leaver
  // STAYS CONNECTED (same socket) and can re-match immediately — assumption 7;
  // the server aborts the room and emits game:left to the opponent.
  document.getElementById('home-btn')?.addEventListener('click', () => {
    net.emit('game:leave');
    showScreen('screen-lobby');
  });

  // Opponent hit Home → return to the lobby too (leaver-side is above) and
  // surface the quit toast (PLAN-polish step 11 / assumption 1): the leaver's
  // username rides the `game:left` payload; auto-dismiss after ~4s.
  net.on('game:left', (payload = {}) => {
    showScreen('screen-lobby');
    const notice = document.getElementById('quit-notice');
    if (notice) {
      notice.textContent = `${payload?.username ?? 'Your opponent'} left the game.`;
      notice.hidden = false;
      clearTimeout(quitNoticeTimer);
      quitNoticeTimer = setTimeout(() => { notice.hidden = true; }, 4000);
    }
  });

  // Coverage guard: anything outside the contract is surfaced, never swallowed.
  net.socket.onAny?.((event) => {
    if (!CONTRACT_EVENTS.has(event)) {
      console.warn('[draw-by] unhandled server event:', event);
    }
  });
}

// Module scripts are deferred (DOM ready at execution), but guard anyway.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}