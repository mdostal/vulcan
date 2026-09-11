// Mirrors sibling god Consus's own web/ Vite config (pantheon/consus/vite.config.ts)
// as closely as this repo's shape allows. Two deliberate divergences from
// Consus's config, both because web/ here is its OWN sub-package (its own
// package.json/node_modules) rather than living inside a single-package
// monorepo root the way Consus's web/ does:
//   - no `root: "web"` — this config already lives inside web/, so Vite's
//     default root (the config file's own directory) is already correct.
//   - no `server.proxy` for "/api" — Vulcan's server/index.mjs exposes its
//     routes unprefixed (GET /workspaces, not GET /api/workspaces) and
//     web/src/api.ts talks to it via an absolute VITE_API_URL base rather
//     than a same-origin dev-proxy path, so there is nothing to proxy.
// `server.host: "127.0.0.1"` and the react() plugin are carried over as-is.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // "dist" (inside web/), not Consus's "../dist-web" — the repo root
    // already has its own dist/ (tsc's output for src/**/*.ts, see the root
    // tsconfig.json/package.json's `build` script) that this must never
    // collide with.
    outDir: 'dist',
    emptyOutDir: true
  },
  server: {
    // Local-only dev server, same as Consus's own web/ config.
    host: '127.0.0.1'
  }
});
