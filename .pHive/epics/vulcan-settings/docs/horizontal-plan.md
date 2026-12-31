# Horizontal Plan: vulcan-settings

**Author:** tpm (technical-writer `horizontal-plan` skill), `/plugin-hive:plan --from-triage t-001`.
**Source:** vulcan#89, triage `t-001`, Multica PANT-3888. **Design source:** `design-discussion.md`
revision 2 (§ references point there). Security requirement ids (S-n) are from
`security-review.md`; owner question ids (A1-A5, B1-B15) from `owner-questions.md`. All owner
answers are still proposals; this map uses the proposal wherever a question is open.

This is a breadth map: what each layer needs overall. Order of work is in `vertical-plan.md`.

## 1. Layer Inventory

| # | Layer | One line |
|---|---|---|
| L1 | Parity harness and goldens | Recording fake `gh`/`git`/`multica` and checked-in goldens of today's every output (§5 Stage 1). |
| L2 | Settings model: schema, loader, validator, merge | `lib/settings.mjs`: 16-layer closed schema, one validator with the secret scan, base fall-through merge, atomic save, provenance, history. |
| L3 | Shipped sets | `settings/ours.yaml` and `settings/plain.yaml`; A1-A5 layers `not_chosen` in both. |
| L4 | Hive config renderers | One source of values (layer records), two renderers: 13 kickoff rows and the 4-key minimal file. |
| L5 | Rule-file generator | Sentence map plus `renderRules(settings)`; also `CLAUDE_MD_POINTER`, commit messages, PR titles and bodies. |
| L6 | Never-overwrite audit | `known-outputs.json`, `$VULCAN_HOME/rendered.jsonl`, new `repo_owned` status, value-keeping inserts. |
| L7 | Command readers | `provision`, `import`, `kickoff`, `baseline`, `maintain` (plus `nurse`, `fleet`) load merged settings once and gate on them. |
| L8 | Repo overrides and differences | `.vulcan/settings.yaml` from the merged working branch, deviations, `accepted_deviations`, difference findings. |
| L9 | CLI | `vulcan settings show / get / set / init / differences`, first-run walk. |
| L10 | Container and dispatcher contract | `VULCAN_SETTINGS` read-only mount, `VULCAN_CONTAINER=1`, fail-closed, `VULCAN_SETTINGS_SET`, Pantheon dispatcher change. |
| L11 | Server route | `GET /settings`, `PATCH /settings/layers/:layer`, differences read; app-wide Host/Origin hook. Gated on ADR 0002. |
| L12 | Web screens | `/settings`, `/settings/setup`, `/settings/differences`, shared `EditableField`. Gated on ADR 0002 and wireframe approval. |
| L13 | Docs and ADR | ADR 0002 (Proposed), `docs/container.md`, settings docs, unfreeze wording after acceptance only. |
| L14 | Tests and evidence | node:test, Fastify `app.inject`, vitest+jsdom, the plain-set trace test, the manual fleet diff. |

## 2. Per-Layer Requirements

### L1 Parity harness and goldens

- **Responsibility.** Pin what Vulcan produces today before any default moves (resolves grill H1).
  Every later layer proves "ours" parity against it.
- **Seams.** The fake-binary pattern in `test/baseline-cli.test.mjs`; `test/helpers/`;
  `test/fixtures/pantheon.gods.yaml`; `planProvision` (`lib/provision.mjs:1526-1756`);
  `runFleetBaseline` (`lib/fleet-baseline.mjs:179-190`); `checkDrift` (`lib/maintain.mjs:83`).
- **Must do overall.** Record every file byte written inside and outside the checkout (meta repo,
  temp clones), taken from fake `git push` content rather than the working tree; commit messages,
  PR titles, PR bodies, branch names; argv of every spawned command; `planProvision` arrays for
  every fixture state; `baseline`, `maintain` and `fleet` JSON reports including blocking vs
  advisory per finding; the rule file, `CLAUDE_MD_POINTER`, the minimal hive config and the 13
  kickoff rows. Goldens are checked in under `test/fixtures/goldens/` (new) with a documented
  regenerate command that is never run by the suite itself.
- **Depends on.** Nothing. Everything else depends on it.

### L2 Settings model

