# Design Discussion: vulcan-repo-standing

**Status:** revision 2, **revised after grill** (round 1), the security review and the UI notes. Code
read at `da63bba (private archive)`. This file is the design source for the epic. Inputs in this folder:
`research-brief.md`, `grill-record.md` (V, H, U, C, P), `security-review.md` (RS-S-n), `ui-notes.md`.

Only text under "The owner said" is the owner's. D1 to D12 are **lead decisions**; the owner can change
any of them. Every finding of the grill is answered in section 9.

## 1. What Are We Doing?

The owner said: "you should be able to switch between ours, plain, and run setup and whatever else,
and import and run it with whatever's there, or basically say leave it alone, it's different. And then
Vulcan should just show it in its list as, you know, abnormal, and then fully synced. And we basically
have like green, yellow and red; the red would be things that we haven't chosen one yet."

He also said (recorded 2026-12-29): existing repos on `main` keep working on `main` and keep their own
checks until he says otherwise for each one. They show as yellow. No `dev` branch is made in an
existing repo without his yes.

That is five requests: switch sets, run setup again, take what a repo has and run with it, leave a repo
alone, and a list with three colours. "Run setup" means the walk through the settings, not a repo.

It is done when no command makes `dev` in an existing repo without a yes; a left-alone repo gets no
write, PR or ticket; `vulcan repos` shows each repo's state as a word with a why line; "Keep what it
has" shows what it read and Vulcan then runs with it; a switch shows what changes and can be undone;
setup again starts from today's answers and loses nothing; and the screens do the same through the same
`lib/` functions.

## 2. What I Found

**Vulcan would push `dev` into a `main` repo today.** Before the settings epic (`2ccafa5`), a repo the
registry lists on `main` stayed on `main`. Since S-8, `legacyWorkingBranch()` drops that value
(`lib/layer-records.mjs:180`), `maintain` reports `dev` as missing and fixable
(`lib/maintain.mjs:148`), and `nurse` fixes by default (`bin/vulcan.mjs:622`). `provision` on an
existing repo plans the same step (`lib/provision.mjs:1577`). `import` is safe: it needs `--seed-dev`.

**A failed read looks like a new repo.** `repoExists` is "`gh repo view` returned 0"
(`lib/provision.mjs:1818`), so a GitHub error reads as "missing" and seeding steps are planned.

**Writes have no shared door.** `lib/exec.mjs` sees each command but not the repo or the reason. The
registry's `fleet:` mode is honoured by `fleet`, partly by `baseline`, and by nothing else. `verify`
pushes a branch and is not even counted as a changing run (`bin/vulcan.mjs:125`).

**"No difference found" is not "in sync".** `differenceTotals()` counts a repo without an override as
following, even if its rule file is missing (`lib/working-branch.mjs:160`). No stored check covers every
repo: override rows live in server memory, and `fleet-state.json` leaves out hand-added repos.

**Setup again loses data.** `--force` writes only three keys (`lib/settings-walk.mjs:247`), so places,
accepted deviations and the app icon go without a word.

**No shipped set has changed yet.** `settings/*.yaml` have one commit. So "equal to the old set" is safe
to compare today; vs-16 will be the first change (this answers H6).

**The app already says "Not chosen" for a layer** (`web/src/components/StrictnessBadge.tsx:48`,
`Walk.tsx:52`, `SettingsSummary.tsx:72`). It has no word "Open" on screen; that is CLI text only.

## 3. My Proposed Approach

### D1. One choice per repo

| Value | On screen | What Vulcan does |
|---|---|---|
| `follow` | Follow my settings | Reads and writes as today |
| `keep` | Keep what it has | Reads the repo's own choices once, shows them, then runs with them |
| `leave_alone` | Leave it alone | Reads only. No write, PR or ticket. Names open Vulcan PRs, closes none |
| (none) | no choice yet | Behaves as today (D9) |

A `follow` row may hold `working_branch: dev`. That is the owner's standing yes for that repo: Vulcan
may then make `dev`, also in runs that cannot pass a flag, such as `fleet --apply`. Without it, a `main`
repo under `follow` stays yellow, "Works on main".

### D2. Kept in `$VULCAN_HOME/repos.yaml`

rc-03 is widened before it is built: `{slug, added_at, choice?, chosen_at?, repo_id?, working_branch?,
kept?}`, where `kept` is `{commit, layers}`. `repos.yaml` is an owner file like `settings.yaml`: 0600,
atomic, under a lock, one history line per choice, read-only in the container.

