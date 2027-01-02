# Traceability: owner requests to stories

AC numbers are positions in each story's `acceptance_criteria` list. Sources: the owner's answers of
2026-12-29 and mdostal/vulcan#93. Security ids are in `security-review.md`.

```
TRACEABILITY: Mapped: 6 of 6 owner requests
              Security findings scored 70 or more: 23 of 23 mapped to an AC; RS-S-02 is accepted, not fixed
GAPS: 5, none without an owner (section 3)
```

## 1. Owner requests

| # | He asked | Slices | Shown by |
|---|---|---|---|
| O1 | "switch between ours, plain" | rs-08, rs-10, rs-11 | rs-08 AC1, AC2, AC4, AC7 (preview, switch, names, undo); rs-11 AC3 to AC5 (screen); vs-16 AC6 (old Ours is kept) |
| O2 | "run setup and whatever else" | rs-07, rs-10, rs-11 | rs-07 AC1, AC2 (starts from his answers, loses nothing), AC8 (backup); rs-11 AC6, AC7 (screen); rs-11b (`first_save`) |
| O3 | "import and run it with whatever's there" | rs-06, rs-12 | rs-06 AC1 (reads and runs with it), AC2 (names), AC10 (`import` says how to do this); rs-12 AC7 |
| O4 | "leave it alone, it's different" | rs-03, rs-04, rs-12 | rs-03 AC1 (every writer refuses), AC6 (mid-run); rs-04 AC1, AC2; rc-07 to rc-10 (offers, tickets, archive, pick) |
| O5 | "green, yellow and red; the red would be things that we haven't chosen one yet" | rs-05, rs-09, rs-12, rc-10b | rs-05 AC1 to AC6 (rule), AC11 (counts); rs-09 AC1, AC5, AC6 (marks, exception to the brand rules); rs-12 AC1, AC2 |
| O6 | Repos on `main` keep working on `main` and keep their own checks until he says otherwise, show as yellow, and get no `dev` without his yes | rs-01, rs-02, rs-04, rs-05 | rs-01 AC1 to AC3, AC9; rs-02 AC1, AC5; rs-04 AC3 (his standing yes); rs-05 AC4 (yellow, "Works on main"); vs-11 (real repo list) |

## 2. Security findings

| Id | Score | Finding | Story and criteria |
|---|---|---|---|
| RS-S-01 | 90 | A failed `gh` read makes an existing `main` repo look new, and `dev` is pushed. D8's test for "existing" rests on that read. | rs-01 AC 7, 8 |
| RS-S-02 | 85 | D8 applies when the registry says `main`, even if `dev` exists. One registry edit would then send PRs straight to `main` and turn a lowered gate ... | **Accepted by the lead**; the conflict is reported: rs-01 AC 4; rs-02 AC 8 |
| RS-S-03 | 70 | The relaxation could spread. "Advisory" is per finding, and a repo whose `dev` was deleted would quietly lose its blocking gate finding. | rs-02 AC 5, 6, 8 |
| RS-S-04 | 60 | A `create-github-repo` line in the run log lets a rerun seed `dev`. The log never expires, so an old line would override a later decision to work ... | Dropped with the run-log rule (below 70) |
| RS-S-10 | 90 | The container fails open while no file is mounted. D2 accepts this for a time, but the owner would believe "leave it alone" holds. | rs-03b AC 1, 2; rs-04 AC 9 |
| RS-S-11 | 85 | On the host, "a missing file is not an error" also covers a file that was deleted, or a wrong `VULCAN_HOME`. Every left-alone repo opens again. | rs-03 AC 3 |
| RS-S-12 | 90 | Two names for one repo slip past the guard: letter case, `.git` or URL forms, and renamed or moved repos (GitHub redirects the old name for API ... | rs-03 AC 4, 5; rs-04 AC 8 |
| RS-S-13 | 85 | Choices read once at the start of a run go stale. A long `fleet --apply` would still write to a repo the owner just left alone. | rs-03 AC 6 |
| RS-S-14 | 80 | The registry half can also fail open: a missing registry file reads as empty, and `baseline` treats a misspelt mode as managed. | rs-03 AC 7 |
| RS-S-15 | 80 | Some writers identify the repo by something other than its real slug: the profile route ignores the owner, `kickoff` has a folder, and registry or ... | rs-03 AC 8 to 10; rs-03b AC 4 |
| RS-S-16 | 75 | Two `choose` runs at once can lose a row, and the lost row may be the "leave alone". | rs-04 AC 5, 6, 7 |
| RS-S-20 | 90 | One yes to a long preview can lower a required layer unnoticed. | rs-06 AC 2, 11 |
| RS-S-21 | 85 | If kept layers replace whole records, a required layer can become `preferred`, and later commits in that repo can then override it with no yes. | rs-06 AC 3 |
| RS-S-22 | 85 | The repo can change between preview and yes. | rs-06 AC 4, 11 |
| RS-S-23 | 80 | Repo files are hostile input: size, YAML aliases, secrets, free text. | rs-06 AC 5, 6 |
| RS-S-24 | 70 | Repo text in a terminal preview can hide lines with control codes. | rs-06 AC 7 |
| RS-S-30 | 85 | Undo can weaken as much as a switch, and a backup is a file that may have been edited. | rs-08 AC 8, 9 |
| RS-S-31 | 80 | A switch from Ours to Plain lowers several required layers at once, and moves unlisted places: where checkouts land, which repo gets meta commits, ... | rs-07 AC 4, 5; rs-08 AC 4, 5, 6 |
| RS-S-32 | 75 | D6 backs up an invalid old file. If it was refused for holding a secret, the backup keeps a second copy of that secret. | rs-07 AC 6 |
| RS-S-33 | 70 | Backups can leak, be overwritten, or be missing when needed. | rs-07 AC 8, 9 |
| RS-S-40 | 90 | New routes outside the settings plugin get no token check. | rs-11 AC 1, 2; rs-12 AC 3 |
| RS-S-41 | 80 | A single `confirm: true` over HTTP would be weaker than the CLI. | rs-11 AC 3, 4; rs-12 AC 4 |
| RS-S-42 | 75 | The guard now covers profile `PATCH` and workspace sync, but any local process can call them without a token, and sync can load a module from a ... | rs-03b AC 3 |
| RS-S-43 | 70 | Without a history line, a repo opened for writes cannot be traced, and RS-S-11 and RS-S-30 have nothing to rely on. | rs-04 AC 10; rs-06 AC 9; rs-07 AC 10; rs-08 AC 10 |

## 3. Gaps

| # | Gap | What happens with it |
|---|---|---|
| G1 | Container runs do not see a choice until Pantheon's dispatcher mounts `repos.yaml` | rs-03b records it in every run and files the ticket; rs-04 says so when he chooses |
| G2 | The choice is local to one machine | docs say to set `audit-only` in the registry too (rs-04) |
| G3 | `keep` does not read licence, interface or store | later, with rc-04's detectors; those layers follow the settings and are listed so |
| G4 | The states on screen wait for ADR 0003 (Q18) and rc-12 | the command line has all of it before that |
| G5 | One bad registry edit can put a repo on `main` | accepted (RS-S-02); registry changes go through reviewed PRs |
