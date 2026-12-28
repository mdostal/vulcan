# vulcan reap

Report the agent worktrees and scratch output that can be removed now that their PRs are merged. On 2026-12-17 `/pantheon` on dragon reached 98%: about 8G was worktrees whose PRs had merged and about 12G was stale build output in `/pantheon/scratch` (PANT-3800, vulcan#55).

**This version is report-only.** It reads git, `gh`, `df`/`du` and the process and systemd tables, and prints a plan. It removes nothing; `--apply` is refused. An operator reads the plan before any removal step is added.

## Synopsis

```
vulcan reap [--code-root <dir>] [--scratch-root <dir>] [--json]
            [--grace-days N] [--scratch-days N] [--cache-days N]
```

On dragon: `VULCAN_CODE_ROOT=/pantheon/code vulcan reap --scratch-root /pantheon/scratch`.

- `--code-root` (or `VULCAN_CODE_ROOT`): every repo directly under it (a directory with a `.git` directory) is asked for `git worktree list`, and each linked worktree is checked. The main checkout is never a candidate.
- `--scratch-root` (or `VULCAN_SCRATCH_ROOT`): scanned as `<scratch-root>/<project>/<task>/`. Without it, scratch is skipped and the report says so.
- `--json`: the plan as one JSON document.
- Exit code: 1 when the code root's filesystem is at or above 85%, else 0.

## Worktrees

A worktree is listed for removal only when all of these hold. The first that fails is the reason it is kept.

| Reason it is kept   | Check                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `no-branch`         | it is on a branch (not a detached HEAD)                                                                             |
| `no-upstream`       | the branch has an upstream configured (`lane-*`, `live`, `demo` and similar have none and are reported, not reaped) |
| `tracked-changes`   | `git status --porcelain --untracked-files=no` is empty                                                              |
| `no-remote`         | the upstream's remote is a GitHub repo                                                                              |
| `pr-lookup-failed`  | `gh pr list --head <branch> --state all` answered                                                                   |
| `no-pr`             | the branch has a PR                                                                                                 |
| `pr-open`           | no PR for the branch is open                                                                                        |
| `closed-in-grace`   | the PR is `MERGED`, or `CLOSED` more than `--grace-days` (default 7) ago                                            |
| `pr-head-not-local` | the PR's `headRefOid` is present locally, so the next check can be made                                             |
| `unpushed`          | local `HEAD` equals `headRefOid` or is an ancestor of it. This is what lets squash-merged PRs go                    |
| `in-use`            | no process has its cwd inside it, and no systemd service unit (system or user) mentions its path                    |

A worktree whose directory is already gone (`prunable`) is listed for `git worktree prune`.

For each removal the report prints the commands a later apply step would run: `git worktree remove`, `git branch -D <branch>`, `git worktree prune`.

## Scratch

- **Caches** at the top or project level (`go-build`, `go-cache`, `gocache`, `npm-cache`, `.npm`, `pip-cache`, `yarn-cache`, `pnpm-store`, and `*.tar`, `*.tar.gz`, `*.tgz`, `*.tar.zst` image tarballs) are listed for removal when nothing under them changed for `--cache-days` (default 7).
- **Task dirs** (`<project>/<task>/`) are listed when nothing under them changed for `--scratch-days` (default 7), they hold at least one git checkout, and every checkout in them passes the worktree checks above. A task dir with no checkout has no linked PR and is kept (`no-linked-pr`).

## In-use probes

- Process cwds: `/proc/<pid>/cwd` on Linux, `lsof -d cwd` elsewhere. Processes whose cwd can't be read (another user's, without root) are counted and the report warns that the check was partial.
- systemd: `systemctl [--user] list-units --type=service --all`, then `systemctl show` of each unit's `WorkingDirectory`, `ExecStart` and `Environment`. Without `systemctl` (macOS) the report notes that units were not checked.

## Not in this version

Removal (`--apply`), deleting remote branches when `deleteBranchOnMerge` is off, an allowlist for unowned worktrees, `vulcan reap --pr <url>` as an agent's last step, the nightly schedule and posting the report to the ops channel. They follow once the plan has been checked against dragon's disks.
