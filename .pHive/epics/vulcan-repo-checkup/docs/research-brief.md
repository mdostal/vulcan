# Research Brief: vulcan-repo-checkup

Source request: vulcan#93 (owner, 12/28), triage `t-002` in `.pHive/triage/queue.yaml` (p1, high).
Research read `vulcan` at `fed917f` (`origin/dev`, the merge of PR #94) and `plugin-hive-ref`.
Nothing was changed. Line numbers are from `fed917f` unless another ref is named.

**Re-checked by the writer on 2026-12-29:** `tools/brand-kit/` is on dev (7 files). The settings
branch `pant-3947-settings-model-and-show` is now at `6bd3820` (four PANT-3947 commits plus a merge
of dev), still with no PR (`gh pr list --state open` shows only #88 and #30). The kit run on
`origin/vulcan-settings-brand` (`93e8b49`) has a finished panel: `panel.json` holds 30 judges,
30 votes, an 18-row table and a four-round runoff (winner `2x7d`, 11 judges moved). Its
`panel/score-*.json` and `panel/vote-*.json` files were **not committed**.

## Summary

Vulcan already has most of the read-only checks #93 needs, spread over five modules. They
answer kickoff, checks before merge, download and part of tests. Nothing checks brand, logo,
motion, tokens, drawings, judgement, docs, licence or self-update. Nothing remembers "not now".
Nothing files tickets without Multica. The brand kit is on dev and its panel output is close to
what the owner must see, but the arguments sit in files the real run did not commit. Settings
(vulcan-settings, vs-02) give the layers and the "ours"/"plain" sets, but the code is on an
unmerged branch, and it has no one-line text per option and no "which tests" detail.

## Key files & surfaces

- `lib/product-standard.mjs:122` `probeProductStandard(run,{slug,ref})` - is the project profile there. Never throws. `:73` `readProductStandard` gives `ui`, `runs_alone`, `download`, `links_optional` as met / not-met / planned / undeclared; `:37` `EXEMPT_KINDS` (`library`, `tool`).
- `lib/kickoff-setup.mjs:30` `NORTH_STAR_KEYS`, `:507` `openQuestions(profile)` - which north-star answers are open. `:392` `detectProfile` needs a local checkout (keep it out of the check-up).
- `lib/ways-of-working.mjs:177` `auditWaysOfWorking` - `hiveConfig` configured / unconfigured / missing; `:134` `resolveWorkingBranch`.
- `lib/local-verify.mjs:313` `probeRepoTree(run,slug,ref)` - the whole file tree in one GitHub call; base for every presence check. `:129` `detectVerifyPlan` - returns the first stack that works only. `:393` `auditLocalVerify` - verify script, pre-push hook, branch protection. `fetchFile` (`:329`) is private.
- `lib/maintain.mjs:83` `checkDrift` - gate steps (Pantheon only; else `skipped`). Finding shape `{check, expected, actual, fixable, advisory}`; `:503` `formatMaintainReport`.
- `lib/fleet-check.mjs:293-316` `fleetStatePath` / `readFleetState` / `writeFleetState` in `$VULCAN_HOME` - the model for a remembered state file. `:428` `fileDriftTickets` - Multica only.
- `lib/fleet-baseline.mjs:34` `collectFleetRepos` - repo list from `pantheon.gods.yaml` plus `multica repo list` (both Pantheon).
- `lib/story-tickets.mjs:122` `fileStoryTickets` - Multica only, idempotent by metadata, ordered with `--blocked-by`.
- `lib/provision.mjs:1584-1601`, `:2400-2445` setup-branding through `lib/dispatch.mjs:46` `dispatchAndDefer` (core-api). Comment near `:1853-1866`: no live "is this repo branded" check exists.
- `lib/workspace.mjs:245` `computeWorkspaceChecklist` - `has_branding` from meta-manifest status, not files.
- `bin/vulcan.mjs:365` `vulcan import`, `--verify-only` (`:372`, `:405`) - writes a report and changes nothing. No `repos` command exists.
- `server/index.mjs` - Fastify on `127.0.0.1:4200`, no auth today. `web/src/App.tsx` - four routes, no CSS.
- `docs/decisions/0001-...` (Q4 freezes web, server, tauri), `0002-vulcan-settings-ui.md` (accepted; lifts Q4 for `/settings*` only; `:71-72` says t-002 brings its own ADR), `0002-pant-3887-settings-screen.md` (superseded). Next free number: **0003**.
- `tools/brand-kit/` - `PROMPT.md` (hand prompt, steps 0-8, three STOPs), `generate.mjs` (gemini, gateway, xai), `prepare.mjs` (cuts sheets; needs `PLAYWRIGHT`), `judge.mjs` (`--sheets`, `--score`, `--argue`, `--tally`), `shared.mjs:25-33` (imports plugin-hive's image code from the plugin cache or `HIVE_LIB`), `test/brand-kit.test.mjs` (8 tests).
- `tools/brand-kit/judge.mjs:270-326` `tally` - writes `panel.json {judges, votes, table, runoff, moved}` (table rows also carry `dims`) and `panel.md` (with each judge's `answer`). The `for` / `against` (score, `:180-190`) and `answer` / `must_fix` (vote, `:262-270`) texts live only in `panel/score-<i>.json` and `panel/vote-<i>.json`.
- `origin/pant-3947-settings-model-and-show:lib/settings.mjs` - `LAYERS` (`:56`, each `{title, choices, details?}`, no per-option text), `validateSettings` (`:541`), `loadSettings` (`:825`), `mergeSettings` (`:729`), `atomicWriteFileSync` (`:921`), `appendHistory` (`:977`), `layerRow`, `TEXT_MAX = 500` (`:34`).
- `.pHive/epics/vulcan-settings/` - design §6.1 (`not_chosen` is never "no"), §6.3 (repo overrides from the merged branch, layers only), §6.6 (server guards), §6.7 (history). Stories vs-17..vs-20 are the hand-run brand process for Vulcan itself.
- `branding/` on dev - an older brand (`brand-system.yaml`, `brand-guide.html` with inline-SVG logos).
- plugin-hive skills and what they write: brand-system (`.pHive/brand/brand-system.yaml`, `brand-guide.html`; schema has no dark mode), logo-exploration (`logo-explorations/<ts>/direction-N/*.png`, human `selected.yaml`), design-system (`tokens.json`, `tokens-preview.html`), design (`.pHive/design/<topic>/`, `index.yaml`), design-review / visual-qa / polish-audit (`.pHive/audits/<kind>/<ts>/report.md`, `latest.yaml`), kickoff (`project-profile.yaml`, `hive.config.yaml`), test (`test-artifacts/.../results.yaml`).

## Patterns & conventions

- **Pure lib functions with an injected `run`** for `gh` and `multica`. Remote probes are testable with fakes, so "a check-up changes nothing" can be a test: no writing `gh` or `multica` call is ever made.
- **Rows plus findings**, then a `format*` function for the CLI. The server only calls lib (ADR 0001).
- **Per-user state in `$VULCAN_HOME`**: `fleet-state.json`, `runs.jsonl`, `settings-history.jsonl`.
- **Writes to a repo go through a PR from a throwaway clone** (`wireWaysOfWorking`), never a push to the working branch.
- **Idempotent ticket filing** by a metadata key.
- **Remembering precedents**: `not_chosen` (asked again, never "no"), `accepted_deviations` with a reason hash (an edited reason re-opens it), product-standard `exempt` plus reason, one-line reasons of 500 characters at most, treated as data.
- **The only archive precedent** is prose: `PROMPT.md:16` "all go to the remote branch archive/logo-explorations". No `archive/*` branch exists on vulcan (`git ls-remote`).

## Constraints

- Builds on vulcan-settings and repeats none of it (#93: "Builds on #89").
- ADR 0001: logic in `lib/` and the CLI; ADR 0002: new screens need their own ADR and reuse its guards.
- A check-up is read-only. Unknown is never shown as missing.
- Vulcan draws nothing; tickets name hive skills, in the order brand, logo, motion, tokens, drawings, judgement.
- Works without Pantheon: hive plugin and an image key (#93 done-when 7).
- The kit is taken over, not written again.
- Plain set: no Pantheon traces. Keys never in files.
- Git flow: `dev` first, merge never rebase, `main` release only.
- Playwright is not a Vulcan dependency (`tools/brand-kit/shared.mjs:37-38`).

## Risks

- **High - skills named but missing.** `motion-director` and `ariadne-ui-overhaul` (`PROMPT.md:37,43`, `README.md:28`) are not in plugin-hive and were not found anywhere. The logo-files step has no skill at all (`logo-finalization-flow.md` is a reference).
- **High - Pantheon-free conflicts.** Ticket filing is Multica only; setup-branding needs core-api; the repo list comes from gods.yaml and Multica; `PROMPT.md:17-18` names Portunus and `/pantheon/...`; the judges need three chat models through the Vercel AI gateway plus `personas-30.md` from a missing skill. That is more than "an image key".
- **High - settings not merged.** vs-02 sits on `pant-3947-settings-model-and-show` (`6bd3820`) with no PR. Its API may change.
- **Medium - arguments not in `panel.json`.** The real run committed only `panel.json` and `panel.md`. The screen needs the `for` / `against` / `answer` texts.
- **Medium - two logo layouts.** Skill: `direction-N/` plus `selected.yaml`. Kit: `marks/<id>.png` plus `brief.json` plus `panel.json`. Both must count as "there".
- **Medium - no motion convention.** No skill writes `motion.yaml`; this epic must define the check.
- **Medium - two brand places in Vulcan.** `branding/` on dev and `.pHive/brand/` on a branch.
- **Medium - two truths for "branded".** setup-branding and `has_branding` read meta-manifest status, not files.
- **Medium - no standard for docs, licence, self-update.** The product standard has none; self-update is an unbuilt plan (`docs/plans/self-update.md:193-197`, D1-D3 open).
- **Low - repo weight.** The kit run committed 790 files under `.pHive/brand`. Copying old pieces to archive branches could grow repos.
- **Unverified:** where `motion-director` and `ariadne-ui-overhaul` live; whether the jira or linear adapters can file issues; whether the plugin-hive cache path exists where the kit will run; exact test counts.

## Open questions

The design discussion carries a proposal and a reason for each (Q1-Q19 there).

- Where the repo list lives without Pantheon.
- Where "not now" and "not needed" are kept, and when "not now" asks again.
- What the docs, licence and self-update pieces check, given no standard.
- Where tickets go without Multica, and who picks them up without a build agent.
- What "an image key is enough" means for the thirty judges.
- Where the motion and Ariadne skills and the personas file come from.
- Archive branch name and what goes on it.
- Whether `branding/` counts as a brand.
- What "my defaults" means for tests.
- Whether the check-up replaces setup-branding and `has_branding` as the truth.

## inconsistency_risk_signals

Named here for the grill (`skills/plan/SKILL.md:292`). Each is a place where two sources disagree.

1. **Skill names vs plugin-hive.** #93 and `PROMPT.md` name `motion-director` and `ariadne-ui-overhaul`; plugin-hive has neither. #93 says each ticket names a hive skill.
2. **"Image key is enough" vs the kit.** The kit needs gateway access for three chat models, up to three image providers, `PLAYWRIGHT` and a personas file; the hive skill needs `OPENAI_API_KEY`.
3. **"Tickets for the repo's own build agent" vs Pantheon-free.** Only Multica writers exist; a repo without Pantheon has no build agent.
4. **Logo "there" vs two layouts.** `selected.yaml` (skill) vs `panel.json` (kit), and the real kit run has no `selected.yaml`.
5. **"Docs, licence, download, self-update as in the product standard" vs the standard,** which covers only download.
6. **"Use my defaults" vs `not_chosen`.** `licence` is `not_chosen` in "ours"; settings §6.1 says it is never a "no", so there is no default to use.
7. **"tests" layer vs #93 tests piece.** The layer picks a method (`detect-from-epics`, `tdd`, `classic`), not which tests or which runners.
8. **Brand "there" vs the brand-system schema,** which has no dark mode; #93 requires light and dark roles.
9. **Check-up read-only vs accept actions.** Archive branches, the pick (`selected.yaml`) and fixes are writes; they must sit outside the check-up.
10. **Two "branded" truths:** meta-manifest status (setup-branding, `has_branding`) vs files.
11. **Brief drift:** the findings say dev `ed2a9e7` and PR #94 open in places; dev is `fed917f` and #94 is merged.
12. **ADR number:** two files carry 0002.
