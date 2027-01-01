# vulcan reap

Clean up after merges: the worktrees and local branches on this machine, and with `--remote` the branches on GitHub. Branches that never got a pull request are for [`vulcan branches`](branches.md).

It reports by default and changes nothing. With `--apply` it removes what the report lists.

## Synopsis

```
vulcan reap [--code-root <dir>] [--scratch-root <dir>] [--apply] [--json]
            [--keep <branch,..>] [--grace-days N] [--scratch-days N] [--cache-days N] [--log <file>]
vulcan reap --remote [--repos <a/b,c/d>] [--apply [--fleet-wide]] [--json]
            [--keep <branch,..>] [--merged-days N] [--log <file>]
            [--audit-only <a/b,..>] [--exclude <a/b,..>] [--no-multica] [--profile <name>]
            [--gods-yaml <path>] [--pantheon-home <path>] [--no-registry]
```

For example: `VULCAN_CODE_ROOT=/srv/code vulcan reap --scratch-root /srv/scratch`.

- `--code-root` (or `VULCAN_CODE_ROOT`): every repo directly under it (a directory with a `.git` directory) is asked for `git worktree list`, and each linked worktree is checked. The main checkout is never a candidate.
- `--scratch-root` (or `VULCAN_SCRATCH_ROOT`): scanned as `<scratch-root>/<project>/<task>/`. Without it, scratch is skipped and the report says so.
- `--log`: where `--apply` writes what it removes, one JSON line each. Default: `$VULCAN_HOME/reap/<time>.jsonl` (`~/.vulcan` without `VULCAN_HOME`).
- `--keep`: branch names to keep, comma-separated. `*` matches anything: `--keep 'client/*'`.
- A flag that the chosen mode does not take is refused.
- `--json`: the plan, and with `--apply` the result of each item, as one JSON document.
- Exit code without `--remote`: 1 when the code root's filesystem is at or above 85%, else 0. With `--remote`: 1 when a repo could not be read or a delete failed.

## Branches on GitHub (`--remote`)

The repos are the fleet of [`vulcan fleet`](fleet.md), with the same modes: `audit-only` repos are reported and never changed, `exclude` repos are skipped. `--apply` needs `--repos`, or `--fleet-wide` for every managed repo. It also needs the registry, which says which repos are `audit-only`; `--no-registry` says every `--repos` entry is yours to change.

A branch is deleted in two cases only:

- `merged`: it points at exactly the head commit of a merged pull request, merged more than `--merged-days` (default 1) ago.
- `contained`: every commit on it is already in the default or working branch, and GitHub's activity list shows no push to it for 7 days.

Everything else is kept, with the first reason that holds:

| Reason              | Meaning                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `default`           | the default branch                                                                                                                              |
| `long-lived`        | `main`, `dev`, `staging`, `next`, `live` and similar in any case, version lines such as `release/1.x`, the working branch, or named in `--keep` |
| `protected`         | protected on GitHub                                                                                                                             |
| `pages`             | GitHub Pages is served from it                                                                                                                  |
| `pr-open`           | an open pull request comes from it, here or in the repo this one was forked from                                                                |
| `base-of-open-pr`   | an open pull request targets it                                                                                                                 |
| `integration`       | two or more pull requests were merged into it                                                                                                   |
| `no-pr`             | it never had a pull request, and has commits of its own                                                                                         |
| `closed-unmerged`   | its pull request was closed without merging                                                                                                     |
| `moved-since-merge` | it gained commits after the merge                                                                                                               |
| `reused`            | several pull requests were merged from it                                                                                                       |
| `base-gone`         | it was merged into a branch that is gone and was not itself merged afterwards                                                                   |
| `merged-recently`   | merged less than `--merged-days` ago                                                                                                            |

A repo that can't be read in full is reported as an error, and nothing in it is deleted. Before deleting, the open pull requests are read again. GitHub is given the commit that was checked and refuses the delete when the branch has moved.

The log is written before each delete and holds the command that puts the branch back:

```
gh api repos/<owner>/<repo>/git/refs -f ref=refs/heads/<branch> -f sha=<commit>
```

