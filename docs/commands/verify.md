# vulcan verify

Smoke-test that a provisioned repo can actually accept an agent build story — or confirm that a god's provisioning bindings are intact.

## Synopsis

```
# Smoke-test buildability for a repo
vulcan verify <owner/repo>

# Confirm god bindings
vulcan verify <god>
```

## Repo smoke-test

When given an `owner/repo` slug, `verify` runs a live end-to-end test that mirrors exactly what an agent would do when landing a build story:

1. Creates a short-lived branch off `dev`
2. Commits a small test file
3. Pushes the branch to GitHub
4. Opens a draft pull request targeting `dev`
5. Confirms the PR appears in the GitHub API
6. **Cleans up** — deletes the PR and branch

If all six steps succeed, an agent can land build stories in this repo. If any step fails, the error output shows exactly where the breakdown occurred.

!!! warning
    `verify` makes real GitHub API calls and creates/deletes real branches and PRs. It requires an authenticated `gh` CLI and write access to the target repo.

## Examples

```bash
# Smoke-test a repo
vulcan verify mdostal/my-new-god

# Check god bindings
vulcan verify auriga
```

## Output

```json
{
  "repo": "mdostal/my-new-god",
  "steps": [
    { "name": "create-branch",  "status": "ok" },
    { "name": "commit-file",    "status": "ok" },
    { "name": "push-branch",    "status": "ok" },
    { "name": "open-pr",        "status": "ok" },
    { "name": "confirm-pr",     "status": "ok" },
    { "name": "cleanup",        "status": "ok" }
  ],
  "result": "pass"
}
```

A `result` of `"pass"` means the repo is buildable. Any step with `"status": "error"` will include an `error` field with the failure message.

## God binding verify

When given a god name (e.g., `auriga`, `vulcan`) instead of an `owner/repo` slug, `verify` checks that the provisioning bindings recorded in the Vulcan manifest still match the live GitHub state. This is a non-destructive check — no branches or PRs are created.

## Related

- [`vulcan status`](status.md) — check provisioning state (non-destructive)
- [`vulcan provision`](provision.md) — fix a repo that fails `verify`
