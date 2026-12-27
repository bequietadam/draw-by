// Vite config for the React MVP (draw-by phase react-mvp, step 3).
// ESM ("type": "module" in web/package.json). Same-origin socket strategy:
// socket.io-client npm package + dev proxy to the frozen :3000 server
// (research 03-react-portability.md §2).
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Absolute paths via fileURLToPath (import.meta.url), so aliases work
// regardless of the cwd Vite is launched from.
const webDir = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  plugins: [react()],

  resolve: {
    alias: {
      // Extracted game-core + frozen data, consumed directly from shared/.
      '@game-core': `${repoRoot}shared/game-core/index.js`,
      '@shared/countries': `${repoRoot}shared/countries.js`,
    },
  },

  server: {
    // Dev proxy: SPA on :5173 talks to the unchanged socket.io server on :3000.
    // ws:true proxies the websocket upgrade for socket.io.
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
    // Assumption A11: legacy CSS lives under shared/ (outside web/), so Vite
    // must be allowed to serve files from the repo root.
    fs: {
      allow: [repoRoot, webDir],
    },
  },

  build: {
    outDir: 'dist',
  },
});