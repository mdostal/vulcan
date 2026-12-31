# Grill Record — vulcan-repo-checkup

**Source draft:** `.pHive/epics/vulcan-repo-checkup/docs/design-discussion.md` (commit b3b3d66, 541 lines)
**CONTEXT.md substrate:** present but empty (greenfield scaffold, no terms defined); vocabulary was checked against the vulcan-settings model (`origin/pant-3947-settings-model-and-show` @ 6bd3820, `lib/settings.mjs`, `settings/ours.yaml`), `lib/product-standard.mjs`, and vulcan#93 instead (reduced fidelity)
**inconsistency_risk_signals:** present (12 signals in `research-brief.md`)
**round_number:** 1
**unresolved_count:** 22
**Generated:** 2026-12-29T12:00:00Z

## Summary

- Vocabulary mismatches: 4 findings (V1-V4)
- Hidden assumptions: 7 findings (H1-H7)
- Unresolved tensions: 6 findings (U1-U6)
- Convention violations: 3 findings (C1-C3)
- Posture mismatches: 2 findings (P1-P2)

## Vocabulary mismatches

- **G-01 (V1)** — "`not_needed` ... `has_ui: false`" is not a word Vulcan has. Nothing in `lib/` writes or reads `has_ui` (it appears only in Vulcan's own `.pHive/project-profile.yaml:11`). The product standard's word is `product_standard.ui`, and there `ui: no` is **not-met** (a violation), not "not needed" (`lib/product-standard.mjs` itemState).
  - Draft location: lines 163-164 ("`has_ui: false` does not need drawings, judgement or browser tests")
  - Reference: `lib/product-standard.mjs` (PRODUCT_STANDARD_ITEMS, itemState); `lib/kickoff-setup.mjs` (NORTH_STAR_KEYS has no UI key)
  - Question for planner: Which key decides "this repo has no UI", who writes it, and how does a not-needed UI reconcile with the product standard calling a missing UI a violation?

- **G-02 (V2)** — The draft's five statuses (`there | old | missing | not_needed | unknown`) are fed by checks that speak other vocabularies, and the draft never maps them. `readProductStandard` gives met / planned / not-met / undeclared / exempt (exempt only with `exempt_reason`, and it covers all four items at once). `auditWaysOfWorking` gives configured / missing. `checkDrift` gives ok / drift / skipped.
  - Draft location: line 152 (status enum); lines 63, 71, 72 (reuse rows)
  - Reference: `lib/product-standard.mjs`, `lib/ways-of-working.mjs`, `lib/maintain.mjs:83`
  - Question for planner: What is the exact table from each reused check's states to the five statuses (for example, is `planned` old or missing; is `exempt` without a reason not_needed or old; is `skipped` unknown or not_needed)?

- **G-03 (V3)** — "Self-update" in the check-up means the product's own update channel (`docs/plans/self-update.md`, release.json). The settings layer `updates` (self-update-standard / manual) is described in `settings/ours.yaml` as "repos take Vulcan's baseline updates". Same word, two meanings. The draft also says self-update is "always `unknown`" even when the repo's layer is `manual`, where the settings model would make it not needed.
  - Draft location: line 74 ("Always `unknown` until a standard exists"); line 415
  - Reference: settings branch `lib/settings.mjs` LAYERS `updates`; `settings/ours.yaml`
  - Question for planner: Which meaning of "updates" does the self-update piece check, and does `updates: manual` make it not_needed?

- **G-04 (V4)** — "Tickets sinks: multica / github-issues / print" vs the settings `tickets` layer choices multica / github-issues / linear / jira (with a `gate_mode` detail). `print` is not a settings choice, and linear and jira have no sink.
  - Draft location: lines 249-253, 419
  - Reference: settings branch `lib/settings.mjs` LAYERS `tickets`
  - Question for planner: What happens when the owner's tickets layer says linear or jira, and is `print` a settings choice, a CLI flag, or a fallback outside settings?

## Hidden assumptions

- **G-05 (H1)** — The draft assumes reused fetchers can tell `unknown` from `missing`. They cannot. `fetchFile` in `lib/local-verify.mjs` (which the draft exports as-is) and `fetchGitHubFile` in `lib/ways-of-working.mjs` both return `null` on **any** error, so a 403, a rate limit or a network failure reads as "file missing". `probeProductStandard` does better (404 = missing, else "probe failed") but still sets `meets: false`.
  - Draft location: lines 141 ("private `fetchFile` ... Every call is a `gh api` GET"), 361 ("Every check returns `unknown` on error"), 470
  - Why this matters: the acceptance criterion "unknown is never missing" fails on the reused pieces (kickoff, tests, checks) as soon as GitHub hiccups, and the test the draft plans would only cover the new code.
  - Question for planner: Are the reused fetchers changed to separate 404 from other failures (and who owns that change in files the draft calls reused), or does the check-up wrap them?

- **G-06 (H2)** — "One `probeRepoTree` call plus about eight files" assumes the reused audits share it. `auditLocalVerify` calls `probeRepoTree` itself and also probes branch protection (where a 403 reads as an advisory with detail "run `vulcan nurse`"). `auditWaysOfWorking` calls `resolveWorkingBranch` (more gh calls) and fetches its own files. `probeProductStandard` does its own contents call with ref default `dev`. The draft adds `languages` and one commits call per path for judgement.
  - Draft location: lines 137-141, 197, 200
  - Why this matters: the call count, the rate-limit risk, and "one snapshot of the tree" (consistency between pieces) are all wrong; pieces can disagree if the branch moves mid-run.
  - Question for planner: Is the check-up allowed to refactor these audits to take an injected tree/file reader, or does it accept N separate snapshots and a higher call count?

- **G-07 (H3)** — "Download: Gap none" assumes `readProductStandard` checks that a download exists. It reads a self-declared string in the profile; any non-empty string counts as met. Nothing checks for a release, an installer, or a build artefact.
  - Draft location: line 72
  - Why this matters: done-when asks what a repo has, and a repo that only says it has a download would show `there`.
  - Question for planner: Is "there" for download a declaration or a fact, and if a declaration, how does the screen say so?

- **G-08 (H4)** — The draft assumes a plain gate-steps check exists to reuse. `checkDrift` is a monolith (repo view, branches, branch policy, a workflows check that expects **no** GitHub Actions, gods.yaml gate_steps needing a `pantheonHome` checkout, promotion, `multica repo list`). There is no exported gate-steps function, and without `pantheonHome` it returns `skipped`.
  - Draft location: line 71 ("`checkDrift` gate steps (`lib/maintain.mjs:83`)")
  - Why this matters: either the check-up calls the whole Pantheon drift check (Pantheon traces, multica call) or the reuse claim is false and this is new code.
  - Question for planner: Which function, with which inputs, gives the gate-steps status, and is extracting it in scope?

- **G-09 (H5)** — `vulcan panel run` assumes the kit runs with only an image key. The kit needs its gateway, three chat models for judging, Playwright for the contact sheet, and the personas file (research-brief signal 2). None of these are Vulcan dependencies.
  - Draft location: lines 288-289, 352
  - Why this matters: done-when 7 (works without Pantheon) fails at the first panel run on a clean machine.
  - Question for planner: What is the minimum setup `vulcan panel run` checks for up front, and what does the screen show when it is missing?

- **G-10 (H6)** — The logo "there" rule assumes a `selected.yaml` and a panel per run. On `origin/vulcan-settings-brand` (93e8b49) there is no `selected.yaml` and no `logo/` folder; run `20261229T025800Z` has no `panel.json`, run `20261229T040800Z` has one. The pick's `direction` is "the brief's direction name", but `brief.json` has six directions and two runs exist.
  - Draft location: lines 186-189, 291-293
  - Why this matters: the panel reader and the pick must handle runs without a panel and several runs; Vulcan itself would read logo `missing` or `unknown` today, and it is undefined which.
  - Question for planner: How does the reader treat a run with no `panel.json`, and which run does the check-up look at when there are several?

- **G-11 (H7)** — The brand "there" rule (dark roles and contrast) assumes one brand-system shape. On `dev`, `.pHive/brand/brand-system.yaml` (commit dcdce60, d-09) has primary/secondary/neutral/surface with no dark roles and no contrast block, and `branding/` also exists on dev. On the brand branch the kit-run file has `colors.light` / `colors.dark` and a `contrast` list. The hive brand-system schema has no dark mode (signal 8). The research brief's "`.pHive/brand/` is on a branch" is wrong for dev.
  - Draft location: lines 183-185
  - Why this matters: the rule cannot be written as a test without a fixed field list, and Vulcan's own dev branch has both an `old` `branding/` and an `old` `.pHive/brand/` file, which the draft does not mention.
  - Question for planner: What exact keys make the brand `there`, and which of the two dev files wins when both exist?

## Unresolved tensions

- **G-12 (U1)** — "Adding never runs provision by itself" vs the code. `vulcan import` (`bin/vulcan.mjs:365-418`) **is** `provision()` with no-seed defaults: it runs Pantheon steps (multica, the core-api dispatch agent, pantheonHome) and plans `setup-branding` unless `--no-brand` (`lib/provision.mjs:1599-1600`, with `hasBranding` read only from the meta-manifest at 1860-1866).
  - Draft location: lines 301-302; slice rc-02 line 512
  - Tension: "import adds to the list and runs a check-up" vs "import already provisions, touches Pantheon and dispatches brand work before any offer".
  - Question for planner: Is import changed (and how, given others use it), or does adding go through a new command that does not call provision?

- **G-13 (U2)** — "One audit trail": every offer write appends to the settings history with `actor: checkup`. The settings code freezes `HISTORY_ACTORS = ['cli','init','server']`, `appendHistory` throws on any other actor, requires `layer` in LAYER_IDS, and has a fixed record shape (ts, actor, layer, field, before, after, weakened_required, file_sha_before/after). A piece answer has no layer, field or file sha.
  - Draft location: lines 114, 220-221
  - Tension: reuse settings history unchanged vs record answers it cannot hold.
  - Question for planner: Does the settings history change shape (a vs-02 change), or do check-up answers keep their own log, and which one does "one audit trail" mean?

- **G-14 (U3)** — rc-03 is called "additive" (`options.<choice>.about`, `tests.details` with a per-language runners map, `look_and_motion.details` with `judges: 30`, `finalists: 5`, an `image_models` list). The settings validator allows only `oneOf` enum or `bool` details ("every detail key is enumerated or boolean").
  - Draft location: lines 119-133
  - Tension: "new keys do not change old files" vs a validator that must learn maps, integers and lists, and a settings screen that must edit them.
  - Question for planner: Who owns the new detail types in the validator and in the vs-xx settings screens, and does that still fit inside vs-02 before its PR?

- **G-15 (U4)** — Licence while `not_chosen` gets a presence check and an offer ("no default ..."). Settings design §6.1 says `not_chosen` gives "nothing; no finding of any kind", `off` gives nothing, `allowed` gives info only. The draft never reads strictness at all.
  - Draft location: lines 203-204, 213-214
  - Tension: check-up findings vs the settings rule of what each strictness and `not_chosen` may report.
  - Question for planner: Does the check-up obey §6.1 (no row or a quiet row for not_chosen / off), and how does `required` vs `preferred` vs `allowed` change a piece's status or offer?

- **G-16 (U5)** — "The check-up core does not need settings at all, so it goes first" vs statuses that depend on settings: licence (not_chosen), gate steps (merge_gate `verify-local` should make them not needed, not forever unknown), self-update (`updates: manual`), tickets order. Slice rc-04 also comes after rc-03.
  - Draft location: lines 341-342, 513-514, 71
  - Tension: ship statuses before vs-02 merges vs statuses that are wrong without it.
  - Question for planner: Which pieces' statuses change once settings land, and are the pre-settings statuses shown as provisional?

- **G-17 (U6)** — Read-only is claimed while `POST /repos/:owner/:repo/checkup` writes `$VULCAN_HOME/checkups/...`, answers write a decisions file, and import (G-12) provisions. Separately, the decisions memory (`not_now`, `not_needed` with reason) overlaps settings' repo overrides / `accepted_deviations` with `reason_sha256` and the `not_chosen` precedent, with no stated reason for a second store.
  - Draft location: lines 209-223, 330
  - Tension: "remembered not now" as a new file vs the settings model already holding per-repo deviations.
  - Question for planner: Is "read-only" scoped to the repo only (say so in the acceptance test), and why do piece answers not live as settings repo overrides?

## Convention violations

- **G-18 (C1)** — Reusing settings repo overrides "read from merged branch (§6.3)" assumes a git clone: §6.3 reads `git fetch` + `git show origin/<wb>:.vulcan/settings.yaml`. The check-up is `gh api` only. §6.3 overrides are per layer, not per piece.
  - Draft location: line 114
  - Convention: `.pHive/epics/vulcan-settings/docs/design-discussion.md` §6.3
  - Question for planner: Does the check-up read overrides through `gh api` (a second reader of the same file), clone, or skip overrides?

- **G-19 (C2)** — Without an owner settings file, settings §6.5 lets report-only commands run on the shipped "ours" set, labelled. "Ours" has tickets `multica`, merge_gate `verify-plus-pantheon-gate`, look_and_motion `brand-first-ariadne`, models_keys `portunus`. A plain user's first check-up and "use my defaults" offers would carry Pantheon traces.
  - Draft location: lines 111, 213-214, 419
  - Convention: settings design §6.5; `settings/ours.yaml`; owner's "works without Pantheon" (vulcan#93 done-when 7)
  - Question for planner: With no owner file, does the check-up use "plain", ask first, or show "ours" labelled, and what does the offer button say?

- **G-20 (C3)** — The reused kickoff piece pulls Pantheon conventions into the plain check: `auditWaysOfWorking` always checks the Pantheon ways-of-working rule file and the CLAUDE.md pointer, and counts `hive.config.yaml` as configured only when `task_tracking.adapter` is set (its own patch writes `adapter: multica`). The reused checks row also inherits `checkDrift`'s "no GitHub Actions" rule, which is a Pantheon rule.
  - Draft location: lines 63, 71
  - Convention: "Vulcan draws nothing / works without Pantheon" (task acceptance, vulcan#93 done-when 7)
  - Question for planner: Which parts of these audits count for a plain repo, and how are the Pantheon-only parts kept out of its status?

## Posture mismatches

- **G-21 (P1)** — Two settings-like per-repo views and four repo lists. ADR 0002 already allows `/settings/differences` (vs-15, per repo, read-only, built on `vulcan settings differences` vs-08 iterating repos). The draft adds `/repos/:owner/:repo` (per repo, per piece) and a fifth list source: `repos.yaml` beside gods.yaml (`collectFleetRepos`), `pantheon.client-repos.yaml` (`collectClientRepos`), and `multica repo list`. Fleet already has per-repo `exclude` / `audit-only` modes that look like not_needed.
  - Draft location: lines 297-302, 319, 329
  - Posture reference: task constraint "do not duplicate vulcan-settings (model, screen, route, validator, history)"; ADR 0002 "/settings/differences"
  - Question for planner: Which list does vs-08 iterate, why is the differences view not the check-up's home (or the reverse), and how do fleet modes relate to not_needed?

- **G-22 (P2)** — Ticket order and skill names: only the look chain is ordered, while #93 asks for tickets "in the right order" for all pieces, "each naming the hive skill". `motion-director` and `ariadne-ui-overhaul` are not in plugin-hive (signal 1), and the logo-files step (#93's `USAGE.md`) has no skill. #93 item 5 says "the repo's own build agent", which needs Pantheon (signal 3).
  - Draft location: lines 225-256, 453
  - Posture reference: vulcan#93 done-when 5; plugin-hive skill list
  - Question for planner: What does a ticket name when no hive skill exists, what order do non-look pieces follow, and who is "the build agent" without Pantheon?

## Notes

- Verified facts that support the draft: ADR numbering (two 0002 files in `docs/decisions/`, so 0003 is next; ADR 0002 itself says the second epic "brings its own ADR"); the kit's 8 tests exist (8 `test(` in `test/brand-kit.test.mjs`), but they live in `test/`, not in `tools/brand-kit/`, so "the kit's 8 tests" means that file.
- The kit is taken over unchanged except for the `arguments` field in `tally` (lines 280-286); no rewrite was found in the draft. Not verified: whether `tally` already has the judges' arguments in memory.
- The pick writes `selected.yaml` through a PR from a throwaway clone and never pushes to the working branch (lines 291-295); `confirm_replace_pick` and the archive ref are described (§3.6). No finding there beyond G-10.
- Research-brief signal 5 ("product standard covers only download") holds: `lib/product-standard.mjs` has no docs, licence or self-update items, so docs, licence and self-update are new checks, not reused ones, despite line 40 "the checks mostly exist".

## Out of scope (this pass)

Grill does NOT propose solutions, score quality, gate work, or prioritize findings. Each finding ends with a question for the planner; the planner's job is to revise the draft (or document accepted deviations) before stories are written.
