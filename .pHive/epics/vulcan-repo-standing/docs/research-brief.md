# Research Brief: vulcan-repo-standing
Read at `da63bba (private archive)`, 2026-12-29. Paths are relative to the repo. Nothing was run against a real repo and no tests were run: every claim comes from reading code. `S-n`, `Bn`, `Qn` are ids from the settings and check-up epics.

## Summary
The owner wants a standing per repo (in sync, different, not chosen), "leave it alone", set switching, setup again and a real import. Vulcan has no per-repo owner record today, and no single place every write to a repo passes through: the `fleet:` modes guard only `fleet` and part of `baseline`. An existing repo on `main` is treated as "`dev` missing", and `nurse` or `maintain --fix` then creates `dev`. The planned `$VULCAN_HOME/repos.yaml` (rc-03) is the natural home for the record. Three things need a decision before stories: the brand forbids red for "not chosen", container runs cannot see `$VULCAN_HOME`, and "differences" today reads only override files, so it cannot prove "in sync".

## Key files & surfaces
### 1. What writes to a target repo, or files work about one
| Entry | What it does | Reads `fleet:` mode? | Evidence |
|---|---|---|---|
| `provision` | creates repo, pushes main/dev, branch policy, webhook, tickets, registry PR, hive PR | no | `bin/vulcan.mjs:478-525`; steps `lib/provision.mjs:2495-3306` |
| `import` | same `provision()`; seeding is opt-in | no | `bin/vulcan.mjs:526-570` |
| `maintain --fix` | seeds dev, branch policy, protection, webhook, issue import, gate steps | no | `lib/maintain.mjs:523-552` |
| `nurse` | `maintain` with fix on by default, hive PR, workflow-removal PR, story tickets | no | `bin/vulcan.mjs:622-681` |
| `baseline --apply` | hive PR | partly, see below | `lib/fleet-baseline.mjs:187-219` |
| `fleet --apply` | `maintain --fix` and the PR | yes | `lib/fleet-check.mjs:215-217,268` |
| `fleet --file-tickets` | drift tickets | yes, managed only | `lib/fleet-check.mjs:497-498` |
| `kickoff` | writes the profile in the local checkout | no | `lib/kickoff.mjs:111-118` |
| `verify owner/repo` | pushes a branch, opens and closes a PR | no; also not in `isMutatingRun()` | `bin/vulcan.mjs:944`; `lib/provision.mjs:3362-3428` |
| `workspace sync`, `POST /workspaces/:id/sync` | adapters may create a project or open a registry PR | no; not in `isMutatingRun()` | `lib/workspace-sync.mjs:61-73`; `server/index.mjs:240`; `lib/adapters/pantheon.mjs:96` |
| `agents provision` | creates agents, not repo files | no | `lib/agent-provision.mjs:131` |
| `PATCH /projects/:o/:r/profile` | writes the profile in a local checkout, no schema check | no | `server/index.mjs:455-472` |
| `workflows`, `reap`, one-shot | report or format only | n/a | `bin/vulcan.mjs:719-741,781-802`; `lib/one-shot.mjs:19` |

- `baseline` skips `exclude` and gives `audit-only` no PR (`lib/fleet-baseline.mjs:190,212`), but `--repos` builds entries with no mode (`:150-155`), so `baseline --apply --repos <excluded repo>` opens a PR. `fleet` keeps registry modes for named repos (`lib/fleet-check.mjs:103-166`). A misspelt mode is an error in `fleet` (`:48-57`) and means "managed" in `baseline`.
- `wireWaysOfWorking` deletes a stale remote PR branch before pushing (`lib/ways-of-working.mjs:537-539`); `removeWorkflowsPr` does the same (`lib/workflows.mjs:430-432`). Both are writes a guard must also stop.

**Choke point: none.** `lib/exec.mjs:13 run()` sees every `gh`/`git`/`multica` call, but only as argv: not the target repo, not the intent. `runHttp` (`:53`) and file writes bypass it. `isMutatingRun()` (`bin/vulcan.mjs:125-145`) knows the command, not the repo, misses `verify` and `workspace sync`, and the server never passes it.

