# vulcan maintain

Check an already provisioned repo for drift from what provisioning applies, and optionally repair it. This is the first slice of the BuilderContract `maintain()`: branch policy, local verification (`scripts/verify`, the pre-push hook, branch protection), the Pantheon merge gate (`gate_steps`), leftover GitHub Actions workflows, the `dev` → `main` promotion path and, with `--pantheon-home`, the connection between the repo's GitHub issues and the Pantheon board.

## Synopsis

```
vulcan maintain <owner/repo> [--json] [--fix] [--pantheon-home <path>] [--gate-step <step>=<command>]...
                [--main-lag-commits <n>] [--main-lag-days <n>] [--promo-stale-days <n>]
```

It runs once and exits, so an event (a push, a webhook, an orchestrator step) can trigger it. There is no daemon. To run this check and `vulcan baseline` across the whole fleet, on a schedule, use [`vulcan fleet`](fleet.md).

## What it checks

It reads live state only. The meta manifest's recorded `done` items, which `provision` falls back on, are ignored here because they would hide drift.

| Check                        | Expected                                                                                                                                                                                                                                | Fixable                                                                                                               | `--fix` reapplies                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `default-branch`             | the repo has at least one branch                                                                                                                                                                                                        | no (run `vulcan provision`)                                                                                           | —                                              |
| `working-branch-remote`      | the repo's working branch exists: its registry `working_branch` (with `--pantheon-home`), else `dev`, `development` or `develop`, each probed by name                                                                                   | only when that branch is `dev`                                                                                        | `seed-dev-branch`                              |
| `branch-policy.<setting>`    | each merge-button setting equals `DESIRED_BRANCH_POLICY` (`allow_rebase_merge=false`, `allow_squash_merge=false`, `allow_merge_commit=true`, `delete_branch_on_merge=false`)                                                            | yes                                                                                                                   | `configure-branch-policy` (the settings PATCH) |
| `github-workflows.<file>`    | no `.github/workflows` on the working branch (on the default branch while it is missing). One finding per file: `actual` is its kind, `action` what happens to it (see below). An `excepted` file is advisory                           | no: `vulcan nurse` removes `remove` items in a PR                                                                     | —                                              |
| `github-workflows`           | the workflows directory is readable (reported only when the probe fails)                                                                                                                                                                | no                                                                                                                    | —                                              |
| `verify-script`              | an executable (`100755`) `scripts/verify` on the working branch (on `main` while it is missing). A repo with no detectable tests is reported as `missing; no detectable tests`                                                          | no: `vulcan nurse` adds it                                                                                            | —                                              |
| `pre-push-hook`              | an executable `.githooks/pre-push` on the same branch                                                                                                                                                                                   | no: `vulcan nurse` adds it                                                                                            | —                                              |
| `branch-protection.<branch>` | `main` and the working branch are protected. On a plan that can't protect them (a private repo on GitHub Free) the finding is `not-enforceable` and advisory: it is reported but does not fail the check                                | yes, unless `not-enforceable`                                                                                         | `protect-branches`                             |
| `gate-steps`                 | the repo's pantheon-v2 registration (a `pantheon.gods.yaml` god entry, its `host:` entry, or a `pantheon.client-repos.yaml` client entry) carries non-empty `gate_steps` (checked only with `--pantheon-home` / `VULCAN_PANTHEON_HOME`) | yes, for a god entry on a non-`main` working branch (else run `vulcan import`, or edit the host/client entry by hand) | `register-gate-steps` (a pantheon-v2 PR)       |

### Promotion to `main`

