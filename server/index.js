// Bootstrap: http server + express static + socket.io on one port (PLAN step 8).
// Port 3000 everywhere (locked, Cross-step notes). `public/` at '/', `shared/` at '/shared'.
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { register } from './handlers.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3000;

const app = express();
const server = createServer(app);
const io = new Server(server);

app.use('/', express.static(join(root, 'public')));
app.use('/shared', express.static(join(root, 'shared')));

register(io);

server.listen(PORT, () => {
  console.log(`drawsome listening on http://localhost:${PORT}`);
});

function shutdown() {
  io.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);