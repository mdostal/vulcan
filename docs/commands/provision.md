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
4. **Local checkout** — clones to `~/Documents/work/dostal/code/<repo>` (or `VULCAN_CODE_ROOT`)
5. **Merge-button policy** — sets merge commits as the default merge strategy (`gh api PATCH`)
6. **Multica registration** — runs `multica repo add` so `target_repo:` dispatch works
7. **Meta manifest** — records the repo in `repos.yaml` in the Pantheon meta repo
8. **Pantheon merge gate** (with `--pantheon-home`) — the repo's `pantheon.gods.yaml` entry, the tenant registry seed, is added through a pantheon-v2 PR with `gate_steps`: one per `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo has that script on `dev`. An existing entry without `gate_steps` gets them through `register-gate-steps`, a separate pantheon-v2 PR on branch `vulcan/gate-steps-<repo>`. With neither a declared step nor `scripts/verify`, that step fails and says so
9. **UI planning ticket** (`plan-product-ui`) — a new product (a repo it creates, or one whose `.pHive/project-profile.yaml` it scaffolds now) whose profile neither declares a UI nor exempts the repo gets one Multica ticket to plan the full UI, not generated code. It runs once per repo. See the [product standard](../product-standard.md)
10. **GitHub issues → board** (with `--pantheon-home` and `PANTHEON_WEBHOOK_URL` set) — `install-issues-webhook` installs one Pantheon webhook for `issues`, signed with the Portunus secret `github-webhook`, and requires its first ping to be answered `202`. Then `import-open-issues` asks core-api to file a ticket in the product's Multica project for each issue that was already open. Both are skipped when the hook is healthy and every open issue has a ticket. See [maintain](maintain.md#connecting-github-issues-to-the-board)

Vulcan writes nothing under `.github/workflows`: GitHub Actions is not used. Tests run locally, and the merge gate is Pantheon's (`gate_steps`, the PR-body gate block, the review closer).

Every step is idempotent: re-running `provision` on an already-provisioned repo is safe and produces no side effects.

## Options

| Flag | Description |
|------|-------------|
| `--name <owner/repo>` | Alternative to positional argument |
| `--public` | Create repo as public (default: private) |
| `--no-seed` | Skip seeding the default branch |
| `--kickoff` | Run interactive kickoff after provisioning |
| `--no-brand` | Skip branding scaffold (logo, colors) |
| `--description "..."` | Set the GitHub repo description |
| `--pantheon-home <path>` | Enable Pantheon integration layer; symlinks checkout into `<path>/pantheon-repos/<repo>` |
| `--gate-step <step>=<command>` | Declare a Pantheon gate step (repeatable); default `verify=scripts/verify` when that script exists |
| `--workspace <name>` | Override the Multica workspace/profile for project creation |
| `--dry` | Print the planned steps without executing any |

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
  --pantheon-home ~/Documents/work/dostal/code/pantheon-v2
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
