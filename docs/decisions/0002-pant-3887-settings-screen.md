# ADR 0002: Lift the UI freeze for the settings screen (PANT-3887)

- **Status:** Superseded on 2026-12-28 by [0002-vulcan-settings-ui](0002-vulcan-settings-ui.md), which the owner accepted. Kept as history.
- **Date:** 2026-12-28
- **Asked for by:** the owner, on PANT-3887 / [mdostal/vulcan#89](https://github.com/mdostal/vulcan/issues/89)
- **Supersedes:** Q4 of [ADR 0001](0001-pant-899-runtime-ui-maintain.md), in part. Q1, Q2, Q3 and Q5 stand.

## Context

ADR 0001 (2026-12-08) froze `web/`, `server/` and `src-tauri/`: bug fixes only,
new capability goes into the CLI and `lib/`.

Since then two things need a screen:

- **Settings for every layer (PANT-3887).** The owner wants one place to choose
  a preference for each layer (way of working, tickets, language, how programs
  talk, interface, store, tests, merge gate, git, look and motion, models and
  keys, memory, updates) and have `provision`, `import`, `kickoff`, `baseline`
  and `maintain` follow it. The ticket's "done when" says the settings can be
  read and changed **in the UI** and on the command line.
- **The product standard (vulcan#71, PANT-3799).** Every product has a full UI
  for everything it holds and does. Vulcan's settings are something it holds.

Today's Config screen (`web/src/screens/Config.tsx`, `GET/PATCH /config` in
`server/index.mjs`) edits one repo's `hive.config.yaml`. It has no idea of a
choice that holds for every repo.

## Options

- **A. Lift the freeze for the settings screen only.** `web/` gets a Settings
  screen, `server/` gets the routes it needs, `src-tauri/` gets nothing new.
  Everything else stays bug-fix only.
- **B. Lift the freeze altogether.** Vulcan is held to the product standard
  like any other product, and the UI grows with each capability.
- **C. Keep the freeze.** Settings are CLI-only. This does not meet the ticket.

## Decision (proposed): A

- `web/` may add a **Settings** screen that reads and writes the owner's
  settings file and lists each repo's written differences. `server/` may add the
  routes behind it (`GET/PUT /settings`, `GET /settings/repos`). Both are thin:
  every rule (validation, presets, how a repo's difference is recorded) lives in
  `lib/settings.mjs`, which the CLI uses too. The UI never has logic the CLI
  lacks.
- The existing Config screen stays as it is (bug fixes only). Once Settings
  exists it links to Config for the one repo's `hive.config.yaml`.
- `src-tauri/` stays frozen.
- Vulcan stays a one-shot runner (ADR 0001 Q2). The settings file is read when
  a command runs. The screen is the existing local dashboard, not a service.
- Whether Vulcan as a whole is held to the full-UI rule (option B) is a separate
  question, not decided here.

## Consequences

- `CONTRIBUTING.md`'s "UI frozen" section and ADR 0001's consequences get one
  line each: Settings is the exception, by this ADR.
- PRs that add UI to `web/` or `server/` outside Settings are still declined.
- The settings plan ([docs/plans/layer-settings.md](../plans/layer-settings.md))
  builds the CLI and `lib/` first. Only the Settings screen story waits on this
  ADR.
