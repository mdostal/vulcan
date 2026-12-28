# vulcan maintain

Check an already provisioned repo for drift from what provisioning applies, and optionally repair it. This is the first slice of the BuilderContract `maintain()`: branch policy, the Pantheon merge gate (`gate_steps`) and leftover GitHub Actions workflows.

## Synopsis

```
vulcan maintain <owner/repo> [--json] [--fix] [--pantheon-home <path>] [--gate-step <step>=<command>]...
```

It runs once and exits, so an event (a push, a webhook, an orchestrator step) can trigger it. There is no daemon or schedule.

## What it checks

It reads live state only. The meta manifest's recorded `done` items, which `provision` falls back on, are ignored here because they would hide drift.

| Check                     | Expected                                                                                                                                                                     | Fixable                                               | `--fix` reapplies                              |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------- |
| `default-branch`          | the repo has at least one branch                                                                                                                                             | no (run `vulcan provision`)                           | —                                              |
| `working-branch`          | the repo's working branch exists: its registry `working_branch` (with `--pantheon-home`), else `dev`, `development` or `develop`, each probed by name                        | only when that branch is `dev`                        | `seed-dev-branch`                              |
| `branch-policy.<setting>` | each merge-button setting equals `DESIRED_BRANCH_POLICY` (`allow_rebase_merge=false`, `allow_squash_merge=false`, `allow_merge_commit=true`, `delete_branch_on_merge=false`) | yes                                                   | `configure-branch-policy` (the settings PATCH) |
| `github-workflows`        | no `.github/workflows` on the working branch (on the default branch while it is missing)                                                                                     | no: remove it in a reviewed PR                        | —                                              |
| `gate-steps`              | the repo's `pantheon.gods.yaml` entry in pantheon-v2 carries non-empty `gate_steps` (checked only with `--pantheon-home` / `VULCAN_PANTHEON_HOME`)                           | yes, once the entry exists (else run `vulcan import`) | `register-gate-steps` (a pantheon-v2 PR)       |

GitHub Actions is not used: tests run locally and the merge gate is Pantheon's (the tenant registry's `gate_steps`, seeded from `pantheon.gods.yaml`; the PR-body gate block; the review closer). So an existing `.github/workflows` directory is drift to remove, and Vulcan never writes under it.

The working branch is resolved by the resolver `nurse` and `provision` share (`lib/working-branch.mjs`): the registry's `working_branch` first, then `dev`, `development`, `develop`, each probed with `gh api repos/<slug>/branches/<name>`. Existence is never read off the branches list, which returns only its first 30 entries. A repo registered on `development` that lacks it is reported but never given a `dev`.

Without `--pantheon-home` the gate is not checked; the report says `gate: skipped ...` (and `gateCheck` in `--json`). A missing repo yields a single `repo` finding and nothing else is probed. A probe that fails (API error, missing permission) is reported as a finding with `actual: "probe failed"`, not treated as "no drift".

## Output and exit code

Each drifted item is one finding:

```json
{
  "check": "branch-policy.allow_squash_merge",
  "expected": false,
  "actual": true,
  "fixable": true,
  "step": "configure-branch-policy"
}
```

`--json` prints `{ slug, ok, findings, workingBranch, gateCheck }` (`workingBranch` is null while it is missing) (plus `fixes` and `remaining` with `--fix`); without it, one line per finding. The exit code is `0` when no drift is left and `1` otherwise, so a repo with no workflows and a registered gate exits `0`.

## --fix

`--fix` runs only the provisioning steps behind the fixable findings, in order `seed-dev-branch`, `configure-branch-policy`, `register-gate-steps`, using the same executors `vulcan provision` uses (all idempotent). Then it checks again and reports what is still drifted in `remaining`.

`register-gate-steps` writes one step per `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo has that script on its working branch; with neither it fails and says so. It opens a pantheon-v2 PR (branch `vulcan/gate-steps-<repo>`) rather than pushing, so `gate-steps` stays in `remaining` (and the exit code stays `1`) until that PR is merged.

!!! warning
`--fix` makes real changes: it pushes `dev` (only when the remote has none: `seed-dev-branch` checks `git ls-remote` first and refuses otherwise), PATCHes repo settings (needs repo admin) and opens a pantheon-v2 PR. Without `--fix` the command only reads.

## Examples

```bash
# Report drift
vulcan maintain mdostal/my-new-god

# Machine-readable report
vulcan maintain mdostal/my-new-god --json

# Also check the Pantheon gate
vulcan maintain mdostal/my-new-god --pantheon-home ~/code

# Repair what can be repaired
vulcan maintain mdostal/my-new-god --fix --pantheon-home ~/code
```
