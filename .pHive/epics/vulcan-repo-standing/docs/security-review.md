# Security Review (plan-level audit): vulcan-repo-standing

**Persona:** security-reviewer (plugin-hive `/plan`, epic `vulcan-repo-standing`)
**Inputs:** `design-discussion.md` (first draft), `research-brief.md`, the vulcan-settings (`S-xx`) and
vulcan-repo-checkup (`RC-S-xx`) security reviews, and code at `da63bba (private archive)`. Line numbers are from that tree.
**Mode:** plan audit. Nothing was run. Each finding is a requirement a story must carry. Scores are 0-100;
**80 or more blocks the plan** until the named slice carries the criterion. Existing rules are cited, not repeated.

## Verdict: needs_revision (on the first draft; see "After the revision" at the end)

The shape is right: an owner-side record, one guard in `lib/`, a snapshot for `keep`, preview before every
switch. The open gaps are in what happens when something cannot be read, when the same repo has two names,
and in how much one "yes" covers.

## What I checked in code

- **A failed read looks like a new repo.** `repoExists` is `gh repo view` returning 0 (`lib/provision.mjs:1818`);
  any failure reads as "missing". A failed branch probe gives `hasDevBranch: false` (`:1261-1286`), and
  `probeState` drops its error (`:1834-1836`). `seed-dev-branch` is a separate step that needs only a working
  git remote, so it can still push `dev`.
- **Slug matching is mixed.** `fleet` compares lower-case (`lib/fleet-check.mjs:129-162`). The baseline list
  (`lib/fleet-baseline.mjs:39-90`) and `accepted_deviations` (`lib/settings.mjs:927`) compare exact case.
- **The profile route ignores the owner.** `projectProfilePath(owner, repo)` uses only `repo`
  (`server/index.mjs:438-440`), so `/projects/anything/<repo>/profile` writes the same checkout.
- **The token covers the settings plugin only** (`server/settings-routes.mjs:262-280`). Profile `PATCH` and
  `/workspaces/:id/sync` have the Host/Origin hook but no token. Sync takes `adapter` from the body, and a
  value with `/` is loaded as a module (`lib/adapters/base.mjs:225-240`).
- **`PATCH /settings/layers/:layer` accepts `If-Match: *`**, so it is not a safe pattern to copy for a replace.
- **Missing registry files read as empty:** `collectFleetRepos` and `collectClientRepos` skip a file that is not there.
- **The owner-file write compares the sha, then renames, with no lock** (`lib/settings.mjs:1438-1458`).
- **A merged layer's `strictness` decides whether a repo override is a deviation** (`lib/settings.mjs:917-951`).
- Good and reusable: enumerated choices and details, the 64 KiB and anchor limits, value-free errors, `sanitizeReason()`.

## Findings

### A. `main` stays `main` (S-8 relaxed)

| ID | Score | Finding | Required acceptance criterion | Slice |
|---|---|---|---|---|
| RS-S-01 | 90 | A failed `gh` read makes an existing `main` repo look new, and `dev` is pushed. D8's test for "existing" rests on that read. | Existence and each branch probe have three results: yes, no (a real 404), unknown. Unknown plans no `seed-default-branch`, `seed-dev-branch`, policy or protection step, and says what could not be read. If `create-github-repo` fails, no seeding step runs. Test: `gh` fails with a 502 while git works; no `git push` is recorded. | rs-01 |
| RS-S-02 | 85 | D8 applies when the registry says `main`, even if `dev` exists. One registry edit would then send PRs straight to `main` and turn a lowered gate advisory: exactly what S-8 stops. | The relaxation needs proof that `dev`, `development` and `develop` are all absent. If one exists and the registry says `main`, S-8 stays as today and the conflict is reported, unless the owner's own record for that repo says it works on `main`. Repo files can never trigger the relaxation. Test both cases, and that a new repo is unaffected. | accepted (see below); reporting in rs-01 |
| RS-S-03 | 70 | The relaxation could spread. "Advisory" is per finding, and a repo whose `dev` was deleted would quietly lose its blocking gate finding. | Exactly these become advisory: working branch, promotion `working-branch`, protection, merge buttons, `gate-steps: lowered`. Every other required-layer finding still blocks. A repo last seen with a working branch (`fleet-state.json`) that now has none is a blocking finding, not a `main` repo. S-8's text in the settings review is amended with this list. | rs-02 |
| RS-S-04 | 60 | A `create-github-repo` line in the run log lets a rerun seed `dev`. The log never expires, so an old line would override a later decision to work on `main`. | The line counts only if it is `ok`, for the same slug, and no later `seed-dev-branch` succeeded and no later provision finished `ok`. Otherwise `--seed-dev` is needed. | dropped (see below) |

### B. The guard and `repos.yaml`