**Smallest guard set.** One function, checked first inside these library entry points (CLI and server share them): `provision()` `lib/provision.mjs:2272`, `verify()` `:3362`, `kickoffStoryTickets()` `:1499`, `maintain({fix})` `lib/maintain.mjs:479`, `wireWaysOfWorking()` `lib/ways-of-working.mjs:318`, `removeWorkflowsPr()` `lib/workflows.mjs:355`, `fileDriftTickets()` `lib/fleet-check.mjs:488`, `syncWorkspaceProjects()` `lib/workspace-sync.mjs:61`, `runKickoff()` `lib/kickoff.mjs:97` (takes a path, not a slug), and the profile PATCH. Later rc-08 filing, rc-09 archive refs and rc-10 picks need it too.

**What exists is not "leave alone".** `repo_owned` protects one file (`lib/ways-of-working.mjs:422-428`). `accepted_deviations` covers one layer and one reason hash (`lib/settings.mjs:646`), and only makes a finding advisory. `fleet: exclude` hides the repo; the owner wants it shown.

### 2. Repos that work on `main`
| Place | Today | Evidence |
|---|---|---|
| `legacyWorkingBranch` | registry `main` dropped when `git` is required dev-then-main-merge (ours) | `lib/layer-records.mjs:180-195` |
| callers | maintain, baseline, provision | `lib/maintain.mjs:116`; `lib/fleet-baseline.mjs:192`; `lib/provision.mjs:1828-1829` |
| effect in maintain | `dev` missing, **fixable** by `seed-dev-branch`; override file not read either | `lib/maintain.mjs:148-163,171` |
| `legacyGateStepsLower` | **blocking** `gate-steps: lowered` | `lib/layer-records.mjs:201-216`; `lib/maintain.mjs:355-364` |
| promotion audit | a second, separate finding on registry `main`; not in the advisory set, so it blocks | `lib/promotion.mjs:33-34,141-147` |
| workflow removal | `nurse` opens a PR removing the repo's GitHub workflows once their replacement gate is registered | `bin/vulcan.mjs:670`; `lib/workflows.mjs:355` |
| `differences` | passes the raw registry branch, so it does read `main` | `lib/working-branch.mjs:125` |

- **No registry entry:** the probe tries dev, development, develop, never `main` (`lib/working-branch.mjs:13,46-71`). Maintain says "dev missing, fixable"; differences says `no working branch (dev)` and counts it unread (`:126-132`), drawn as Blocking (`web/src/screens/SettingsDifferences.tsx:484-492`); `baseline` falls back to the default branch (`lib/ways-of-working.mjs:168-176`) and would aim its PR at `main`.
- **New versus existing:** only `state.repoExists`, probed before anything is created (`lib/provision.mjs:1818`). Nothing keeps it. A provision that created the repo and stopped before seeding dev looks "existing" on the next run. `isNewProduct` is not usable: it is also true when an existing repo lacks the profile (`:1642`).
- **Plain `provision` on an existing repo seeds dev** (`:1577-1584`): the condition never looks at `repoExists`. `seedDevBranch` refuses only when `dev` exists or the remote cannot be listed (`:1362-1399`).

**What has to change:** honour registry `main` for an existing repo, as advisory; make the "dev missing" finding not fixable without a recorded yes; plan `seed-dev-branch` only when this run creates the repo, or the yes is recorded; make `gate-steps: lowered` and promotion `working-branch` advisory for these repos; keep `nurse` from removing their workflows ("keep their own checks"); add `main` as a last probe result for a repo that has no other working branch.

**Tests and goldens that pin today's behaviour:** `test/layer-records.test.mjs:79-108`; `test/maintain.test.mjs:281,331,604, 827-840,1287-1312`; `test/promotion.test.mjs:139-144`; `test/provision.test.mjs:278-292` (existing main, no dev: plans only seed-dev), `:928-1016`, `:5468-5547`; `test/provision.e2e.test.mjs:168,357,412,524,663`; goldens `test/fixtures/goldens/{provision-dry,provision-kickoff,plan-provision}.json`. The goldens hold several repo states: those with an existing repo and no dev change, those for a new repo must not.

