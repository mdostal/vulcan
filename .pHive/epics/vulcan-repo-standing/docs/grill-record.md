# Grill Record — vulcan-repo-standing

**Source draft:** `.pHive/epics/vulcan-repo-standing/docs/design-discussion.md` (first draft, read at `da63bba (private archive)`)
**CONTEXT.md substrate:** present, but an empty scaffold (no terms yet), so vocabulary was checked against the two `owner-questions.md` files, the brand file and the code instead
**inconsistency_risk_signals:** present (11 signals in `research-brief.md`)
**round_number:** 1
**unresolved_count:** 22
**Generated:** 2026-12-29T17:12:36Z

Code claims were checked by reading the files at `da63bba (private archive)`. Nothing was run. The claims in
section 2 of the draft hold: `legacyWorkingBranch` drops a registered `main`
(`lib/layer-records.mjs:180-195`), the missing-`dev` finding is fixable and blocking
(`lib/maintain.mjs:148-163`), `nurse` fixes by default (`bin/vulcan.mjs:622`), `provision` never
looks at `repoExists` for `seed-dev-branch` (`lib/provision.mjs:1577-1584`), `verify` is not in
`isMutatingRun()` (`bin/vulcan.mjs:125-145`), `--force` writes three keys
(`lib/settings-walk.mjs:247`), and `maintain` asks for protection on `main`
(`lib/maintain.mjs:266`). Where a finding below rests on code, the line is given.

## Summary

- Vocabulary mismatches: 3 findings
- Hidden assumptions: 7 findings
- Unresolved tensions: 8 findings
- Convention violations: 2 findings
- Posture mismatches: 2 findings

Findings that would change a slice are marked **[slice]**.

## Vocabulary mismatches

- **V1** — "import" now names the opposite of what the owner asked for. He said "import and run it
  with whatever's there". D10 keeps `vulcan import` as "bring the repo to Vulcan's settings" and
  calls his request "keep".
  - Draft location: lines 200-205 ("The new thing is called 'keep what it has', never 'import'")
  - Reference: `vulcan-settings/docs/owner-questions.md`, answers of 2026-12-29 ("import what a repo already has and run with it"); `bin/vulcan.mjs:526-570`
  - Why it bites: an owner who types `vulcan import <repo>` to "take what is there" gets PRs into that repo. And after `vulcan import` the repo has no `choice`, so it shows red "Not chosen" although he just acted on it.
  - Question for planner: does `vulcan import` record a choice (`follow`), ask which of the three he means, or at least say in its first line that it is not "keep"? Which story carries that?

- **V2** — "differs" has no fixed baseline. In row 3 and row 4 of D3 it is not said whether a `keep`
  repo is compared with the owner's settings or with its own kept snapshot. D1's "changed since
  you kept it" implies the snapshot; row 4's why line "keeps its own" implies the settings.
  - Draft location: lines 76-81, 108-109
  - Reference: check-up `owner-questions.md`: "Green, in sync: the repo follows the owner's choices. Yellow, different: it differs on purpose"
  - Question for planner: for a `keep` repo, what is "nothing differs" measured against? If against the snapshot, a kept repo is green, and the owner's "abnormal" repos vanish into the green count. If against the settings, when is "changed since you kept it" shown, and in which state?

- **V3** — "Not chosen" is used for two different facts: the owner has recorded no choice
  (rows 5, 6, D1 table), and the red state (row 6 only). A repo with no choice can be grey, green,
  yellow or red.
  - Draft location: lines 71, 107-111
  - Reference: owner: "the red would be things that we haven't chosen one yet"
  - Question for planner: is "Not chosen" the name of the missing choice or of the red state? If the second, what word does the list show for a green or yellow repo that also has no choice?

## Hidden assumptions

- **H1 [slice]** — D8's scope line assumes "registered on `main`" and "has no `dev`" are the same
  repos. They are not. A repo registered on `main` that also has a `dev` branch works on `dev`
  today: the registry value is dropped and the probe finds `dev` (`lib/maintain.mjs:116-131`,
  `lib/working-branch.mjs:46-71`). Under D8 as written its working branch becomes `main`.
  - Draft location: line 176 ("registered on `main`, or has no `dev`, `development` or `develop`")
  - Why this matters: for such a repo rs-01 moves the PR base of `nurse` and `baseline` from `dev` to `main`, reads `.vulcan/settings.yaml` from `main`, and turns off the exact case S-8 was written for. That is a behaviour change for a repo that has a `dev` branch, in the story sold as safe.
  - Question for planner: should the rule be "no `dev`, `development` or `develop` on the remote" only, with a registered `main` plus an existing `dev` left exactly as today? Which test pins that?

