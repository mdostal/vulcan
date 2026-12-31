# ADR 0001: Runtime shape, UI scope and next capability (PANT-899)

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decided by:** the operator, on Multica issue PANT-899
- **Recorded by:** PANT-2111

These questions were open on PANT-899 because they need product judgment. They
are now settled. Don't reopen them in a story; if one of them needs to change,
raise it with the operator and write a new ADR that supersedes this one.

## Context

When PANT-899 was filed, Vulcan was `start: none` in `plugins.manifest.yaml`,
had no container, wasn't in `/api/gods/health`, and nothing in Auriga or
Pantheon invoked it. Auriga carries an unwired `src/router/lib/vulcan-hook.mjs`.
v0.5.0 had also added a React dashboard (`web/`), a local API server
(`server/`) and a Tauri desktop app (`src-tauri/`), while the Pantheon rule is
"one narrow job per runner". Neither `maintain()` nor `teardown()` from the
`BuilderContract` was implemented.

## Decisions

### Q2. Runtime shape: containerized one-shot runner (option B)

Vulcan runs as a **containerized one-shot runner**. Pantheon triggers it on an
event, an unprovisioned `target_repo`. The container provisions that one repo,
reports the result and exits.

- It is **not** a long-running service, and it does not poll.
- It stays usable as an operator-run CLI (`vulcan provision ...`); the container
  wraps the same entrypoint.
- Auriga's unwired `vulcan-hook.mjs` is deleted. Pantheon owns the trigger, not
  the orchestrator.

Stories: PANT-2113 (Dockerfile and `provision --json` entrypoint), PANT-2117
(pantheon-v2 trigger on an unprovisioned `target_repo`), PANT-2114 (delete
Auriga's `vulcan-hook.mjs`).

### Q4. UI: frozen (option B)

`web/`, `server/` and `src-tauri/` are **frozen**. They get bug fixes only, no
new UI features. New capability work goes into the CLI and `lib/`, where the
one-shot runner can use it. The UI is not moving to Janus as part of this
decision.

### Q5. Next capability: `maintain()` before `teardown()` (option B)

`maintain()` is built before `teardown()`. Its first check is **branch-policy and
CI scaffold drift**: the `dev`/`main` merge-button settings and the canonical
`ci.yml`/`promote.yml` workflows that `provision` sets up. It reports drift and
can repair it with `--fix`. Capability drift (skills, MCPs) and registry or
manifest drift come later. Like provisioning, it runs on an event trigger, not
by polling.

Story: PANT-2115 (`maintain()`: branch-policy and CI scaffold drift check).

### Q1 and Q3: housekeeping

Both are housekeeping, not product decisions, and each has its own story.

- **Q1, who creates a god's Multica project:** Vulcan and pantheon-v2's
  god-project-reconciler both check before they create (option C). PANT-2110
  aligns Vulcan's project title and probe with the reconciler's naming.
- **Q3, direct god calls:** Vulcan's writes to Consus and Mnemosyne go through
  Pantheon core-api instead of calling those gods directly. PANT-2112 adds the
  core-api proxies in pantheon-v2; PANT-2116 switches Vulcan to them.

## Consequences

- Docs that describe Auriga calling Vulcan directly, or Vulcan as a long-running
  service, are out of date and have been updated to the one-shot model.
- PRs that add UI features to `web/`, `server/` or `src-tauri/` should be
  declined (see [Contributing](../contributing.md#ui-frozen-bug-fixes-only-pant-899)).
- The roadmap order is: one-shot runner, then `maintain()` (branch policy and CI
  scaffold first), then `teardown()`.