### 3. Setup again and switching sets
- **Setup again loses data.** `--force` writes only `{schema_version, base, layers}` (`lib/settings-walk.mjs:247`). `places`, `accepted_deviations` and `app` go silently; the output names only lowered required layers (`:287`). There is no backup, and `yaml.dump` drops comments. Losing `accepted_deviations` makes accepted repos block again.
- **It starts from the set, not from your answers** (`:210`; documented in `docs/settings.md`, `settings init`).
- **`--force` is the only confirmation.** `settings set` asks for the layer name before lowering a required layer.
- **Changing `base` alone does almost nothing.** The owner's layer record always wins (`lib/settings.mjs:895-972`), and init writes all 16 layers (`lib/settings-walk.mjs:241-247`). Only unlisted `places` values and layers would move. A switch therefore has to say what happens to each listed layer: replace all, or replace only those still equal to the old set (needs a compare against the old shipped set). `base` is not patchable (`lib/settings.mjs:722`).
- **A switch is wide.** ours to plain leaves open tickets, main_language, look_and_motion and memory, lowers way_of_working, merge_gate, git and models_keys from required to preferred, and changes the rule file's path and branch (`settings/ours.yaml`, `settings/plain.yaml`; `docs/settings.md`, "What the rule file says").
- **Server:** `POST /settings/init` takes `{set, layers}` and never forces; an existing file gives 409 (`server/settings-routes.mjs:484-515`). It has no `If-Match`, which a replacing route needs.
- **Web:** setup shows "You already have a settings file" and stops (`web/src/screens/SettingsSetup.tsx:137-160`). "Use Ours as is" exists only with no file (`web/src/screens/Settings.tsx:306-331`). The walk drafts from the set's record (`web/src/components/Walk.tsx:54-62`). `SetPicker`, `SetCompare`, `Walk` and its review can be reused; missing are prefill from the current file, a before/after view and the lowering question for many layers at once.
- `first_save` is "once per settings file, never again after a later save" (`.pHive/brand/motion.yaml:72-79`), so a switch or second setup gets the 320 ms `save`, not the one-second moment.

### 4. Import
Today `vulcan import` is `provision()` with seeding off: it brings the repo **to Vulcan's settings** and reads none of the repo's choices into settings (`bin/vulcan.mjs:526-570`). The owner means the reverse: take what is there.

| Layer | Readable from the repo? | Detector today |
|---|---|---|
| way_of_working | yes, if it has `hive.config.yaml` | reverse of `hiveRecords`, `lib/layer-records.mjs:71-88`; no reader exists |
| tickets | yes: `task_tracking.adapter`, `gate_mode` | `lib/layer-records.mjs:95-99`; only the adapter line is parsed, `lib/ways-of-working.mjs:92-127` |
| tests | yes: epics' methodology, runners | `lib/kickoff-setup.mjs:154`, `:420-432` |
| git | partly: branches, `default_pr_base`; not the merge style | `lib/working-branch.mjs:46-71`; `lib/layer-records.mjs:89-94` |
| main_language | partly: a language list in file order, no "main"; includes languages the layer has no choice for | `lib/kickoff-setup.mjs:327-343,404-409` |
| merge_gate | partly: `scripts/verify` and hooks; the Pantheon half is in the registry | `lib/local-verify.mjs:155,490` |
| interface | partly: product standard profile | `lib/product-standard.mjs:73,122` |
| ui_framework | partly: dependency names; no mapping to choices | `lib/kickoff-setup.mjs:477` |
| local_store | weak: dependency names only | none |
| licence | yes in principle | none (rc-04 plans a `LICENSE` check) |
| look_and_motion | weak: `.pHive/brand` present | none (rc-05) |
| when_python, programs_talk, models_keys, memory, updates | no; policy, not visible in files | none |

