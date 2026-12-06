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
6. **CI workflow stubs** — if `dev` is missing `ci.yml` or `promote.yml` in `.github/workflows/`, commits the missing ones on a `vulcan/scaffold-ci-workflows` branch and opens a PR into `dev`, using Vulcan's own workflows as the canonical template. The work happens in a temporary clone, so your local checkout and its current branch are left as they were; the step's detail carries the PR URL
7. **Multica registration** — runs `multica repo add` so `target_repo:` dispatch works
8. **Meta manifest** — records the repo in `repos.yaml` in the Pantheon meta repo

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
