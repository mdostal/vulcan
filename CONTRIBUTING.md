# Contributing to Vulcan

First off, thank you for considering contributing to Vulcan!

## Development Setup

1. Clone the repository
2. Install dependencies: `npm install`
3. Run tests: `npm test`

## Project Structure
- `bin/` - CLI entrypoints
- `lib/` - Core logic and provisioning strategies
- `server/` - Fastify API server for the dashboard
- `docs/` - Documentation and GitHub Pages site
- `test/` - Unit and integration tests

## Branching and PRs
- Work on `dev` branch or a feature branch targeting `dev`. 
- `main` is protected and updated only on releases.
- Follow the existing code style (use `.prettierrc`).
- Ensure all tests pass. We enforce local CI per PR.

## Toggles & A/B Metrics
Currently, Vulcan relies on local execution context. In the future, feature toggles and A/B metrics will be evaluated. Follow the standard Pantheon toggle guidelines for new features.

Thank you!