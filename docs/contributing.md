# Contributing

Thank you for contributing to Vulcan!

## Dev setup

**Prerequisites:**

- Node.js 20.17+
- `gh` CLI (authenticated with a GitHub account that has permissions to create repos)
- `git`
- `multica` CLI (for workspace integration tests; mock is used in unit tests)

**Clone and install:**

```bash
git clone https://github.com/mdostal/vulcan.git
cd vulcan
npm install
```

**Optional: link the CLI globally**

```bash
npm link
# now you can run `vulcan` directly
```

## Running tests

```bash
npm test
```

This runs the Node `--test` suites for the MJS modules in `test/`. All tests use an injected `run()` function — no real `gh`, `git`, or `multica` calls. You do not need a GitHub account or internet connection to run the test suite.

**Run a single file:**

```bash
node --test test/provision.test.mjs
```

The `web/` dashboard has its own Vitest suite: `npm --prefix web test`.

**Format:**

```bash
npm run format:check # Prettier check
npm run format       # Prettier fix
```

## Project structure

```
bin/           CLI entrypoint (vulcan.mjs)
lib/           Core MJS modules
  adapters/    WorkspaceAdapter implementations (base, multica, pantheon, …)
  provision.mjs        Repo provisioning (Planner + Runner)
  capabilities.mjs     Skill and MCP installation
  workspace.mjs        Workspace CRUD and checklist
  workspace-sync.mjs   Adapter-dispatched workspace sync
  exec.mjs             Shell-out helper (injectable run())
test/          Test files (mirrors lib/)
  adapters/    Adapter tests
  server/      API server tests
server/        Fastify API server
web/           Vite + React dashboard (Tauri front-end), frozen except settings (ADR 0002)
src-tauri/     Tauri shell, frozen except settings (ADR 0002)
docs/          MkDocs source (you are here)
```

## UI frozen: bug fixes only (PANT-899)

`web/`, `server/` and `src-tauri/` are frozen except for the settings screens. PRs there should fix bugs only; new UI features outside Settings will be declined. Put new capability work in the CLI and `lib/`. See [ADR 0001](decisions/0001-pant-899-runtime-ui-maintain.md) and [ADR 0002](decisions/0002-vulcan-settings-ui.md), which reopens the UI for the settings screens only.

## Branching and PR flow

- Branch off `dev`:
  ```bash
  git checkout dev && git pull
  git checkout -b feat/my-change
  ```
- `main` is release-only and protected. Never push directly to `main`.
- Open your PR against `dev`. CI must pass before merge.
- Commits follow the Pantheon convention — include a `Pantheon-Agent:` trailer if the commit was authored by an agent.

## Adding a new command

1. Add the handler in `bin/vulcan.mjs` (the `cmd` dispatch block)
2. Add the core logic in `lib/` (follow the Planner/Runner pattern — see [Architecture](architecture.md#planner-runner-separation))
3. Write tests in `test/` using an injected `run` function
4. Add a docs page in `docs/commands/` and wire it into `mkdocs.yml`

## Adding a new adapter

1. Create `lib/adapters/my-adapter.mjs` with `capabilities()` and `dispatch(req)`
2. Register it as a built-in name in `lib/adapters/base.mjs`'s `loadAdapter()` switch
3. Write tests in `test/adapters/`
4. Document it in `docs/adapters.md`

See [Workspace Adapters](adapters.md#writing-a-custom-adapter) for the full contract.

## Versioning

Vulcan follows [semver](https://semver.org). Releases are tagged on `main` after `dev` is promoted. The CHANGELOG is updated manually at release time.

## Getting help

Open an issue on [GitHub](https://github.com/mdostal/vulcan/issues). For Pantheon-internal questions, post on the relevant Multica board.