- **Damaged file, unknown choice or two rows for one repo:** every write to every repo is refused.
- **Only the `kept` part of one row is invalid:** writes to that repo are refused, the rest go on. The
  row's repo and choice can still be read, so the harm is known to be local.
- **Missing file:** fine only if the history holds no choice. If it does, writes are refused.
- **Container:** the image sets `VULCAN_REPOS=/etc/vulcan/repos.yaml`. A folder, an unreadable or an
  invalid file refuses. Until Pantheon's dispatcher mounts the file, "missing" alone passes, is written
  in the result, and has a ticket that removes the pass. After that, `VULCAN_REPOS=none` is the written,
  recorded way to run without the file.

### D3. The state of a repo

The first row that fits wins. "Differs" is always measured against the **owner's settings**.

| # | When | Word | Why line |
|---|---|---|---|
| 1 | `leave_alone`, or the registry says `exclude` or `audit-only` | Different | You said to leave it alone / Left alone in Pantheon |
| 2 | Never checked, a needed read failed, or a layer the check reads has changed since | Not checked | the reason |
| 3 | Nothing differs, all of it read | In sync | commit and time |
| 4 | `follow` or `keep`, and something differs | Different | Works on main / Update waiting / Keeps its own / Changed since you kept it |
| 5 | No choice, works on `main` while the settings want `dev` first | Different | Works on main, and what else differs |
| 6 | No choice, and every difference is one he already accepted | Different | Accepted differences |
| 7 | No choice, and something differs | Not chosen | what differs |

A `keep` repo is compared twice. Against the settings, that gives "Keeps its own: tests". Against its
own snapshot, that gives "Changed since you kept it", which comes first when both are true. A repo with
a blocking layer stays "Different" and its why line starts with "1 layer blocks: tests".

What counts: rule file and its pointer, hive config, override rows, working branch, merge buttons,
branch protection, `scripts/verify`, the hook, workflows and gate steps. What does not: promotion lag,
webhooks, open issues, the product standard, and protection the GitHub plan refuses. Under Ours the
registry must have been read for the gate; otherwise the repo is "Not checked", "Merge gate not read".

`vulcan repos check` makes the reading and stores it per repo. A settings save turns a repo grey only
if it changes something the check compares (the stored digest covers just those values).

### D4. Brand

Red for "Not chosen", on repos only. The owner chose it. The exception touches four brand rules: the
three about red and choices, and the one that keeps straw for a difference with a reason. It goes
through `/plugin-hive:brand-system` as a `repo_standing` block. The same story adds the `piece_status`
block that rc-10b needs, because no story had it.

### D5. Switch sets

`vulcan settings switch ours|plain` shows a preview, then asks. Layers equal to any shipped version of
the old set move. Layers the owner changed stay and are listed. Listed places and the icon stay; places
he never listed move with the set, and each is named. An accepted deviation is kept unless the required
value it was accepted against changes; then it is listed and dropped. Each weakened required layer and
each moved place needs its name in the yes. `vulcan settings undo` puts back the file from the last
switch or setup, if nothing was edited since. No repo is touched.

### D6. Setup again

`vulcan settings init --again` runs the same walk from today's values and saves once. Places, icon and
accepted deviations are kept as in D5, the old file is backed up first, and weakening a required layer
needs the same yes by name. `--force` keeps its meaning (start over from a set) but loses nothing any
more. The one-second `first_save` moment plays only when no settings file existed.

### D7. One guard

`mayWrite(repo, action)` in `lib/repo-guard.mjs` answers from `repos.yaml` and the registry mode; the
stricter wins. Every writer (the list is in rs-03; commands added since the plan are on it) asks it at its start, and again before each outside write. It reads the file
fresh each time. Names are compared in one normal form, and by GitHub's repo id when a protected row
exists. The proof is at run time (H7): the shared recording runner in the tests fails any test in which
a write command runs without a "yes" from the guard for that repo.

### D8. `main` stays `main`

**rs-01, the urgent part.** An existing repo gets `dev` only with `--seed-dev` on that run. A registered
`main` is honoured again, as it was at `2ccafa5`, **also when a `dev` branch exists**; that
conflict is always reported as advisory. An unregistered repo with `dev`, `development` or `develop`
works there. One with none works on GitHub's default branch, whatever its name. "Exists" and each branch
have three answers: yes, no, unknown. Unknown plans nothing. Gate steps without `verify` are
advisory only in a registered existing repo that works on `main` (or on its default branch because it has
no `dev`, `development` or `develop`): that is "keep their own checks". A repo on `dev` still fails, as
today (review finding R128-01).

