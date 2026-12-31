# vulcan provision

Stand up a new repo (or bring an existing one up to the Vulcan standard) so build stories can land there.

## Synopsis

```
vulcan provision [<owner/repo>] [options]
```

## What it does

`provision` runs through a deterministic checklist of provisioning steps, probing current state first so it only executes the missing ones:

1. **GitHub repo** — creates the repo via `gh repo create` if it doesn't exist
2. **Default branch seed** — commits an initial file to `main` so PRs have a base
3. **`dev` branch** — creates `dev` off `main`; all agent build stories target `dev`
4. **Local checkout** — clones to `~/code/<repo>` (or `VULCAN_CODE_ROOT`)
5. **Merge-button policy** — sets merge commits as the default merge strategy (`gh api PATCH`)
6. **Multica registration** — runs `multica repo add` so `target_repo:` dispatch works
7. **Meta manifest** — records the repo in `repos.yaml` in the Pantheon meta repo
8. **Pantheon merge gate** (with `--pantheon-home`) — the repo's `pantheon.gods.yaml` entry, the tenant registry seed, is added through a pantheon-v2 PR with `gate_steps`: one per `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo has that script on `dev`. An existing entry without `gate_steps` gets them through `register-gate-steps`, a separate pantheon-v2 PR on branch `vulcan/gate-steps-<repo>`. If no steps can be registered, the step reports what is missing
9. **UI planning ticket** (`plan-product-ui`) — a new product (a repo it creates, or one whose `.pHive/project-profile.yaml` it scaffolds now) whose profile neither declares a UI nor exempts the repo gets one Multica ticket to plan the full UI, not generated code. It runs once per repo. See the [product standard](../product-standard.md)
10. **GitHub issues → board** (with `--pantheon-home` and `PANTHEON_WEBHOOK_URL` set) — `install-issues-webhook` installs one Pantheon webhook for `issues`, signed with the Portunus secret `github-webhook`, and requires its first ping to be answered `202`. Then `import-open-issues` asks core-api to file a ticket in the product's Multica project for each issue that was already open. Both are skipped when the hook is healthy and every open issue has a ticket. See [maintain](maintain.md#connecting-github-issues-to-the-board)

Vulcan writes nothing under `.github/workflows`: GitHub Actions is not used. Tests run locally, and the merge gate is Pantheon's (`gate_steps`, the PR-body gate block, the review closer).

Every step is idempotent: re-running `provision` on an already-provisioned repo is safe and produces no side effects.

## Self-update contract

With the `ours` settings, `scaffold-update-contract` opens a PR against the working branch.
Use `vulcan import owner/repo --update-contract` to opt in during import. The neutral
`plain` settings exclude this private dependency. Reruns adopt an open proposal.

