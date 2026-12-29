# Vertical Plan: vulcan-settings

**Author:** tpm (technical-writer `vertical-plan` skill). **Input:** `horizontal-plan.md` (layers
L1-L14), `design-discussion.md` rev 2, `security-review.md`, `owner-questions.md`.
Owner elicitation was skipped (owner absent); open choices are cited as owner question ids.

## 1. Slicing Strategy

We slice by **what the owner or a repo can observe**, never by layer. Each slice ends in a
behaviour you can show by running a command (or, for the UI, opening a screen) and comparing
output. The first slice is the parity goldens. That slice moves no default. It is still a real
end-to-end slice, because it runs every command through the recording fakes and pins the full
output. Every later slice is then a provable change against it. Under "ours" a slice must not
change one byte that the goldens hold. The exception is a slice that deliberately changes
behaviour and documents the golden update in its own PR (only S5, `repo_owned`).

The UI slices come last and stay separate so the owner can cut them (B14) without touching the
CLI path that already meets done-when #4's CLI half. The epic uses `per-epic` branching, so
nothing reaches `dev` users until the epic is promoted. That is why S3 can safely run on an
interim "missing owner file means shipped ours" fallback until S9 flips mutating runs to
fail-closed.

## 2. Vertical Slice Plan

### S1. Today's output is pinned (vs-01)

- **Goal.** A failing test exists for any change to what Vulcan writes, pushes, opens or reports.
- **Layers.** L1, L14.
- **Not included.** No settings code; no default changes.
- **Verified by.** `node --test test/goldens.test.mjs` green on a clean `dev` checkout;
  regenerating twice gives identical bytes.
- **Commit.** `test(PANT-3888): parity goldens for provision/kickoff/import/baseline/maintain/fleet`.
- **Depends on.** Nothing. **Gate.** None. **Owner questions.** None.

### S2. The owner can read their settings in the terminal (vs-02)

- **Goal.** `vulcan settings show` and `settings get <layer>` print the 16 layers with choice,
  strictness, why and where each value came from; with no file they say "shipped ours, no owner
  file".
- **Layers.** L2, L3, L9 (read part), L14.
- **Not included.** No command reads settings yet; no writes except the atomic-save helper used
  by tests.
- **Verified by.** Unit tests for the validator, merge and fall-through; the credential fixture
  table (loader entry point); `vulcan settings show` against both shipped sets.
- **Commit.** `feat(PANT-3888): settings model, shipped sets and settings show/get`.
- **Depends on.** None. **Owner questions.** B1, B2, B5, B6, B10, B11, B12, A1-A5 (proposals used;
  answers wanted before merge for B1, B2, B5, B6, B12).

### S3. "Ours" settings drive provision, kickoff and import (vs-03)