| ID | Score | Finding | Required acceptance criterion | Slice |
|---|---|---|---|---|
| RS-S-10 | 90 | The container fails open while no file is mounted. D2 accepts this for a time, but the owner would believe "leave it alone" holds. | If `VULCAN_REPOS` is set to a path and that path is missing, a directory (what Docker creates for a missing host file), unreadable or invalid, every write is refused before the first outside call. A temporary "missing only" pass is allowed until the dispatcher mounts the file; it is recorded in the result, has a named ticket to remove it, and `choose leave-alone` prints that container runs do not see the choice yet. `VULCAN_REPOS=none` is recorded like S-31. | rs-03, rs-04 |
| RS-S-11 | 85 | On the host, "a missing file is not an error" also covers a file that was deleted, or a wrong `VULCAN_HOME`. Every left-alone repo opens again. | Missing is fine only if no choice was ever saved. If the history holds a choice line and the file is gone, writes are refused with the path and how to restore it. Test: choose, delete the file, `nurse` refuses. | rs-03 |
| RS-S-12 | 90 | Two names for one repo slip past the guard: letter case, `.git` or URL forms, and renamed or moved repos (GitHub redirects the old name for API and git). | One `repoKey()` (normalized, lower-case) is used by the guard, `repos.yaml`, the registry lookup and `accepted_deviations`. Two rows with one key make the file invalid. `choose` stores GitHub's numeric repo id when it can read it. Before the first write the guard reads the canonical name and id; if either matches a protected row, that row wins. If that read fails and any protected row exists, the write is refused. Tests: `Owner/Repo`, a URL, and a renamed repo. | rs-03, rs-04 |
| RS-S-13 | 85 | Choices read once at the start of a run go stale. A long `fleet --apply` would still write to a repo the owner just left alone. | `mayWrite` re-reads the file (never a per-run copy) at each writer's entry and again before each outside write step in multi-step writers. A refusal midway stops the remaining steps and lists what was already done. `choose` says that a step already in flight may finish. Test: the choice changes between two repos, and between two steps. | rs-03 |
| RS-S-14 | 80 | The registry half can also fail open: a missing registry file reads as empty, and `baseline` treats a misspelt mode as managed. | If a Pantheon path was given and its registry or client list is missing or cannot be parsed, or a mode is unknown, writes are refused. "Not known" is allowed only when no Pantheon path was given. `baseline --repos` looks up modes as `fleet` does. | rs-03 |
| RS-S-15 | 80 | Some writers identify the repo by something other than its real slug: the profile route ignores the owner, `kickoff` has a folder, and registry or meta steps write to a second repo. | The checkout's `origin` decides, not the route text; no readable GitHub `origin`, or one that differs from the route, means refuse. `:owner` and `:repo` go through `checkSlug` (this also closes the `..` join). Steps that write to another repo check the subject and the target. `verify` and `workspace sync` count as changing runs (S-30). | rs-03 |
| RS-S-16 | 75 | Two `choose` runs at once can lose a row, and the lost row may be the "leave alone". | Writes to `repos.yaml` hold a lock from read to rename, are atomic and 0600, and `choose` re-reads to confirm its row. The path is fixed at start, is not inside the code root (S-34), and is refused in the container (S-33). Moving from `leave_alone` to anything else, or removing that row, needs a named yes. | rs-04 |

### C. `keep`: repo content becomes an owner-level layer

| ID | Score | Finding | Required acceptance criterion | Slice |
|---|---|---|---|---|
| RS-S-20 | 90 | One yes to a long preview can lower a required layer unnoticed. | Each required layer that `keep` would change is listed first, with old and new value, and needs its own confirmation by layer name (S-25). `--yes` alone refuses and lists the names. A layer not confirmed keeps the owner's value. Comparison uses the merged result and `lowersRequired()`. | rs-06 |
| RS-S-21 | 85 | If kept layers replace whole records, a required layer can become `preferred`, and later commits in that repo can then override it with no yes. | `kept.layers` holds only `choice` and `details`. `strictness` always comes from the owner's settings, and a kept required layer stays required: a later repo override on it is a deviation (S-1). Test: keep, then add an override; the result does not change. | rs-06 |
| RS-S-22 | 85 | The repo can change between preview and yes. | Reads are pinned to one commit on the default or working branch, never a PR branch or local tree (S-3). The yes carries that commit and a hash of the previewed layers, and saves exactly those. A mismatch refuses and shows a new preview. | rs-06 |
| RS-S-23 | 80 | Repo files are hostile input: size, YAML aliases, secrets, free text. | All reads go through rc-02's reader with RC-S-10 and RC-S-11 limits (no aliases, size cap, encoded paths). Detectors output only values from the layer's own list; anything else is "could not be read". The result passes `validateSettings` with a new closed `kept` kind and the secret scan, on save and on every load. `places`, `models_keys`, gate commands, `why` and accepted deviations can never come from a repo. | rs-06 |
| RS-S-24 | 70 | Repo text in a terminal preview can hide lines with control codes. | The preview prints only ids and labels from Vulcan's lists, the commit, and paths checked as in RC-S-01. No raw repo text, on screen or in tickets. Test with escape codes in a branch name and a YAML value. | rs-06 |