- **Responsibility.** The only place settings are parsed, validated, merged, saved and traced
  (§4.2-4.4, §6.7).
- **Seams.** New `lib/settings.mjs`. `atomicWriteFileSync` moves here from `server/index.mjs:47-55`.
  Redaction precedent `lib/runlog.mjs:15-52`; JSONL precedent `$VULCAN_HOME/runs.jsonl`
  (`lib/runlog.mjs:17-20`). `js-yaml` v4 `load` with `CORE_SCHEMA`.
- **Must do overall.**
  - Closed schema: 16 layer ids (§4.1), record `{choice, strictness, why, details?}` or
    `{not_chosen: true}`; enumerated choices per layer (S-5); detail keys declared with
    `repo_may_override`; `places` block; `schema_version`, `base`, `accepted_deviations`.
  - `validateSettings(doc, {kind: owner|override|patch})`, the single validator (S-11), run after
    parse and before merge (S-51): `additionalProperties: false`, prototype keys rejected,
    64 KiB cap, no anchors/aliases in overrides (S-50), secret scanner per S-13, no secret field
    (`models_keys` = `{source, refs}`, S-10), errors name path and rule but never the value (S-14),
    fail closed on a secret found on read (S-15).
  - Merge: base set, owner file, repo override, env, flags (§4.3, B12); a `required` choice always
    from the owner file (S-1); `places` never from an override (S-4); missing keys fall through to
    the recorded `base` only; no `base` means refused for mutating runs (S-35, B6).
  - Path resolution: `VULCAN_SETTINGS` or `$VULCAN_HOME/settings.yaml` (B1), never under
    `VULCAN_CODE_ROOT` after realpath (S-34), written mode `0600` (S-16).
  - Provenance object `{source, sha256, base, schema_version, overrides[]}` (S-40) and history
    writer for `$VULCAN_HOME/settings-history.jsonl` (S-41).
- **Depends on.** L3 for the shipped sets it loads.

### L3 Shipped sets

- **Responsibility.** Two settings files that ship with Vulcan: "ours" reproduces today, "plain"
  carries no Pantheon system (§4.1 table).
- **Seams.** New `settings/ours.yaml`, `settings/plain.yaml`; `package.json` `files` if present.
- **Must do overall.** Ours values chosen so every finding keeps today's blocking/advisory status;
  `way_of_working.details` equal `hiveDefaults()` rows (B10); plain values per B11; A1-A5 layers
  (`when_python`, `programs_talk`, `ui_framework`, `local_store`, `licence`) are `not_chosen` in
  both, asserted by a schema test. Every chosen layer has a `why` line.
- **Depends on.** L2 schema (they validate against it).

### L4 Hive config renderers

- **Responsibility.** Keep today's two deliberate outputs from one source of values (§3, §5 Stage 2).
- **Seams.** `hiveDefaults()` (`lib/kickoff-setup.mjs:166-180`), `MINIMAL_HIVE_CONFIG` and
  `patchHiveConfig` (`lib/ways-of-working.mjs:23-45`, `:56-108`), `renderTeam`
  (`lib/kickoff-setup.mjs:641`), `detectMethodology` (`:146-153`), `detectProfile`,
  `renderConcerns`.
- **Must do overall.** Full renderer (13 rows) and minimal renderer (4 keys) both read layer
  records; `patchHiveConfig` inserts only missing keys and inserts no `task_tracking.adapter`
  unless `tickets.choice == multica` (§6.2); byte-equal goldens under "ours".
- **Depends on.** L2, L1.

### L5 Rule-file generator

- **Responsibility.** Generate the rule file and every other piece of agent-facing text from
  owner settings (§5 Stage 3, resolves H4).
- **Seams.** `templates/pantheon-ways-of-working.md` (8 sections); `lib/ways-of-working.mjs`
  (`CLAUDE_MD_POINTER`, rule path, PR branch); new `templates/sentence-map.yaml` (or `.json`);
  commit/PR text sites in `lib/ways-of-working.mjs` and `lib/fleet-baseline.mjs`.
- **Must do overall.** Every heading, sentence and bullet tagged with owning layer(s)/choice and
  its plain-set text (ownership list in §5 Stage 3); a sentence renders when its owners' records
  match; under "ours" output is byte-equal to today; plain-set path
  `.claude/rules/ways-of-working.md` and branch `vulcan/ways-of-working` (B11); text built only
  from owner-file values, never a repo `reason` (S-6).
