// web/src/socket.js — app-level socket.io-client singleton (react-mvp step 4).
//
// Pattern fixed by research 03-react-portability.md §2:
//   - line 49: switch from the global script tag to the `socket.io-client`
//     npm package; same-origin default works via the Vite dev proxy to :3000.
//   - line 39: the `onAny` coverage guard (main.js:237-241) ports verbatim
//     as a dev-mode warning.
import { io } from 'socket.io-client';

// Server event contract — same set as main.js:36-48 (kept here so the
// coverage guard below warns on anything outside the contract).
const CONTRACT_EVENTS = new Set([
  'paired', 'room:created', 'turn:start', 'game:stroke', 'game:guess',
  'turn:end', 'game:end', 'timer:error', 'profile:error', 'game:left',
  'room:snapshot', 'room:updated',
  'room:paused', 'game:resumed', 'room:error',
]);

// Singleton: ONE module-level instance, NO hardcoded URL — same-origin
// default; the Vite dev proxy forwards /socket.io (incl. ws upgrade) to the
// frozen :3000 server (web/vite.config.js server.proxy).
const socket = io();

// Coverage guard: anything outside the contract is surfaced, never swallowed.
// Verbatim port of main.js:237-241 (doc 03 §2 line 39). Adapted only in
// surrounding form: `net.socket` → `socket`, wrapped in the dev-mode gate
// (doc 03 §2: "ports verbatim as a dev-mode warning"); warning message and
// logic unchanged.
if (import.meta.env.DEV) {
  socket.onAny?.((event) => {
    if (!CONTRACT_EVENTS.has(event)) {
      console.warn('[draw-by] unhandled server event:', event);
    }
  });
}

// Export shape: default export of the singleton instance (plan step 18 is
// silent on shape; task sanctions `export default io()`-style singleton).
export default socket;