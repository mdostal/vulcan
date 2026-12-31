# Design Discussion: vulcan-settings

**Status:** revision 2 (after grill round 1 and the plan-level security audit). Source:
vulcan#89, triage `t-001`. This file is the single design source for the epic.
Inputs in this folder: `research-brief.md`, `grill-record.md` (V1, V2, H1-H7, U1-U4, P1),
`security-review.md` (S-1 to S-51), `ui-notes.md`. The owner questions are at the end and,
word for word, in `owner-questions.md`.

Every decision below is an engineering default unless it points to an owner question
(A1-A5, B1-B15). Where it does, the design uses the proposal until the owner answers.

## 0. Prelude

**Prior decisions:** none found (`kg_why` returned nothing).

**North star** (`.pHive/project-profile.yaml`): end "story built in the wrong repo" bugs with
deterministic, atomic provisioning, for Pantheon developers and the meta-team. Low frequency,
high reliability bar. "Avoid" says no multi-tenant over-engineering in v1. The plain set is one
owner with a different set, not multi-tenant.

**Git flow (pinned):** `base_branch: dev`, `branch_strategy: per-epic`. `hive/lib/git_flow.py`
returned the plugin default `main`; this repo and the operator rule are dev first, `main` is
release-only. Merge, never rebase.

## 1. What Are We Doing?

Vulcan sets every repo up the owner's way. Today "the owner's way" is written into Vulcan's
code. We move it into one owner-wide settings file with one choice per layer. Two sets ship:
"ours" and "plain". A repo may differ with a written reason; `maintain` lists differences and
never overwrites a repo's own choice. The rule file each repo gets is generated from the
settings. A first-run walk goes layer by layer with our choice filled in; a skipped layer is
recorded as `not_chosen`, never as "no". `provision`, `import`, `kickoff`, `baseline` and
`maintain` read the settings. The owner reads and changes them in the CLI and the UI.

**Done when** (vulcan#89):

1. Changing one setting changes what the next `provision` and `baseline` write, with no code
   change.
2. With "ours", a dry run over the fleet proposes nothing today's version would not.
3. With the plain set, a new repo has no trace of Pantheon, Multica or Mnemosyne.
4. The settings can be read and changed in the UI and in the CLI.

The UI half needs ADR 0002 (`docs/decisions/0002-vulcan-settings-ui.md`, status Proposed),
which supersedes ADR 0001 Q4 for the settings screens only. UI stories are gated on its
acceptance and on owner approval of wireframes.

## 2. Terms (one meaning each)

This section resolves grill V1. These words mean only this in every story.

- **Layer.** One row of the vulcan#89 "Layers to go over" table, with a stable id (section 4).
  There are 16: #89's last row "Updates, licence, download" is split into `updates` and
  `licence`, because #89 gives one a known choice and the other "to ask per product". A
  layer holds exactly one **record**. Nothing else is called a layer.
- **Record.** `{choice, strictness, why, details?}`, or `{not_chosen: true}`.
- **Choice.** One value from the layer's enumerated set in the schema (S-5). Free text is never
  a choice.
- **Details.** Fixed, schema-declared parameters of a layer's choice (for example the hive
  config rows of `way_of_working`). A detail is never addressed as a layer. The schema marks each
  detail key `repo_may_override: true|false`; any key that flows into a path, branch name,
  command or plan step is `false`.
- **Strictness.** `required | preferred | allowed | off`. Effects in section 6.1.
- **`not_chosen`.** "No answer yet". Not a strictness and not `off`. Effects in section 6.1.
- **Set.** A shipped settings file: `settings/ours.yaml` or `settings/plain.yaml`.
- **Base.** The set an owner file is based on, recorded as `base: ours|plain`.
- **Owner file.** The owner's settings file (location: B1).
- **Places.** Non-layer values: code root, meta repo, reference agent, promotion thresholds,
  branch-policy object, gate-step commands. Owner file only; never in a repo override (S-4).
