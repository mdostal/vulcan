// Vitest setupFiles entry (see vitest.config.ts). Two things every
// component test needs and shouldn't have to wire up itself:
//   - @testing-library/jest-dom's custom matchers (toBeInTheDocument, etc.)
//   - React Testing Library's DOM cleanup between tests. RTL only
//     auto-registers this when it detects a global `afterEach` (e.g. with
//     vitest's `test.globals: true`); this project imports `afterEach`
//     explicitly per test file instead (matching api.test.ts's existing
//     style), so it's wired up here once, for every test file, rather than
//     enabling globals project-wide.
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => {
  cleanup();
});