With `--pantheon-home`, `maintain` also audits the promotion path. The policy comes from the repo's `pantheon.gods.yaml` entry (`working_branch`, `human_merge`), not from guesses. The checks it reports are `promotion-coverage`, `working-branch`, `release-branch`, `promotion-pr`, `stale-promotion-pr`, `main-lag`, `superseded-promotion-pr` and `promotion-prs`. None of them can be fixed with `--fix`. `main-lag`, `stale-promotion-pr`, `promotion-pr` and `superseded-promotion-pr` report state that waits on a human merge, on closing a PR or on the closer's next merge, so they are advisory and don't fail the exit code. A missing registration or registered `working_branch`, a missing `main` and a failed read are blocking drift. The thresholds default to 50 commits and 14 days of lag, and 7 days for a stale PR. Change them with `--main-lag-commits`, `--main-lag-days` and `--promo-stale-days`. Its `working-branch` finding is about the registry entry (no `working_branch`, or `main`); a branch missing on the remote is `working-branch-remote`, and a registered branch that is missing is reported only there. When the registry has no `working_branch`, the finding names the branch the resolver found. [From ticket to main](../promotion.md) describes the whole path, which steps are human, and what each check means.

GitHub Actions is not used: tests run locally and the merge gate is Pantheon's (the tenant registry's `gate_steps`, seeded from `pantheon.gods.yaml`; the PR-body gate block; the review closer). So every file under `.github/workflows` is drift, and Vulcan never writes there. Not every leftover file is CI, though, so each one is classified from its content (the file name only when the content shows nothing), riskiest kind first:

| Kind        | What it does                                                  | Replaced by                                                            |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `release`   | publishes an artifact: package, image, desktop build, release | nothing automatic                                                      |
| `deploy`    | publishes a site or service: Pages, docs, hosting             | nothing automatic                                                      |
| `promotion` | opens or merges the working branch → `main` PR                | Pantheon's promotion PR (needs the repo's registered `working_branch`) |
| `gate`      | runs tests, lint or a build on PRs, pushes or by hand         | the repo's `scripts/verify`, run by its registered `gate_steps`        |
| `other`     | anything else (labelers, bots, scheduled jobs)                | nothing automatic                                                      |

A file matching several kinds gets the riskiest, so a CI file that also publishes on a tag is a `release`. Each file then gets an `action`:

- `remove`: a gate or promotion workflow whose replacement is registered. `vulcan nurse` opens one PR (branch `vulcan/remove-github-actions`) that deletes these files and drops the README/docs badges and links that point at them; prose that still names one is listed in the PR body.
- `blocked`: a gate or promotion workflow whose replacement is not registered yet (the gods.yaml entry has no `gate_steps`, or no `working_branch` for a promotion workflow). It stays.
- `unknown`: the same, without `--pantheon-home`, so the registry was not read. It stays.
- `manual`: a deploy, release or other workflow. Never removed automatically: give it a documented local replacement, or add an exception.
- `excepted`: kept by an entry in the repo's `workflow_exceptions` list in pantheon-v2's `pantheon.gods.yaml`, whatever its kind. The finding is advisory.

```yaml
- name: widget
  repo: acme/widget
  workflow_exceptions:
    - file: deploy-docs.yml
      reason: GitHub Pages deploy; no local publish path yet
      replacement: none yet # optional
```

`vulcan workflows [<owner/repo>...]` prints the same classification for many repos at once (the gods.yaml/Multica repo set when no slug is given) and never writes.

The working branch is resolved by the resolver `nurse` and `provision` share (`lib/working-branch.mjs`): the registry's `working_branch` first, then `dev`, `development`, `develop`, each probed with `gh api repos/<slug>/branches/<name>`. Existence is never read off the branches list, which returns only its first 30 entries. A repo registered on `development` that lacks it is reported but never given a `dev`.

Local verification is `scripts/verify` plus `.githooks/pre-push`, which runs it before every push and refuses direct pushes to `main` and the working branch (enabled per clone with `git config core.hooksPath .githooks`). `maintain` only reports missing or non-executable files; `vulcan nurse` (and `vulcan provision --kickoff`) adds them in its one ways-of-working PR, detecting the stack (node, python, go, rust, a Makefile `test` target) and never overwriting an existing file. A repo with no detectable tests gets no `scripts/verify`, because one that passes trivially would make the gate meaningless; it gets the finding instead.

