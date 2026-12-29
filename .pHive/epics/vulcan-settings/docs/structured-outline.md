# Structured Outline: vulcan-settings

**Author:** tpm (technical-writer `structured-outline` skill), non-interactive (owner absent).
**Inputs:** `design-discussion.md` rev 2, `horizontal-plan.md`, `vertical-plan.md`,
`security-review.md`, `owner-questions.md`, `ui-notes.md`, ADR 0002 (Proposed).
The sidecar HTML and telemetry steps of the skill were skipped (non-blocking).

## 1. Executive Summary

Vulcan's choices about how a repo is built, tested, tracked and remembered are hard-coded today,
and every one of them assumes Pantheon. This epic moves those choices into one owner settings
file with sixteen layers, each with a choice, a strictness and a why line. Vulcan ships two sets:
"ours", which reproduces today byte for byte, and "plain", which leaves no Pantheon, Multica or
Mnemosyne trace. All five commands read the merged settings once. The rule file is generated
from them. A repo may differ with a written reason, but never on a required layer, and Vulcan
stops overwriting files a repo has made its own. The owner reads and changes settings in the CLI
now and in the UI once ADR 0002 is accepted. The work is 15 stories; the first pins today's
output so every later change is provable.

## 2. Detailed Approach

The work runs in the order of `vertical-plan.md`. Parity goldens come first (vs-01). They record
every byte Vulcan pushes, every PR title and body, and every spawned argv through fake `gh`,
`git` and `multica` binaries, following the pattern in `test/baseline-cli.test.mjs`. The settings
model (vs-02) is one module, `lib/settings.mjs`, with one validator used by every entry point.
That design choice carries most of the security weight: closed schema, prototype keys rejected,
64 KiB cap, secret scan, errors that never echo a value, mode `0600` on write.

Commands then read settings (vs-03) and the rule file becomes a rendering of a sentence map
(vs-04). Both must stay byte-equal under "ours". The never-overwrite rule (vs-05) adds a checked-in
list of every hash Vulcan ever rendered, so a hand-edited file becomes `repo_owned` rather than
drifted. This is the one place the epic deliberately changes today's behaviour: fewer PRs.

The CLI write path (vs-06, vs-07), repo overrides (vs-08), the plain set (vs-09) and the container
rule (vs-10) follow. The fleet evidence (vs-11) is a manual diff on the real repo list. The UI
(vs-12 to vs-15) is a thin server wrapper and screens, gated on ADR 0002 and wireframes.

## 3. Verification Plan

Done-when #1 is proven twice: flipping `git.details.branch_strategy` changes the next kickoff
hive config (vs-03), and flipping `tickets` to `not_chosen` changes the rule file `baseline
--apply` pushes (vs-04). Done-when #2 is every golden byte-equal under "ours" plus the manual
`vulcan fleet` and `provision --dry` diff on the real repo list (vs-11). Done-when #3 is the
plain-set trace test over recorded pushes, PR text and argv after `provision --kickoff`,
`baseline --apply` and `nurse`, with a second pass that changes nothing (vs-09). Done-when #4 is
CLI `show/get/set/init` with scripted stdin (vs-02, vs-06, vs-07) and, once gated work runs,
`app.inject` plus vitest screens (vs-12, vs-13). The local gate is `scripts/verify`.

<figure data-placeholder="wireframes">Wireframes for `/settings`, `/settings/setup` and
`/settings/differences` do not exist yet. They come from `/hive:design` after ADR 0002 is
accepted (ui-notes SCALE_CALL).</figure>

## 3b. Cross-Cutting Concerns

- **secret-safety.** `models_keys` holds only `{source, refs}`; one credential fixture table runs
  through every entry point; no value is ever echoed (S-10, S-11, S-13, S-14, S-15).
- **idempotency.** A second `baseline --apply` or `nurse` pass changes nothing; walk and `set`
  write once, atomically.