- **H2 [slice]** — rs-01 is presented as one clear story. It holds six behaviour changes (no seed
  without a flag in three commands; `main` as an advisory working branch and a new last probe
  result; promotion finding advisory; `gate-steps: lowered` advisory; workflow removal behind a
  new flag; protection of `main` advisory), two new flags, a relaxed security rule (S-8), a
  resume rule from the run log, and open questions 6, 7 and 10. The brief lists tests in six files
  and three goldens that pin today's behaviour.
  - Draft location: lines 174-191, 223, 350-352
  - Why this matters: the urgent part is one thing: no command pushes `dev` into an existing repo. The rest changes what findings say and where PRs go. One PR with all of it is hard to review and hard to revert, and it also waits on Q6, Q7 and Q10.
  - Question for planner: can the first PR be only "`seed-dev-branch` is never planned or fixable for a repo this run did not create, without `--seed-dev`", with advisory findings, protection, workflows and the probe change as a second story? What does a `main` repo look like between the two (blocking finding, no write)?

- **H3 [slice]** — after rs-01 a `main` repo with no choice still gets today's other writes. D9
  says so. `nurse` then opens the ways-of-working PR with `main` as base, `maintain --fix`
  installs the webhook, imports issues and registers gate steps. Today `maintain` returns no
  working branch for these repos, so the base moves.
  - Draft location: lines 176-181, 193-198
  - Why this matters: the owner said these repos "keep working on `main` and keep their own checks until the owner says otherwise for each one". rs-01 stops four writes and leaves the rest, now aimed straight at `main`.
  - Question for planner: which writes may reach an unanswered `main` repo before the owner chooses? If none, does rs-01 need a narrow refusal of its own, since the guard arrives only in rs-02?

- **H4** — the run log is used as proof that Vulcan made a repo, so a rerun may push `dev`.
  The log is a metrics file (`$VULCAN_HOME/runs.jsonl`, `lib/runlog.mjs`), per machine, and in the
  container it sits under `/work/.vulcan`.
  - Draft location: lines 189-191
  - Why this matters: a log entry never expires, so a repo made by Vulcan a year ago whose `dev` was deleted on purpose gets it back. A repo made on another machine or in a container has no entry. The brief proposed a `created_by_vulcan` field in the row instead; the draft dropped it without saying why.
  - Question for planner: what bounds the entry (same run id, an age limit, `dev` never having existed)? Or is "add `--seed-dev`" enough for every stopped provision, with no run-log rule at all?

- **H5 [slice]** — rs-04 assumes a stored check exists. Row 2 needs "settings changed since the
  check", and green needs rule file, override, working branch, hive config and gate all read.
  Today the override rows live in server memory only, baseline and maintain drift live in
  `fleet-state.json`, and `vulcan fleet` does not read `repos.yaml` rows at all
  (`lib/fleet-check.mjs:121-134`).
  - Draft location: lines 113-117, 226
  - Why this matters: for a repo listed only in `repos.yaml` there is no command that produces the facts the rule needs. rs-04 is then a new persisted check plus the rule plus the list output, which is more than its row says.
  - Question for planner: which command runs the check, where is it stored, with which settings hash, and does it work without Pantheon? Is that its own slice before the colour rule?

- **H6** — D5 assumes owner files only ever hold layer records equal to a set version we can list.
  The earlier-shipped list starts empty at rs-06; settings files written by any build before it
  are compared against today's set only.
  - Draft location: lines 144-150
  - Why this matters: if Ours changed between vs-01 and now, untouched layers already look like the owner's own changes, and a switch leaves them behind. Nobody checked.
  - Question for planner: did any shipped layer record change since the first owner file could be written? If unknown, does rs-06 need the list seeded from git history, or a `base_version` stamp instead of a list?

- **H7** — the D7 scan test assumes writers can be found by text (`push`, `POST`, `pr create`).
  The draft itself says it can miss one. `lib/exec.mjs` already sees every `gh`, `git` and
  `multica` call.
  - Draft location: lines 168-172, 258-259
  - Why this matters: the scan is the only defence against a writer nobody listed, and it is the weaker of two available places.
  - Question for planner: why a text scan and not a runtime check in the recording runner (every test that reaches a write argv must have passed through `mayWrite` first)?

## Unresolved tensions

