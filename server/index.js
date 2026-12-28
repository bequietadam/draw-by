// Bootstrap: http server + express static + socket.io on one port (PLAN step 8).
// Port 3000 everywhere (locked, Cross-step notes). `public/` at '/', `shared/` at '/shared'.
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { register } from './handlers.js';
import { getStore } from './roomStore.js';
import { sweepDeadlines } from './asyncRound.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3000;

const app = express();
const server = createServer(app);
const io = new Server(server);

app.use('/', express.static(join(root, 'web', 'dist')));
app.use('/shared', express.static(join(root, 'shared')));

const handlers = register(io);

// Async sweeper: auto-resolve expired round deadlines even when no client is
// connected (doc 01 §4.5 AFK auto-resolve). The store's sweep timer reads the
// onSweep hook captured at creation, so it must be registered via getStore's
// opts here (first call wins); assigning store.onSweep afterwards would be inert.
// Async-play step 17 (D-3): the hook FEEDS the resolved records into
// handlers.sweepResolve — the same shared seam the on-access read uses — so a
// periodic sweep TRUNCATES each resolved `:rec` AND notifies online clients
// (game:end / turn:start copies). The closure references `store` safely: the
// hook only ever fires from the sweeper timer, after this line has run.
const store = getStore({
  onSweep: (now) => handlers.sweepResolve(sweepDeadlines(store, now)),
});

server.listen(PORT, () => {
  console.log(`draw-by listening on http://localhost:${PORT}`);
});

function shutdown() {
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);