// Mirrors sibling god Consus's own web/ Vite config (pantheon/consus/vite.config.ts)
// as closely as this repo's shape allows. Deliberate divergences from Consus's
// config, because web/ here is its OWN sub-package (its own
// package.json/node_modules) rather than living inside a single-package
// monorepo root the way Consus's web/ does:
//   - no `root: "web"` — this config already lives inside web/, so Vite's
//     default root (the config file's own directory) is already correct.
//   - the dev proxy strips "/api": Vulcan's server/index.mjs exposes its routes
//     unprefixed (GET /workspaces, not GET /api/workspaces).
// `server.host: "127.0.0.1"` and the react() plugin are carried over as-is.
//
// Why a proxy (vs-12, S-9): the server sends no CORS headers at all, so the
// dev page on :5173 cannot call :4200 directly. In `vite` (serve) the API base
// defaults to the same-origin "/api" and this proxy forwards it. The proxied
// Host is rewritten to the server's own only when the browser's Host is local,
// so a DNS-rebound name still reaches the server's Host check and gets 400.
// Builds (the Tauri app) keep api.ts's absolute default.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// web/ has no @types/node; this file only reads one env var.
declare const process: { env: Record<string, string | undefined> };

// VULCAN_API_TARGET moves it, e.g. to tools/screens/sandbox.mjs on :4210.
const API_TARGET = process.env.VULCAN_API_TARGET || 'http://127.0.0.1:4200';
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/;

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define:
    command === 'serve' && !process.env.VITE_API_URL
      ? { 'import.meta.env.VITE_API_URL': JSON.stringify('/api') }
      : {},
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
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: false,
        rewrite: (p) => p.replace(/^\/api/, '') || '/',
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (LOCAL_HOST.test(req.headers.host ?? '')) proxyReq.setHeader('host', new URL(API_TARGET).host);
          });
        }
      }
    }
  }
}));
