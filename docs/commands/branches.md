# vulcan branches

The branches that never got a pull request. [`vulcan reap --remote`](reap.md) deletes what is merged; this lists the rest, puts the list on one ticket per repo, and deletes a branch only after a reviewer has read it and left a proof that Vulcan can check.

## Synopsis

```
vulcan branches [--repos <a/b,c/d>] [--min-days N] [--keep <branch,..>] [--json]
                [--file-tickets [--workspace <name>] [--project <id>] [--ticket-status backlog|todo]]
                [--note-tickets [--note-days N]]
                [--apply --verdicts <file> [--log <file>]]
                [--audit-only <a/b,..>] [--exclude <a/b,..>] [--no-multica] [--profile <name>]
                [--gods-yaml <path>] [--pantheon-home <path>] [--no-registry]
```

The repos are the fleet of [`vulcan fleet`](fleet.md), with the same modes: `audit-only` repos are listed and ticketed but never changed, `exclude` repos are skipped, archived repos are skipped.

## What is listed

Every branch on GitHub whose tip commit is older than `--min-days` (default 7) and that is not in use:

- not the default branch, the repo's working branch, a long-lived name (`main`, `dev`, `release/1.2`, ...) or a `--keep` name;
- not protected, and not the GitHub Pages branch;
- not the head or the base of an open pull request, and not a branch that several pull requests were merged into.

Each listed branch shows:

| Column        | Meaning                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ticket        | The ticket its name carries: `pant-123-fix` is `PANT-123`.                                                                                                                                                                      |
| Last commit   | The tip commit's date.                                                                                                                                                                                                          |
| Commits ahead | Commits on the branch that the main line does not have.                                                                                                                                                                         |
| Files, lines  | What the branch changes, counted from where it left the main line.                                                                                                                                                              |
| On main line  | The share of its added lines that the main line already has. Lines shorter than 4 characters or with no letter or digit (`}`, `);`) are not counted. 100% with no commits ahead means every commit is already on the main line. |
| State         | Why `reap --remote` kept it: `no-pr`, `closed-unmerged`, `moved-since-merge`, `base-gone`, ...                                                                                                                                  |

The main line is the repo's working branch from the registry, else `dev`, else the default branch. Up to 60 changed files per branch are read to measure the share; the rest are counted as unread. Branches younger than `--min-days` are kept in the JSON as `recent`, unmeasured.

It changes nothing on GitHub without `--apply`.

## One ticket per repo (`--file-tickets`)

Each repo with listed branches gets one Multica ticket, tagged with the metadata key `vulcan_branch_review` = `<owner/repo>`. A later run replaces the ticket's description with the new list, also when the list has gone empty. No ticket is filed for a repo with nothing listed. The ticket says how each branch is settled: open a pull request for it, or write a verdict.

## A branch named on its own ticket (`--note-tickets`)

A run that ends without a pull request, after a provider error or at a checkpoint, leaves a branch that nobody looks at. `--note-tickets` finds each branch with no open pull request whose name carries a ticket, at least `--note-days` (default 1) old, and adds a comment on that ticket naming the branch, once: a ticket whose description or comments already name the branch is left alone. A ticket that this Multica login cannot find (another workspace) is counted as not found, not as an error.

## Deleting (`--apply --verdicts <file>`)

Nobody deletes unread work. `--apply` deletes only branches named in the verdicts file, and never one whose verdict does not hold. A verdict:

```yaml
- repo: owner/repo
  branch: old-work
  sha: 0123456789abcdef0123456789abcdef01234567 # the full commit the reviewer read
  verdict: delete
  reviewer: reviewer-name
  proof:
    kind: contained # or lines-on-main, or merged-pr with pr: <number>
```

For each verdict, Vulcan reads the repo again and keeps the branch, with the reason in the log, unless all of these hold:

1. The repo is `managed` in the fleet list, not archived, and the login can push to it.
2. A reviewer is named, and `sha` is a full commit.
3. The branch still points at `sha`, and is still not in use (same rules as the list).
4. The proof checks out now:
   - `contained`: the branch has no commit that the main line lacks.
   - `lines-on-main`: every added line is on the main line, and every changed file could be read.
   - `merged-pr`: pull request `pr` of this repo is merged into the main line or the default branch, and it changed every file the branch changes.
5. The backup: a tag `archive/<branch>` (or `archive/<branch>-<sha7>` when that name is taken by another commit) is created at `sha` and read back from GitHub.

Then the branch is deleted by a conditional update that GitHub refuses if the branch has moved off `sha` since the check. Every step goes to `--log` (default `$VULCAN_HOME/branches/<time>.jsonl`), the delete line with the command that puts the branch back.

Work judged worthless has no proof Vulcan can check: a person deletes that by hand, after tagging it.

`--apply` needs the registry (it says which repos are `audit-only`); `--no-registry` with `--repos` says every named repo is yours to change.

## Exit code

1 when a repo could not be read, a ticket or note could not be written, or a verdict failed; else 0. A kept verdict is not a failure.

## Schedule

`scripts/schedule/vulcan-branches.service` and `.timer` run it daily as a systemd user timer with `--file-tickets --note-tickets`, never `--apply`. They read `~/.config/vulcan/fleet.env` (see [fleet](fleet.md#schedule)); `VULCAN_BRANCHES_ARGS` sets the arguments. Install:

```bash
cp scripts/schedule/vulcan-branches.* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now vulcan-branches.timer
```
