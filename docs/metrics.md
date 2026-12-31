# Metrics

Vulcan keeps a local run log so you can see how often provisioning fails and how long a repo takes to become ready. These are the KPIs named in the [vision](vision.md): Time-To-Ready (TTR), capability-install success rate, and CLI execution duration.

## The run log

Every `provision`, `import`, `verify` and `skill install` run appends one JSON line to:

```
${VULCAN_HOME:-~/.vulcan}/runs.jsonl
```

Set `VULCAN_HOME` to move it (tests point it at a temp dir). Each line looks like:

```json
{
  "command": "provision",
  "repo": "mdostal/my-new-repo",
  "started_at": "2026-09-28T10:00:00.000Z",
  "finished_at": "2026-09-28T10:00:42.310Z",
  "duration_ms": 42310,
  "ok": true,
  "steps": [
    { "step": "create-repo", "ok": true, "duration_ms": 1830, "detail": "created" },
    { "step": "register-multica", "ok": true, "duration_ms": 640, "detail": "registered" }
  ]
}
```

- `command` is `provision`, `import`, `verify` or `skill-install`. For `verify <god>` the `repo` field holds the god name, and for `skill install` it holds the skill name.
- `detail` is truncated to 200 characters. Values of credential-looking environment variables (`*TOKEN*`, `*API_KEY*`, `*SECRET*`, `*PASSWORD*`) are replaced with `[REDACTED]` before anything is written.
- `provision --dry` and `import --verify-only` are logged with `"dry": true`. They execute nothing, so every metric ignores them.
- If a command throws, the run is still logged with `ok: false` and an `error` field.
- A failure to write the log prints a warning and never fails the command itself.

## vulcan metrics

```
vulcan metrics [--since <iso-date>] [--json]
```

It reads only the local run log, with no network calls and no polling. It reports:

| Figure                  | Meaning                                                                |
| ----------------------- | ---------------------------------------------------------------------- |
| runs / success rate     | All non-dry runs, overall and per command                              |
| Time-To-Ready p50 / p95 | Wall time of **successful `provision` runs**, nearest-rank percentiles |
| Step failures           | Every failed step, grouped by command + step, most failures first      |

`--since` keeps only runs whose `started_at` is at or after the given ISO date/time. `--json` prints the raw summary object instead of text.

```
$ vulcan metrics --since 2026-09-01
Vulcan runs since 2026-09-01: 25 (22 ok, success rate 88.0%)
  import             1 runs  100.0%
  provision         22 runs  90.9%
  skill-install      1 runs  100.0%
  verify             1 runs  0.0%
Time-To-Ready (successful provisions, n=20): p50 10.0s, p95 19.0s
Step failures:
      2  provision register-multica
      1  provision create-repo
      1  verify push
```