- **U1** — the owner asked for three states; the draft ships four, and grey outranks red.
  A repo with no choice and no check is grey, although "not chosen" is known from `repos.yaml`
  alone with no network call. After every settings change or switch all repos but the left-alone
  ones turn grey.
  - Draft location: lines 107, 113, 230, 266-267
  - Tension: "red would be things that we haven't chosen one yet" against "never show an unproven state".
  - Question for planner: grey is not in section 6. Is it an owner question? And should a repo with no choice be red before any check, with "not checked" as its why line?

- **U2** — a repo with no choice can be green (row 3 comes before rows 5 and 6). It then turns
  red the first time something drifts, with no act by the owner.
  - Draft location: lines 108, 111
  - Tension: green means "follows the owner's choices"; red means "has not chosen". Here red really means "differs and not chosen", and green hides a missing answer. The brief's question 7 (do managed repos start as `follow`?) is not answered.
  - Question for planner: do repos already managed start with `follow` recorded, or is "green with no choice" intended? Which reading was read back to the owner?

- **U3** — yellow now also covers a `follow` repo that drifted or that blocks. The owner's yellow
  is "differs on purpose, or the owner said to leave it alone". A `follow` repo with a pending
  update, and one with a Blocking deviation on a required layer, both show "Different".
  - Draft location: line 109; brief open question 4 (not carried into section 6)
  - Tension: one word for "as I decided" and for "needs my attention". The differences screen shows the same repo as Blocking, with a solid octagon (`brand-system.yaml`, `differences`).
  - Question for planner: what does the list show for `follow` + drift and for `follow` + Blocking, and is that the owner's call?

- **U4** — the registry's `fleet: exclude` and `audit-only` feed the guard but not the colour rule.
  - Draft location: lines 106, 160-161, 240
  - Tension: rc-03's amendment marks these repos "left alone by the registry", yet row 1 fires only on the `repos.yaml` choice. A repo with `follow` in the file and `exclude` in the registry is refused by the guard and drawn as if it follows.
  - Question for planner: is the registry mode an input to the state? What does the list say when the two disagree, and when the registry was not read?

- **U5 [slice]** — the per-repo "yes" to `dev` has no home. D8 wants `--seed-dev` on every run.
  The owner said "until the owner says otherwise for each one". `follow` means "reads and writes
  as today".
  - Draft location: lines 68-69, 181, 109
  - Tension: a `main` repo set to `follow` is yellow "update waiting" for ever, because no unattended run may pass the flag. Or `follow` is the yes, and then D8's flag rule is wrong for it.
  - Question for planner: is choosing `follow` for a `main` repo the owner's yes to `dev`, protection and workflow removal? If not, where is the yes recorded (the brief had `dev_branch_ok`)?

- **U6** — "this repo may differ" would be recorded in four places with four failure rules:
  the repo's `.vulcan/settings.yaml` (repo-owned, a required deviation blocks), the owner's
  `accepted_deviations` (per layer, by reason hash, in `settings.yaml`), `kept.layers` (in
  `repos.yaml`, no reason, may lower a required layer), and rc-07's per-piece `keep` in
  `checkup-decisions.json`. D8 adds a fifth for `main` (an advisory finding), while the git layer
  already has the choice `trunk`.
  - Draft location: lines 76-81, 242, 311-312; `lib/settings.mjs:895-918`
  - Tension: an invalid decisions file means "no decisions" (rc-07 AC6); an invalid `repos.yaml` row blocks every write for every repo (D2). A kept snapshot that a later settings schema no longer accepts would stop all writes everywhere. And `keep` on a repo that has its own override file gives two records for the same layer.
  - Question for planner: could `keep` be "accept these deviations, with what was read as the evidence" on the existing `accepted_deviations` path, instead of a new layer source in `mergeSettings()`? If not, state the order and the winner for each pair, and what a stale kept row does.

- **U7** — `keep` lets a kept value beat a `required` layer. That is a second exception to S-1,
  beyond the S-8 one the draft names. The draft lists it as a risk, not as a rule change.
  - Draft location: lines 77-78, 261-263
  - Tension: "a `required` choice always comes from the owner file" (B12) against "they may differ from a required layer, because the owner said yes".
  - Question for planner: is this written into the security review as its own item, and does the `keep` preview ask per lowered layer, as `settings set` does?

