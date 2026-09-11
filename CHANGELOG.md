# Changelog

All notable changes to Vulcan are documented in this file.

## [Unreleased]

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