The PR supplies unsigned `release.json` metadata for 0.1.0, `update.config.json`,
a tagged `@mdostal/updater` dependency in `package.json`, and executable
`scripts/release-surface` and `scripts/release-guard`. Before merging, confirm the
tag is available, refresh the product lockfile, configure the service hooks and
restore test, and generate the product key. Vulcan leaves `release.address` empty for
private repositories. Updates remain unavailable until the repository passes
[the disclosure review](../self-update.md#release-visibility-d7) and the owner
approves and makes it public. Then set `release.address` in `update.config.json`
to `https://github.com/<owner>/<repo>/releases/latest/download/`, the same
address Vulcan supplies for a new public product.

With `--pantheon-home`, review the registry PR alongside the product PR. Land the
product script first. The [guard](release-guard.md) needs a trusted prior manifest
at `previous/release.json` with its surface beside it. Stage them before gating.
The hook compares against the root manifest or the candidate supplied by
`updater-release`. Extend the surface stub with the product's own compatibility
checks. Publish only signed releases built from main.

## Options

| Flag                           | Description                                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `--name <owner/repo>`          | Alternative to positional argument                                                                                            |
| `--public`                     | Create repo as public (default: private)                                                                                      |
| `--no-seed`                    | Skip seeding the default branch                                                                                               |
| `--kickoff`                    | Set the product up completely in the one ways-of-working PR and file its stories as Multica tickets (see [Kickoff](#kickoff)) |
| `--no-brand`                   | Skip branding scaffold (logo, colors)                                                                                         |
| `--description "..."`          | Set the GitHub repo description                                                                                               |
| `--pantheon-home <path>`       | Enable Pantheon integration layer; symlinks checkout into `<path>/pantheon-repos/<repo>`                                      |
| `--gate-step <step>=<command>` | Declare a Pantheon gate step (repeatable); default `verify=scripts/verify` when that script exists                            |
| `--workspace <name>`           | Override the Multica workspace/profile for project creation                                                                   |
| `--dry`                        | Print the planned steps without executing any                                                                                 |

## Kickoff

`--kickoff` (also on `vulcan import` and `vulcan nurse`) takes a repo from "has code and planned stories" to "ready for its first build run" in one command and one PR on `dev`. Besides the ways-of-working rules, `scripts/verify` and `.githooks/pre-push`, that PR adds:

- `hive.config.yaml` with the shared defaults: metrics on, methodology from the repo's epics, thorough review, Multica task tracking and the base branch. Only missing keys are added; every value already there is kept, comments included. A file Vulcan can't merge safely is left alone with a finding.
- `.pHive/project-profile.yaml` filled from a repo scan (summary, stack, tests, layout, rules). An existing profile only gains keys it lacks; no answer is rewritten. The north star (goal, audience, scale, pain points) stays `unknown` until `vulcan kickoff <owner/repo>` asks it, and that command asks only what is still open.
- `.pHive/CONTEXT.md`, `.pHive/cross-cutting-concerns.yaml` and `.pHive/teams/<repo>-team.yaml`, each only when absent.
- `scripts/gate-summary`, which prints the gate block for the PR body, next to `scripts/verify`.

A repo with no detectable tests gets a finding and no `scripts/verify`, never a gate that always passes.

Then every story under `.pHive/epics/*/stories/` becomes a Multica ticket in the repo's project, in dependency order, with `--blocked-by` links to the tickets of its unfinished `depends_on`. Done stories and draft epics are skipped. The first ready story is set `todo` and assigned to `<repo>-build` (unless that agent already has an open story ticket); the rest are `backlog`. Each ticket carries `vulcan_story=<repo>/<story-id>` metadata, so a second run finds them and files nothing new. Existing `.github/workflows` are left for `vulcan maintain` to report.

## Examples

```bash
# Provision a private repo with all defaults
vulcan provision mdostal/my-new-god

# Provision as public with a description
vulcan provision mdostal/my-new-god --public --description "The router god"

# Dry run — see what would happen without doing it
vulcan provision mdostal/my-new-god --dry

# Full Pantheon integration mode
vulcan provision mdostal/my-new-god \
  --pantheon-home ~/code/pantheon-v2
```

## Output

Provision outputs a JSON object with a `steps` array. Each step has:

```json
{
  "name": "create-github-repo",
  "status": "ok",
  "skipped": false
}
```

A `status` of `"ok"` means the step completed (or was already in the desired state). `"skipped"` means `--dry` was passed or the step was gated by a missing prerequisite.

## Related

- [`vulcan import`](#vulcan-import) — bring an already-existing repo up to the same standard
- [`vulcan status`](status.md) — inspect current provisioning state without changing anything
- [`vulcan verify`](verify.md) — smoke-test that a provisioned repo can accept agent builds

## vulcan import

```
vulcan import <owner/repo> [--seed] [--seed-dev] [--verify-only] [--report-path <path>] [...same flags as provision]
```

Like `provision`, but designed for repos that already exist. Two safety defaults differ:

- Seeding is **off** by default (`--seed` / `--seed-dev` opt back in)
- `--verify-only` computes the plan and writes it to a JSON report without executing a single step
