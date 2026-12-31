# vulcan status

Show the observed provisioning state of a repo — what exists and what's missing — without changing anything.

## Synopsis

```
vulcan status <owner/repo>
```

## What it checks

`status` probes each provisioning dimension and reports whether it is satisfied:

| Dimension            | What is checked                                            |
| -------------------- | ---------------------------------------------------------- |
| `github-repo`        | Repo exists on GitHub                                      |
| `default-branch`     | Default branch (`main`) exists and has at least one commit |
| `dev-branch`         | `dev` branch exists                                        |
| `local-checkout`     | Checkout present at the canonical local path               |
| `multica-registered` | Repo is registered in the Multica workspace                |
| `meta-manifest`      | Repo entry exists in `repos.yaml`                          |
| `merge-policy`       | Merge-button is set to merge commits                       |

## Output

```json
{
  "repo": "mdostal/my-new-god",
  "checklist": {
    "github-repo": true,
    "default-branch": true,
    "dev-branch": true,
    "local-checkout": true,
    "multica-registered": false,
    "meta-manifest": false,
    "merge-policy": true
  }
}
```

Missing items (value `false`) are what `vulcan provision` would fix.

## Examples

```bash
vulcan status mdostal/my-new-god
```

## Related

- [`vulcan provision`](provision.md) — fix the missing items
- [`vulcan verify`](verify.md) — go further and smoke-test live buildability
- [`vulcan drift-check`](#vulcan-drift-check) — compare against the Vulcan manifest

## vulcan drift-check

```
vulcan drift-check <god>
```

Compares the current state of a god's repo against the binding manifest Vulcan maintains. Reports any settings that have drifted from the expected configuration (e.g., merge-button policy changed, CI workflow modified). Non-mutating.
