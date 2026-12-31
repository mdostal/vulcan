# vulcan lookalikes

Report scripts that do the same job in more than one place, so one shared tool can replace the copies.

**It is a report, not a gate.** It reads files and `git ls-files`, changes nothing and always exits 0.

## Synopsis

```
vulcan lookalikes [--code-root <dir>] [--scratch-root <dir>] [--json]
                  [--top N] [--min-places N] [--exclude <a/b,c/d>]
```

- `--code-root` (or `VULCAN_CODE_ROOT`): the repos to read, up to five levels down.
- `--scratch-root` (or `VULCAN_SCRATCH_ROOT`): the scratch task dirs to read as well, as `<scratch-root>/<a>/<b>/`. Without it, scratch is skipped and the report says so.
- `--top`: how many groups to show (default 20).
- `--min-places`: how many places a group must span (default 2).
- `--exclude`: repos to leave out, by GitHub name: a mirror or an archive copies its source on purpose. The report names them.
- `--json`: the report as one JSON document, with every member of each group.

## What counts

- **A script** is a tracked `sh`, `py`, `js`, `ts`, `rb` or `pl` file under a `scripts`, `tools`, `bin` or `hack` directory, or a file there with no extension and a `#!` line. In scratch, untracked scripts count anywhere.
- **Not compared:** tests, fixtures, config files, vendored and built code, scripts under 8 lines of code, and the files Vulcan writes into every repo (`scripts/verify`, `.githooks/*`).
- **A place** is a repo, by its GitHub name, or a scratch task dir. Ten checkouts of one repo are one place.
- **Alike** means the code is the same without comments and spacing, or the runs of five tokens overlap by 60% or more with the longest script of the group.

Scripts that sit side by side in the same places were copied as a kit and are one finding, with every file named.

Groups are ordered by places, then copies, then length. A group with a member in `dostal-tools`, or in the private tools repo named by `VULCAN_PRIVATE_TOOLS_REPO`, says so: that tool exists, and the copies should use it.

It finds copied and lightly changed code. Two scripts written separately for the same job usually share too little text to be found.
