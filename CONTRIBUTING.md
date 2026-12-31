# Contributing to Vulcan

First off, thank you for considering contributing to Vulcan!

## Development Setup

1. Clone the repository
2. Install dependencies: `npm install`
3. Install dependencies with `npm ci`, then run `node scripts/test-impacted.mjs --changed origin/dev` before a PR. This runs lint, the short CLI smoke scenario, and affected area suites. Enable the same pre-push check with `git config core.hooksPath .githooks`. Backup GitHub CI uses this map too.
4. Full release verification belongs on dragon: `node scripts/test-impacted.mjs --release`. Each Node test file has exactly one owner; web tests, build, and the remaining brand/typecheck/lint checks run once. `scripts/verify` remains a standalone full verification entry point; do not run it after the named release suites.

### Test suite ownership

`scripts/suite-map.mjs` owns the area lists and generates `.vulcan/settings.yaml` with `node scripts/suite-map.mjs --write`. Paths include transitive relative imports plus conservative runtime inputs (CLI, settings, templates and fixtures). Changes to shared modules select every consuming area. Lockfiles and verification scripts select every PR suite. Smoke always runs and checks the map for stale imports, missing tests and duplicate ownership. Assign new test files to an area before regenerating.

The eight whole-CLI regression files live in `cli-goldens` with `release_only: true`. They remain in `npm test` and release verification. The `provision-dry` golden is owned solely by `cli-smoke.test.mjs`, including at release; no golden baseline changed.

Three example PR plans (append these paths after `node scripts/test-impacted.mjs --plan`):

| Changed path | Selected suites |
| --- | --- |
| `test/settings-overrides.test.mjs` | smoke, core-settings |
| `lib/local-names/registry.mjs` | smoke, core-local-names |
| `lib/adapters/jira.mjs` | smoke, adapters |

The runner prints elapsed seconds per suite. Measure these three selections on dragon to check the 60-second PR budget; timings on another machine are not dragon acceptance evidence.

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