- **Depends on.** L2, L3, L1.

### L6 Never-overwrite audit

- **Responsibility.** Make "never overwrite a repo's own choice" true for the rule file,
  `hive.config.yaml` and the `CLAUDE.md` pointer (§6.2, B9).
- **Seams.** `auditWaysOfWorking` (`lib/ways-of-working.mjs:177-216`), `wireWaysOfWorking`
  (`:336-342`, PR-branch clone `:313-321`), `baseline --apply`, `nurse`; new
  `templates/known-outputs.json`; runtime `$VULCAN_HOME/rendered.jsonl`.
- **Must do overall.** Missing: write. Byte-equal to a known Vulcan output: offer update PR.
  Otherwise: status `repo_owned`, `ok: true`, exit 0, no PR, no fleet ticket, advisory. The
  known-outputs list holds sha256 of every past template version (8 commits) and of
  `CLAUDE_MD_POINTER`, built from git history once and checked in; Vulcan appends each render's
  hash to `rendered.jsonl`. Value-keeping hive config inserts. Pointer inserted only when absent.
- **Depends on.** L5 (renders to hash), L4 (hive config insert), L1.

### L7 Command readers

- **Responsibility.** `provision`, `import`, `kickoff`, `baseline`, `maintain` (and `nurse`,
  `fleet`) read the merged settings once and pass them down; plain-set gating (§5 Stage 4, H5).
- **Seams.** `planProvision(state, opts)` gets settings in `opts`; `probeState`
  (`lib/provision.mjs:1790-1815`); gate table sites: `register-multica`, `plan-product-ui`,
  `story-tickets`, `hive-wiring` (`:1736-1741`, `:3224-3255`), `record-meta` and 17
  `recordItemStatus` sites (one guard in `recordItemStatus`), `register-mnemosyne-scope`,
  `setup-branding`, seed README (`:2456`), `lib/local-verify.mjs:162,185,226`;
  `DESIRED_BRANCH_POLICY` (`:1223-1228`) and `places`; `lib/maintain.mjs`; `lib/fleet-baseline.mjs`;
  `bin/vulcan.mjs` dispatch and usage text; `lib/runlog.mjs` for provenance.
- **Must do overall.** One `loadSettings()` call per run; results and `runs.jsonl` carry the
  provenance object (S-40); strictness effects on what is written per §6.1; gate table exactly as
  §5 Stage 4; gods.yaml legacy fields keep working under "ours" and cannot lower a `required`
  layer (S-8). Missing owner file: interim shipped "ours" with label until L10 flips mutating runs
  to fail-closed.
- **Depends on.** L2, L3, L4; L5 for `baseline`.

### L8 Repo overrides and differences

- **Responsibility.** Let a repo differ with a written reason, report differences, never let a
  repo weaken `required` (§6.3, B3, B4).
- **Seams.** `lib/working-branch.mjs`; `git show origin/<wb>:.vulcan/settings.yaml`;
  `wireWaysOfWorking` PR-branch clone (`lib/ways-of-working.mjs:313-321`) reads separately;
  `lib/maintain.mjs` findings with `advisory`; `lib/fleet-baseline.mjs` and `fleet-state.json`.
- **Must do overall.** Read only from the merged working branch, record `{repo, ref, commit_sha}`
  (S-3); layers only, any unknown or `places` key rejects the whole file (S-4); `required` choice
  is a deviation, blocking finding, output unchanged (S-1); `accepted_deviations` by reason hash
  turns it advisory (S-2); preferred differences advisory, "reason missing" flagged; `reason`
  sanitized as data (S-6); override hash tracked and a new or changed override is its own fleet
  finding (S-7); `maintain --fix` never writes over a repo's override.
- **Depends on.** L2, L7, L6.

### L9 CLI

- **Responsibility.** Read and change settings from the terminal; first-run walk (§5 Stage 6).
- **Seams.** `bin/vulcan.mjs`, `lib/cli-args.mjs`, readline precedent `lib/kickoff.mjs`
  (`isUnanswered` `:48`).