**rs-02, the rest.** For repos that work on their default branch, protection, merge buttons and workflow
removal wait for `--allow protection,merge-buttons,workflows`, and promotion does not block.

A provision that stopped before `dev` needs `--seed-dev` on the rerun. I dropped the run-log rule: it
never expires and does not see other machines (H4, RS-S-04).

### D9. Red repos behave as today

Apart from D8, a repo with no choice gets the same writes as now. For a `main` repo that includes the
rule-file PR into `main`, the webhook and issue import (H3). The base of that PR does not move: `nurse`
already falls back to the default branch. One exception: registry `exclude` and `audit-only` are now
honoured by every command.

### D10. Words

`vulcan import` keeps its meaning, and its first line will say so and name `repos choose ... keep`. On
screen it is "Keep what it has"; the docs explain that this is what the owner called "import and run".
"Not chosen" is the state of a repo in the list, and also the existing word for a layer. They never
stand alone together: layer text always says "layers" ("2 layers not chosen"). A green or yellow repo
without a choice says "Your choice: none yet". rc-07's option becomes "Keep this piece".

### D11. Screens

States, choose control and keep preview go on rc-12's `/repos` (rs-12, after ADR 0003). Switch, undo and
setup again go on the settings screens (rs-11), drawn and reviewed first (rs-10). ADR 0002 gets a dated
line in rs-10.

### D12. Four records that say "this repo may differ"

| Record | Who writes it | Covers | Which wins |
|---|---|---|---|
| `choice` and `kept` in `repos.yaml` | the owner | whole repo; `kept` a layer value | On a kept layer, `kept` beats the settings and the repo's override |
| `.vulcan/settings.yaml` in the repo | the repo | single layers | Beats the settings on a layer that is not required and not kept |
| `accepted_deviations` in `settings.yaml` | the owner | one required layer, one reason | Changes no value. The difference is advisory, not blocking |
| `keep` in rc-07's decisions file | the owner | one piece of the check-up | Changes no layer. Vulcan stops offering that piece |

Order in `mergeSettings()`: base set, owner file, kept, override, environment, flags. `kept` holds only
`choice` and `details`; strictness stays the owner's. I did not build `keep` on `accepted_deviations`
(U6): that record needs a reason written by the repo and never changes what Vulcan writes.

### Slices

| Id | Delivers | Depends on |
|---|---|---|
| rs-01-main-stays-main | no `dev` without a yes; registered `main` honoured; three answers | none |
| rs-02-main-repos-keep-their-setup | protection, buttons, workflows and promotion wait for a yes | rs-01 |
| rs-03-write-guard | the guard in every writer, container mount, two routes behind the token | rc-03 |
| rs-04-repos-choose | `repos choose` follow and leave-alone, standing yes for `dev` | rs-03 |
| rs-05-repo-state | `repos check`, the store, the state rule, the list on the command line | rs-01, rs-04 |
| rs-06-keep-what-it-has | `keep`: read, preview, snapshot, run | rs-05, rc-02 |
| rs-07-setup-again | lossless, prefilled, backed up | none |
| rs-08-switch-sets | switch and undo | rs-07 |
| rs-09-brand-repo-states | brand blocks, tokens, marks | none |
| rs-10-drawings | switch, setup again, `first_save`; ADR 0002 line | none |
| rs-11-settings-screens | routes and screens for those three | rs-07, rs-08, rs-10 |
| rs-12-states-on-repo-list | states and choices on `/repos` | rs-05, rs-06, rs-09, rc-12; Q18 |

## 4. What Could Go Wrong

**High: a second machine does not see "leave it alone".** The choice is local. The container gets a
mount. For other hosts the docs say to set `audit-only` in the registry as well.

**High: `keep` turns repo content into an owner-level value.** This is a second exception to S-1 and is
written into the settings security review as such. Reads are pinned to one commit, only listed values
come out, each weakened required layer needs its own yes, and the snapshot never follows the repo.

**Accepted: one registry edit can put a repo on `main` (RS-S-02).** The registry changes only through
reviewed PRs, this is how it worked before the settings epic, and the owner's answer is about exactly
these repos. The conflict with an existing `dev` is reported on every run.

**Medium: the first list will be mostly red or grey.** That is honest. The row stays calm, and a count
says how many repos wait for a choice.