- **Repo override.** A repo's `.vulcan/settings.yaml` (B3). Entries `{layer, choice?, details?,
  reason}`. It addresses a whole layer.
- **Deviation.** A repo override on a `required` layer's choice. Reported, never applied (S-1).
- **Rule file.** The generated agent rule file in each repo (today
  `.claude/rules/pantheon-ways-of-working.md`).
- **Trace** (of Pantheon). Defined in section 6.4 (resolves V2).

## 3. What I Found

There is no settings file. Preferences sit in about a dozen modules: `hiveDefaults()`
(`lib/kickoff-setup.mjs:166-180`, 13 rows), the fixed rule template
(`templates/pantheon-ways-of-working.md`, 8 sections), `DESIRED_BRANCH_POLICY`
(`lib/provision.mjs:1223`), product standard items, promotion thresholds, verify script path,
reference agent, meta repo name and code root. The CLI usage text repeats many of them.

The commands have the right shape. `planProvision` (`lib/provision.mjs:1526-1756`) is pure and
returns `[{step, why}]`. `runFleetBaseline` takes a `templatePath`
(`lib/fleet-baseline.mjs:182`). `maintain` findings carry `advisory` (`lib/maintain.mjs:83`,
`:409`). gods.yaml already holds per-repo overrides with a reason (`workflow_exceptions`,
`lib/workflows.mjs:142`), but it is a Pantheon file.

Three things work against the request:

- **Overwrite.** `wireWaysOfWorking` (`lib/ways-of-working.mjs:336-342`) writes the template
  over any differing rule file, and the audit (`:177-216`) calls anything not byte-equal
  `drifted`. The same path forces `task_tracking.adapter: multica` (`:56-108`) and inserts the
  `CLAUDE.md` pointer. `baseline --apply` and `nurse` use it.
- **Plain-set leaks.** `register-multica` and `record-meta` are planned whenever missing
  (`lib/provision.mjs:1580-1583`). More leaks in section 6.4.
- **UI freeze.** ADR 0001 Q4 freezes `web/`, `server/`, `src-tauri/`.

Hive defaults are stated three times (`hiveDefaults`, `MINIMAL_HIVE_CONFIG`,
`patchHiveConfig`) on purpose with different outputs: 13 rows for kickoff, a 4-key minimal file
for non-kickoff wiring. Vulcan's own `hive.config.yaml` differs (`review_depth: standard`,
`collaborative_review: false`).

Container: `Dockerfile:55-57` sets `VULCAN_HOME=/work/.vulcan` inside the `/work` volume that
holds checkouts. Server: bound to `127.0.0.1`, unauthenticated, no Host/Origin check;
`PATCH /config` is `{...current, ...body}` with no schema (`server/index.mjs:345-357`).

Not verified: the real `pantheon.gods.yaml` in pantheon-v2.

## 4. The Settings Model

### 4.1 Layers and the two sets

**Answered on 2026-12-28:** see "Answers of the owner" in `owner-questions.md`. The table
below shows "ours" at the start, equal to today's output; vs-16 then puts the answers in.

"To ask" layers are `not_chosen` in **both** sets until the owner answers (A1-A5). Nothing is
inferred from what repos use. Strictness in "ours" is picked so every finding keeps today's
blocking or advisory status (the fleet golden pins this). Plain-set values are proposals (B11).

| # | Layer id | Ours (choice, strictness) | Plain (proposal) | Today's source it replaces |
|---|---|---|---|---|
| 1 | `way_of_working` | `hive`, required; details: `pr_style single-commit`, `commit_granularity medium`, `review_depth thorough`, `collaborative_review true`, `metrics true`, `github_forwarding false`, `state_dir .pHive`, `escalation consus` | `hive`, preferred; `escalation none` | `hiveDefaults` rows; template §1, §6 escalation line |
| 2 | `tickets` | `multica`, preferred; details: `gate_mode warning` | `not_chosen` | `task_tracking.*`; `register-multica`, `plan-product-ui`, `story-tickets`, `hive-wiring`; template §6 |
| 3 | `main_language` | `node`, preferred | `not_chosen` | owner 12/28 |
| 4 | `when_python` | `not_chosen` (A1) | `not_chosen` | none |
| 5 | `programs_talk` | `not_chosen` (A2) | `not_chosen` | none (the adapter rule lives in `interface`) |
| 6 | `interface` | `product-standard`, required | `product-standard`, required, neutral text | `lib/product-standard.mjs`; template §7 |
| 7 | `ui_framework` | `not_chosen` (A3) | `not_chosen` | none |
| 8 | `local_store` | `not_chosen` (A4) | `not_chosen` | none (the "own store" rule lives in `interface`) |
| 9 | `tests` | `detect-from-epics`, preferred | same | `detectMethodology`, `execution.default_methodology` |
| 10 | `merge_gate` | `verify-plus-pantheon-gate`, required; details: `no_github_actions true` | `verify-local`, preferred; `no_github_actions` off | `local-verify`, `gate_steps` default, template §2-§4 |
| 11 | `git` | `dev-then-main-merge`, required; details: `default_pr_base dev` (repo may override), `branch_strategy per-story` | same, preferred | `DESIRED_BRANCH_POLICY`, `git_flow.*`, template §5 |
| 12 | `look_and_motion` | `brand-first-ariadne`, preferred | `not_chosen` | `setup-branding` (Consus) |
| 13 | `models_keys` | `{source: portunus}`, required | `{source: env}`, preferred | template §6 secrets line |
| 14 | `memory` | `mnemosyne`, preferred | `not_chosen` | `register-mnemosyne-scope`; template §1, §6 |
| 15 | `updates` | `self-update-standard`, preferred | same | none today (PANT-3798) |
| 16 | `licence` | `not_chosen` (A5, per product) | `not_chosen` | none |

**Rule for layers with no behaviour today** (`main_language`, `updates`): this epic moves
behaviour behind settings; it adds no new writer or checker. A layer with no writer is shown
and stored, nothing more. A later story that adds one is a deliberate change, not parity.

### 4.2 File shape

YAML with `schema_version` (B2), parsed with `js-yaml` v4 `load` and `CORE_SCHEMA` (S-50).

```yaml
schema_version: 1
base: ours                     # required for mutating runs (S-35)
layers:
  tickets:
    choice: multica
    strictness: preferred
    why: Every repo tracks work on one board.
    details: { gate_mode: warning }
  when_python: { not_chosen: true }