- **rollback-safety.** `per-epic` branching; the container rule ships only after the dispatcher
  change; `settings-history.jsonl` records old values for manual rollback.
- **api-contract-validation.** `PATCH /settings/layers/:layer` validates the merged document with
  the same validator as the CLI.
- **documentation.** `docs/settings.md`, `docs/container.md`, usage text; ADR 0002 wording only
  after acceptance.

## 4. File Change Manifest

| File | Change | Story |
|---|---|---|
| `test/goldens.test.mjs`, `test/fixtures/goldens/**`, `test/helpers/recording-fakes.mjs` | new | vs-01 |
| `lib/settings.mjs`, `settings/ours.yaml`, `settings/plain.yaml`, `test/settings.test.mjs`, `test/fixtures/credentials.mjs` | new | vs-02 |
| `bin/vulcan.mjs` | settings subcommands, usage, fail-closed entry | vs-02, vs-06, vs-07, vs-08, vs-10 |
| `server/index.mjs` | `atomicWriteFileSync` moved to lib (bug-fix class); settings routes | vs-02, vs-12 |
| `lib/kickoff-setup.mjs`, `lib/ways-of-working.mjs` | renderers from layers | vs-03, vs-04, vs-05, vs-09 |
| `lib/provision.mjs` (provision, import, kickoff paths), `lib/kickoff.mjs`, `lib/runlog.mjs` | settings in, gating, provenance | vs-03, vs-09 |
| `lib/maintain.mjs`, `lib/fleet-baseline.mjs` | settings in, repo_owned, differences | vs-03, vs-05, vs-08 |
| `templates/sentence-map.yaml`, `templates/known-outputs.json` | new | vs-04, vs-05 |
| `lib/local-verify.mjs`, `lib/workflows.mjs` | neutral text | vs-09 |
| `lib/working-branch.mjs` | override read from merged branch | vs-08 |
| `Dockerfile`, `docs/container.md` | env, mount, fail-closed docs | vs-10 |
| `docs/settings.md` | new | vs-02 onward |
| `web/src/**` (screens, components, api) | new screens | vs-13, vs-14, vs-15 |
| `src-tauri/tauri.conf.json` | CSP | vs-13 |
| ADR unfreeze wording files (ADR 0002 list) | wording | vs-12 |

## 5. Risk Registry

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Rendered rule file differs by a byte under "ours"; the fleet audits as changed. | Medium | High | vs-01 goldens first; vs-04 merges only byte-equal; known-outputs list. |
| R2 | A plain-set leak in a path the fakes do not record. | Medium | High | Record pushes from `git push` content, not the tree; argv and PR text too; steady-state pass. |
| R3 | `repo_owned` means fewer PRs than today and owners read it as a regression. | High | Medium | Documented golden update; advisory finding names the file; release note. |
| R4 | Container image with fail-closed ships before the Pantheon dispatcher change; provisioning stops. | Medium | High | vs-10 release gate; dispatcher ticket first; `VULCAN_SETTINGS_SET` fallback. |
| R5 | ADR 0002 not accepted; done-when #4 UI half slips (B14). | Medium | Medium | UI is the last four stories, cuttable to a follow-up epic. |
| R6 | Strictness mapping changes a finding's blocking status. | Medium | Medium | Goldens hold blocking/advisory per finding. |
| R7 | To-ask layers (A1-A5) get filled from repo detection. | Low | Medium | Schema test asserts `not_chosen` in both sets; walk leaves them empty. |
| R8 | Real repo list unreachable for vs-11. | Medium | Low | Record pantheon-v2 commit or `multica repo list`; mark evidence absent if neither. |
| R9 | Golden churn makes later PRs noisy. | Medium | Low | Regenerate command documented; never run by the suite. |

## 6. Dependency Map