- **Must do overall.** `show` (provenance per layer, open layers listed as open, last history
  entry; S-42), `get <layer>`, `set <layer> ...` (validator, atomic write, history line, confirm
  or `--yes` to weaken `required`, S-25; argv secret warning, S-14), `init [--set ours|plain]`
  (16 steps, ours prefilled, Enter keeps, `s` records `not_chosen`, A1-A5 empty, one atomic write),
  `differences`. `set`/`init` refuse when `VULCAN_CONTAINER=1` or file read-only (S-33).
- **Depends on.** L2, L3; L8 for `differences`.

### L10 Container and dispatcher contract

- **Responsibility.** The container never writes Pantheon artifacts for a plain-set owner by
  accident (§6.5, B7).
- **Seams.** `Dockerfile:55-57`; `docs/container.md:95`; mutating command entry points in
  `bin/vulcan.mjs`; Pantheon dispatcher in pantheon-v2 (external, separate ticket).
- **Must do overall.** `ENV VULCAN_SETTINGS=/etc/vulcan/settings.yaml` and `VULCAN_CONTAINER=1`;
  documented `:ro` mount outside `/work` (S-32); mutating commands refuse before the first write
  with no owner file (S-30); `VULCAN_SETTINGS_SET` / `--settings-set` the only explicit fallback,
  recorded in the result (S-31); report-only and `--dry` label `shipped:ours (no owner file)`;
  S-12 invariant recorded. Rollout: dispatcher passes the variable or mounts the file first.
- **Depends on.** L2, L7, L9.

### L11 Server route (gated: ADR 0002)

- **Responsibility.** Thin HTTP wrapper over `lib/settings.mjs` (§6.6).
- **Seams.** `server/index.mjs` (`SERVER_HOST` `:441`, `/config` `:345-357` as the pattern NOT to
  reuse); `test/server/*.test.mjs` with `app.inject`.
- **Must do overall.** Bound to `127.0.0.1` (S-20); app-wide `onRequest` Host/Origin hook (S-21);
  no permissive CORS, prefer Vite proxy (S-9); `GET /settings` with metadata, options, counts,
  base, path, writable flag, `ETag`; `PATCH /settings/layers/:layer` JSON-only (415), 64 KiB,
  merged doc through the validator (422), `If-Match` (412), `schema_version`/`base`/
  `accepted_deviations` not writable (S-23, S-26); path fixed at start, `:layer` checked first
  (S-24); `confirm_weaken` (S-25); bearer token if B8 accepted (S-22); history `actor: server`.
- **Depends on.** L2, L8 (differences read), ADR 0002 acceptance.

### L12 Web screens (gated: ADR 0002 + wireframes)

