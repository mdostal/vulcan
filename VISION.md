# Vulcan Vision

## Current State (v0.6.0)

Vulcan sets up new repos and keeps existing ones to the same settings. It works alone, and Pantheon can use it as its provisioning layer. As of v0.6.0 it ships:

- **Repo provisioning.** `vulcan provision` creates the GitHub repo, seeds the
  default and `dev` branches, sets the `dev`/`main` merge-button convention,
  writes no GitHub Actions workflows, prepares the local checkout, registers the
  repo in Multica and adds it to the meta manifest. `vulcan import` brings an
  existing repo to the same end state (with a `--verify-only` preview).
  `vulcan status`, `vulcan verify` and `vulcan drift-check` report state,
  smoke-test buildability and detect settings drift. `vulcan kickoff` fills in
  the pending north-star profile.
- **Maintenance (first slice).** `vulcan maintain <owner/repo>` is a one-shot
  drift check: the `dev` branch, the merge-button policy, local verification
  (`scripts/verify`, the pre-push hook, branch protection), the merge gate's
  steps, leftover GitHub Actions workflows and the `dev` to `main` promotion. It reports by default, and
  `--fix` reapplies only the drifted provisioning steps.
- **Optional Pantheon integration.** Gated behind `--pantheon-home`: linking
  into `pantheon-repos`, opening a `gods.yaml` PR, creating the Multica project,
  registering the Mnemosyne scope and creating the dispatch agent.
- **Capability management.** `vulcan skill install|list` and `vulcan mcp add`.
- **Workspaces and adapters.** `vulcan workspace create|list|add-project|status|sync`,
  with a pluggable adapter ABI (`lib/adapters/base.mjs`), real Multica and
  Pantheon adapters, and interface-only Linear/Jira stubs.
- **Local API server.** A Fastify server (`server/`, `npm run dev:server`) that
  exposes the workspace surface over HTTP.
- **Dashboard and desktop app.** A React + Vite dashboard (`web/`), wrapped as a
  Tauri desktop app (`src-tauri/`) that runs the API server as a sidecar.
  **Frozen**: `web/`, `server/` and `src-tauri/` get bug fixes only,
  no new UI features.

## Decisions

Recorded in ADR 0001 (`docs/decisions/0001-pant-899-runtime-ui-maintain.md`).

- **Runtime shape:** Vulcan runs as a containerized one-shot runner. Pantheon
  triggers it on an event (an unprovisioned `target_repo`); it provisions that
  repo and exits. It is not a long-running service. Auriga's unwired
  `vulcan-hook.mjs` is deleted.
- **UI:** `web/`, `server/` and `src-tauri/` are frozen except settings (ADR 0002): bug fixes only outside the settings screens.
- **Next capability:** `maintain()` comes before `teardown()`, and its first
  check is branch-policy and CI scaffold drift.
- **Housekeeping:** Multica project ownership (PANT-2110) and routing Consus and
  Mnemosyne writes through Pantheon core-api (PANT-2112, PANT-2116).

### Not yet implemented

- **`maintain()`, beyond its first slice**: skills, MCPs, the Multica registration
  and the meta manifest aren't checked yet. `vulcan fleet` runs it for every repo,
  and `scripts/schedule/` has a timer for that.
- **`teardown()`**: no command or function deprovisions a repo.
- **Event trigger for the one-shot runner**: the container exists
  (`docs/container.md`); Pantheon does not start it on its own yet.

A signed release/distribution pipeline for the desktop app is out of scope while
the UI is frozen (settings excepted, ADR 0002).

## Roadmap

1. **One-shot runner**: Pantheon starts the container on an unprovisioned
   `target_repo`.
2. **`maintain()`**: next, capability and registry/manifest drift.
3. **`teardown()`**.

## Goals

1. **Zero-Touch Swarm Scaling**: Completely remove the human element from bootstrapping new Pantheon projects.
2. **Capability Parity**: Ensure every repository is instantly wired with the specific tools, MCPs, and skills it requires to accomplish its build tasks.
3. **Idempotency**: All operations must be replayable without side-effect collisions.

## Long-term Vision

- **Automated Fleet Maintenance**: Vulcan will evolve from a provisioning tool to an active maintainer (`maintain()`), checking branch policy and CI scaffolds first, then capability alignment, and updating project structures as Pantheon conventions evolve. Maintenance runs are event-triggered one-shot runs, like provisioning. After that, Vulcan will be able to tear a repo down cleanly (`teardown()`).
- **Advanced State Management**: Tracking project topologies not just locally but synchronizing across distributed worker environments.

## Toggles, A/B, and Metrics

Currently, Vulcan executes linearly based on command-line flags.
As we introduce more complex provisioning strategies, we will adopt the standard Pantheon toggle guidelines:

- **Toggles**: Use environment-driven toggles for experimental provisioning paths (e.g., swapping standard clone with shallow clones).
- **A/B**: Compare provisioning performance/reliability across different strategies.
- **Metrics**: Track Time-To-Ready (TTR) for new repos, capability installation success rates, and CLI execution duration.
