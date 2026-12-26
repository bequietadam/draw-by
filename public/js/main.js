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
//   room:snapshot → main.js   (async-play step 12: lobby "game waiting" badge —
//                     pending async game + turn status; game.js owns the
//                     game-screen replay/restore on the same event)
//   room:updated  → game.js   (guesser async notifies) + main.js (badge status
//                     refresh WHILE the badge is already visible — never shows it)
//   room:paused   → game.js   (game-modes step 11: freeze the paused game UI)
//   game:resumed  → main.js   (game-modes step 10: screen switch back to the
//                     game screen; game.js restores word/round/role + canvas
//                     replay on the same event — step 11)
//   room:error    → main.js   (game-modes step 12: lobby rejoin-failure status;
//                     registered now so the coverage guard stays clean)

import { createNet } from './net.js';
import { showScreen, setPlayer, pushFeed } from './ui.js';
import { initLobby } from './lobby.js';
import { initGame } from './game.js';
import { downloadScreenshot } from './screenshot.js';

const CONTRACT_EVENTS = new Set([
  'paired', 'room:created', 'turn:start', 'game:stroke', 'game:guess',
  'turn:end', 'game:end', 'timer:error', 'profile:error', 'game:left',
  // async-play (steps 10-12): game.js consumes these for the game screen;
  // main.js consumes room:snapshot/room:updated for the lobby badge. Listed
  // so the coverage guard below does not warn on a handled contract event.
  'room:snapshot', 'room:updated',
  // game-modes (X1): resume contract — registered here so the coverage guard
  // does not warn. Consumers: game.js freezes/restores on room:paused +
  // game:resumed (step 11); main.js switches screens on game:resumed (below)
  // and surfaces room:error as lobby status (step 12).
  'room:paused', 'game:resumed', 'room:error',
]);

// Module-scope handle for the quit-notice toast timer (step 11): back-to-back
// quits clear the previous timeout so the toast timer restarts.
let quitNoticeTimer = null;

