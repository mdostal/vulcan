# Contributing to Vulcan

First off, thank you for considering contributing to Vulcan!

## Development Setup

1. Clone the repository
2. Install dependencies: `npm install`
3. Run tests: `npm test` — this is exactly what CI runs after `npm run build`. It lints `src/`, `bin/`, `lib/` and `server/`, runs the root vitest + `node --test` suites, then installs `web/` deps and runs the dashboard's vitest suite. `npm run build` also builds `web/`.

## Project Structure
- `bin/` - CLI entrypoints
- `src/` - Core logic and provisioning strategies
- `docs/` - Documentation and GitHub Pages site
- `test/` - Unit and integration tests

## Branching and PRs
- Work on `dev` branch or a feature branch targeting `dev`. 
- `main` is protected and updated only on releases.
- Follow the existing code style (use `.prettierrc` and `eslint`).
- Ensure all tests pass. We enforce local CI per PR.

## Toggles & A/B Metrics
Currently, Vulcan relies on local execution context. In the future, feature toggles and A/B metrics will be evaluated. Follow the standard Pantheon toggle guidelines for new features.

Thank you!