- `detectProfile` and `scaffoldKickoff` need a checkout (`lib/kickoff-setup.mjs:387,742`); `detectVerifyPlan` works on a path list plus a reader, so it can run over the GitHub API (`lib/local-verify.mjs:155`).
- **The override file** is `.vulcan/settings.yaml`: `{schema_version: 1, overrides: [{layer, choice?, details?, reason}]}` (`lib/settings.mjs:706-750`), read only from the merged working branch (S-3, `lib/working-branch.mjs:82-111`). The repo's own maintainers write it; **Vulcan has no code that writes one**, and `maintain --fix` never touches it (`docs/settings.md`, "Repo overrides"). Limits: only the starred details can be set; a different choice on a required layer is a blocking deviation, so importing under ours produces Blocking rows unless the owner accepts them; it cannot say `not_chosen` or hold `places`; on a repo whose working branch resolves to nothing it is not read at all.
- **Why an owner-side record is needed too:** writing the override needs a PR into a repo the owner may have said to leave alone; it takes effect only once merged; and the repo, not the owner, controls it (Q3: a repo cannot say "not needed" for itself). The owner file cannot hold it now: closed schema (`lib/settings.mjs:734`), and the container mounts it read-only (`docs/container.md:33,72-80`).

### 5. Data for green, yellow, red, and where to keep the choice
| Signal | Source | Kept? |
|---|---|---|
| override rows and findings | `settingsDifferences()` `lib/working-branch.mjs:122-153` | server memory only, lost on restart (`server/settings-routes.mjs:393-402`) |
| rule file state | `ruleFileState()` `lib/ways-of-working.mjs:200` | same |
| baseline and maintain drift, mode, branch | `checkOne()` `lib/fleet-check.mjs:205-285` | `$VULCAN_HOME/fleet-state.json` (`:349`) |
| accepted deviations | owner file | yes |
| pieces and answers | rc-04 `checkups/*.json`, rc-07 `checkup-decisions.json` | planned |
| repo list | `collectFleetRepos` `lib/fleet-baseline.mjs:31-99` + `collectClientRepos` `lib/fleet-check.mjs:75-96`; rc-03 union | planned |

- **"Follows" does not mean in sync.** `differenceTotals` counts any readable repo with no override row and no `repo_owned` file as following (`lib/working-branch.mjs:160-174`), even when its rule file is `missing` or `drifted`. Green has to combine this with baseline and maintain, and a repo never checked must not be green.
- The differences list leaves out client repos and does not honour `exclude` (`server/settings-routes.mjs:236-246`).

| Storage for the choice | For | Against |
|---|---|---|
| **`$VULCAN_HOME/repos.yaml`** (rc-03) | owner side; works without Pantheon; already keyed by slug; survives `init --force` | rc-03 rows are only `{slug, added_at}`, and Pantheon-listed repos have no row; **not visible in the container**, where `VULCAN_HOME` is `/work/.vulcan` (`docs/container.md:150`) |
| new key in `settings.yaml` | mounted in the container; ETag and history exist | schema change; `init --force` drops it; 64 KiB cap; read-only in the container; changes the settings sha of every run |
| `fleet:` in the registry | exists, shared by all machines | needs Pantheon; a cross-repo PR per choice; no word for "not chosen" |
| repo's `.vulcan/settings.yaml` | travels with the repo | repo-controlled; needs a write into the repo; cannot express leave alone |
| rc-07 `checkup-decisions.json` | validated, ETag | per piece; an invalid file means "no decisions" (rc-07), which for leave-alone would **fail open** |

### 6. Overlap with planned stories
| New capability | Covered? | Amendment |
|---|---|---|
| repo list | rc-03 | add standing fields; a choice for a Pantheon-listed repo needs a row; an unreadable file must fail closed for writes; `exclude` repos shown as yellow, not "hidden with a count" (its AC4) |
| record on import | partly, rc-03 appends the slug | record existing versus new, and the choice made |
| leave alone, all commands | not covered (rc-09 refuses only `audit-only` for archives) | new story; rc-07 to rc-10 call the guard |
| `main` stays, no dev without yes | not covered; vs-03 built the opposite (S-8) | new story; vs-11 compares after it, or its diff will not be empty |
| switch sets, setup again | not covered; vs-07 and vs-14 refuse an existing file | new story: lib, CLI, route, screen |
| import choices from a repo | not covered; rc-04 detectors overlap | build on rc-02's reader and rc-04's detectors, not a second scanner |
| standing computed | not covered; rc-04 gives pieces, not a repo state | new pure function used by CLI and `GET /repos` |
| routes | partly, rc-11 | add a standing/choice route; its "same lib function" and param rules apply |
| list screen | partly, rc-12 (counts per piece) | add the state word and mark, and the choose control |
| drawings | partly, rc-10b | draw three states, the choose control and leave alone, light and dark, 1200 and 390 |
| set switch screens | not covered; they sit under `/settings`, which ADR 0002 opened for a first-run walk only | ask whether ADR 0002 needs a line |