```mermaid
graph TD
  accTitle: Story dependency map
  accDescr: Story dependencies for vulcan-settings, with the ADR and dispatcher gates
  vs01[vs-01 goldens] --> vs03[vs-03 commands read settings]
  vs02[vs-02 model + show] --> vs03
  vs01 --> vs04[vs-04 rule generator]
  vs02 --> vs04
  vs03 --> vs05[vs-05 never overwrite]
  vs04 --> vs05
  vs02 --> vs06[vs-06 CLI set]
  vs06 --> vs07[vs-07 walk]
  vs03 --> vs08[vs-08 overrides]
  vs05 --> vs08
  vs03 --> vs09[vs-09 plain]
  vs04 --> vs09
  vs05 --> vs09
  vs03 --> vs10[vs-10 container]
  vs06 --> vs10
  vs05 --> vs11[vs-11 fleet evidence]
  vs08 --> vs11
  vs09 --> vs11
  vs10 --> vs11
  vs06 --> vs12[vs-12 server route]
  vs08 --> vs12
  vs12 --> vs13[vs-13 read/edit screen]
  vs13 --> vs14[vs-14 set picker + walk]
  vs07 --> vs14
  vs13 --> vs15[vs-15 differences screen]
  vs08 --> vs15
  ADR[ADR 0002 accepted] -.-> vs12
  WF[wireframes approved] -.-> vs13
  DISP[Pantheon dispatcher change] -.-> vs10
```

## 7. Elicitation (non-interactive)

**Failure: parity is claimed but not real.**
*Trigger:* goldens record the checkout tree, not what is pushed. *Impact:* fleet sees changes
after release. *Signal:* fleet dry run proposes PRs today's version would not. *Our answer:*
vs-01 records from the fake `git push`, and vs-11 diffs against the real list.

**Failure: a repo weakens a required layer.**
*Trigger:* an override in a PR branch or a merged override on a required layer. *Impact:* the
owner's rule silently stops applying. *Signal:* output differs from owner-only render. *Our
answer:* read merged branch only (S-3), required overrides are deviations never applied (S-1).

**Failure: a secret lands in the settings file or a log.**
*Trigger:* owner pastes a token as a `ref`. *Impact:* credential leak in history or UI. *Signal:*
scanner hit. *Our answer:* S-13 scanner on every entry point, no echo, nothing written.

**Failure: the container provisions Pantheon artifacts for a plain owner.**
*Trigger:* no owner file mounted. *Impact:* trace in a plain repo. *Signal:* recorded push in a
fail-closed test. *Our answer:* vs-10 refuses before any call.

**Failure: the UI is never unblocked.**
*Trigger:* ADR stays Proposed. *Impact:* done-when #4 UI half missing. *Signal:* vs-12 still
gated at epic end. *Our answer:* B14, move UI to a follow-up epic.

## 8. Decision Points

**Locked (from design rev 2 and the grill):** YAML owner file with `schema_version`; 16 layers;
two shipped sets; strictness `required|preferred|allowed|off` with `not_chosen` separate; one
validator; overrides from the merged working branch only; `places` owner-only; never overwrite;
per-epic branching; UI gated on ADR 0002.

**Open (default / override):**

- ★ **B7 container fail-closed.** Default: refuse mutating runs with no owner file; override:
  keep "shipped ours" as the container default.
- ★ **B14 UI if the ADR is not accepted.** Default: move vs-12 to vs-15 to a follow-up epic;
  override: hold the epic open.
- **B9 never overwrite.** Default: known-outputs list plus `repo_owned`; override: keep today's
  overwrite behaviour under "ours".
- **B8 server token.** Default: bearer token at `$VULCAN_HOME/server-token`; override: localhost
  plus Host/Origin only.
- **B1 file location.** Default: `$VULCAN_HOME/settings.yaml`; override: another path via
  `VULCAN_SETTINGS`.
- **A1-A5 to-ask layers.** Default: `not_chosen` in both sets; override: the owner's answer.
