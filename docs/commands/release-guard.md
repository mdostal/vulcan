# vulcan release-guard

Run this gate before publishing a candidate. Supply the last published
[release manifest](../self-update.md) and the proposed manifest for a newer version
of the same product. Keep the previous release and its surface in a trusted location.

```yaml
gate_steps:
  - step: release-guard
    command: vulcan release-guard previous/release.json candidate/release.json
```

Each manifest's `surface` names a sibling file (default `surface.json`).
To generate the candidate surface instead, run from the trusted product checkout
with `--extract`. This runs the executable `scripts/release-surface` with a 30 second
timeout. It must print one JSON object to stdout. Save the same surface with the
published release for the next comparison. The guard never runs a downloaded script.

```json
{
  "config": ["scan.threads"],
  "routes": ["GET /jobs"],
  "mcp": { "search": ["query"] },
  "schema_version": 2
}
```

Omit unused sections. List config keys by their full names, routes by method and
path, and each MCP tool with its required inputs (an empty list is fine).
Use a non-negative integer for stored data. Both surfaces need at least one item.
Adding keys, routes or tools and relaxing input requirements are compatible.
Changing or removing an existing schema version requires a breaking release.
Keep the product's real data compatibility test in its own suite.

For each incompatible change set `kind` to `breaking`, include this version in
`breaking_versions`, and add a `breaks` entry with a user-facing `plain` sentence.
Copy the exact `area` and `what` from the `--json` report's `changes` list.

| Change                 | area   | what                                                              |
| ---------------------- | ------ | ----------------------------------------------------------------- |
| Removed or renamed key | config | `scan.threads` or `scan.threads is now scan.workers` for a rename |
| Removed route          | api    | `GET /jobs`                                                       |
| Removed tool           | mcp    | `search`                                                          |
| New required input     | mcp    | `search requires limit`                                           |
| Changed schema         | data   | `schema_version 2 -> 3` or `schema_version 2 -> removed`          |

Exit 1 blocks publication on any error, including lost breaking versions.
Only record `release-guard` in the final manifest's `checks.steps` after exit 0.