- **U8 [slice]** — the amendments put this epic on the critical path of the check-up epic the owner
  approved "as written, in the order of §8". rc-07 to rc-10 must call `mayWrite` (so they wait
  for rs-02), rc-07 uses kept layers (rs-05?), rc-11 waits for rs-05, rc-10b for rs-08.
  - Draft location: lines 242-246
  - Tension: no cycle was found (rs-02 needs rc-03; rc-03 needs only rc-02; nothing in rs- needs rc-04 or later, unless rs-05 uses rc-04's detectors as the brief advised). But rc-11 now sits behind rs-01 to rs-05 in a row, and only three of these new `depends_on` are written down.
  - Question for planner: which rc- stories get a hard `depends_on`, and can rc-11 ship without `keep` (the choice route added by an rs- story later)? Does rs-05 depend on rc-04? Does rc-03's "a bad row blocks writes" belong in rc-03 at all, since nothing checks it before rs-02?

## Convention violations

- **C1** — D5, D6 and D2 add a second owner file with rules that differ from the first.
  `settings.yaml` has a closed schema, a history line per write and an ETag; `repos.yaml` gets
  a different failure rule per reader (list tolerant, writes strict) and no history shape yet.
  - Draft location: lines 85-92, 283-285
  - Convention: brief, "Owner files: 0600, atomic, sha compare before write, one history line"
  - Question for planner: which story adds the history shapes for a repo choice, and is `repos choose` refused or allowed when the file is read-only (container)?

- **C2** — rc-10b's AC4 allows only the drawings folder, yet the draft asks it to draw four
  states whose brand block comes from rs-08, and notes that `piece_status` "needs a home"
  without giving one.
  - Draft location: line 244
  - Convention: `rc-10b-screen-drawings.yaml` AC4; owner rule "brand, logo, tokens and motion rules come before the first screen"
  - Question for planner: does rs-08 also carry `piece_status`, or does a check-up story? Until one does, rc-10b cannot start.

## Posture mismatches

- **P1 [slice]** — the fix for a known data loss waits behind a larger feature. rs-07 (setup
  again keeps places, accepted deviations and the icon) depends on rs-06 (switch, undo, backups,
  earlier-shipped list). Today `settings init --force` drops them without a word.
  - Draft location: lines 228-229; brief risk "High: setup again silently drops accepted deviations and places"
  - Posture reference: tpm "thinnest slice first"; the draft's own reason for rs-01 ("stops an unwanted write today")
  - Question for planner: can "`--force` carries over places, accepted deviations and icon, and backs up first" be a slice of its own that depends on nothing, with switch built on its backup?

- **P2** — several parts go beyond what the owner asked for (switch, setup again, keep, leave
  alone, a coloured list): `settings undo` with its edited-since check, `--replace-mine`, the
  two-step container refusal with `VULCAN_REPOS=none`, `kept.commit` with "changed since you
  kept it", the text scan for writers, `repos remove` asking, a fourth state with its own shape.
  - Draft location: lines 80, 96-98, 138-142, 170-172, 240
  - Posture reference: grill skill, hidden scope; draft section 8 ("about 45 files")
  - Question for planner: which of these are needed for the first owner-visible version of each request, and which can be listed as deferred with a reason?

## Notes

- **Owner requests, covered or not.** Switch sets: covered (rs-06, screen in rs-09). Run setup
  again: covered (rs-07), per-repo reading asked in Q8. Leave alone: covered (rs-02, rs-03), but
  only on one machine; the draft says so. Coloured list: covered on the command line in rs-04;
  on screen it waits for rc-12, ADR 0003 and vs-19. "Import and run with what is there": last in
  the chain (rc-02, rc-03, rs-02, rs-03, rs-04, rs-05) and narrowed: five layers cannot be read
  and follow the settings, and the word "import" goes elsewhere (V1). Nothing is missing outright;
  `keep` is the one that is watered down.
- **No dependency cycle** between rs- and rc- stories as drafted (see U8). vs-16 and rs-06 can
  land in either order if whichever lands second fills the earlier-shipped list.
- Row 6's "or there is no rule file" is already covered by "something differs", since green
  needs the rule file. Rows 5 and 6 cannot be told apart for a `main` repo under Plain when the
  owner's git layer is `trunk`; the draft does not say which fires.
- rs-02 on its own changes behaviour for registry `exclude` and `audit-only` repos (D9 says so).
  It is the second place, after H1, where a "safe" slice changes what existing repos get.
- `maintain --fix` today also heals a Vulcan-made repo whose `dev` seeding stopped. After rs-01 it
  will not, and `fleet --apply` cannot pass a flag. The draft covers the `provision` rerun only.
- The brief's open questions 4 and 7 were answered inside D3 without being listed in section 6.

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding
ends with a question for the planner; the planner's job is to revise the draft (or document
accepted deviations) before stories are written.