- **Goal.** Changing `git.details.branch_strategy` in the owner file changes the next
  `provision --kickoff` hive config with no code change (done-when #1, hive config/plan half).
- **Layers.** L4, L7, L14.
- **Not included.** Rule text, overrides, plain gating, fail-closed.
- **Verified by.** Goldens byte-equal under ours; flip test; provenance present in results and
  `runs.jsonl`.
- **Commit.** `feat(PANT-3888): commands read merged settings; hive config from layers`.
- **Depends on.** S1, S2. **Owner questions.** B6, B10, B12.

### S4. The rule file is generated from settings (vs-04)

- **Goal.** Setting `tickets` to `not_chosen` changes the rule file `baseline --apply` writes,
  with no code change (done-when #1, baseline half).
- **Layers.** L5, L7 (baseline), L14.
- **Not included.** Never-overwrite, plain set names.
- **Verified by.** Byte-equal rule file, pointer and PR text under ours; tickets flip test over
  recorded pushes.
- **Commit.** `feat(PANT-3888): sentence map and renderRules`.
- **Depends on.** S1, S2. **Owner questions.** B11.

### S5. Vulcan stops overwriting a repo's own rule file and config (vs-05)

- **Goal.** A repo that edited its rule file or `hive.config.yaml` keeps it; audits report
  `repo_owned`, advisory, exit 0, no PR.
- **Layers.** L6, L14.
- **Not included.** Overrides (S7).
- **Verified by.** Fixture repos: missing (write), known old version (update PR), hand-edited
  (`repo_owned`, no push recorded). Documented golden update for the one intentional change.
- **Commit.** `feat(PANT-3888): known outputs list and repo_owned audit status`.
- **Depends on.** S3, S4. **Owner questions.** B9.

### S6. The owner changes settings in the CLI and walks first-run setup (vs-06, vs-07)

- **Goal.** `vulcan settings set` changes a layer safely with a history line; `vulcan settings
  init [--set ours|plain]` walks all 16 layers, `s` records `not_chosen`.
- **Layers.** L9, L2 history, L14.
- **Not included.** UI.
- **Verified by.** Scripted stdin tests; credential fixture table for `set` and `init`; history
  one line per write and one valueless line per rejection; refusal under `VULCAN_CONTAINER=1`.
- **Commits.** vs-06 `feat(PANT-3888): settings set with history`; vs-07
  `feat(PANT-3888): settings init walk`.
- **Depends on.** S2 (vs-06), vs-06 (vs-07). **Owner questions.** B1, B8 (vs-06); A1-A5, B5, B11
  (vs-07).

### S7. A repo can differ with a reason, and differences are reported (vs-08)

- **Goal.** A merged `.vulcan/settings.yaml` changes a preferred layer for that repo; a required
  override is reported as a blocking deviation and changes nothing; `vulcan settings differences`
  lists them.
- **Layers.** L8, L7 (maintain/fleet), L9 (`differences`), L14.
- **Not included.** UI differences screen.
- **Verified by.** The S-1, S-3, S-4 acceptance checks from the security review; maintain
  `--fix` records no write over an override.
- **Commit.** `feat(PANT-3888): repo overrides, deviations and settings differences`.
- **Depends on.** S3, S5. **Owner questions.** B3, B4, B5.

### S8. A plain-set repo has no Pantheon trace (vs-09)

- **Goal.** With the plain set, a new repo after `provision --kickoff`, `baseline --apply` and
  `nurse` contains no trace term in any pushed file, PR text or argv, and a second pass changes
  nothing (done-when #3).
- **Layers.** L7 gating, L4/L5 plain rendering, L14 trace test.
- **Not included.** Container behaviour.
- **Verified by.** `test/plain-set-trace.test.mjs` over recorded pushes; steady-state pass.
- **Commit.** `feat(PANT-3888): plain set gating and neutral text`.
- **Depends on.** S3, S4, S5. **Owner questions.** B11.

### S9. The container cannot write Pantheon artifacts by accident (vs-10)

- **Goal.** With no owner file and no explicit set, a mutating command in the container refuses
  before any `gh`/`git` call; `--dry` labels the source.
- **Layers.** L10, L13 (`docs/container.md`), L14.
- **Not included.** The Pantheon dispatcher change itself (external ticket in pantheon-v2).
- **Verified by.** Fake-binary test records zero calls; `VULCAN_SETTINGS_SET=ours` run records
  the fallback in the result.
- **Commit.** `feat(PANT-3888): container fail-closed settings`.
- **Depends on.** S3, vs-06. **Owner questions.** B7, B1. **External gate:** dispatcher passes
  `VULCAN_SETTINGS_SET` or mounts the file before this ships in an image.

### S10. Fleet parity proven on the real repo list (vs-11)

- **Goal.** With "ours", a fleet dry run proposes nothing today's version would not (done-when #2).
- **Layers.** L14 evidence.
- **Not included.** New behaviour.
- **Verified by.** Manual `vulcan fleet` and `provision --dry` diff, old vs new, on the real repo
  list (pantheon-v2 `pantheon.gods.yaml` at a recorded commit, or `multica repo list`), attached
  as evidence; only differences are the documented `repo_owned` ones.
- **Commit.** `docs(PANT-3888): fleet parity evidence`.
- **Depends on.** vs-05, vs-08, vs-09, vs-10. **Owner questions.** B9, B10.

### S11. Settings in the UI (vs-12 to vs-15), gated

- **Goal.** Read and change settings in the UI (done-when #4 UI half), pick a set and walk,
  read differences.
- **Layers.** L11, L12, L13 unfreeze wording.
- **Not included.** Any `/config` or profile PATCH hardening (pre-existing, out of scope).
- **Verified by.** `app.inject` security cases (vs-12); vitest+jsdom screen tests (vs-13 to vs-15).
- **Commits.** One per story.
- **Depends on.** vs-06 and vs-08 (vs-12); vs-12 (vs-13); vs-13+vs-07 (vs-14); vs-13+vs-08 (vs-15).
- **Gate.** ADR 0002 accepted (all four) and `/hive:design` wireframes approved (vs-13 to vs-15).
  **Owner questions.** B8, B13, B14, B15, A1-A5, B3, B4, B5, B11.

## 3. Overlay Diagram

```mermaid
graph TD
  accTitle: Vertical slices over layers
  accDescr: Which slices cut through which layers, and the gates in front of the UI and container slices
  S1[S1 goldens] --> S3[S3 ours drives commands]
  S2[S2 settings show] --> S3
  S1 --> S4[S4 rule file generated]
  S2 --> S4
  S2 --> S6[S6 CLI set + walk]
  S3 --> S5[S5 never overwrite]
  S4 --> S5
  S3 --> S7[S7 overrides + differences]
  S5 --> S7
  S5 --> S8[S8 plain no trace]
  S3 --> S9[S9 container fail-closed]
  S6 --> S9
  S7 --> S10[S10 fleet parity evidence]
  S8 --> S10
  S9 --> S10
  S6 --> S11[S11 UI - gated ADR 0002 + wireframes]
  S7 --> S11
  D[Pantheon dispatcher change] -. release gate .-> S9
  A[ADR 0002 accepted] -. gate .-> S11
```

## 4. Deferred Items

- Asking for a licence per product during provision: needs A5. Until then `licence` stays
  `not_chosen` and nothing writes one.
- Writers for `updates` and `main_language`: stored and shown, no command acts on them yet.
- Moving gods.yaml legacy fields into overrides (design §8): later epic.
- `/config` and profile PATCH schemas, `projectProfilePath` `..` check, Tauri `csp: null` beyond
  what vs-13 needs: pre-existing, separate tickets.
- Ways to answer the A1-A5 layers: owner decisions, not code.

## 5. Risk by Slice

| Slice | Risk | Level |
|---|---|---|
| S1 | Goldens miss an output path (meta repo, temp clone), so parity looks proven when it is not. | Medium |
| S2 | Schema too loose lets a typo or secret through; too tight rejects real owner files. | Medium |
| S3 | A command reads settings twice or the interim fallback leaks past S9. | Low |
| S4 | One byte off in the rendered rule file audits the whole fleet as changed. | High |
| S5 | `repo_owned` means fewer PRs than today; owners may read that as Vulcan doing less. | High |
| S6 | Walk writes a partial file on interrupt. | Low |
| S7 | A PR-branch override gets applied, or a required layer is weakened. | Medium |
| S8 | A trace term hides in a path not recorded by the fakes. | High |
| S9 | Image ships before the dispatcher change and provisioning stops. | Medium |
| S10 | Real repo list not reachable from the build lane. | Medium |
| S11 | ADR not accepted, done-when #4 UI half slips. | Medium |

## 6. Moldability Notes

S6 holds two stories because they share one entry point and one test style; they can merge
apart. S10 is evidence only and could fold into S8's PR if the real repo list is reachable then.
S11 is the cut line for B14: if the ADR is not accepted, vs-12 to vs-15 move to a follow-up epic
unchanged and done-when #4 is met by the CLI half plus a recorded owner decision. S7 and S8 do
not depend on each other and can swap order.