GitHub's own "automatically delete head branches" setting is not used for this. It would also delete `dev` after a release pull request in a repo whose default branch is `main`.

## Worktrees

A worktree is listed for removal only when all of these hold. The report names the first one it finds failing.

| Reason it is kept   | Check                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no-branch`         | it is on a branch (not a detached HEAD)                                                                                                                                                                        |
| `long-lived`        | its name is not one that outlives pull requests (`main`, `dev`, `live`, `demo` and similar)                                                                                                                    |
| `tracked-changes`   | `git status` shows no changed tracked files                                                                                                                                                                    |
| `no-remote`         | its upstream's remote, or `origin` when it has no upstream, is a GitHub repo                                                                                                                                   |
| `pr-lookup-failed`  | `gh pr list --head <branch> --state all` answered                                                                                                                                                              |
| `no-pr`             | the branch has a PR, or all its commits are in `origin`'s main line (`contained`)                                                                                                                              |
| `recent`            | when it has no PR, or stands for another branch's PR or an older commit of it: untouched for `--grace-days` (a local branch: by its reflog)                                                                    |
| `pr-open`           | no PR for the branch is open                                                                                                                                                                                   |
| `closed-in-grace`   | the PR is `MERGED`, or `CLOSED` more than `--grace-days` (default 7) ago                                                                                                                                       |
| `pr-head-not-local` | the PR's `headRefOid` is present locally, so the next check can be made                                                                                                                                        |
| `unpushed`          | local `HEAD` equals `headRefOid` or is an ancestor of it. This is what lets squash-merged PRs go                                                                                                               |
| `in-use`            | no process has its cwd inside it, and no systemd service unit (system or user) mentions its path                                                                                                               |
| `untracked-files`   | it holds no untracked files                                                                                                                                                                                    |
| `ignored-files`     | every ignored file in it is in a directory only tools write (`node_modules`, `.next`, `__pycache__` and similar) with no git checkout inside. `build`, `dist`, `out`, `target`, `venv` and logs count as yours |
| `hidden-edits`      | no file is marked `skip-worktree` or `assume-unchanged`                                                                                                                                                        |
| `locked`            | it is not locked                                                                                                                                                                                               |
| `holds-worktree`    | no other worktree lies inside it                                                                                                                                                                               |
| `outside-roots`     | it lies under the code or scratch root; a tool's own worktrees elsewhere are that tool's to remove                                                                                                             |

A worktree whose directory is gone is reported as `missing` and never pruned: if it was only moved or unmounted, pruning could lose its commits.

For each removal the report prints the equivalent commands. `--apply` checks every worktree again right before removing it, its processes and services included. When some processes can't be read (another user's), only a worktree untouched for a day goes. `git worktree remove` is never forced. A local branch goes through `git branch -D`, and only while it still points at the commit that was checked. The log holds the `git branch` command that restores it.

## Local branches

Branches that no worktree has checked out follow the same rules (`merged`, `closed` or `contained`) and go the same way.

## Scratch

Report only: `--apply` never removes scratch.

- **Caches** at the top or project level (`go-build`, `go-cache`, `gocache`, `npm-cache`, `.npm`, `pip-cache`, `yarn-cache`, `pnpm-store`, and `*.tar`, `*.tar.gz`, `*.tgz`, `*.tar.zst` image tarballs) are listed for removal when nothing under them changed for `--cache-days` (default 7).
- **Task dirs** (`<project>/<task>/`) are listed when nothing under them changed for `--scratch-days` (default 7), they hold at least one git checkout, and every checkout in them passes the worktree checks above. A task dir with no checkout has no linked PR and is kept (`no-linked-pr`).

## In-use probes

- Process cwds: `/proc/<pid>/cwd` on Linux, `lsof -d cwd` elsewhere. Processes whose cwd can't be read (another user's, without root) are counted, and the report says the check was partial.
- systemd: `systemctl [--user] list-units --type=service --all`, then `systemctl show` of each unit's `WorkingDirectory`, `ExecStart` and `Environment`. Without `systemctl` (macOS) the report notes that units were not checked.
