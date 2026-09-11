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
// `environment: 'jsdom'` (switched from d-01's 'node') — d-02 adds the
// first real component tests (web/src/screens/WorkspaceList.test.tsx, via
// @testing-library/react), which need a DOM to render into. This is exactly
// the switch d-01's own comment anticipated ("a future story adding real
// component tests can switch this to 'jsdom'"). `setupFiles` wires in
// @testing-library/jest-dom's matchers (toBeInTheDocument, etc.) globally so
// individual test files don't each need to import it.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./src/test/setup.ts']
  }
});