ADR 0003 is Proposed until rc-10b's drawings are seen (Q18), so `/repos` routes and screens wait; library and CLI do not (`docs/decisions/0003-repo-checkup-screens.md`, "Gates"). Its action list has no standing or choice route. vs-08, vs-14 and vs-15 are merged although their story files still say `planned`; Q30 (use `listKnownRepos()` in differences) was not part of the merged vs-08.

### 7. Screens and brand
- **Reusable:** the background check with progress and "Not checked yet" (`web/src/screens/SettingsDifferences.tsx:111-128, 240-250`), the filter bar, the table that turns into cards, the unread list, `useDifferencesCheck` and `summaryOf` (`web/src/differences.ts:145-157`), `StatusBadge` (word and icon, `:76-83`; copied again in `SettingsSummary.tsx:13`), `Settings.tsx` token prompt and 412 handling, `ConfirmDialog`.
- The nav has no Repos item yet (`web/src/App.tsx:43-61`).
- **Brand conflict.** "Red is only for something that failed ... a layer that is not chosen [is] not [a] failure" (`.pHive/brand/brand-system.yaml:131`); not chosen is never "Red" (`:142`); "Green is done, red is broken. Neither says anything about a choice" (`:128`); straw and purple are only for a repo that differs (`:127`). The owner asked for red on a repo not chosen yet. Needs a `repo_standing` block added through the brand process, with its own shapes.
- The rule "always a word, and a shape or an outline too" (`:129`) fits the owner's answer as it is. Dashed already means not chosen (`:132,140`), dotted is taken by unknown (`.pHive/epics/vulcan-repo-checkup/docs/ui-notes.md:71`), octagon and page by Blocking and Advisory.

## Patterns & conventions
- Rules live in `lib/`; CLI and server call the same function (ADR 0002, ADR 0003).
- Owner files: 0600, atomic, sha compare before write, one history line, never in a code root (`lib/settings.mjs:847,1438`).
- Changing runs fail closed before the first external call (vs-10). A probe that failed is not "absent" (`lib/provision.mjs:1362-1375`).
- Vulcan never overwrites a repo's own choice (`docs/settings.md`, section of that name).
- Registry or repo input can never lower a required layer (S-1, S-8). Honouring `main` relaxes S-8, so the exception should rest on the owner's record or existing-repo evidence, and be written into the security review.

## Constraints
- No `dev` in an existing repo without a recorded yes. A new repo still gets main and dev.
- Works with no Pantheon and under `plain`; no operator names in plain output (vs-09).
- Goldens for new repos stay byte-equal.
- Server writes keep vs-12's token, Origin, 64 KiB and `If-Match` rules. Screens wait for ADR 0003.

## Risks
- **High:** until section 2 is fixed, `vulcan nurse` on an existing `main` repo pushes a `dev` branch by default.
- **High:** leave-alone kept only in `$VULCAN_HOME` is not seen by container runs or by another machine.
- **High:** an unreadable or invalid choice file read as "no choice" would let writes through.
- **High:** setup again silently drops accepted deviations and places.
- **Medium:** guards placed per command will miss one; a test should walk every mutating entry point.
- **Medium:** open Vulcan PRs, branches, webhooks and tickets remain when a repo becomes leave alone.
- **Medium:** switching to plain changes many repos' expected output at once, so many turn yellow.
- **Low:** two ADRs share number 0002; "0002" alone is ambiguous.

