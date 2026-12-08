# Vulcan Vision

## Current State (v0.5.0)

Vulcan is the provisioning layer for Pantheon. As of v0.5.0 it ships:

- **Repo provisioning.** `vulcan provision` creates the GitHub repo, seeds the
  default and `dev` branches, sets the `dev`/`main` merge-button convention,
  scaffolds `ci.yml`/`promote.yml`, prepares the local checkout, registers the
  repo in Multica and adds it to the meta manifest. `vulcan import` brings an
  existing repo to the same end state (with a `--verify-only` preview).
  `vulcan status`, `vulcan verify` and `vulcan drift-check` report state,
  smoke-test buildability and detect settings drift. `vulcan kickoff` fills in
  the pending north-star profile.
- **Maintenance (first slice).** `vulcan maintain <owner/repo>` is a one-shot
  drift check of what provisioning applies: the `dev` branch, the merge-button
  policy and the canonical CI workflows on `dev`. It reports by default, and
  `--fix` reapplies only the drifted provisioning steps. An event can trigger
  it; it doesn't run on a schedule.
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

### Not yet implemented

- **`maintain()`, beyond its first slice**: `vulcan maintain` checks and repairs
  branch policy and the CI scaffold only. Skills, MCPs, the Multica registration
  and the meta manifest aren't checked yet, and nothing runs it on a schedule.
- **`teardown()`**: no command or function deprovisions a repo.
- A signed release/distribution pipeline for the desktop app.

## Goals

1. **Zero-Touch Swarm Scaling**: Completely remove the human element from bootstrapping new Pantheon projects.
2. **Capability Parity**: Ensure every repository is instantly wired with the specific tools, MCPs, and skills it requires to accomplish its build tasks.
3. **Idempotency**: All operations must be replayable without side-effect collisions.

## Long-term Vision

- **Automated Fleet Maintenance**: Vulcan will evolve from a provisioning tool to an active maintainer (`maintain()`), routinely checking capability alignment and updating project structures as Pantheon conventions evolve, and able to tear a repo down cleanly (`teardown()`).
- **Advanced State Management**: Tracking project topologies not just locally but synchronizing across distributed worker environments.

## Toggles, A/B, and Metrics

Currently, Vulcan executes linearly based on command-line flags.
As we introduce more complex provisioning strategies, we will adopt the standard Pantheon toggle guidelines:

- **Toggles**: Use environment-driven toggles for experimental provisioning paths (e.g., swapping standard clone with shallow clones).
- **A/B**: Compare provisioning performance/reliability across different strategies.
- **Metrics**: Track Time-To-Ready (TTR) for new repos, capability installation success rates, and CLI execution duration.
