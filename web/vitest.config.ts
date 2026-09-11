// web/'s OWN local vitest config — deliberately separate from the repo
// root's vitest.config.ts (which covers src/**/*.ts and tests/**/*.ts for
// Vulcan's existing Node/TypeScript CLI+server code, run by the root `npm
// test`). web/ is a fully independent sub-package (its own package.json,
// node_modules, vitest install — see web/package.json) with no shared
// module graph with the root project, so its tests run via
// `npm --prefix web test` / `npm --prefix web run test:watch`, entirely
// decoupled from the root's own test run. This is the simplest option
// available (see this story's tracking file) and keeps the root's already-
// passing 30 vitest + 295 node:test suite completely untouched.
//
// `environment: 'node'` (not Consus's 'jsdom') because the only test file
// today, api.test.ts, exercises plain fetch-wrapper functions with no DOM —
// a future story adding real component tests can switch this to 'jsdom'
// (plus @testing-library/react, a setupFiles entry, and the react() plugin
// Consus's own vitest.config.ts wires in) when that's actually needed.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
});
