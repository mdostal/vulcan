# Grill Record — vulcan-settings

**Source draft:** `.pHive/epics/vulcan-settings/docs/design-discussion.md`
**CONTEXT.md substrate:** present, but an empty scaffold (no terms, paths or conventions), so this pass ran at reduced fidelity
**inconsistency_risk_signals:** absent as a named field. The research brief's `## Risks` section (`research-brief.md:61-71`) was used as the signal list.
**round_number:** 1
**unresolved_count:** 14
**Generated:** 2026-12-29T00:00:00Z

Grilled by: tpm (independent adversary, not the author). The claims below were checked against
`vulcan` at `c061124`. Cited code lines are from that tree.

## Summary

- Vocabulary mismatches: 2 findings
- Hidden assumptions: 7 findings
- Unresolved tensions: 4 findings
- Convention violations: clean
- Posture mismatches: 1 finding

## Vocabulary mismatches

- **V1 — "layer" means three different things.** #89 asks for "one choice per layer" and lists 15 named layers. The draft uses "layer" in three ways: a #89 layer (line 31-34), a dotted sub-key (`git.review_depth`, line 304), and a home for `hiveDefaults()`'s 13 rows. `review_depth` is a plugin-hive `developer` key (`lib/kickoff-setup.mjs:174`), not part of the git layer. Q16 (line 281-282) then adds a separate `places`/`defaults` block for values that aren't layers. Nothing says which block each of the 13 hive rows lives in, or how a repo override (Q8 `{layer, choice, reason}`) names a single key inside a layer.
  - Draft location: lines 31-34, 107-108, 257-260, 281-285, 304
  - Reference: vulcan#89 "Layers to go over" table; `lib/kickoff-setup.mjs:166-180`
  - Question for planner: Is a layer one choice (as #89 says) or a group of keys? Where does each `hiveDefaults()` row live, and what does an override address?

- **V2 — "no trace of Pantheon" has no agreed edge.** The done-when item names Pantheon, Multica and Mnemosyne (line 47-48). The test regex adds Portunus and Consus (line 307). The plain set would still write many Vulcan-branded artifacts:
  - `.vulcan/settings.yaml` (Q8)
  - branch `vulcan/ways-of-working` (Q10)
  - "Scaffolded by Vulcan" in `scripts/verify` and the pre-push hook (`lib/local-verify.mjs:185`)
  - "(the Pantheon Builder god)" in the seed README (`lib/provision.mjs:2456`)
  - `Dostal-Pantheon-Hive-v1` as the default meta repo name (`lib/provision.mjs:58`)

  Vulcan is a Pantheon god, and the regex does not catch "vulcan" or "dostal". Step 1 (line 113-114) also has the models-and-keys layer name Portunus with no set qualifier. Under the plain set, that is a Pantheon name.
  - Draft location: lines 47-48, 113-114, 243-246, 253-255, 306-307
  - Reference: vulcan#89 done-when #3
  - Question for planner: Does the word "Vulcan" count as a Pantheon trace in a plain-set repo? Do `.pHive/` and plugin-hive count? What does the plain set's models-and-keys layer name instead of Portunus?

## Hidden assumptions

- **H1 — "Parity = plan arrays are equal" covers step names, not what the steps write.** `planProvision` returns `{step, why}` only (`lib/provision.mjs:1526-1756`). Most settings-driven output is produced inside the executor and the scaffolders:
  - seed README text (`:2456`)
  - `scaffoldLocalVerify` script and hook text, plus the `<!-- pantheon-gate -->` PR-body block (`lib/local-verify.mjs:162,185,226`)
  - `scaffoldKickoff` output: `detectProfile`, `renderConcerns`, `renderTeam` (`lib/kickoff-setup.mjs:392,585,641`)
  - `MINIMAL_HIVE_CONFIG` (`lib/ways-of-working.mjs:34-45`)
  - commit messages and PR titles (`lib/ways-of-working.mjs:399-404`)

  Step 2's goldens (line 117-119) pin the rule file, the `hiveDefaults()` rows, the plan arrays and the baseline report. They do not pin any of the above. Step 2 also collapses `hiveDefaults`, `MINIMAL_HIVE_CONFIG` and `patchHiveConfig` into one source (line 121). But they produce different outputs on purpose: a 3-key minimal file for non-kickoff wiring, and 13 rows for kickoff. A single source that writes the full set on `baseline --apply` would change every non-kickoff PR, and no listed golden would catch it.
  - Draft location: lines 64-67, 116-121, 301-303
  - Why this matters: "ours" could pass every parity test listed here and still change the files and PRs the fleet receives.
  - Question for planner: Which executor and scaffold outputs get goldens (file bytes, commit message, PR title and body)? Does the minimal-vs-full hive config split survive the collapse?

- **H2 — The fleet dry-run evidence runs the wrong command for the claim.** Done-when #2 says "a dry run over the fleet proposes nothing today's version would not". The manual check (line 313-314) is `vulcan baseline` in report mode. That command only audits the rule file, the hive-config adapter and the `CLAUDE.md` pointer (`lib/fleet-baseline.mjs:182-230`). The draft also routes these through settings:
  - branch policy (`DESIRED_BRANCH_POLICY`)
  - gate steps
  - product standard
  - promotion thresholds
  - workflows

  Those findings come from `maintain`/`fleet`. `vulcan fleet` is the existing report-only fleet-wide command that covers both baseline and maintain, and it already diffs against `fleet-state.json` (`bin/vulcan.mjs`, `fleet` usage). `provision --dry` works on one repo, not the fleet. The real `pantheon.gods.yaml` is also still unread (line 201-202), so the repo list for the evidence run is unknown.
  - Draft location: lines 45-47, 201-202, 313-314
  - Why this matters: parity could hold for baseline and break for maintain or fleet, and the attached evidence would not show it.
  - Question for planner: Is the fleet evidence a `vulcan fleet` report (plus `provision --dry` on a sample) on today's release and on the new build, diffed? What is the source of the repo list?

- **H3 — "Known earlier Vulcan output" cannot come from the generator.** Step 4 says the rule file may be updated when it equals a known earlier Vulcan output, and section 5 says this "needs the generator" (line 191-192). But earlier outputs are past versions of the template. `git log -- templates/pantheon-ways-of-working.md` shows 8 commits. `renderRules(settings)` can only render the current settings, not history. The same applies to earlier `MINIMAL_HIVE_CONFIG` and `CLAUDE_MD_POINTER` text. Without a recorded set of past outputs, every repo on an older template counts as "the repo's own choice". Those repos then never get upgrades, which proposes less than today without anyone deciding it.
  - Draft location: lines 132-134, 190-192, 262-265
  - Why this matters: the step-4 dependency is mis-stated, and the upgrade path for older repos is undefined.
  - Question for planner: Where does the list of known earlier outputs come from (hashes of all 8 template versions, kept in the repo)? Does that list also cover future renders from a changed owner file?

- **H4 — Rendering section by section assumes sections line up with layers, and they don't.** Line 58-59 says the template's eight sections "line up with the #89 layers", but there are 15 layers and 8 sections, and they cross-cut:
  - §1 (Hive loop) names Multica, Mnemosyne, `pantheon.gods.yaml` and the Pantheon gate.
  - §3 (merge gate) names Pantheon and gods.yaml.
  - §6 bundles tickets, memory, secrets and Consus escalation.
  - Consus maps to no #89 layer at all.

  Turning off the tickets layer (done-when #1, line 304) has to edit sentences in §1, §5 and §6. Meanwhile "ours" must stay byte-equal.
  - Draft location: lines 58-59, 126-130, 304-305
  - Why this matters: a renderer built one section per layer cannot meet both the byte-parity goal and the one-setting-change goal.
  - Question for planner: What is the layer-to-sentence map for the current template? Which layer owns the Consus escalation text?

- **H5 — Provision has more plain-set leaks than step 2 gates.** Step 2 gates `register-multica`, `plan-product-ui`, `register-mnemosyne-scope`, `setup-branding` and the meta repo (line 122-124). Note that `register-mnemosyne-scope` and every other Pantheon-integration step are already `--pantheon-home`-gated (`lib/provision.mjs:1648-1735`). The code shows more:
  - `seed-default-branch` writes a README naming "the Pantheon Builder god" (`:2456`). It does so in a temp clone that is deleted (`:2470-2476`), so "search every written file" over the checkout misses it unless the fake git records pushed content.
  - `hive-wiring` + `story-tickets` (`:1736-1741`, `:3224-3255`) file Multica tickets on `--kickoff`, and no layer gates them.
  - `recordItemStatus(state.metaFile, …)` runs at 17 call sites (setup-vision, branding, etc.). It writes `<metaRepo>/repos.yaml` even when `record-meta` is left out.
  - `probeState` always runs `assertMulticaProfile` and `multica repo list` (`:1790-1815`).
  - Commit messages and PR titles say "Pantheon … Multica" (`lib/ways-of-working.mjs:399-404`).
  - `local-verify` writes "Pantheon merge gate" comments and the `<!-- pantheon-gate -->` block.

  The plain-set test scope, "no file, step or PR body" (line 306-307), leaves out commit messages, PR titles, branch names, files written outside the repo (the meta manifest), and processes started (`multica`).
  - Draft location: lines 82-85, 121-124, 154-157, 306-307
  - Why this matters: done-when #3 could pass the planned test while the repo's first commit and PR still say Pantheon.
  - Question for planner: Does the gating list include seed README, story-tickets/hive-wiring, every `recordItemStatus` write, commit and PR text, and local-verify text? Does the leak test capture pushed commits, PR titles and spawned commands?

- **H6 — The container fallback and mount are assumed, not checked.** Line 168-169 says the container "has no `~/.vulcan` unless one is mounted". But the `Dockerfile` sets `VULCAN_HOME=/work/.vulcan` (`Dockerfile:57`), so it sits inside the same `/work` volume that holds repo checkouts. The fallback "missing → shipped 'ours'" (line 169-170, Q6) means a plain-set owner whose file did not mount gets Pantheon artifacts written. The run "says so in the result" only after the writes have happened, which violates done-when #3. The draft also doesn't say whether the file is mounted read-only, or whether `settings set`/`init` may run inside the one-shot container.
  - Draft location: lines 168-170, 234-237
  - Why this matters: this is a trust and correctness boundary. Either the wrong set gets applied silently-then-reported, or a checkout in the same volume could sit next to the owner's settings.
  - Question for planner: On a missing settings file, does the runner fail closed (refuse to write) instead of falling back to "ours"? Where exactly is the file mounted, and is it read-only?

- **H7 — The settings server routes inherit an unauthenticated, unvalidated PATCH.** The server is a local, unauthenticated API (`server/index.mjs:428-430`). Today's `PATCH /config` does `{...current, ...body}` with no schema check (`:345-357`). The draft's `PATCH /settings` would be a "thin wrapper" (line 143) over a file that controls every repo, including `required` layers like the merge gate and no-Actions. The draft does not say that PATCH runs the same schema and key-value rejection as the loader (line 113-114, 310). It also does not say that strictness downgrades need any confirmation.
  - Draft location: lines 113-114, 142-145, 310, 312
  - Why this matters: any local process could weaken an owner-wide `required` layer, or write a secret into the file, through the UI path.
  - Question for planner: Does every write path (CLI `set`, `init`, `PATCH`) go through `lib/settings.mjs` validation, including the secret check? Is a `required` → lower change treated differently?

## Unresolved tensions

- **U1 — `not_chosen` = `off` conflicts with "ours" byte parity and with #89's "never as no".** "To ask" layers ship `not_chosen` in both sets (line 112-113), and Q13 says `not_chosen` behaves like `off`: Vulcan writes and checks nothing (line 268-269). But today's template §7 already says "its own local store" and "links to other products go through adapters" (the Q2 and Q4 layers). There are two ways out, and both break something:
  - If `not_chosen` writes nothing, `renderRules(ours)` drops those lines and byte parity breaks.
  - If it writes them, the template has quietly decided parts of Q2 and Q4.

  Q5 (line 230-231) also has `maintain` report the unset licence as advisory, which is a new finding on every repo that today's version does not emit. Treating skipped as off also means skipped acts as "no", which is what #89 forbids.
  - Draft location: lines 39-40, 112-113, 127-128, 225-231, 267-270
  - Tension: keep "to ask" open versus reproduce today's text and findings exactly.
  - Question for planner: In "ours", what do the Q2/Q4 lines of §7 render from while those layers are `not_chosen`? Do new advisory findings count as "proposing" something under done-when #2?

- **U2 — "Never overwrite" covers the rule file only. `baseline --apply`, `nurse` and `patchHiveConfig` still overwrite the repo's choices.** Step 4 changes `wireWaysOfWorking` for the rule file (line 132-138). The same path also:
  - forces `task_tracking.adapter: multica` when it is unset (`lib/ways-of-working.mjs:56-108`)
  - inserts the `CLAUDE.md` pointer
  - opens a PR whenever the audit says `unconfigured` (`:186-191`)

  Q15 leaves the adapter unset under the plain set. The next `baseline --apply` or `nurse` would then re-add Multica to a plain repo. This is a steady-state leak the plan's provision-only test never runs. The draft also doesn't say what a repo-owned rule file audits as. It could be `drifted`, which makes `ok:false`, exit 1, and one Multica ticket per repo from `fleet --file-tickets`. Or it could be compliant. Note: `nurse`'s usage text already claims "Existing files are never overwritten", which the rule-file code contradicts today.
  - Draft location: lines 77-80, 132-138, 159-162, 262-265, 276-279
  - Tension: today's fleet commands are built on "differs → PR", while the request says "differs → report".
  - Question for planner: Does never-overwrite cover `hive.config.yaml` and `CLAUDE.md` too? What audit status and exit code does a repo-owned file get? Does the plain-set test re-run `baseline --apply`/`nurse` after provision?

- **U3 — A repo override can weaken a `required` layer with any reason.** The load order puts the repo override above the owner file (line 111-112, Q16 line 283-284). Q13 makes a `required` difference blocking only when it has no reason. So anyone who can land `.vulcan/settings.yaml` in a repo can downgrade a required layer (merge gate, no GitHub Actions, secrets) with a one-line reason. That person could be any contributor or agent. Because the override sits above the owner file in the merge, it changes what Vulcan writes, not just what `maintain` reports. The draft also doesn't say which ref the override is read from. `wireWaysOfWorking` clones the open PR branch when a ways-of-working PR exists (`lib/ways-of-working.mjs:313-320`), so an unmerged override could steer a run.
  - Draft location: lines 111-112, 135-138, 243-246, 267-269, 283-284
  - Tension: "a repo may differ with a written reason" versus "`required` means required".
  - Question for planner: Can a repo override a `required` layer at all, or only report a difference? Who accepts a reason? Is the override read only from the merged working branch?

- **U4 — The UI is gated on ADR 0002, but the epic cannot close without it.** The gating is right. ADR 0001 Q4 (`docs/decisions/0001-pant-899-runtime-ui-maintain.md:40-45`) freezes `web/`, `server/` and `src-tauri/` to "bug fixes only", and the draft blocks only UI stories. But two things remain open:
  1. Done-when #4 needs the UI, and the draft declines to split up front (line 340-343). The epic's state while ADR 0002 sits, or if it is changed or rejected, is undefined.
  2. Steps 2-3 change `lib/` signatures that `server/index.mjs` imports (`probeState`, `resolvePaths`, line 23). The draft doesn't say whether a follow-up edit in `server/` during the freeze counts as a bug fix.
  - Draft location: lines 50-52, 101-105, 176-177, 338-343
  - Tension: the epic's done-when needs the UI, while the epic's plan holds the UI behind a gate that may not open.
  - Question for planner: What is the decision point (date or event) for moving the UI stage to a follow-up epic? Are mechanical `server/` changes forced by `lib/` refactors allowed before acceptance?

## Convention violations

Clean. The draft keeps dev-first and merge-never-rebase, avoids GitHub Actions, keeps secrets named-only in Portunus, keeps the server thin, and leaves Q1-Q5 as proposals. It also correctly reports `cosmiconfig`/`inquirer` as unused (a grep across `lib/ bin/ server/ web/` finds no import).

## Posture mismatches

- **P1 — The base layer of the load order is "shipped set", with no rule for which one.** The research brief cites plugin-hive's config contract: a missing key for some layers means "empty", not the shipped value (`hive/references/config-precedence.md`, `skill-prelude.md:48-55`). The draft's load order starts at "shipped set" (line 111) and does not say which set. The owner file "starts as a copy" of ours or plain (line 110-111). When a later Vulcan release adds a layer or key, a plain-set owner's missing key could fall through to "ours" and bring Pantheon values in. Falling through to plain would instead change parity for an ours-based owner. The draft neither aligns with plugin-hive's "missing means empty" rule nor justifies departing from it.
  - Draft location: lines 108-112, 281-285
  - Posture reference: `research-brief.md` "plugin-hive config contract" bullet; plugin-hive `hive/references/config-precedence.md`
  - Question for planner: Does the owner file record which shipped set it is based on (`base: ours|plain`) so missing keys fall through to that set only? Or does a missing key mean empty, as in plugin-hive?

## Notes

- **"To ask" check:** none of Q1-Q5 is set in the shipped sets. They ship `not_chosen` and the answers are labelled proposals. The only quiet decision is the template text in U1. Q11's "my pick is `hiveDefaults()`" (line 165-166) reads as decided in section 4, but it is offered as Q11 in section 6.
- **Facts checked against code** (no finding): `planProvision` is pure; `register-multica`/`record-meta` are ungated (`:1580-1583`); `register-mnemosyne-scope` is `--pantheon-home`-gated; `wireWaysOfWorking` overwrites on any difference (`:336-342`); `runFleetBaseline` takes `templatePath` and honours `fleet: exclude|audit-only`; Vulcan's own `hive.config.yaml` has `review_depth: standard`, `collaborative_review: false`; `blockingFindings` drops advisory findings (`lib/maintain.mjs:409`); the server binds to 127.0.0.1.
- **CONTEXT.md is empty.** The draft introduces about eight domain terms (layer, strictness, set, ours/plain, override, not_chosen, places/defaults, rule file). With no glossary, the vocabulary pass relied on #89 alone.
- Suggested specialist flag (TPM authority, for the orchestrator to extract):

```
ESCALATION_FLAGS:
  - trigger: security:plan-audit
    placement: pre-exec
    severity: major
    stories: [settings-model, repo-overrides, settings-server-routes, container-runner]
    reason: "Owner-wide settings govern every repo, including required merge-gate and secrets layers. They are written through an unauthenticated local PATCH, can be weakened by an in-repo override, and in the container may fall back to 'ours' when the file is missing (H6, H7, U3)."
    raised_by: tpm
```

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
