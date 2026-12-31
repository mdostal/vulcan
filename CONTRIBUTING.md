# Contributing to Vulcan

First off, thank you for considering contributing to Vulcan!

## Development Setup

1. Clone the repository
2. Install dependencies: `npm install`
3. Run tests: `scripts/verify` (`npm run build`, lint, then `npm test`) — the same script the pre-push hook and Vulcan's Pantheon gate step run; GitHub Actions only publishes the site and backs this up. Enable the hook once per clone with `git config core.hooksPath .githooks`. `npm test` lints `bin/`, `lib/` and `server/` (ESLint, `eslint.config.mjs`), runs the `node --test` suites, then installs `web/` deps and runs the dashboard's vitest suite. `npm run build` builds `web/`.

## Project Structure
- `bin/` - CLI entrypoints
- `lib/` - Core logic and provisioning strategies
- `server/` - Fastify API server for the dashboard
- `docs/` - Documentation and GitHub Pages site
- `test/` - Unit and integration tests

## UI frozen: bug fixes only (PANT-899)
`web/`, `server/` and `src-tauri/` are frozen except for the settings screens (ADR 0002). PRs there should fix bugs only; new UI features outside Settings will be declined. Put new capability work in the CLI and `lib/`. See ADR 0001 (`docs/decisions/0001-pant-899-runtime-ui-maintain.md`) and ADR 0002 (`docs/decisions/0002-vulcan-settings-ui.md`), which reopens the UI for the settings screens only.

## Branching and PRs
- Work on `dev` branch or a feature branch targeting `dev`. 
- `main` is protected and updated only on releases.
- Follow the existing code style (use `.prettierrc`; `npm run lint` for ESLint).
- Ensure all tests pass. We enforce local CI per PR.

## Calling the `multica` CLI
`test/multica-argv-contract.test.mjs` checks every `multica` argv Vulcan builds against `test/fixtures/multica-cli-flags.json`, a snapshot of the real CLI's `--help` pages. If you shell out to a new `multica` subcommand, add it to `COMMANDS` in `scripts/refresh-multica-flags.mjs`, then regenerate the fixture with `node scripts/refresh-multica-flags.mjs` (this needs a real `multica` on PATH). Pass `--check` to see whether the fixture is stale.

## Toggles & A/B Metrics
Currently, Vulcan relies on local execution context. In the future, feature toggles and A/B metrics will be evaluated. Follow the standard Pantheon toggle guidelines for new features.

Thank you!