// net.js — socket.io client wrapper (PLAN step 12)
// Connects to the same origin; exposes on/emit/disconnect and a connection
// status callback. Game event names are NOT re-declared here — main.js (step
// 17) maps the locked Cross-step contract directly:
//   inbound:  paired, room:created, turn:start, game:stroke, game:guess,
//             turn:end, game:end, timer:error, profile:error
//   outbound: profile:set, match:quick, room:create, room:join, game:stroke,
//             game:guess, timer:set, game:giveup, player:identify
// The only listeners in this file are the socket.io lifecycle events required
// by the step goal: connect / disconnect / connect_error.

import { getDeviceId } from './device.js';

export function createNet({ onStatus } = {}) {
  if (typeof io !== 'function') {
    throw new Error('socket.io client missing — expected /socket.io/socket.io.js to load first');
  }

  const socket = io(); // same origin (index.html is served by the app server)

  const notify = (state, detail) => {
    if (typeof onStatus === 'function') onStatus(state, detail);
  };

  socket.on('connect', () => {
    // PLAN step 2: identify this connection exactly once, right after connect
    // (the handler fires per connection, including reconnects — not per message).
    socket.emit('player:identify', { deviceId: getDeviceId() });
    notify('connected');
  });
  socket.on('disconnect', (reason) => notify('disconnected', reason));
  socket.on('connect_error', (err) => {
    notify('error', (err && err.message) || String(err));
  });

  return {
    /** Raw socket (escape hatch for one-off listeners). */
    get socket() {
      return socket;
    },
    /** Register a contract-event listener; chains. */
    on(name, fn) {
      socket.on(name, fn);
      return this;
    },
    /** Emit a contract event; payload optional. */
    emit(name, payload) {
      socket.emit(name, payload);
    },
    disconnect() {
      socket.disconnect();
    },
    /** Current socket.id (undefined until connected). */
    id() {
      return socket.id;
    },
  };
}