**Medium: goldens change in rs-01 and rs-02.** Those for a new repo must stay byte-equal.

**Low: a writer only reached by an untested path.** The run-time check cannot see it. Review must ask for
a test with the recording runner for each new writer.

## 5. Dependencies and Constraints

rs-01, rs-07, rs-09 and rs-10 can start now. The repo half waits for rc-02 and rc-03, which need no owner
answer. rc-07 gains rs-03, so rc-08 to rc-10 get the guard through it; rc-11 and rc-12 gain nothing.
rc-10b gains rs-09. vs-11 gains rs-01. Everything works without Pantheon and under Plain, with no
Pantheon names there. Server writes keep vs-12's token, Origin, 64 KiB and `If-Match` rules, and the new
ones refuse `If-Match: *`.

## 6. Open Questions

None blocks the build. The ten questions of the first draft are answered: 1 agreed, within RS-S-10 and
RS-S-11; 2 and 3 yellow; 4 places move, each named; 5 a dated line is enough; 6 waits for a yes; 7
documented exceptions are enough; 8 "run setup" is the settings walk; 9 yes; 10 the default branch.

For the owner, later:
1. **Q18** (check-up epic): ADR 0003, after the drawings. It holds rs-12 only.
2. Four states instead of three: "Not checked" is grey and counted apart. Say so if you want it gone.

## 7. Verification Strategy

```
VERIFICATION PLAN:
  Tools: node --test (lib, CLI, app.inject), vitest (web), scripts/verify for all of it
  Platforms: Linux host, the Vulcan container, Chromium at 1200 and 390 px, light and dark
  Automated: state table row by row; guard check in the shared recording runner; fail-closed cases;
             switch/undo and setup again byte for byte; `main` repos; goldens
  Manual: dry run over the real repo list (vs-11); design-review, visual-qa and axe; the owner sees the
          drawings
  Not verifying: other browsers, a real write to a real repo, Pantheon's dispatcher change
```

## 8. Scale Assessment

```
SCALE ASSESSMENT:
  Files affected: ~55, tests included
  Subsystems: repo writers, settings file, repo list, CLI, server, web, brand
  Migration required: no
  Cross-team coordination: yes (Pantheon dispatcher mount; amended rc- and vs- stories)
  Unknowns: 2 (how many real repos sit on main; how much `keep` can read in real repos)

  RECOMMENDATION: horizontal and vertical plans, then stories; no structured outline (lead's choice)
  RATIONALE: medium-large; twelve slices, each small, across two half-built epics
```

SCOPE_CLASS: single-epic

## 9. Grill findings

| Finding | Answer |
|---|---|
| V1 "import" | D10: `import` says in its first line what it does and names `keep` (rs-06) |
| V2 "differs" from what | D3: from the settings; the snapshot gives its own why line |
| V3 "Not chosen" twice | D10: state of a repo; layer text always says "layers" |
| H1 registered `main` with a `dev` | **Accepted deviation:** `main` is honoured, conflict reported (D8, section 4) |
| H2 rs-01 too large | Split into rs-01 and rs-02 |
| H3 other writes to `main` repos | **Accepted deviation:** as today (D9) |
| H4 run log as proof | Dropped; `--seed-dev` is enough |
| H5 no stored check | rs-05 adds `vulcan repos check` and its store |
| H6 earlier set versions | Checked: none exist; vs-16 adds the first |
| H7 text scan | Replaced by a run-time check in the recording runner |
| U1 four states, grey before red | **Accepted deviation:** grey is no reading, not a fourth verdict; counted apart |
| U2 green without a choice | **Accepted deviation:** nothing differs, so there is nothing to ask |
| U3 yellow for `follow` that drifted | **Accepted deviation:** the why line separates them, blocking first |
| U4 registry modes | D3 row 1 |
| U5 home for the yes to `dev` | `working_branch: dev` in the row (D1) |
| U6 four records | D12 |
| U7 second exception to S-1 | rs-06 writes it into the security review and asks per layer |
| U8 rc- dependencies | Only rc-07, rc-10b, rc-15 and vs-11 gain one |
| C1 second owner file | D2: same rules; history shape in rs-04 |
| C2 `piece_status` has no home | rs-09 |
| P1 data loss fix waits | rs-07 depends on nothing and comes before the switch |
| P2 extra scope | Dropped: `--replace-mine` and its tick box, the run-log rule, the text scan. Undo stays: a switch rewrites the owner's file |