INCONSISTENCY_RISK_SIGNALS:
- Signal: unresolved tension | Where: owner answer vs `brand-system.yaml:127-142` | Detail: red is "failed" and never "not chosen"; the owner wants red for a repo not chosen yet.
- Signal: vocabulary mismatch | Where: "not chosen" | Detail: today a layer with no answer; the new use is a whole repo with no answer. A repo with open layers is not a red repo.
- Signal: vocabulary mismatch | Where: "import" | Detail: the command pushes Vulcan's settings onto a repo; the owner means taking the repo's choices in. ADR 0003 also uses "taking in a repo".
- Signal: vocabulary mismatch | Where: "exclude", "audit-only", "leave it alone" | Detail: exclude means not checked and hidden; leave alone means shown, yellow and never written to. Audit-only is nearer. The differences screen already says Vulcan "leaves it alone" of every repo that differs (`SettingsDifferences.tsx:181`).
- Signal: vocabulary mismatch | Where: "abnormal", "different", "drifted", "Advisory", "Blocking" | Detail: "different" is the agreed word for yellow; "abnormal" is the owner's speech, not a label. A Blocking repo also "differs".
- Signal: vocabulary mismatch | Where: "existing repo" | Detail: `repoExists` is per run; `isNewProduct` also covers existing repos without a profile; `import` means existing by contract.
- Signal: hidden assumption | Where: `differenceTotals` | Detail: no override file is counted as "follows every layer".
- Signal: hidden assumption | Where: repo list | Detail: "all repos" is four different lists (baseline, fleet, differences, meta manifest).
- Signal: posture mismatch | Where: maintain vs differences on registry `main` | Detail: one ignores it, the other reads it, in the same product.
- Signal: posture mismatch | Where: rc-03 AC4 | Detail: hides `exclude` repos; the owner wants them listed.
- Signal: convention violation | Where: `verify owner/repo` | Detail: pushes a branch and PR but is not in `isMutatingRun()`, so it runs with no owner file.

## Open questions
For the owner:
1. Red for "not chosen" breaks the brand rule. Change the rule for repo states, or keep the word and use another colour?
2. On a switch, are layers you changed yourself kept, or replaced by the new set?
3. Does "leave it alone" still allow reading (checks shown), and what happens to open Vulcan PRs and tickets?
4. What colour is a repo that blocks, one that drifted by accident, and one that could not be read? The three states do not say.
5. Does "run setup" for one repo mean the 16-layer walk for that repo, or `provision`/`nurse`?

For the plan:
6. Which source tells the container about leave-alone: a second read-only mount, or the caller?
7. Does every repo listed today start red, or do repos already managed start with "ours"?
8. How is "Vulcan created this repo" recorded, so a stopped provision can finish seeding `dev`?

## Recommendation (synthesis)
1. Keep the choice in `$VULCAN_HOME/repos.yaml` by widening rc-03 before it is built: per slug `choice` (follow, own, leave_alone), `reason`, `chosen_at`, `dev_branch_ok`, `created_by_vulcan`. No row or no `choice` means not chosen. Keep it apart from `settings.yaml`. Mount it read-only in the container, and refuse changing runs when it exists but cannot be read.
2. Add one `assertMayWrite(slug, action)` in the library entry points of section 1, plus a test that runs each of them on a leave-alone repo with a recording runner and expects no write. `fleet: exclude|audit-only` feeds the same function.
3. Ship the `main` fix first, on its own: it stops an unwanted write today and unblocks vs-11.
4. Make setup again keep `places`, `accepted_deviations` and `app`, start from current answers and back up the old file, before any screen offers it.
5. Compute standing in one pure function: leave alone or any difference is yellow, no choice is red, green needs a finished check with no drift; unread and never checked are said in words, not coloured green.

VALIDATION NOTE
- Checked: code, tests, stories, ADRs and brand files at `da63bba (private archive)`; no libraries needed checking.
- Source: codebase-only.
- Confidence: high for sections 1 to 3 and 7; medium for section 4 (detector coverage by reading, not by running) and for golden impact (not regenerated).
- Findings: the real registry was not read, so how many repos sit on `main` is unknown.
