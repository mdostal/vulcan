# vulcan fleet

One fleet-wide check of the full process baseline (PANT-3795, vulcan#62). For every repo it runs what `vulcan baseline` checks (the Ways of Working files, `hive.config.yaml`, the `CLAUDE.md` pointer) and what [`vulcan maintain`](maintain.md) checks (branch policy, leftover workflows, `scripts/verify` and the pre-push hook, branch protection, and with `--pantheon-home` the `gate_steps` and promotion path). It prints one row per repo.

## Synopsis

```
vulcan fleet [--repos <a/b,c/d>] [--apply [--fleet-wide]] [--json]
             [--pantheon-home <path>] [--gods-yaml <path>] [--no-multica] [--profile <name>]
             [--audit-only <a/b,..>] [--exclude <a/b,..>]
             [--state <path> | --no-state]
             [--file-tickets [--workspace <name>] [--project <id>] [--ticket-status backlog|todo]]
```

Exit 0 means every checked repo is clean. Exit 1 means drift, an error, nothing checked, or a ticket that could not be filed.

## Which repos

With no `--repos`, the fleet is the same one `vulcan baseline` uses: the `host:` and active `gods:` in pantheon-v2's `pantheon.gods.yaml`, plus every GitHub repo registered in Multica (`--no-multica` skips that). It also includes the GitHub-hosted entries of `pantheon.client-repos.yaml` from the same directory. Deferred gods are skipped.

`--repos a/b,c/d` limits the run to those repos. Each one still takes its mode from the registry when the registry lists it.

## Fleet modes

Each repo has a mode:

| Mode         | Checked | Changed by `--apply` | Gets a ticket |
| ------------ | ------- | -------------------- | ------------- |
| `managed`    | yes     | yes                  | yes           |
| `audit-only` | yes     | no                   | no            |
| `exclude`    | no      | no                   | no            |

Set the mode with a `fleet:` key on the repo's registry entry:

```yaml
# pantheon.gods.yaml
gods:
  - name: someone-elses-lib
    repo: thirdparty/lib
    fleet: audit-only

# pantheon.client-repos.yaml (client entries default to audit-only)
clients:
  acme:
    - name: shop
      source: acme/shop
      fleet: exclude
```

Repos default to `managed` and client repos to `audit-only`. An unknown value such as `fleet: audti-only` fails the run, so a typo can't make a client repo managed. `--audit-only` and `--exclude` override the registry for one run. `vulcan baseline` honours the same key: it skips `exclude` repos and never opens a PR on `audit-only` ones.

## Report-only and apply

The command is report-only by default and makes no writes to any repo.

`--apply` reapplies the baseline on `managed` repos only. It runs `maintain --fix` (branch policy, branch protection, `gate_steps`). Where the Ways of Working files, `scripts/verify` or the pre-push hook are missing, it also opens the same idempotent PR that `vulcan nurse` opens. Running it again changes nothing that is already fixed, and an open PR only gains the files it lacks.

`--apply` needs `--repos` to name the repos it may touch. To apply to every managed repo, pass `--fleet-wide`.

## New drift and the state file

Each run compares its findings with the previous run and stores them in a state file. The default is `$VULCAN_HOME/fleet-state.json`, else `~/.vulcan/fleet-state.json`; change it with `--state <path>` or turn it off with `--no-state`. In the state file:

- Each row lists its findings as keys (`baseline:<item>`, `maintain:<check>`).
- `newDrift` holds keys the last run did not have, and `resolved` holds keys that have gone since.
- A repo seen for the first time is marked `firstSeen`.
- Repos this run didn't check keep their last entry.
- A repo that errored keeps its last findings, so a transient `gh` failure doesn't make everything "new" next time.

## Drift becomes a ticket

`--file-tickets` files one Multica ticket per drifted `managed` repo:

- The ticket's title is `Fleet drift: <owner/repo> is off the process baseline`. Its description carries `target_repo`, `base_branch`, the drift list and how to fix it.
- It is filed in status `backlog` (or `--ticket-status todo`), in `--project <id>` when given.
- It is tagged with the metadata `vulcan_fleet_drift=<owner/repo>`. A later run finds the open ticket by that tag and files nothing new. If the repo has drift the last run didn't, that drift is added to the open ticket as a comment.
- Once the ticket is done or cancelled, the next drift files a new one.
- If a new ticket can't be tagged, the run stops and reports it, so a re-run cannot file a duplicate.

Audit-only repos are reported but never ticketed.

## Ariadne reports every 90 days

`--ui-reports` also reads each repo's working branch and reports every repo with a UI and no Ariadne report with contrast and motion from the last 90 days. `--file-tickets` includes this check, so the daily run needs no new setting.

- **A UI** is at least one page or component file outside tests, fixtures and built code. A repo whose pages are not a UI (templates, say) states why in `.pHive/project-profile.yaml`: `ui_report: { exempt_reason: '...' }`. `has_ui: false` alone does not count.
- **The report's age** comes from `measuredAt` in an `ariadne pages` report. For older saved reports it is the date in the path, else the last commit there; the older of the contrast and the motion evidence counts.
- **One ticket per managed repo**, tagged `vulcan_ui_report=<owner/repo>`. While it is open, no second one is filed.
- A repo that can't be read is listed as unknown and gets no ticket.

An overdue report makes the run exit 1, like drift. The check for one PR is [ui-report](ui-report.md).

## Schedule

GitHub Actions is not used. The check runs on a local timer. `scripts/schedule/` has a systemd user service and timer that run the check daily, report-only, and file tickets:

```bash
mkdir -p ~/.config/vulcan ~/.config/systemd/user
cp scripts/schedule/fleet.env.example ~/.config/vulcan/fleet.env   # edit the paths and workspace
cp scripts/schedule/vulcan-fleet.service scripts/schedule/vulcan-fleet.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now vulcan-fleet.timer
systemctl --user start vulcan-fleet.service     # one run now
journalctl --user -u vulcan-fleet.service       # its report
```

Without systemd, use a cron line:

```cron
30 6 * * * cd /path/to/vulcan && node bin/vulcan.mjs fleet --pantheon-home /path/to/home --file-tickets --workspace pantheon >> ~/.vulcan/fleet.log 2>&1
```

The command is a one-shot that exits when it's done, so an event can trigger it too. For example, a Pantheon orchestrator step after a merge to a working branch can run `vulcan fleet --repos <owner/repo> --file-tickets`. Never put `--apply` in a schedule: applying stays a decision someone makes for named repos.

## Output

```
vulcan fleet: 3 checked, 1 clean, 1 drifted, 1 error(s), 1 skipped; 1 new drift item(s)
  [DRIFT] mdostal/a                          managed    wb=dev baseline=0 maintain=1 new=1 (github-workflows.ci.yml)
  [OK   ] acme/shop                          audit-only wb=development
  [ERROR] mdostal/b                          managed    wb=? gh: HTTP 404
  [SKIP ] thirdparty/lib                     exclude
tickets: 1 filed, 0 updated, 0 already open
  + PANT-4001 mdostal/a
```

`--json` prints the whole report: `ok`, the counts, `results[]` with each repo's `baseline`, `maintain`, `findingKeys`, `newDrift`, `resolved` and `pr`, plus `statePath` and `tickets`.

## Self-update rollout

For [vulcan#3](https://github.com/mdostal/vulcan/issues/3), save and inspect a fresh read-only fleet report. Drift can give exit 1 even with a usable report. Check the inventory, errors and modes before filing.

```bash
node bin/vulcan.mjs fleet --pantheon-home /path/to/home --no-state --json > fleet.json
node bin/update-rollout.mjs < fleet.json
node bin/update-rollout.mjs --file < fleet.json
```

Only managed products with failed update checks get GitHub issues. Unknown checks, audit errors, exemptions and process drift alone do not qualify. The preview lists open issues and proposed filings. Resolve duplicate matches or missing links on existing issues (including GigRadar #667) before proceeding. Run one writer at a time. After an interruption, rerun with the same report to reuse open issues. Post the resulting Markdown table on #64. Product owners implement the changes.
