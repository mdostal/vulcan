# vulcan maintain

Check an already provisioned repo for drift from what provisioning applies, and optionally repair it. This is the first slice of the BuilderContract `maintain()`: branch policy and the CI scaffold.

## Synopsis

```
vulcan maintain <owner/repo> [--json] [--fix]
```

It runs once and exits, so an event (a push, a webhook, an orchestrator step) can trigger it. There is no daemon or schedule.

## What it checks

It reads live GitHub state only. The meta manifest's recorded `done` items, which `provision` falls back on, are ignored here because they would hide drift.

| Check                                           | Expected                                                                                                                                                                     | Fixable                     | `--fix` reapplies                                                  |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------ |
| `default-branch`                                | the repo has at least one branch                                                                                                                                             | no (run `vulcan provision`) | —                                                                  |
| `dev-branch`                                    | a `dev` branch exists                                                                                                                                                        | yes                         | `seed-dev-branch`                                                  |
| `branch-policy.<setting>`                       | each merge-button setting equals `DESIRED_BRANCH_POLICY` (`allow_rebase_merge=false`, `allow_squash_merge=false`, `allow_merge_commit=true`, `delete_branch_on_merge=false`) | yes                         | `configure-branch-policy` (the settings PATCH)                     |
| `ci-workflow:ci.yml`, `ci-workflow:promote.yml` | present on `dev` and identical to Vulcan's own `.github/workflows/` copy (line endings ignored)                                                                              | missing: yes; modified: no  | CI scaffold (branch `vulcan/scaffold-ci-workflows`, PR into `dev`) |

A missing repo yields a single `repo` finding and nothing else is probed. A probe that fails (API error, missing permission) is reported as a finding with `actual: "probe failed"`, not treated as "no drift".

A **modified** workflow is never overwritten: a repo may customize its CI on purpose. Reconcile it by hand.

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

`--json` prints `{ slug, ok, findings }` (plus `fixes` and `remaining` with `--fix`); without it, one line per finding. The exit code is `0` when no drift is left and `1` otherwise.

## --fix

`--fix` runs only the provisioning steps behind the fixable findings, in order `seed-dev-branch`, `configure-branch-policy`, CI scaffold, using the same executors `vulcan provision` uses (all idempotent). Then it checks again and reports what is still drifted in `remaining`.

The CI scaffold opens a PR rather than pushing to `dev`, so a scaffolded workflow stays in `remaining` (and the exit code stays `1`) until that PR is merged.

!!! warning
`--fix` makes real changes: it pushes `dev`, PATCHes repo settings (needs repo admin) and opens a PR. Without `--fix` the command only reads.

## Examples

```bash
# Report drift
vulcan maintain mdostal/my-new-god

# Machine-readable report
vulcan maintain mdostal/my-new-god --json

# Repair what can be repaired
vulcan maintain mdostal/my-new-god --fix
```
