# Plan: one preference for every layer, every repo set up from it (PANT-3887, #89)

- **Status:** Proposed. Nothing here is built yet.
- **Ticket:** PANT-3887 / [mdostal/vulcan#89](https://github.com/mdostal/vulcan/issues/89)
- **Decision needed first:** [ADR 0002](../decisions/0002-pant-3887-settings-screen.md) (settings screen), plus the open choices under [What the owner decides](#what-the-owner-decides).

The owner, 12/28: "Vulcan needs settings so that you can set things like that. The default is, especially for ours, that it would require all of these to use the Hive plugin, and that we set it up how we do, where we prefer the Node.js, but we also have a number of Python ones, the communication layers. We try to go over each and every one of those levels and choose our preference on many things. And that's the whole point of Vulcan: setting all that up."

## Where the preferences are today

Checked on `dev` at `9fb346a`:

| Preference                                                                   | Where it is fixed                                                                                               | Read by                                       |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Hive settings (methodology fallback, PR style, review depth, Multica, `dev`) | `hiveDefaults()`, `lib/kickoff-setup.mjs:167`; `DEFAULT_METHODOLOGY = 'classic'`                                | `kickoff`, `mergeHiveConfig()`                |
| Minimal `hive.config.yaml` with the Multica adapter                          | `MINIMAL_HIVE_CONFIG`, `patchHiveConfig()`, `lib/ways-of-working.mjs`                                           | `provision`, `nurse`, `baseline --apply`      |
| Merge buttons (merge commit only, no rebase, no squash)                      | `DESIRED_BRANCH_POLICY`, `lib/provision.mjs:1223`                                                               | `provision`, `maintain`                       |
| The rule file every repo gets                                                | `templates/pantheon-ways-of-working.md` (sections 1 to 8, plain text) and `CLAUDE_MD_POINTER`                   | `provision`, `baseline`, `nurse`, `kickoff`   |
| No GitHub Actions, `scripts/verify` gate                                     | rule 3 and 4 text; `maintain` drift check on `.github/workflows`                                                | `maintain`                                    |
| Product standard                                                             | `PRODUCT_STANDARD_ITEMS`, `lib/product-standard.mjs`; rule 7                                                    | `provision` (UI planning ticket), `maintain`  |
| Code root                                                                    | `DEFAULT_CODE_ROOT`, `lib/provision.mjs:57`                                                                     | most commands                                 |

The Config screen edits one repo's `hive.config.yaml` through `GET/PATCH /config`. Vulcan's own state already lives under `${VULCAN_HOME:-~/.vulcan}` (`runs.jsonl`, `fleet-state.json`).

## The settings file

One file for the owner: `${VULCAN_HOME:-~/.vulcan}/settings.yaml`, schema `vulcan.settings/v1`. `--settings <path>` overrides it for one run (tests, a second owner on the same machine).

```yaml
schema: vulcan.settings/v1
based_on: ours # ours | plain: the set the first run started from
layers:
  way_of_working:
    choice: { plugin: plugin-hive, skills: by-name }
    strictness: required # required | preferred | allowed | off
    why: Every repo runs the full Hive loop through the named skills (owner 12/28, vulcan#87).
  language:
    choice: { main: node, also: [python] }
    strictness: preferred
    why: Node.js first; Python is allowed where it fits (owner 12/28).
  python_when:
    status: not-chosen # skipped on the first run, or still "to ask"
```

- **A layer holds** `choice`, `strictness` and `why`. `strictness` is one of `required`, `preferred`, `allowed`, `off`. `off` is a real answer ("we do not use this"). A layer nobody answered, or skipped on the first run, is `status: not-chosen`, never `off`.
- **`not-chosen` writes nothing.** A command that would act on that layer leaves the repo alone and lists the layer under "not chosen yet" in its report.
- **Unknown layers and keys are errors**, not ignored, so a typo cannot quietly turn a rule off.
- `lib/settings.mjs` is the only reader. It validates, applies the repo's differences (below) and hands each command a resolved view: `settings.layer('git')` returns `{ choice, strictness, why, source: 'owner' | 'repo' | 'not-chosen' }`.

## The two sets that ship

`templates/settings/ours.yaml` and `templates/settings/plain.yaml`. A first run copies one of them, then walks the layers.

| Layer                          | key              | "ours"                                                                                         | "plain"                                    |
| ------------------------------ | ---------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Way of working                 | `way_of_working` | plugin-hive, skills by name, **required**                                                      | not-chosen                                 |
| Tickets                        | `tickets`        | Multica, required                                                                              | not-chosen (no adapter written)            |
| Main language                  | `language`       | Node.js **preferred**, Python allowed                                                          | not-chosen                                 |
| When Python is right           | `python_when`    | **not-chosen (to ask)**                                                                        | not-chosen                                 |
| How programs talk              | `communication`  | **not-chosen (to ask)**; links between products through adapters stays, from the standard      | not-chosen                                 |
| Interface                      | `interface`      | full UI, always, required (product standard)                                                   | full UI, preferred                         |
| UI framework, desktop shell    | `ui_stack`       | **not-chosen (to ask)**                                                                        | not-chosen                                 |
| Local store                    | `store`          | own store per product, required; engine **not-chosen (to confirm SQLite)**                     | own store per product, preferred           |
| Tests, methodology             | `tests`          | from the repo's epics, fallback `classic`                                                      | from the repo's epics, fallback `classic`  |
| Merge gate                     | `merge_gate`     | `scripts/verify` + Pantheon gate steps, no GitHub Actions, required                            | `scripts/verify` + pre-push hook, required |
| Git                            | `git`            | `dev` then `main`, merge never rebase, merge commit only, required                             | `dev` then `main`, merge commit, preferred |
| Look and motion                | `look`           | brand, logo, tokens, motion before screens; Ariadne judges; required                           | not-chosen                                 |
| Models and keys                | `models`         | own key or what is on the computer; keys through Portunus                                      | own key; no secrets in the repo            |
| Memory                         | `memory`         | Mnemosyne, required                                                                            | not-chosen                                 |
| Updates, licence, download     | `updates`        | self-update standard (PANT-3798, still proposed); licence **not-chosen (to ask, per product)** | not-chosen                                 |

"To ask" layers stay `not-chosen` in "ours" until the owner answers. They are not filled in from what the repos happen to use (React, Vite, Tauri and SQLite are in use; that is not a choice).

"plain" names nothing of Pantheon: no Multica, Mnemosyne, Portunus, Consus, Ariadne, plugin-hive or gate steps. A test greps everything `provision` writes with "plain" for those names.

## A repo may differ

A repo writes its differences in `.pHive/settings.yaml`, each with a reason:

```yaml
schema: vulcan.repo-settings/v1
differs:
  language:
    choice: { main: python }
    strictness: required
    why: The ML pipeline runs on PyTorch; there is no Node.js part.
```

- A difference without `why` is an error that `maintain` reports. It is not applied.
- `maintain` and `baseline` list every difference per repo (`differs: language (python, "The ML pipeline ...")`). They **never** overwrite the repo's own choice, `--fix` included.
- A `required` owner layer the repo differs from is still listed, marked `differs from required`, so the owner sees it. It is not drift and does not fail the run.

## Rules follow from the settings

The rule file each repo gets is written from the resolved settings, so text and settings cannot disagree:

- `templates/pantheon-ways-of-working.md` becomes one fragment per layer (`templates/rules/<layer>.md`), each with the text for each choice. `renderRules(settings)` puts together the fragments for the chosen layers, in today's order. A `not-chosen` or `off` layer gets no section.
- The file name and pointer follow the set: "ours" keeps `.claude/rules/pantheon-ways-of-working.md` and the `CLAUDE.md` pointer as they are; "plain" writes `.claude/rules/ways-of-working.md`.
- `hiveDefaults()`, `MINIMAL_HIVE_CONFIG` and `DESIRED_BRANCH_POLICY` are computed from the `tests`, `tickets`, `git` and `way_of_working` layers instead of being constants.
- **Proof for "ours":** golden tests. With "ours", `renderRules()` returns today's template byte for byte, `hiveDefaults()` today's rows, and the branch policy today's object. Any intended text change is made in the fragment and the golden file in the same PR.

## First run

`vulcan settings init` (and the Settings screen once ADR 0002 is accepted):

1. Asks for the starting set (`ours` or `plain`).
2. Goes through the layers one by one, in the table's order, showing the set's choice, strictness and why. For each: keep, change, or skip.
3. Skip writes `status: not-chosen`. It never writes `off`.
4. Writes the file and prints the layers still not chosen.

`--yes` takes the set as it is (no questions), for the container and tests. Any command that needs settings and finds no file uses "ours" read-only and says so on its first line; it never writes the file itself.

## Command line

- `vulcan settings show [--json]`: every layer with choice, strictness, why and source.
- `vulcan settings get <layer>` / `vulcan settings set <layer> --choice ... --strictness ... --why ...` (`--why` required on set).
- `vulcan settings skip <layer>`: back to not-chosen.
- `vulcan settings diff [<owner/repo>|--fleet]`: the repo's differences, and what the next `provision`/`baseline` would write from the current settings (dry run).

## Stories

Each is one PR against `dev`. 1 to 5 are CLI and `lib/` only and do not wait on ADR 0002.

1. **Settings core.** `lib/settings.mjs` (load, validate, resolve, repo differences), `templates/settings/ours.yaml` and `plain.yaml`, `vulcan settings show|get|set|skip`. No command reads it yet. Tests: validation, not-chosen vs off, unknown keys, a difference without a reason.
2. **Hive settings and branch policy from settings.** `hiveDefaults()`, `MINIMAL_HIVE_CONFIG`, `DESIRED_BRANCH_POLICY`, `detectMethodology()`'s fallback read the resolved settings; `provision`, `import`, `kickoff`, `maintain` and `baseline` pass them in. Golden test: "ours" gives today's values.
3. **Rule file from settings.** Split the template into per-layer fragments, `renderRules()`, "plain" file name and pointer. Golden test: "ours" gives today's file byte for byte. "plain" test: no Pantheon name in anything `provision` writes.
4. **Repo differences in `maintain` and `baseline`.** Read `.pHive/settings.yaml`, list differences, never overwrite, report a difference without a reason.
5. **First run and fleet dry run.** `vulcan settings init` (walkthrough, skip is not-chosen, `--yes`), `vulcan settings diff --fleet`. Acceptance: with "ours", the fleet dry run proposes nothing today's version would not (run against today's `baseline --json` output).
6. **Settings screen** (waits on ADR 0002). `GET/PUT /settings`, `GET /settings/repos` in `server/`, a Settings screen in `web/` over `lib/settings.mjs`, link to Config. Vitest and server tests.

## Done when (from the ticket)

| Ticket asks                                                                               | Proved by                                       |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Changing one setting changes what the next `provision` and `baseline` write, without code | stories 2 and 3: test sets `git`, checks output |
| With "ours", a fleet dry run proposes nothing today's version would not                   | story 5, plus the golden tests in 2 and 3       |
| With the plain set, a new repo has no trace of Pantheon, Multica or Mnemosyne             | story 3's grep test                             |
| Settings can be read and changed in the UI and on the command line                        | story 1 (CLI), story 6 (UI)                     |

## What the owner decides

1. **ADR 0002:** accept option A (lift the freeze for the Settings screen only), or pick B or C.
2. **When Python is right** (`python_when`): which kinds of work go to Python rather than Node.js.
3. **How programs talk** (`communication`): MCP, HTTP, events, adapters, and which is the default between a product's own parts.
4. **UI framework and desktop shell** (`ui_stack`): React, Vite and Tauri are in use; are they the choice, and how strict.
5. **Local store engine** (`store`): confirm SQLite, and how strict.
6. **Licence** (`updates`): a default, or asked per product.
7. **Where the files live:** `~/.vulcan/settings.yaml` for the owner and `.pHive/settings.yaml` for a repo's differences, as proposed, or elsewhere.

Until 2 to 6 are answered, those layers stay not-chosen in "ours". The stories do not wait for them: a not-chosen layer writes nothing, so answering later only adds rules.