The report also shows the [product standard](../product-standard.md) for every repo: UI, runs alone, download, links optional and connections, as declared in `.pHive/project-profile.yaml` on the working branch (on the default branch while it is missing), or `exempt` for a library or tool with a written reason. It is reported, not drift: it never changes `ok` or the exit code, and `--fix` does nothing about it.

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

`--json` prints `{ slug, ok, findings, workingBranch, gateCheck, promotionCheck, promotion, productStandard, workflows, gate }` (`workingBranch` is the resolved working branch, null while it is missing or unreadable; `promotion` holds the policy, the open promotion PRs and the lag, when checked; `productStandard` is absent when the repo has no branch to read; `workflows` is `{ ref, items }`, each workflow with its `kind` and `action`, and `gate` what the registry says about its replacement; plus `fixes` and `remaining` with `--fix`); without it, one line per finding, then the `promotion` and `product standard` lines. Advisory findings carry `"advisory": true` and are shown as `[advisory]`. The exit code is `0` when no blocking drift is left and `1` otherwise, so a repo with no workflows and a registered gate exits `0`.

## --fix

`--fix` runs only the provisioning steps behind the fixable findings, in order `seed-dev-branch`, `configure-branch-policy`, `protect-branches`, `register-gate-steps`, `install-issues-webhook`, `import-open-issues`, using the same executors `vulcan provision` uses (all idempotent). Then it checks again and reports what is still drifted in `remaining`.

pantheon-v2's registries are read off its working branch: `host.working_branch` from its `pantheon.gods.yaml`, else the first of `dev`/`development`/`develop` that exists. Its default branch comes from GitHub (`default_branch`), then the remote's HEAD, and only then from the checkout's `origin/HEAD`, which is set at clone time and goes stale on a long-lived checkout. A branch whose fetch fails is read through the GitHub API. A registration PR never targets `main`: when the working branch resolves to `main` or `master`, `gate-steps` is reported as not fixable and says where the branch came from. A repo that is in Multica's repo list but in neither pantheon-v2 registry gets `actual: registered in Multica only`, with the two places to register it.

`register-gate-steps` writes one step per `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo has that script on its working branch; with neither it fails and says so. It opens a pantheon-v2 PR (branch `vulcan/gate-steps-<repo>`) rather than pushing, so `gate-steps` stays in `remaining` (and the exit code stays `1`) until that PR is merged.

### Connecting GitHub issues to the board

`install-issues-webhook` creates the Pantheon webhook (events `issues`) or repairs the existing one. A repaired hook keeps the events it already has and gains `issues`, so a hook installed by pantheon-v2's `bin/install-repo-webhooks` is never narrowed. Duplicate Pantheon hooks are deleted. Either way the config is rewritten with:

- the URL from `PANTHEON_WEBHOOK_URL` (https, ending in `/api/github/webhook`, not a private host)
- the shared secret, resolved through Portunus (`portunus resolve`, reference `github-webhook`, or `PANTHEON_WEBHOOK_SECRET_REF`). The secret goes to `gh` on stdin, never in argv, files or output.

Then it sends a ping and waits for the delivery. Only a `202` counts as success; a `401` means core-api rejected the signature, so the secret does not match core-api's `GITHUB_WEBHOOK_SECRET`. A hook that is already healthy is left alone, so a second run changes nothing.

`import-open-issues` calls core-api's `POST /api/github/repos/<owner>/<repo>/issues/import-open` (core-api URL and caller token as in [core-api token](../core-api-token.md)). The route files a ticket in the product's Multica project for every open issue without one and only links the rest, so it is safe to repeat. The vulcan caller must be allowed that route in pantheon-v2's `config/pantheon-callers.yaml`.

!!! warning
`--fix` makes real changes: it pushes `dev` (only when the remote has none: `seed-dev-branch` checks `git ls-remote` first and refuses otherwise), PATCHes repo settings and branch protection (needs repo admin), opens a pantheon-v2 PR, creates or edits the repo webhook (needs repo admin) and files tickets. Without `--fix` the command only reads.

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

`protect-branches` protects each unprotected branch with admins included, no force pushes or deletions, and pull requests required with zero approvals, so the review closer can still merge.