places:
  code_root: ~/code
  meta_repo: Dostal-Pantheon-Hive-v1   # empty = no meta writes at all
accepted_deviations: []        # CLI-only (B4, B8)
```

Repo override, read only from the merged working branch (S-3):

```yaml
schema_version: 1
overrides:
  - layer: way_of_working
    details: { review_depth: standard, collaborative_review: false }
    reason: Vulcan reviews its own small PRs; standard depth is enough.
```

### 4.3 Precedence (resolves P1 with B6, Q16 with B12)

For each layer, lowest to highest: base set, owner file, repo override, env vars, flags.
Exceptions that always win over the order:

- A `required` layer's **choice** comes from the owner file. A repo override on it is a
  deviation: reported, never applied (S-1). Details with `repo_may_override: true` still apply.
- `places` come from the base set, owner file, env vars and flags only (S-4).
- A key missing from the owner file falls through to its recorded `base` only, never the other
  set (S-35). A file without `base` is refused for mutating runs (B6 asks whether "missing means
  empty" is preferred instead).

### 4.4 One validator and the secret scan

`validateSettings(doc, {kind: owner|override|patch})` in `lib/settings.mjs` is the only
validator (S-11). The loader, CLI `set`, CLI `init`, server `PATCH` and the override reader
all call it. It runs after parse and before merge (S-51).

- Schema: closed (`additionalProperties: false`), enumerated choices (S-5), prototype keys
  rejected, documents over 64 KiB rejected, no anchors or aliases in overrides (S-50).
- No secret field exists. `models_keys` holds `{source: portunus|env|none, refs: [<name>]}`,
  names matching `^[A-Za-z0-9_.\-/]{1,128}$` (S-10).
- Scanner rules as in S-13: credential shapes on every string; key-name rule; entropy check on
  `choice` and `refs` only.
- A rejection names the JSON path and rule and never echoes the value (S-14). Nothing is
  written. A secret found on read fails closed: the owner file is refused; an override is
  ignored with a blocking finding (S-15).
- Owner file written with mode `0600` (S-16). The settings path may not resolve under
  `VULCAN_CODE_ROOT` (S-34).

## 5. Approach (stages, in order)

**Stage 0: ADR 0002**, status Proposed. Blocks UI stories only. The "frozen" doc wording
(about ten places, `research-brief.md` Constraints) changes only after acceptance.

**Stage 1: goldens before any move** (resolves H1). Pin today's output with fake `gh`, `git`
and `multica` on PATH that record everything:

- every file byte written, inside and outside the checkout (meta repo, temp clones), taken from
  the fake `git push` content, not the working tree;
- commit messages, PR titles, PR bodies, branch names;
- argv of every spawned command;
- `planProvision` arrays for every fixture state;
- the `baseline`, `maintain` and `fleet` JSON reports over `test/fixtures/pantheon.gods.yaml`;
- the rule file, `CLAUDE_MD_POINTER`, the minimal hive config and the 13 kickoff rows.

**Stage 2: settings model.** `lib/settings.mjs`: schema, two shipped sets, load, merge,
validate, atomic save (the `atomicWriteFileSync` pattern moves here from `server/index.mjs`),
provenance (S-40), history log (S-41). `hiveDefaults`, `MINIMAL_HIVE_CONFIG` and
`patchHiveConfig` keep their two outputs: one source of values (layer records), two renderers
(full 13 rows, minimal 4 keys). The split survives.

**Stage 3: rule renderer with a sentence map** (resolves H4). The template's sections and the
layers cross-cut, so the renderer is not one section per layer. The story checks in a
sentence map: every heading, sentence and bullet of today's template tagged with the layer
(or layers) and choice that own it, plus its plain-set text where it differs. A sentence
renders when its owners' records match. With "ours" every slot renders today's text, so the
output is byte-equal. `CLAUDE_MD_POINTER`, commit messages and PR titles/bodies come from the
same renderer. Ownership of the cross-cutting text:

- §1 Hive loop: `way_of_working`; Multica mentions `tickets`; Mnemosyne `memory`;
  `pantheon.gods.yaml` and "Pantheon gate" `merge_gate`.
- §2-§4: `merge_gate`. §5: `git`.
- §6: tickets line `tickets`; memory line `memory`; secrets line `models_keys`; escalation line
  `way_of_working.details.escalation` (Consus maps to no #89 layer; it is how the way of working
  escalates).
- §7: `interface`. The "own local store" and "adapters" sentences are product-standard rules
  2 and 4, so they belong to `interface`, not to `local_store` or `programs_talk` (resolves U1).
- §8 plugin-hive skills: `way_of_working`.

**Stage 4: commands read settings; plain-set gating** (resolves H5). `planProvision` gets the
merged settings in `opts`. Gates:

| Code | Gated by |
|---|---|
| `register-multica`, `plan-product-ui`, `story-tickets`, `hive-wiring` (`:1736-1741`, `:3224-3255`) | `tickets.choice == multica` |
| `probeState`'s `assertMulticaProfile` and `multica repo list` (`:1790-1815`) | same |
| `record-meta` and all `recordItemStatus` writes (17 sites) | `places.meta_repo` non-empty; one guard inside `recordItemStatus` |
| `register-mnemosyne-scope` | `memory.choice == mnemosyne` (and `--pantheon-home`, as today) |
| `setup-branding` (Consus) | `look_and_motion.choice == brand-first-ariadne` |
| seed README (`:2456`), local-verify text and `<!-- pantheon-gate -->` block (`lib/local-verify.mjs:162,185,226`), `detectProfile`, `renderConcerns`, `renderTeam` | rendered from `merge_gate`, `models_keys`, `way_of_working` |

**Stage 5: never overwrite, repo overrides, differences** (section 6.2, 6.3).

**Stage 6: CLI and first-run walk.** `vulcan settings show | get <layer> | set <layer> ... |
init [--set ours|plain] | differences`. `init` walks the 16 layers with readline (precedent
`lib/kickoff.mjs`): our choice prefilled, Enter keeps, `s` skips and records `not_chosen`.
"To ask" layers show empty fields; fleet detection may appear as a read-only note, never as
the default. One atomic write at the end. `show` displays provenance per layer and the last
history entry (S-42).

**Stage 7: container.** Section 6.5.

**Stage 8: UI (gated on ADR 0002 and wireframe approval).** Server routes in section 6.6;
screens per `ui-notes.md` (`/settings`, `/settings/setup`, `/settings/differences`), one shared
`EditableField` extracted. UI stories run `/hive:design` before execution (ui-notes SCALE_CALL).

Dependencies: Stage 1 before any move. Stage 3 needs Stage 2. Stage 5's "known earlier output"
check needs the known-outputs list (section 6.2), not the renderer (corrects the draft, H3).
Stage 8 needs Stage 2 and the ADR.

## 6. Behaviour Rules

### 6.1 Strictness and `not_chosen` (resolves U1; confirms in B5)

| State | What Vulcan writes | What a repo difference produces |
|---|---|---|
| `required` | the owner's choice, always | blocking finding (deviation); advisory once the owner accepts it (B4); output unchanged |
| `preferred` | the choice when the repo has none | advisory; reason text shown, "reason missing" flagged |
| `allowed` | nothing unless the repo picks it | information only |
| `off` (owner answered "don't manage") | nothing | nothing |
| `not_chosen` (no answer yet) | nothing new | nothing; no finding of any kind |

`not_chosen` differs from `off`: `settings show` and the UI list it as open, the walk asks
again, and it is never shown as "no", "none", "off" or an empty value. Because `not_chosen`
emits no finding, the open `licence` layer adds nothing to today's reports, so done-when #2
holds. Any new finding, advisory included, counts as "proposing" under done-when #2.

### 6.2 Never overwrite (resolves U2, H3; confirms in B9)

Covers the rule file, `hive.config.yaml` and the `CLAUDE.md` pointer.

- **Rule file.** Missing: write it. Byte-equal to a **known Vulcan output**: offer an update PR,
  as today. Anything else: the repo's own file. New audit status `repo_owned`: `ok: true`,
  exit 0, no PR, no fleet ticket, listed as advisory.
- **Known Vulcan outputs** are a checked-in list `templates/known-outputs.json`: sha256 of every
  past version of the template (8 commits today) and of `CLAUDE_MD_POINTER`, built once from git
  history by the story, plus a runtime list `$VULCAN_HOME/rendered.jsonl` with the hash of each
  rule file Vulcan writes from the owner's settings. Renders from a changed owner file are
  therefore known too.
- **`hive.config.yaml`.** Value-keeping insert of missing keys only, from the settings. With
  `tickets` not `multica`, no adapter is inserted. Existing values are never changed.
- **`CLAUDE.md` pointer.** Inserted only when no pointer is present; a differing one is the
  repo's own.
- Repos that today audit `drifted` with their own text stop getting PRs. That is less than
  today, which meets done-when #2, and the PR body says so. `nurse`'s usage text ("existing
  files are never overwritten") becomes true.

### 6.3 Repo overrides (resolves U3; owner parts in B3, B4)

- Read only from the merged working branch: `git fetch` then
  `git show origin/<working-branch>:.vulcan/settings.yaml` (S-3). Never from the working tree,
  an open PR branch or any branch Vulcan pushes. `wireWaysOfWorking`'s PR-branch clone reads the
  override separately. Each result records `{repo, ref, commit_sha}`.
- Layers only, with known ids; any unknown key or a `places` key rejects the whole file: a
  finding, and the override is ignored (S-4).
- A required-layer choice is never applied (S-1). Only the owner file can accept a deviation,
  through `accepted_deviations: [{repo, layer, reason_sha256, accepted_at}]`; an edited reason
  re-opens it (S-2, B4).
- A repo `reason` is data, never instructions: it appears only in reports and the UI, single
  line, at most 500 characters, control characters stripped, `@` escaped (S-6).
- `vulcan fleet` records each override's hash and reports a new or changed override as its
  own finding (S-7). CODEOWNERS is part of B3.
- gods.yaml fields (`working_branch`, `fleet`, `gate_steps`, `workflow_exceptions`) keep
  working under "ours", stay owner-trust, and can't lower a `required` layer (S-8).

### 6.4 Plain set: what counts as a trace (resolves V2, H5; names in B11)

A trace is any of `pantheon`, `multica`, `mnemosyne`, `portunus`, `consus`, `core-api`,
`gods.yaml`, `dostal` (case-insensitive), in anything Vulcan produces for a plain-set repo:
files in the repo, files outside it, commit messages, PR titles and bodies, branch names, and
argv of spawned commands (so no `multica` process at all). The word "Vulcan" as the tool's own
name is allowed (like "generated by" lines); phrases tying it to Pantheon ("the Pantheon
Builder god", `lib/provision.mjs:2456`) are traces. `.pHive/` and plugin-hive are allowed: they
are a public plugin, not Pantheon. B11 asks the owner to confirm both.

Plain-set text replacements the renderer must carry: template §7 "for somebody who has no
Pantheon" becomes "on its own"; the rule file is `.claude/rules/ways-of-working.md` with PR
branch `vulcan/ways-of-working`; `CLAUDE.md` pointer and `detectProfile`'s `ci_cd.platform`
use neutral words; `models_keys` names `env`, never Portunus (S-10).

The leak test runs a full plain-set `provision --kickoff`, then `baseline --apply` and `nurse`
on the result, and asserts no trace and no further change (steady state, U2).

### 6.5 Missing file and the container (resolves H6; owner part in B7)

- **Fail closed** (S-30). With no owner file, mutating commands (`provision`, `import`,
  `kickoff`, `baseline --apply`, `maintain --fix`, `nurse`) refuse before the first write and
  exit non-zero, naming the paths tried. Report-only commands and `--dry` may run on shipped
  "ours" and label `settings_source: "shipped:ours (no owner file)"`.
- **Explicit fallback** (S-31, B7). `VULCAN_SETTINGS_SET=ours|plain` or `--settings-set` is the
  only way a mutating run proceeds without an owner file; the result records it. Rollout order:
  Pantheon's dispatcher passes it (or mounts the file) before fail-closed ships.
- **Mount** (S-32). Dockerfile sets `VULCAN_SETTINGS=/etc/vulcan/settings.yaml`;
  `docs/container.md` documents `-v ~/.vulcan/settings.yaml:/etc/vulcan/settings.yaml:ro`.
  Outside `/work`. Overrides come from git, never a mount.
- **No writes in the container** (S-33). `settings set|init` refuse when `VULCAN_CONTAINER=1`
  or the file is read-only.
- Invariant (S-12): Vulcan never runs target-repo code. A story that changes this must first
  move settings out of reach.

### 6.6 Server routes (resolves H7; owner parts in B8)

`lib/settings.mjs` holds all logic; the server stays thin.

- Bound to `127.0.0.1`; a test asserts it and no flag binds `0.0.0.0` (S-20).
- An app-wide `onRequest` hook checks `Host` (`127.0.0.1:<port>` or `localhost:<port>`) and,
  for state-changing methods, `Origin` against an explicit allowlist (Tauri origin, Vite dev
  origins); a missing `Origin` is allowed (S-21).
- Prefer a Vite dev proxy. If CORS is added, it uses the same allowlist: never `*`, never a
  reflected Origin, never `credentials: true` (S-9).
- `GET /settings` returns layers with metadata, options, counts, base, path, writable flag and
  `ETag`. `PATCH /settings/layers/:layer`: JSON only (415), 64 KiB limit, the merged document
  goes through `validateSettings` (422 on unknown keys or prototype keys), `If-Match` required
  (412), `schema_version`, `base` and `accepted_deviations` not writable (S-23, S-26). The
  `{...current, ...body}` pattern is not reused.
- The file path is resolved once at start; no request field selects a file; `:layer` is
  checked against the schema first (S-24).
- Lowering a `required` layer needs `confirm_weaken: "<layer>"` on PATCH, or a prompt or
  `--yes` on the CLI, and is flagged in the history (S-25). Local bearer token for writes: B8.
- The UI renders `why` and `reason` as text only; a Tauri CSP is set when the screen ships
  (S-27).

### 6.7 Audit trail

- Every run result and `runs.jsonl` record carry
  `settings: {source, sha256, base, schema_version, overrides: [{repo, ref, commit_sha,
  sha256}]}` (S-40).
- `$VULCAN_HOME/settings-history.jsonl` gets one line per accepted write
  (`{ts, actor, layer, field, before, after, weakened_required, file_sha_before,
  file_sha_after}`) and one line per rejection with no value (S-41).

## 7. What Could Go Wrong

- **High: byte parity of the rule file.** One character off and every repo audits as changed.
  Mitigation: Stage 1 golden lands first; the sentence map is tested against the exact file.
- **High: plain-set leaks not yet found.** Mitigation: the trace test over recorded pushes,
  PRs and argv (6.4), not over the working tree.
- **High: behaviour change on `repo_owned` files.** Fewer PRs than today. Mitigation: stated in
  the PR body; the fleet diff shows it (B9).
- **Medium: container release breaks provisioning** if fail-closed ships before the dispatcher
  passes `VULCAN_SETTINGS_SET` or mounts the file. Mitigation: rollout order in 6.5, B7.
- **Medium: strictness in "ours" changes a finding's blocking status.** Mitigation: the fleet
  golden pins blocking versus advisory per finding.
- **Medium: "to ask" filled from repos.** Mitigation: schema test that both shipped sets carry
  `not_chosen` for A1-A5 layers; the walk never prefills them.
- **Medium: ADR 0002 sits.** The CLI half ships; done-when #4 waits. Decision point: B14.
- **Low: test churn.** Existing tests should pass unchanged under "ours"; an edit is a parity
  smell. Doc churn for the unfreeze happens after acceptance only.

## 8. Dependencies and Constraints

- The owner accepts ADR 0002 and approves wireframes before any UI story starts. The owner
  answers A1-A5 before those layers stop being `not_chosen`. Neither blocks Stages 1-7.
- `lib/` refactors in Stages 2-5 may force mechanical edits in `server/` (imports such as
  `probeState`, `resolvePaths`). Those count as bug-fix class under ADR 0001 Q4: no new route,
  no new behaviour, server tests unchanged (resolves U4 part 2).
- Node >= 20 ESM, `js-yaml`. No new runtime service. No GitHub Actions; `scripts/verify` is the
  local gate. Merge, never rebase. Secrets stay in Portunus, named only.
- gods.yaml per-repo fields are not migrated in this epic.
- Not verified: the real `pantheon.gods.yaml`; needed at verification time.

## 9. Verification Strategy

```
VERIFICATION PLAN:
  Tools: node --test (test/*.test.mjs, test/server/*.test.mjs); fake gh/git/multica on PATH
         that record pushed content, PR text and argv (baseline-cli.test.mjs pattern);
         Fastify app.inject; vitest + jsdom for web/; npm run lint; scripts/verify.
  Platforms: Node >= 20 on Linux; web screens in jsdom; Tauri config test only.
  Automated:
    - Done-when 1: flip git.details.branch_strategy (per-story -> per-epic) and, separately,
      tickets (multica -> not_chosen); assert the next plan, hive.config.yaml and rule file
      change, with no code change.
    - Done-when 2: every Stage 1 golden byte-equal under "ours" (files, commits, PR text,
      argv, plan arrays, baseline/maintain/fleet reports incl. blocking vs advisory).
    - Done-when 3: plain-set provision --kickoff, then baseline --apply and nurse; no trace
      (6.4) in any recorded output; second pass changes nothing.
    - Done-when 4: CLI show/get/set/init (scripted stdin; skip -> not_chosen); server GET and
      PATCH via app.inject; screens read and edit in vitest.
    - Never overwrite: differing rule file -> repo_owned, ok:true, untouched; known older
      template version -> update offered.
    - Security acceptance checks from security-review.md: required override leaves output
      unchanged with one blocking finding (S-1); PR-branch-only override ignored, merged one
      used with commit_sha (S-3); places in override rejected whole (S-4); one credential
      fixture table through loader, set, init, PATCH, none echoes, nothing written
      (S-11/13/14); Host/Origin/415/422/__proto__/412 cases (S-21/23/26); container with no
      file and no VULCAN_SETTINGS_SET exits before any gh/git call, --dry labels the
      source (S-30/31); one history line per write (S-41).
    - Schema: A1-A5 layers are not_chosen in both shipped sets.
  Manual (fleet evidence, resolves H2):
    - `vulcan fleet` (report-only) over the real repo list, on today's release and on the new
      build with "ours"; JSON diffed. Plus `provision --dry` on a sample of repos in each
      fixture state, diffed the same way.
    - Repo list: the real pantheon.gods.yaml in pantheon-v2 (record its commit), or
      `multica repo list` if unavailable. Both outputs attached as evidence.
    - Owner acceptance of ADR 0002 and wireframe approval.
  Not verifying: Tauri packaging; live GitHub writes; answers to A1-A5.
```

## 10. Scale Assessment

Large, single epic. It moves behaviour the fleet relies on and must keep byte parity on every
moved default. Stories slice by owner-visible behaviour: parity goldens; "ours" from settings;
plain set clean; never overwrite and overrides; CLI and walk; container; UI (four stories).

```
SCALE ASSESSMENT:
  Files affected: ~40 (about 25 code/test, about 15 docs/ADR/shipped sets)
  Subsystems: settings model, provision planner, rule generation, audit, CLI, container,
              server, web UI, docs/ADR
  Migration required: yes (rule-file overwrite behaviour; container needs a settings source)
  Cross-team coordination: yes (owner: ADR 0002, wireframes, A1-A5, B1-B15; Pantheon
                           dispatcher change before fail-closed ships)
  Unknowns: 20 owner questions
  RECOMMENDATION: Needs structured outline
```

SCOPE_CLASS: single-epic

## 11. Grill Resolution

| Finding | Score | Outcome |
|---|---|---|
| V1 layer meaning | - | resolved: §2 (layer = #89 row, 16 ids), §4.1 hive-row mapping, §4.2 override shape |
| V2 trace edge | - | resolved: §6.4 trace list; confirm in B11 |
| H1 goldens miss executor output | - | resolved: §5 Stage 1, Stage 2 (two renderers kept) |
| H2 wrong fleet command | - | resolved: §9 Manual (`vulcan fleet` + `provision --dry`, repo-list source) |
| H3 known earlier outputs | - | resolved: §6.2 known-outputs list; §5 dependency corrected; confirm in B9 |
| H4 sections vs layers | - | resolved: §5 Stage 3 sentence map and ownership |
| H5 more plain-set leaks | - | resolved: §5 Stage 4 gate table; §6.4 test scope |
| H6 container fallback | - | resolved: §6.5; fallback and rollout in B7 |
| H7 unauthenticated PATCH | - | resolved: §6.6; token and weakening in B8 |
| U1 not_chosen vs parity | - | resolved: §5 Stage 3 (§7 lines owned by `interface`), §6.1; confirm in B5 |
| U2 never overwrite scope | - | resolved: §6.2, §6.4 steady-state test; confirm in B9 |
| U3 override weakens required | - | resolved: §4.3, §6.3; who accepts in B4 |
| U4 UI gate vs done-when | - | resolved part 2: §8; decision point in B14 |
| P1 base of load order | - | resolved: §4.3 (fall through to recorded base); alternative in B6 |
| S-1 required not weakened | 95 | resolved: §4.3, §6.3 |
| S-2 who accepts deviation | 85 | owner question B4 |
| S-3 merged branch only | 90 | resolved: §6.3 |
| S-4 override scope layers only | 90 | resolved: §2, §6.3 |
| S-5 enumerated choices | 80 | resolved: §2, §4.4 |
| S-9 CORS allowlist | 80 | resolved: §6.6 |
| S-10 no secret field | 90 | resolved: §4.4, §6.4 |
| S-11 one validator | 95 | resolved: §4.4 |
| S-13 scanner rules | 85 | resolved: §4.4 |
| S-14 no echo | 85 | resolved: §4.4 |
| S-15 fail closed on secret | 80 | resolved: §4.4 |
| S-20 bind 127.0.0.1 | 80 | resolved: §6.6 |
| S-21 Host/Origin hook | 85 | resolved: §6.6 |
| S-23 closed PATCH | 95 | resolved: §6.6 |
| S-24 path never from request | 85 | resolved: §6.6 |
| S-30 fail closed on missing file | 90 | resolved: §6.5 |
| S-31 explicit fallback | 85 | owner question B7 (rollout order resolved in §6.5) |
| S-32 read-only mount | 80 | resolved: §6.5; location in B1 |
| S-35 base recorded | 80 | resolved: §4.3; fall-through rule in B6 |
| S-40 provenance | 85 | resolved: §6.7 |
| S-41 history | 80 | resolved: §6.7 |

Lower-scored security items are carried as story hardening where cited (S-6, S-7, S-8, S-12,
S-16, S-22, S-25, S-26, S-27, S-33, S-34, S-42, S-50, S-51). S-22 and S-25 are in B8, S-7 in B3.

## 12. Owner Questions

Same text as `owner-questions.md`. Each has a proposal and one line why.

### Part A: To ask (from vulcan#89)

Until the owner answers, each layer stays `not_chosen` in both shipped sets. Nothing is
inferred from what repos happen to use. A proposal below is not applied until accepted.

**A1. When is Python right?** (`when_python`)
Proposal: Node stays the main language; Python is right when the work depends on a library that
only exists, or is much better, in Python (ML, data, PDF, images), or the repo is already
Python. Strictness: `allowed`.
Why: it gives a test anyone can apply and never forces a rewrite.

**A2. How do programs talk to each other?** (`programs_talk`)
Proposal: HTTP on localhost between products, MCP for tools an agent calls, events allowed;
links between products still go through optional adapters (already known, in `interface`).
Strictness: `preferred`.
Why: each product must run alone, and plain HTTP needs nothing else running; agents already use
MCP.

**A3. UI framework and desktop shell.** (`ui_framework`)
Proposal: React with Vite for the web stack, Tauri for the desktop shell. Strictness:
`preferred`.
Why: one default stack lets brand tokens and Ariadne checks be shared, and "ends as a download"
needs a shell. This is a proposal, not a reading of what repos use.

**A4. Local store.** (`local_store`)
Proposal: SQLite in the app's data folder. Strictness: `preferred`. ("Own store in each
product" stays `required` through `interface`.)
Why: it needs no server, and the product standard's own example names SQLite.

**A5. Licence per product.** (`licence`)
Proposal: no owner-wide default; `provision` and the walk ask per product, and the answer is
stored in that repo's override. Strictness: `preferred` once answered.
Why: #89 says per product, and a wrong default licence is costly to undo.

### Part B: Design decisions for the owner

**B1. Settings file location.** Proposal: `$VULCAN_HOME/settings.yaml` (default
`~/.vulcan/settings.yaml`), overridable by `VULCAN_SETTINGS`; the container mounts it read-only
at `/etc/vulcan/settings.yaml`. Why: `~/.vulcan` already holds per-user state, and a mount
outside `/work` keeps it away from checkouts.

**B2. Format.** Proposal: YAML with `schema_version`, `js-yaml` `CORE_SCHEMA`, one known path;
drop the unused `cosmiconfig` and `inquirer`. Why: the repo reads YAML everywhere, and one path
is easier to reason about than a search.

**B3. Repo override location.** Proposal: `.vulcan/settings.yaml` in the repo, read only from
the merged working branch; no CODEOWNERS entry in v1. Why: it lives with the repo, shows in PRs,
works without Pantheon; `fleet` already reports new or changed overrides.

**B4. Can a repo override a `required` layer?** Proposal: it may record a deviation with a
reason, which is reported and never applied; only the owner file accepts it
(`accepted_deviations`, by reason hash). Why: "a repo may differ" stays true while `required`
still means required.

**B5. What each strictness does.** Proposal: the table in §6.1 (`required` blocks, `preferred`
advisory, `allowed` information, `off` nothing; `not_chosen` writes and checks nothing new but
stays listed as open). Why: it maps onto the existing `advisory` flag and keeps "ours" parity.

**B6. A key missing from the owner file.** Proposal: falls through to the recorded `base` set
only; a file without `base` is refused for mutating runs. Why: a plain-based owner never
inherits Pantheon values when a release adds a layer.

**B7. No settings file at run time.** Proposal: mutating commands fail closed;
`VULCAN_SETTINGS_SET=ours|plain` is the explicit opt-in; Pantheon's dispatcher passes it before
this ships. Why: falling back silently would write Pantheon artifacts for a plain-set owner.

**B8. Server write guards.** Proposal: a local bearer token in `$VULCAN_HOME/server-token`
(mode 0600) for `PATCH`; lowering a `required` layer allowed in the UI with a confirm field;
`accepted_deviations` editable only in the CLI. Why: it narrows writers from any local page to
processes that can read the owner's home.

**B9. Rule-file audit and today's differing files.** Proposal: compare against the current
render plus a list of known earlier Vulcan outputs; a match gets an update PR; any other
differing file is `repo_owned` (ok, no PR). Why: "never overwrite" leaves no other safe reading,
and older Vulcan files still get upgrades.

**B10. Which hive defaults are "ours".** Proposal: `hiveDefaults()` as written today; Vulcan's
own `standard`/`false` becomes its repo override with a reason. Why: that is what every
provisioned repo gets today, so parity holds.

**B11. The plain set.** Proposal: values per the §4.1 Plain column (tickets, memory, meta repo,
branding `not_chosen`, keys from `env`); neutral names (`.claude/rules/ways-of-working.md`,
branch `vulcan/ways-of-working`); the name "Vulcan" and plugin-hive are allowed, Pantheon system
names are not. Why: the plain user picks their own tools in the walk, and done-when #3 names
Pantheon, Multica and Mnemosyne, not the tool itself.

**B12. Non-layer values and precedence.** Proposal: code root, meta repo, reference agent,
promotion thresholds, branch policy and gate steps go in `places` (owner file only); order is
base set, owner file, repo override, env, flags, except that a `required` choice always comes
from the owner file. Why: env vars and flags work today and must keep working.

**B13. ADR 0002 scope.** Proposal: supersede ADR 0001 Q4 for the settings screens and route only;
note Q5's stale `ci.yml`/`promote.yml` text without changing 0001. Why: #89 asks to undo the UI
freeze for settings, nothing more.

**B14. If ADR 0002 is not accepted in time.** Proposal: when the last non-UI story merges and the
ADR is still Proposed, the UI stories move to a follow-up epic and done-when #4 moves with them.
Why: the CLI half is useful alone and should not wait.

**B15. Settings screen styling.** Proposal: semantic HTML with text and borders for this epic;
a brand-token stylesheet for the whole app as a follow-up ticket. Why: `web/` has no CSS today,
and app-wide styling is outside this epic's done-when.
