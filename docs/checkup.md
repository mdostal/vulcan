# Repo check-up: the rules

This page is the one place that says what a check-up does. A check-up reads one repo, checks
it piece by piece, and gives each piece one status with a why line (vulcan#93). Every story in
the `vulcan-repo-checkup` epic links here and keeps this page in step with the code.

The screens are covered by [ADR 0003](decisions/0003-repo-checkup-screens.md) (Proposed).
The design is `.pHive/epics/vulcan-repo-checkup/docs/design-discussion.md` (revision 2). The
sections named below (§3.3 and so on) are in that file.

!!! note "Status"
    This page writes down the rules before the code exists. The check-up itself comes in
    later stories (rc-02 to rc-15). Until then no `vulcan checkup` command ships.

## Three invariants

1. **Vulcan draws nothing.** Logos, brand files, tokens and screen drawings are made by the
   skills and the brand kit (`tools/brand-kit`) in the target repo's own tickets. Vulcan
   checks for them, offers tickets, shows the kit's panel and records the owner's pick. It
   never generates or edits a look file itself.
2. **A check-up writes nothing to the target repo.** It makes only GET calls to GitHub and
   imports no write function. A test runs `checkup` and `checkup --all` with a recording runner
   and fails on any `gh` call that is not a GET, any `git push`, and any `multica` call that
   changes something (§3.3.3). The only writes are the local files listed
   [below](#local-files), outside the repo. Writes to a repo (archive refs, the logo-pick PR,
   tickets) come only from an owner's answer to an offer, never from a check-up.
3. **Everything works without Pantheon.** With an empty `PANTHEON_HOME`, no `multica` on the
   path and `VULCAN_SETTINGS_SET=plain`, the commands and screens still run. The repo list is
   `$VULCAN_HOME/repos.yaml`, joined with Pantheon's lists only when they are there. A part that
   needs Pantheon (gate steps from `pantheon.gods.yaml`) reads `unknown`, never `missing`.
   Tickets go to the sink the `tickets` settings layer names.

## The five statuses

Every piece, and every part of a piece, has exactly one of these (§3.3.1, §3.4.1):

| Status       | Means                                                                                   |
| ------------ | --------------------------------------------------------------------------------------- |
| `there`      | The files that make the piece are present and in the current shape.                     |
| `old`        | Something is there but in an older shape, planned but not built, or out of date.        |
| `missing`    | The piece is not there. A gap.                                                          |
| `not_needed` | The piece does not apply to this repo, for a reason the row names.                      |
| `unknown`    | The check-up could not tell.                                                            |

- **`unknown` always has a why** ("repo too large for one tree call", "gate steps need
  Pantheon", "probe failed"). It is **never counted as missing**, its only offer is "check
  again", and it never leads to a rebuild offer. A truncated tree makes a presence check that
  found nothing `unknown`, not `missing` (RC-S-13).
- **`not_needed` has two sources only**: the product standard's own words (computed, below) and
  the owner's remembered answer in `checkup-decisions.json`. No repo file can make a
  decision; a repo cannot say "not needed" for itself (Q3).

### Computed not_needed (RC-S-04)

Computed `not_needed` comes **only** from `kind: library` or `kind: tool` **with** a non-empty
`exempt_reason` in `.pHive/project-profile.yaml` (the [product standard](product-standard.md)'s
exemption). There is no `has_ui` key.

- For such a repo, `drawings`, `judgement`, `download`, `self_update`, `connections`, the browser-test part of
  `tests` and the look pieces `brand`, `logo`, `logo_files`, `motion` and `tokens` are
  `not_needed`.
- Computed `not_needed` **never** applies to `tests` (the unit part), `checks` or `licence`.
- `product_standard.ui: no` is **not met**: a gap, never "not needed".
- `kind: library` or `kind: tool` without `exempt_reason` is `old`, with the standard's own
  problem text as the why.
- The row names the key and the commit it was read at (`not_needed_by`). If the computed set
  changed since the last stored check-up, the repo list shows a warning.

## State map from the reused checks

The check-up reuses Vulcan's existing checks and maps their values to part statuses (§3.3.2):

| Source                                   | Its value                                             | Part status                                     |
| ---------------------------------------- | ----------------------------------------------------- | ----------------------------------------------- |
| `readProductStandard` item               | met                                                   | there                                           |
|                                          | planned                                               | old ("planned, not built")                      |
|                                          | not-met (`no`, `false`, `none`)                       | missing                                         |
|                                          | undeclared                                            | missing ("not declared in profile")             |
|                                          | exempt (`library`/`tool` with `exempt_reason`)        | not_needed (names `kind` and the commit)        |
|                                          | `library`/`tool` without `exempt_reason`              | old (why: the standard's own `problem` text)    |
| `probeProductStandard`                   | profile 404                                           | missing                                         |
|                                          | probe failed                                          | unknown                                         |
| `auditLocalVerify` part                  | present / ok                                          | there                                           |
|                                          | present but drifted                                   | old                                             |
|                                          | absent                                                | missing                                         |
| `pantheon.gods.yaml` gate steps          | listed                                                | there                                           |
|                                          | not listed                                            | missing                                         |
|                                          | no `pantheonHome`                                     | unknown ("gate steps need Pantheon")            |
| repo reader                              | `unknown`                                             | unknown                                         |
| `checkLocalNames` (`localNamesPiece`)    | no findings                                           | there                                           |
|                                          | fixed default port, no name or not on the list        | missing (names the findings)                    |
|                                          | a read that could not tell                            | unknown                                         |
|                                          | exempt (`library`/`tool` with `exempt_reason`)        | not_needed                                      |

**Worst-part rule.** A piece's status is its worst part, in this order: `missing`, `old`,
`unknown`, `there`. A piece with any `unknown` part and no `missing` part is `unknown`, not
`there`. `not_needed` on a piece overrides its parts.

## The 15 pieces, in ticket order

The piece registry (`lib/checkup-pieces.mjs`, rc-04) holds the pieces in this order. Tickets are
filed in the same order (§3.7.1): each look ticket (brand to judgement) is blocked by the one
before it, and every later ticket is blocked by kickoff. The screens render the list the server
sends and hard-code none of it.

| #  | Piece        | There when                                                                                                                                                                          | Old when                                                                                                     | Missing when                                    |
| -- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| 1  | `kickoff`    | `.pHive/project-profile.yaml` parses and answers every North Star key; `hive.config.yaml` is present and parses; `task_tracking.adapter` is set (checked only when the `tickets` layer is `multica`) | a North Star key is unanswered, or the adapter does not match the `tickets` layer                        | the profile or `hive.config.yaml` is absent     |
| 2  | `brand`      | `.pHive/brand/brand-system.yaml` with `colors.light`, `colors.dark` and a `contrast` list, plus `.pHive/brand/brand-guide.html`                                                       | the brand file has no dark roles or no contrast list, or only an old `branding/` folder is there (Q10)        | neither `.pHive/brand/` nor `branding/`         |
| 3  | `logo`       | a pick: `logo-explorations/*/selected.yaml` (skill layout), or a kit run folder with `brief.json`, `marks/` and the owner's pick                                                     | explorations or kit runs with no `selected.yaml` ("no pick yet"); a run without `panel.json` is "scored only, not judged" | no explorations and no kit run                  |
| 4  | `logo_files` | `.pHive/brand/logo/` with light, dark and one-colour SVGs, an app icon, a favicon, a share picture and `USAGE.md` (presence only; SVGs are never parsed or served)                   | some of those files                                                                                          | no `.pHive/brand/logo/`                         |
| 5  | `motion`     | `.pHive/brand/motion.yaml` that follows the [motion rule](#motion-rule)                                                                                                             | an entry lacks one of the four fields                                                                        | no `motion.yaml`                                |
| 6  | `tokens`     | `.pHive/brand/tokens.json`, a css file that names it as its source, and `scripts/verify` mentioning the token check                                                                  | the tokens and css are there but `scripts/verify` does not check them                                        | no `tokens.json`                                |
| 7  | `drawings`   | `.pHive/design/index.yaml` where each brief has light, dark and 390 px images                                                                                                       | a brief lacks one of those, or the drawings are older (by commit) than the brand file                        | no `.pHive/design/index.yaml`                   |
| 8  | `judgement`  | an Ariadne report (`.pHive/audits/ariadne/latest.yaml`, Q11) newer than the last commit touching the look paths (`.pHive/brand/**`, `.pHive/design/**`, css files)                   | the report is older than the last look change                                                                | no report and no design-review output; `unknown` (never missing) while only design-review output is there, until Ariadne exists |
| 9  | `tests`      | for every language from `gh api repos/<r>/languages`, a runner and unit test files; browser tests when `ui` is met or planned; `scripts/verify` calls each                           | a part is present but not called by `scripts/verify`                                                         | a language has no runner or no unit tests; a UI has no browser tests. A part `scripts/verify`'s text cannot settle is `unknown` |
| 10 | `checks`     | the `auditLocalVerify` parts are present and ok: `scripts/verify`, the pre-push hook, branch rules; gate steps listed (with `merge_gate: verify-plus-pantheon-gate`); no GitHub Actions (only when `merge_gate.details.no_github_actions` is true) | a part is present but drifted                                                     | a part is absent, or the gate steps are not listed. Gate steps are `not_needed` with `merge_gate: verify-local` and `unknown` with no Pantheon; a 403 on branch rules is `unknown` |
| 11 | `docs`       | `README.md` and a `docs/` folder                                                                                                                                                    | only one of the two                                                                                          | neither                                         |
| 12 | `licence`    | a `LICENSE` file matching the `licence` layer; with the layer `not_chosen`, see [strictness](#strictness)                                                                           | a `LICENSE` for a different licence than the layer names                                                     | no `LICENSE`                                    |
| 13 | `download`   | the seven points of [Installed](installed.md) are `proven` (a release with Linux and macOS packages, and a passing [install test](install-test.md) record per platform); a point only declared in the profile reads "declared, not checked" (`lib/installed.mjs`) | `planned`, a point only declared ("declared, not checked"), or a library/tool without `exempt_reason` | not met or undeclared                           |
| 14 | `self_update`| not decided yet (Q4): the product's own update channel (`docs/plans/self-update.md`, D1-D3 open). It is not the settings `updates` layer, which is about taking Vulcan's baseline   | —                                                                                                            | —; the piece reads `unknown` "no self-update standard yet (D1-D3 open)" for a product, `not_needed` for an exempt kind |
| 15 | `connections`| the profile's `product_standard.connections` is met (the [Connections](connections.md) screen and endpoint); reads "declared in profile, not checked"                       | `planned`, or a library/tool without `exempt_reason`                                                         | not met or undeclared                           |

The "there" and most "old" cells come straight from design §3.4.2 and §3.4.3. Where the design
names no older shape (some `old` cells for kickoff, logo_files, docs and tests), the cell is the
plain reading of the "there" rule; rc-04 and rc-05 make the code match this table, and change
the table in the same PR if they find a better reading.

Notes on the pieces:

- **brand:** when both `.pHive/brand/` and `branding/` exist, `.pHive/brand/` wins. A
  `branding/` folder alone counts as `old`, with an offer to rebuild it into `.pHive/brand/`.
- **logo:** either layout counts. The owner's pick is guarded: a logo counts as picked when
  `selected.yaml` exists **or** Vulcan's decisions file has a pick for the repo (§3.8.2).
- **connections** (vulcan#135) is read from the profile only, like `download`. The live
  check, that the app is on the list of running apps and answers on its connect path, needs the
  app running and belongs to its own install test (vulcan#136), not to a check-up, which reads.
- `kickoff` does not check the ways-of-working rule file or the CLAUDE.md pointer; those stay
  `vulcan maintain`'s job. `checks` does not reuse `checkDrift`.

### Motion rule

Every entry in `.pHive/brand/motion.yaml` has all four of:

- `trigger`: what starts the motion;
- `duration`: how long it runs;
- `meaning`: what the motion tells the user;
- `reduced_motion`: what happens instead when the user asks for reduced motion.

A file where any entry lacks one of them is `old`.

## Strictness

Each piece is checked through its settings layer (settings §6.1, design §3.5.1). The
strictness word is shown on every row.

| Layer state  | Row                                                      | Offer                                    |
| ------------ | -------------------------------------------------------- | ---------------------------------------- |
| `required`   | status as checked; a gap is a blocking finding           | gap or present                           |
| `preferred`  | status as checked; a gap is advisory                     | gap or present                           |
| `allowed`    | status shown as info                                     | present only (no "make it" push)         |
| `off`        | `not_needed` "settings: off"                             | none                                     |
| `not_chosen` | a quiet "open" row, **no finding of any kind**, never "no" | "choose" only, no defaults              |

**Pieces without a layer** (`docs`, `self_update`, `logo_files`) use `required` when their
chain's layer is `required`, and `preferred` otherwise. Their chain is the ticket chain they
sit in (§3.7.1): `logo_files` follows the look chain, `docs` and `self_update` follow kickoff.

With no owner settings file, a check-up runs on the shipped set and is labelled
`shipped:ours (no owner file)`; under `VULCAN_SETTINGS_SET=plain` it runs on plain with the same
kind of label. Writes (answers, archive refs, picks, filing) refuse to run until an owner file
or `VULCAN_SETTINGS_SET` is there (§3.5.2).

## Local files

"Read-only" is about the target repo. This epic writes only these files, all under
`$VULCAN_HOME` (§3.3.4). Files are mode `0600` and written atomically; folders are `0700`.

| Path                                          | Mode   | Written by                                                                                                   | Holds                                                                 |
| --------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `checkups/<owner>__<name>.json`               | `0600` | `vulcan checkup <owner/repo>`, `vulcan checkup --all`, `vulcan repos add` (it runs a check-up), and the check-up route | the last check-up result for that repo, with the settings hash it used |
| `repos.yaml`                                  | `0600` | `vulcan repos add`, `vulcan repos remove`, `vulcan import` (appends after it succeeds), and the `/repos` add and remove routes | the repos Vulcan knows: `[{slug, added_at}]`                    |
| `checkup-decisions.json`                      | `0600` | `vulcan offer` (every answer), `vulcan panel pick`, and the answer and pick routes; under `If-Match`           | the owner's answers per repo and piece, archive refs, ticket records, logo picks |
| `checkup-history.jsonl`                       | `0600` | the same commands as the decisions file; append only                                                          | one line per answer, archive ref, pick PR, filing and replace-pick yes; no repo text, no owner reason |
| `cache/<owner>__<name>/<run>/`                | `0700` folder, `0600` files | `vulcan panel <owner/repo>` and the panel routes, when they read a committed kit run                  | copies of a committed run's `brief.json`, `panel.json` and `marks/<id>.png` |

Nothing in this list lives in the target repo, and no repo file can create or change any of
them. An unreadable or invalid decisions file means "no decisions" plus a warning, so
everything is asked again; it never means "not needed" for everything. When the stored
settings hash differs from the current one, the screens say "settings changed since this
check-up; check again" and do not re-label the stored statuses.

## Self-update audit in maintain and fleet

Run `vulcan maintain owner/repo --pantheon-home <path> --json` for one product or
`vulcan fleet --pantheon-home <path> --json` for the fleet. Read `update.state` and
`update.checks` on the maintain report or on each fleet result. These checks report
product readiness separately from process drift. They do not change the process exit
code or run repairs during `--fix` or `--apply`.

- A non-empty `exempt` string in `update.config.json` or the product's registry entry
  gives state `exempt` with that reason. Excluded fleet rows say `skipped`.
- On the working branch, `update.manifest` checks the product's v1 `release.json`.
  `update.config` checks shape, address, key path and the health, busy, snapshot and
  restore hooks. Both point to `scaffold-update-contract` for missing files. Correct
  invalid existing files by hand because provisioning preserves them.
  `update.key` and `update.restore-test` read the files named by `key` and `restore_test`.
  `update.release-guard` looks for a registered command in `gate_steps` and points to
  `register-gate-steps` when absent.
- `update.address` fetches `release.json` anonymously from the product's own GitHub
  Releases latest download address. A private repository can return HTTP 404.
  `update.signed` verifies the detached base64 Ed25519 signature over the exact bytes
  with the shipped key and validates the signed manifest for this product.
- Only a verified release supplies the commit for `update.release-lag` (commits on
  main beyond that commit) and the version for `update.lag`. The default tolerance
  is zero, so any older installed version is flagged. To check a running service,
  set `update_status_url` on the operator's registry entry to its full
  `/.well-known/pantheon-update` endpoint. Library callers can pass the parsed
  `update-status.json` as `updateStatus` to `maintain`. See [the status format](self-update.md#update-status).

A failed check gives state `fail`. Without failures, unavailable evidence (for example,
no registry or unreachable install) gives `unknown`, marked with a question mark in
text output. Only nine passing checks give `pass`.