- **Responsibility.** Read and change settings in the UI (done-when #4) and show the walk and
  differences (ui-notes §2-§8).
- **Seams.** `web/src/App.tsx` routes and nav; `web/src/api.ts`; `web/src/screens/Config.tsx`
  (`EditableTextField`/`EditableCheckboxField` `:46-136`); `WorkspaceDetail.tsx:138,210-225,410`;
  new `web/src/components/EditableField.tsx`, `StrictnessField`, `StrictnessBadge`,
  `NotChosenPill`, `LayerRow`, `SetPicker`, `Walk`, `ConfirmDialog`; `src-tauri/tauri.conf.json:31`.
- **Must do overall.** Render layers from `GET /settings`, never a hard-coded list; `not_chosen`
  never shown as no/none/off/empty; `why`/`reason` as text only (S-27); Tauri CSP set when screens
  ship; WCAG 2.1 AA per ui-notes §8; semantic HTML styling per B15.
- **Depends on.** L11; `/hive:design` wireframe approval.

### L13 Docs and ADR

- **Responsibility.** Record the decision and the new behaviour.
- **Seams.** `docs/decisions/0002-vulcan-settings-ui.md`; `docs/container.md`; `README.md`;
  `docs/architecture.md`; unfreeze wording in `CONTRIBUTING.md:18-19`, `docs/contributing.md:67-74`,
  `VISION.md:31,44,59`, `README.md:132,151,172`, `docs/index.md:18`, `docs/architecture.md:118`,
  `mkdocs.yml` (after acceptance only).
- **Must do overall.** New `docs/settings.md` (file shape, layers, strictness, overrides,
  precedence); usage text in `bin/vulcan.mjs`; `nurse` usage text becomes true.
- **Depends on.** Each behaviour layer documents itself in its own story.

### L14 Tests and evidence

- **Responsibility.** Prove the four done-when items and the security acceptance checks.
- **Seams.** `test/*.test.mjs`, `test/server/*.test.mjs`, `web/src/**/*.test.tsx`, `scripts/verify`.
- **Must do overall.** Parity goldens under "ours"; done-when #1 flip tests; plain-set trace test
  over recorded pushes/PRs/argv plus steady-state second pass; shared credential fixture table
  across loader, `set`, `init`, override reader, `PATCH`; Host/Origin/415/422/`__proto__`/412
  cases; container fail-closed before any `gh`/`git` call; history one line per write; manual
  `vulcan fleet` + `provision --dry` diff on the real repo list (H2).
- **Depends on.** All layers.

## 3. Cross-Layer Dependencies

The integration seams, in the order they bind:

1. **L1 → every moving layer.** No layer that moves a default (L4, L5, L6, L7) merges without its
   goldens byte-equal under "ours". This is the parity contract for done-when #2.
2. **L2/L3 → L4, L5, L7, L9, L11.** The merged settings object and the validator are the only
   input. Nothing outside `lib/settings.mjs` parses settings YAML or merges records.
3. **L5 → L6.** `rendered.jsonl` stores hashes of renders; the known-outputs list is independent
   of the renderer (corrects H3), but the runtime list needs the renderer to exist.
4. **L4 + L5 + L6 → L7 plain gating → plain trace test.** The steady-state leak test runs
   `provision --kickoff`, then `baseline --apply` and `nurse`, so it needs all three.
5. **L7 → L8.** Overrides plug into the merge already used by commands; differences become
   `maintain`/`fleet` findings.
6. **L2 history writer → L9, L11.** Both write paths log through the same writer.
7. **L7 + L9 → L10.** Fail-closed wraps the mutating entry points; `set`/`init` refusal lives in L9.
   External: Pantheon dispatcher change must land before L10 is released.
8. **L2 + L8 → L11 → L12.** The server is a wrapper; screens only talk to the server.
9. **ADR 0002 acceptance → L11, L12, L13 unfreeze wording.** Wireframe approval → L12.

## 4. Layer Map Diagram

```mermaid
graph TD
  accTitle: Layer Map Diagram
  accDescr: Relationships between the vulcan-settings layers, from goldens and the settings model to commands, CLI, container, server and screens
  L1[L1 Parity goldens]
  L3[L3 Shipped sets ours/plain]
  L2[L2 lib/settings.mjs model + validator]
  L4[L4 Hive config renderers]
  L5[L5 Rule-file generator]
  L6[L6 Never-overwrite audit]
  L7[L7 Command readers + plain gating]
  L8[L8 Repo overrides + differences]
  L9[L9 CLI show/get/set/init]
  L10[L10 Container + dispatcher]
  L11[L11 Server route - ADR 0002]
  L12[L12 Web screens - ADR 0002 + wireframes]
  L13[L13 Docs + ADR]
  L14[L14 Tests + fleet evidence]
  L3 --> L2
  L2 --> L4
  L2 --> L5
  L2 --> L9
  L4 --> L7
  L5 --> L6
  L4 --> L6
  L6 --> L7
  L7 --> L8
  L7 --> L10
  L9 --> L10
  L8 --> L11
  L2 --> L11
  L11 --> L12
  L1 -. parity .-> L4
  L1 -. parity .-> L5
  L1 -. parity .-> L7
  L7 --> L14
  L12 --> L14
  L13 -. gates .-> L11
```

## 5. Scope Summary

About 40 files (design §10): roughly 25 code/test, 15 docs/ADR/shipped sets. Weight sits in
three places. L5 plus L1 carry the byte-parity risk: one character off and the fleet audits as
changed. L7 carries the widest edit surface (`lib/provision.mjs` is ~3,300 lines with 17
`recordItemStatus` sites and the gate table). L2 carries the security weight (S-1 to S-51 land
mostly there). L11 and L12 are moderate in size but gated and security-heavy. L10 is small in
code and large in coordination (an external Pantheon change must ship first). No layer is
untouched; L13's unfreeze wording is the only work that waits on the owner entirely.
