# Changelog

All notable changes to Vulcan are documented in this file.

## [Unreleased]

### Added

- **`vulcan-workspace-adapters` epic complete.** A new workspace entity above
  individual repos (`lib/workspace.mjs` — metadata, a branding/vision
  scaffold, a project list, a checklist) exposed via
  `vulcan workspace create/list/add-project/status/sync`. A pluggable adapter
  ABI (`lib/adapters/base.mjs`, mirroring the request/response shape of
  Hive's own tracker-adapter module) with a real Multica adapter, a Pantheon
  adapter supporting both direct request/response calls and periodic
  reconcile-loop invocation (mirroring pantheon-v2's own
  `god-project-reconciler.ts`), and interface-only Linear/Jira stubs proving
  the seam without committing to untested third-party integration. A small
  local Fastify API server (`server/`, `npm run dev:server`) exposes the same
  full surface over HTTP — the foundation a follow-up dashboard front-end
  epic (`vulcan-brand-and-dashboard`) will build against. Deliberately
  backend-only and CLI/HTTP-testable throughout; no live external calls were
  made during epic implementation.

### Changed

- Applies the epic's planned minor version bump (0.3.0 → 0.4.0).

## [0.3.0] - 2026-09-11

### Added

- **`vulcan-propagation-and-import` epic complete.** Vulcan is now two layers:
  a standalone bootstrap (works on any repo, Pantheon or not — `resolve-name`
  and `setup-branding` dispatch real Multica tasks and file Consus decisions
  rather than deciding anything themselves; `seed-dev-branch` +
  `configure-branch-policy` establish the `dev`/`main` merge-commit CI/CD
  convention; `setup-vision` scaffolds a pending north-star profile filled in
  later by the new `vulcan kickoff` command) and an optional
  `--pantheon-home`-gated Pantheon-integration layer (`link-pantheon-repos`,
  `register-gods-yaml` — opens a real PR against pantheon-v2 rather than
  committing directly, `create-multica-project`, `register-mnemosyne-scope`,
  `create-dispatch-agent` — derives instructions from a live reference agent).
  Vulcan's own per-item status memory (`lib/meta-manifest.mjs`) now drives
  gap-detection across all 15 checklist items, and `vulcan import <owner/repo>`
  reuses that same detection to bring existing repos to the same end state
  safely, with a `--verify-only` zero-mutation preview. All new execution
  primitives (`runHttp`, the Multica/Consus dispatch-and-defer flow, the
  cross-repo PR flow) are implemented and tested against injected fakes only —
  no live external calls were made during epic implementation.

### Changed

- Applies the epic's planned minor version bump (0.2.0 → 0.3.0).

## [0.2.0] - 2026-09-11

### Added

- **`vulcan-v1-provisioning` epic complete.** GitHub, Multica, Auriga/metadata, and
  Consus integration clients; the step-based provisioning orchestrator with
  rollback and idempotent re-run detection; the `vulcan provision` CLI command;
  `vulcan verify` and `vulcan drift-check` commands; the standalone-plugin
  skeleton template; and an e2e test suite exercising the full
  provision → verify → drift-check → rollback lifecycle against injected
  fakes (no live GitHub API calls). Delivered across PRs #7–#15 into `dev`,
  promoted to `main` via PR #5.

## [0.1.0] - 2026-08-11

### Added

- Initial minimal working provisioning + capability CLI: `vulcan provision`,
  `vulcan status`, `vulcan skill install/list`, `vulcan mcp add`.