function boot() {
  // ---- game-modes step 12 (A5): URL room code + auto-rejoin + URL sync -----
  // Same shape as lobby.js's CODE_RE (module-private there, so duplicated):
  // 5 chars from the unambiguous alphabet. A valid `/?room=CODE` prefills the
  // join input and queues ONE `room:join {code}` after the first `connected`
  // status — net.js auto-fires `player:identify` first (socket.io orders per
  // connection), so the server resolves identity before the join (A5).
  const CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/;
  const urlRoomParam = new URLSearchParams(window.location.search).get('room');
  const urlRoomCode = urlRoomParam && CODE_RE.test(urlRoomParam) ? urlRoomParam : null;

  let lobby = null; // {setStatus} — captured from initLobby below; onStatus uses it
  let autoJoinEmitted = false; // room:join fires EXACTLY ONCE (A5)

  const net = createNet({
    onStatus(state, detail) {
      if (state === 'connected') {
        // A5: the first `connected` status triggers the one-shot auto-rejoin.
        if (urlRoomCode && !autoJoinEmitted) {
          autoJoinEmitted = true;
          net.emit('room:join', { code: urlRoomCode });
        }
      } else if (state === 'disconnected') {
        pushFeed('Connection lost — trying to reconnect…');
      } else if (state === 'error') {
        console.warn('[draw-by] socket error:', detail);
      }
    },
  });

  let lastPair = null; // {you, opponent} from the latest paired payload

  lobby = initLobby(net, {
    onPaired(payload) {
      lastPair = payload ?? null;
      // A5 URL sync (step 7 / X5): `paired` carries the room code — reflect it
      // in the URL so the current game is shareable. replaceState (no history
      // entry): back/forward never re-triggers a rejoin.
      if (payload?.code) {
        history.replaceState(null, '', `/?room=${encodeURIComponent(payload.code)}`);
      }
      showScreen('screen-game');
      setPlayer('you', payload?.you);
      setPlayer('opponent', payload?.opponent);
      pushFeed(`Matched with ${payload?.opponent?.username ?? 'a player'}!`);
    },
    onRoomCreated() {
      // lobby.js already surfaced the code in #room-code; wait for `paired`.
    },
  });

  // A5 boot prefill: a valid URL code lands in #room-code with "Rejoining…"
  // surfaced right away; the room:join emit itself waits for the first
  // `connected` status (above), so identity always precedes the join.
  if (urlRoomCode) {
    const roomInput = document.getElementById('room-code');
    if (roomInput) roomInput.value = urlRoomCode;
    lobby.setStatus('Rejoining…');
  }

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
    // A5: Home clears the room code from the URL (replaceState — no history
    // entry, so back/forward never re-triggers a rejoin).
    history.replaceState(null, '', '/');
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

  // game-modes step 10: a sync-pause resume must land the player back on the
  // game screen — the missing screen switch for any reconnect flow. Restore/UI
  // (word, round/role, countdown, canvas replay from payload.segments) is
  // game.js's job (step 11); this listener switches the screen only.
  net.on('game:resumed', () => {
    showScreen('screen-game');
  });

  // game-modes step 12 (A5): a failed join/rejoin surfaces as lobby status.
  // Server reason is 'not-found' | 'full' (step 7) — one message covers both.
  net.on('room:error', () => {
    lobby?.setStatus("Couldn't rejoin — room not found/full");
  });

  // ---- async-play step 12: lobby "game waiting" badge -----------------------
  // Shown when `room:snapshot` (async/converted games ONLY — live sync games
  // get no snapshot, step 10) indicates a pending async game: phase
  // 'drawing' | 'guessing'. 'done'/unknown phase → hidden. Text/DOM-only,
  // created + styled here in code (index.html is out of scope); NEVER reads
  // or renders payload.word (doc 01 §4.5 word secrecy). Does not touch any
  // game-screen state — game.js independently consumes the same events for
  // the game screen (steps 10-11b); no offline push in v1: the badge reacts
  // to room:snapshot/room:updated only (a reconnect re-fetches the snapshot,
  // the snapshotSent guard is cleared on disconnect, so stale state self-heals).
  const waitBadge = document.createElement('div');
  waitBadge.id = 'async-wait-badge';
  waitBadge.hidden = true;
  waitBadge.setAttribute('role', 'status');
  waitBadge.style.cssText = [
    'position:fixed', 'top:12px', 'right:12px', 'z-index:1000',
    'max-width:42vw', 'padding:8px 14px', 'border-radius:8px',
    'background:#1f2937', 'color:#f9fafb',
    'font:600 14px/1.3 system-ui,sans-serif',
    'box-shadow:0 2px 8px rgba(0,0,0,.35)',
    'pointer-events:none', // never blocks clicks on the UI underneath
  ].join(';') + ';';
  document.body.appendChild(waitBadge);

  // Turn status from the snapshot's phase/round/role — never from `word`.
  function waitBadgeText(payload) {
    const round = typeof payload.round === 'number' ? payload.round : null;
    const where = round !== null ? `round ${round}` : 'the game';
    if (payload.phase === 'drawing') {
      return payload.role === 'drawer'
        ? `Game waiting — ${where}: your drawing in progress`
        : `Game waiting — ${where}: drawing in progress`;
    }
    if (payload.phase === 'guessing') {
      return payload.role === 'drawer'
        ? `Game waiting — ${where}: opponent is guessing`
        : `Game waiting — ${where}: your turn to guess`;
    }
    return 'Game waiting';
  }

  net.on('room:snapshot', (payload = {}) => {
    if (!payload || payload.mode !== 'async') { waitBadge.hidden = true; return; }
    if (payload.phase !== 'drawing' && payload.phase !== 'guessing') {
      waitBadge.hidden = true; // 'done' (or unknown) → nothing pending
      return;
    }
    // game-modes step 10: an async snapshot with a live phase means this device
    // belongs to a pending async game (e.g. rejoin after a reconnect) — switch
    // to the game screen. game.js independently consumes the same event for
    // the canvas/state restore; the badge below is display-only.
    showScreen('screen-game');
    waitBadge.textContent = waitBadgeText(payload);
    waitBadge.hidden = false;
  });

  net.on('room:updated', (payload = {}) => {
    // NEVER shows the badge — refreshes text only while a snapshot already
    // showed it. Guess-notify shapes (handlers.js): seal {phase:'guessing'}
    // and startRound {guessStarted:true} (no phase field; room:updated
    // targets the guesser, so guesser wording is correct).
    if (waitBadge.hidden || !payload) return;
    if (payload.phase === 'guessing' || payload.guessStarted === true) {
      waitBadge.textContent = waitBadgeText({ ...payload, phase: 'guessing' });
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