### D. Switch, undo, setup again, backups

| ID | Score | Finding | Required acceptance criterion | Slice |
|---|---|---|---|---|
| RS-S-30 | 85 | Undo can weaken as much as a switch, and a backup is a file that may have been edited. | Undo restores only the backup named by the last switch or setup line in the history, and only if both hashes match: the current file against "after", the backup against "before". It is validated and secret-scanned before writing, and asks per lowered required layer like a switch. No path is accepted from the user or a request. | rs-08 |
| RS-S-31 | 80 | A switch from Ours to Plain lowers several required layers at once, and moves unlisted places: where checkouts land, which repo gets meta commits, merge-button policy. | The preview compares merged settings before and after. It names every lowered required layer and every changed place. The yes is bound to the current file's hash and that list; `--yes` without the names refuses. Accepted deviations on a layer whose required value changes are listed and become unaccepted. | rs-08, rs-07 |
| RS-S-32 | 75 | D6 backs up an invalid old file. If it was refused for holding a secret, the backup keeps a second copy of that secret. | If the refusal is a secret rule, nothing is copied or replaced, even with `--force`; the message names the field, never the value (S-14), and says to remove and rotate it. | rs-07 |
| RS-S-33 | 70 | Backups can leak, be overwritten, or be missing when needed. | Folder 0700, files 0600, raw bytes, created only if new, name built from time and hash. A symlink in that place is refused. If the backup cannot be written, the settings are not changed. The newest 10 are kept. Backup, compare and rename run under one lock shared with the `PATCH` route. | rs-07 |

### E. Server routes and history

| ID | Score | Finding | Required acceptance criterion | Slice |
|---|---|---|---|---|
| RS-S-40 | 90 | New routes outside the settings plugin get no token check. | Switch, undo, setup again and choice all need the bearer token, JSON only, 64 KiB and a closed body, tested by RC-S-40's route table. `If-Match` is required and `*` is refused. All call the same `lib/` function as the CLI and accept no path. | rs-11, rs-12 |
| RS-S-41 | 80 | A single `confirm: true` over HTTP would be weaker than the CLI. | The body lists the exact names from the preview (`confirm_weaken: [...]`, places too) plus the preview hash. A missing, extra or stale name gives 422 and writes nothing. Leaving `leave_alone` needs its own confirmation field. | rs-11, rs-12 |
| RS-S-42 | 75 | The guard now covers profile `PATCH` and workspace sync, but any local process can call them without a token, and sync can load a module from a path in the body. | Both routes need the token. Over HTTP, `adapter` must be a built-in name. | rs-03 |
| RS-S-43 | 70 | Without a history line, a repo opened for writes cannot be traced, and RS-S-11 and RS-S-30 have nothing to rely on. | New closed shapes for switch, undo, setup again and choice hold only: time, actor, repo key, old and new choice, layer and place names, commit, file hashes, `weakened_required`. No values, no repo text. The line is written under the same lock; if it cannot be written, the command says so and exits non-zero. Guard refusals go in `runs.jsonl` with repo, action and reason. | rs-04, rs-06, rs-07, rs-08 |

rs-05 (state) and rs-09 (brand) need nothing beyond the design: unread is never green, and repo text is shown as text.

## Answers to the draft's questions that touch security

- **Q1:** agreed, with the limits in RS-S-10 and RS-S-11.
- **Q4:** either way is safe if every moved place is named in the yes (RS-S-31).
- **Q6:** yes, wait for a yes; protection and merge buttons are repo-wide changes (RS-S-03).
- **Q10:** treating `master` like `main` is fine if the name comes from GitHub and is encoded (RC-S-10).

Blocking (80 or more): RS-S-01, 02, 10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 30, 31, 40, 41.

## After the revision (added by the technical writer, 2026-12-29)

The slice column above uses the final slice numbers. Each finding scored 70 or more is an acceptance
criterion in the named story; `traceability.md` lists them. This is for the reviewer to confirm, not a new verdict.

- **RS-S-02: accepted risk, decided by the lead.** A registered `main` is honoured even when `dev` exists.
  Reasons: the owner's answer covers exactly these repos, it was the behaviour before the settings epic, and
  the registry changes only through reviewed PRs. What stays from the finding: the conflict is always
  reported as advisory, repo files can never trigger the relaxation, and a new repo is unaffected (rs-01).
- **RS-S-03:** the advisory list also holds workflow removal and gate steps, but only for a registered
  existing repo that works on `main` or, with no `dev`, `development` or `develop`, on its default branch. A
  repo on `dev` keeps the blocking gate finding (review finding R128-01; a test in rs-01).
- **RS-S-04: no longer applies.** The run log is not used as proof. A stopped provision needs `--seed-dev`.
- **RS-S-10:** built as written, `VULCAN_REPOS=none` and the temporary "missing only" pass with its ticket included.
