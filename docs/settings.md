# Settings

Vulcan's choices about how a repo is built (way of working, tickets, language,
merge gate and so on) live in one **owner settings file**. A repo can ask for
something different in its own **repo override**. Vulcan ships two complete
sets to start from: **ours** and **plain**.

`lib/settings.mjs` is the only code that parses, validates, merges, saves and
traces settings. `vulcan settings show` and `vulcan settings get` print them.
`provision`, `import`, `kickoff`, `baseline`, `maintain`, `nurse` and `fleet`
load them once per run (`bin/vulcan.mjs`) and pass the loaded settings down;
`lib/layer-records.mjs` turns them into what a command writes or checks.
With no owner file they use shipped ours and say
`shipped:ours (no owner file)`. Under ours every command writes exactly what
it wrote before settings existed.

## Where the owner file lives

Vulcan looks in this order and uses the first file it finds:

1. `VULCAN_SETTINGS` (a path).
2. `$VULCAN_HOME/settings.yaml`, which is `~/.vulcan/settings.yaml` by default.
3. No file: the shipped **ours** set, shown as `shipped:ours (no owner file)`.

The owner file must sit outside your checkouts. A path that resolves under the
code root (`VULCAN_CODE_ROOT`, default `~/Documents/work/dostal/code`) is
refused, symlinks included. When Vulcan saves the file, it writes it once,
atomically, with mode `0600`.

A command that changes things refuses to run in two cases:

- There is no owner file at all. It stops before its first `gh`, `git` or
  `multica` call and names the paths it tried. Set `VULCAN_SETTINGS_SET=ours`
  or `VULCAN_SETTINGS_SET=plain` (or pass `--settings-set ours|plain`) to run
  on a shipped set on purpose; `settings.source` then reads
  `shipped:<set> (VULCAN_SETTINGS_SET)` or `shipped:<set> (--settings-set)`.
- The owner file has no `base:`.

Changing commands are `provision`, `import`, `kickoff`, `baseline --apply`,
`maintain --fix`, `nurse` and `fleet --apply`. Report-only runs and `--dry` /
`--verify-only` keep going on shipped ours, labelled
`shipped:ours (no owner file)`. In the container, see
[Owner settings](container.md#owner-settings).

A read-only command such as `settings show` treats a file with no `base:` as
based on ours and says so.

## File shape

YAML, with at most 64 KiB per file. Anchors and aliases (`&x`, `*x`) are
refused, and files are parsed with js-yaml's core schema.

```yaml
schema_version: 1
base: ours            # or plain: where missing layers come from
layers:
  tickets:
    choice: github-issues
    strictness: preferred
    why: This team already lives in GitHub issues.
    details:
      gate_mode: warning
  models_keys:
    source: env
    refs: [OPENAI_API_KEY]
    strictness: preferred
    why: Keys come from the environment.
  licence:
    not_chosen: true
places:
  code_root: ~/code
  reference_agent: my-build-agent
```

Each layer is either a choice or explicitly open:

- **A choice**: `{choice, strictness, why, details?}`. `choice` must come from
  the layer's list below. `why` is one line of at most 500 characters, and a
  chosen layer must have one.
- **Open**: exactly `{not_chosen: true}`. Vulcan shows it as **open (not chosen
  yet)**, never as "off" or "none".

`models_keys` is different. It holds only `{source, refs}`, plus `strictness`
and `why`:

- `source` is `portunus`, `env` or `none`.
- `refs` are reference names that match `^[A-Za-z0-9_.\-/]{1,128}$`.

The plain set never names `portunus`.

Every key is checked against a closed schema. An unknown key at any depth is
refused, and so are `__proto__`, `constructor` and `prototype`. A refused
document is never merged.

### The app's icon

The owner file may also hold the app's own preference, beside `layers`:

```yaml
app:
  icon: furnace   # or maker, the default
```

- `app.icon` is `maker` or `furnace`. Any other value, or any other key under
  `app`, is refused, and the error names the path (`app.icon`). Only the owner
  file may hold `app`. A repo override, a patch or `settings set` refuses it.
- With no `app.icon`, the app shows the maker and writes nothing.
- It has no strictness, is never a layer, never reaches a repo or its rule
  file, and is never a difference. The settings sha that runs record
  (`provenance().sha256`) is worked out with the top-level `app:` block left
  out, so `provision`, `check` and report output are byte for byte the same
  whichever icon is chosen.
- `GET /settings/app` returns `{icon, icons}`. `PATCH /settings/app {icon}`
  changes it, with the same `If-Match` ETag and server token as a layer
  change. Only the `app:` block's text is rewritten; the rest of the file is
  kept as it is. A change appends
  `{ts, actor, field: "app.icon", before, after, file_sha_before, file_sha_after}`
  to the history.

### Strictness

| Value | Meaning |
|---|---|
| `required` | A repo override cannot change the choice. It is reported as a deviation instead. |
| `preferred` | This is the default. A repo may choose differently and give a reason. |
| `allowed` | This is acceptable but not the default. |
| `off` | The rule is chosen not to apply. This is different from open. |

## Layers and choices

| Layer | Choices | Details |
|---|---|---|
| `way_of_working` | `hive`, `own-process` | `pr_style`\*, `commit_granularity`\*, `review_depth`\*, `collaborative_review`\*, `metrics`\*, `github_forwarding`, `state_dir`, `escalation` |
| `tickets` | `multica`, `github-issues`, `linear`, `jira` | `gate_mode`\* (`off`, `warning`, `strict`) |
| `main_language` | `node`, `python`, `go`, `rust`, `java` | |
| `when_python` | `library-or-existing`, `any-fit`, `never` | |
| `programs_talk` | `http-mcp-events`, `http-only`, `mcp-only` | |
| `interface` | `product-standard` | |
| `ui_framework` | `react-vite-tauri`, `react-vite-next-tauri`, `nextjs`, `svelte` | |
| `local_store` | `sqlite`, `postgres`, `files` | |
| `tests` | `detect-from-epics`, `tdd`, `classic` | |
| `merge_gate` | `verify-plus-pantheon-gate`, `verify-local` | `no_github_actions` |
| `git` | `dev-then-main-merge`, `trunk` | `default_pr_base`\* (`dev`, `development`, `develop`, `main`), `branch_strategy` |
| `look_and_motion` | `brand-first-ariadne`, `brand-first` | |
| `models_keys` | source: `portunus`, `env`, `none` | `refs` (names only) |
| `memory` | `mnemosyne`, `repo-notes` | |
| `updates` | `self-update-standard`, `manual` | |
| `licence` | `mit`, `apache-2.0`, `bsd-3-clause`, `mpl-2.0`, `gpl-3.0`, `agpl-3.0`, `proprietary` | |

\* A repo override may set this detail. The other details can be set only in
the owner file.

Each layer also has a one-line description, and every choice, source, detail
and detail value has a plain label (some choices add a one-line `about`).
They live next to the ids in `lib/settings.mjs` and reach the app through
`GET /settings` (`options[].about`, `options[].labels`,
`options[].details.<key>.label` and `.labels`). The ids are what files,
commands and the API read and write; the labels are only for showing. The
`schemaWordProblems()` check in the settings tests fails when a choice has no
label, a label names an unknown id, or a description runs past one line.

`settings/ours.yaml` and `settings/plain.yaml` list every layer. In both
sets, `when_python`, `programs_talk`, `ui_framework`, `local_store` and
`licence` are open.

## Places

`places` holds values that are not layers: `code_root`, `meta_repo`,
`reference_agent`, `promotion` (`lag_commits`, `lag_days`, `stale_days`),
`branch_policy` (the four merge-button booleans), `gate_steps`
(`[{step, command}]`) and `test_policy` (below). They can be set only in the
owner file or a shipped set, never in a repo override. The one exception is
the part of `test_policy` a repo describes about itself.

Commands read `code_root` and `meta_repo` after `--code-root`/`--meta-repo`
and their environment variables, and `reference_agent` after
`--reference-agent`. `maintain` and `provision`'s configure-branch-policy step
use `branch_policy`, but only when the `git` layer is required or preferred.
A legacy `pantheon.gods.yaml` entry cannot lower a required layer (S-8):
`working_branch: main` is ignored under a required `dev-then-main-merge`, and
`gate_steps` with no verify step is a blocking `gate-steps` finding under a
required `verify-plus-pantheon-gate`.

### The test policy

`places.test_policy` holds the settings behind the tiered test policy. Before
a PR and at the dev gate, only the impacted tests run. The full suite runs
only on a release candidate.

```yaml
places:
  test_policy:
    enforce: advisory # or blocking
    defaults: # every repo
      max_workers: 2
      release_branch: main
      release_timezone: America/Chicago
      release_windows: ['07:41', '19:41']
      force_all: [package-lock.json, pyproject.toml, '**/migrations/**']
    repos:
      acme/widget: # one repo; keys replace the defaults
        suites:
          unit: { command: npm run test:unit, paths: [src/**, test/unit/**] }
          integration: { command: npm run test:integration, paths: [src/**] }
          e2e: { command: npm run test:e2e, release_only: true }
          build: { command: npm run build }
        smoke: unit
        full_suite_machines: [dragon]
```

- `suites`: named suites. Each has a `command` (one line, no pipes, at most
  512 characters), the `paths` (globs) whose changes impact it, and
  `release_only` when it runs only on a release candidate.
- `force_all`: paths whose change runs every suite, such as lockfiles, shared
  config and schemas.
- `smoke`: the suite an impacted run falls back to when it can't work out its
  impact, and says so. Without one, the smoke suite is `smoke`, then `unit`,
  then the first suite that is not release-only.
- `max_workers`: the most workers one agent test run uses.
- `release_branch`, `release_timezone` and `release_windows` (`HH:MM`): when
  the full suite runs on a release candidate.
- `full_suite_machines`: the machines that may run this repo's full suite.

Shipped ours sets the defaults above with `enforce: advisory`. Plain sets
none.

A repo may describe its own suites in `.vulcan/settings.yaml`. It may set
`suites`, `force_all`, `smoke` and `reason`, and lower `max_workers` but not
raise it. A higher value keeps the owner's cap and is reported:

```yaml
schema_version: 1
test_policy:
  suites:
    unit: { command: python -m pytest tests/unit, paths: [tests/unit/**, widget/**] }
  smoke: unit
  max_workers: 1
```

Later sources win: the defaults, then the owner's `repos` entry, then the
repo's file. Release windows and machines stay the owner's.

- `vulcan provision` puts a `suiteMap` in its result, proposed from the local
  clone. `vulcan baseline` shows one per repo, proposed from the working
  branch. The proposal reads:
  - package scripts (`test`, `test:unit`, `test:integration`, `test:e2e`,
    `test:smoke`, `build`)
  - npm, pnpm or yarn workspaces
  - a vitest config
  - pytest config (`pytest.ini`, `[tool.pytest]` in `pyproject.toml`,
    `setup.cfg`, `tox.ini`, `conftest.py`) and `tests/unit`, `tests/integration`
  - `go test`, `cargo test`, `make test`
  - `scripts/verify`, which becomes a release-only `verify` suite
- A repo with nothing that runs tests is proposed as `no-tests` and reported
  (`test-policy:no-tests` in baseline, `test-policy.no-tests` in maintain). A
  build script or `scripts/verify` alone is not a test suite.
- `vulcan maintain` reports a `test policy` section with these findings:
  - `test-policy.suite-map`: no suite map, with the proposal attached
  - `test-policy.gate-full-suite`: a gate step that runs the full suite on
    the working branch. The default `verify -> scripts/verify` is one. A
    command with an impacted marker (`--impacted`, `--changed`, `--since`, ...)
    is not.
  - `test-policy.worker-limit`
  - `test-policy.release-window`
  - `test-policy.smoke`
  - `test-policy.full-suite-machine`

  They stay advisory, outside the drift count, until the owner sets
  `enforce: blocking`. Until then a repo's existing `gate_steps` keep
  passing.

## How the effective settings are worked out

From lowest to highest precedence:

1. **Base set**: the shipped set named by the owner file's `base:`.
2. **Owner file**: a layer listed here replaces the base layer. If the choice
   stays the same, the details merge.
3. **Repo override**: the repo's `.vulcan/settings.yaml`, shaped as
   `{schema_version: 1, overrides: [{layer, choice?, details?, reason}]}`.
   - On a `required` layer the owner's choice stands. The override comes back
     as a deviation, which is marked accepted when the owner file's
     `accepted_deviations` lists the same repo, layer and `reason_sha256`.
     Details a repo may set still apply.
   - On any other layer the override applies. On an open layer it becomes
     `preferred`.
4. **Environment** and **flags**, applied last.

A layer missing from the owner file comes from the recorded base only. With
`base: plain`, a missing layer is never filled in from ours.

## Repo overrides in maintain, baseline and fleet

Vulcan reads `.vulcan/settings.yaml` only from the repo's merged working
branch, through the GitHub API. It pins the branch head to a commit
(`gh api repos/<repo>/commits/<branch>`) and then reads the file at that
commit (`contents/.vulcan/settings.yaml?ref=<sha>`). An override that exists
only on a PR branch, in a local working tree or in a throwaway clone is
ignored. The applied override is recorded as `{repo, ref, commit_sha, sha256}`
in the result's `override` key and in `settings.overrides` (provenance).

- The top level holds only `schema_version` (the file format, `1`),
  `overrides` and `test_policy` (see the test policy above). An entry holds only `layer`, `choice`, `details` and `reason`.
  `places`, `base`, `accepted_deviations`, an unknown key at the top level, or
  `schema_version`, `base` or `places` inside an entry rejects the whole file.
  The `settings-override` finding names the path and says no entry applied.
- A credential shape (the same checks as the owner file) or YAML anchors and
  aliases refuse the file. The finding names the path and the rule, never the
  value.
- A required-layer override changes nothing Vulcan writes. `maintain` reports
  it as one blocking `settings-deviation.<layer>` finding. It is advisory when
  the owner file's `accepted_deviations` lists the repo, the layer and the
  sha256 of the current `reason`.
- A preferred or allowed override with no `reason` still applies and gets an
  advisory `settings-override-reason.<layer>` finding.
- `maintain --fix` never writes, edits or removes `.vulcan/settings.yaml`.
- `fleet` stores each repo's override `{sha256, commit_sha}` in its state file
  and reports a new, changed or removed override as an advisory
  `settings-override-new|changed|removed` finding. This is separate from drift.
- A `reason` is shown as one line of at most 500 characters, with control
  characters stripped. It is made inert as Markdown: backslashes are escaped
  first, then `@`, `[`, `]`, `(`, `)`, `<`, `>` and backticks, and `mention:`
  becomes `mention\:`. So it can't mention anyone or form a link, including a
  Multica mention link, in maintain, fleet, differences or a drift ticket.

## What the rule file says

`vulcan baseline --apply` (and the other commands that write the
ways-of-working rule file) renders the file from the effective settings over
`templates/sentence-map.yaml`. The same map renders the CLAUDE.md pointer,
the rule file's path and branch, the commit message, the PR title and the PR
body. Under the `ours` set the output is byte-for-byte the rule file Vulcan
always wrote. Changing a layer changes the sentences it owns, with no code
change.

Each heading, sentence and bullet in the map names its owning layers and a
plain text:

- `layer`: holds when the layer is chosen. An open layer (`not_chosen`) or one
  set to `strictness: off` holds nothing.
- `layer:choice`: holds when the layer has that choice. For `models_keys` this
  compares the key source (`portunus`, `env`, `none`).
- `layer.detail=value`: holds when the detail has that value.

A line renders its text when all its owners hold and its plain text otherwise.
The plain text may be empty, and an empty line is left out. A whole sentence (a `parts` or `list` node) may carry its own owners as a
guard. When the guard fails, the sentence renders nothing, so a fragment's
plain text never survives without the sentence around it. A section whose
lines all end up empty is dropped, and the sections after it renumber.

| Rule-file section | Owning layers |
| --- | --- |
| Title, preamble | `merge_gate` (Pantheon gate), `way_of_working` |
| §1 The full Hive loop | `way_of_working`, `tickets` (Multica tickets), `memory` (Mnemosyne), `merge_gate` |
| §2 Testing: three tiers, only the release runs the full suite | `merge_gate` |
| §3 Merge gate | `merge_gate` |
| §4 GitHub Actions is not used | `merge_gate` (`no_github_actions: true`) |
| §5 Git flow & PR hygiene | `git` |
| §6 Systems & autonomous execution | `tickets`, `memory`, `models_keys` (Portunus or env keys), `way_of_working` (escalation) |
| §7 Product standard | `interface` |
| §8 Use the hive's skills | `way_of_working` (`hive`), `look_and_motion` (Ariadne), `models_keys` (Portunus) |

Under the `plain` set the file is `.claude/rules/ways-of-working.md`, its PR
branch is `vulcan/ways-of-working`, and it names no Pantheon system. With
`tickets: {not_chosen: true}` over `ours`, the Multica sentences in §1 and §6
and the Multica part of the PR title are left out.

A repo override's `reason` is never rendered into the rule file, the pointer
or the PR text.

## What plain leaves out

Some steps only make sense with one of the operator's own systems. Each runs
only when the settings choose that system. Shipped ours chooses all of them,
so under ours nothing changes.

| Step or probe | Runs only when |
| --- | --- |
| `provision`'s register-multica, plan-product-ui, story-tickets, hive-wiring, create-multica-project and create-dispatch-agent | `tickets` is `multica` |
| The Multica profile check, workspace lookup and `multica repo list` (provision, maintain, baseline, workflows, nurse's story tickets) | `tickets` is `multica` |
| record-meta and every item status written to `repos.yaml` | `places.meta_repo` is set (or `--meta-repo` / `VULCAN_META_REPO` is given) |
| register-mnemosyne-scope | `memory` is `mnemosyne`, and `--pantheon-home` is given |
| setup-branding (Consus) | `look_and_motion` is `brand-first-ariadne` |

So under `plain`, `provision --kickoff` creates the repo, seeds `main` and
the working branch, clones it, sets the branch policy and writes the vision, but files
no tickets and opens no hive-wiring PR. `baseline --apply` and `nurse` open
that PR (the rule file, `hive.config.yaml`, `scripts/verify`, the pre-push
hook and the kickoff files).

The text Vulcan writes into a repo follows the settings too:

- `merge_gate`: under `verify-plus-pantheon-gate` the seed README,
  `scripts/verify`, `.githooks/pre-push`, `scripts/gate-summary`,
  `CONTEXT.md` and `.pHive/project-profile.yaml` name the Pantheon gate and
  the gate block is `<!-- pantheon-gate -->`. Otherwise they name only
  `scripts/verify` and the block is `<!-- verify-gate -->`.
- `models_keys`: the secrets concern in `.pHive/cross-cutting-concerns.yaml`
  names Portunus only when the key source is `portunus`. Under `env` it says
  secrets are read from environment variables.

`test/plain-set-trace.test.mjs` runs `provision --kickoff`, `baseline --apply`
and `nurse` under `plain` and checks that no pushed file, commit message,
branch, PR title or body, or spawned command names Pantheon, Multica,
Mnemosyne, Portunus, Consus, core-api, gods.yaml or the operator.

## Vulcan never overwrites a repo's own choice

A rule file Vulcan finds in a repo is in one of four states:

| State | What it means | What Vulcan does |
| --- | --- | --- |
| missing | no rule file | writes it (a PR), as before |
| current | byte-equal to today's render | nothing |
| drifted | byte-equal to an output Vulcan produced earlier | offers an update PR, as before |
| `repo_owned` | anything else: the repo wrote or edited it | keeps it |

`repo_owned` is not drift: the repo is ok and the command exits 0.
`baseline` and `fleet` list the advisory `ways-of-working:repo_owned` (in
`advisories`, and `advisory=[...]` in fleet's text report), `nurse` lists the
kept file in `waysOfWorking.repoOwned`, and `maintain` reports nothing for it. Vulcan pushes no branch and
opens no PR for it, and `fleet --file-tickets` files no ticket for it. A
second `--apply` on the same repo still pushes nothing. To hand the file back
to Vulcan, delete it; the next apply writes it again.

"Produced earlier" is the union of two lists:

- `templates/known-outputs.json`, checked in: the sha256 of every version of
  the old static template (`templates/pantheon-ways-of-working.md`) and of
  every `CLAUDE_MD_POINTER`, read from git history, plus the renders of the
  shipped sets (`shipped`, only ever appended to). `node
  scripts/known-outputs.mjs` rebuilds it, `--check` says whether it is stale,
  and `test/known-outputs.test.mjs` recomputes it from git history. Rebuild it
  in any PR that changes the `ours` or `plain` render.
- `$VULCAN_HOME/rendered.jsonl` (default `~/.vulcan/rendered.jsonl`): each
  time Vulcan writes a rule file or a CLAUDE.md pointer it appends
  `{at, kind, sha256, path?}`, once per distinct render. A render made from
  custom settings is recognised on the machine that wrote it; on another
  machine the file is `repo_owned`, the safe side.

The same rule covers the two other files a ways-of-working PR touches:

- `hive.config.yaml`: a repo value is never changed. Only missing keys are
  added, and `task_tracking.adapter` only when `tickets.choice` is `multica`.
- `CLAUDE.md`: the pointer is added only when the file names no rule-file path
  (any shipped set's path counts); its own text is kept.

## Secrets never go in settings

Every key and string value is scanned before the schema check. Vulcan refuses
the whole file and names the path and the rule:

- credential shapes: GitHub tokens (`ghp_`, `gho_`, `ghs_`, `github_pat_`),
  `sk-` and `sk-ant-` keys, Slack `xox?-` tokens, `AKIA` AWS key ids, `AIza`
  Google keys, `PRIVATE KEY` blocks, JWTs and URLs with a user name and
  password;
- secret-like key names (`token`, `secret`, `password`, `api_key`,
  `private_key`, `credential` and similar);
- a high-entropy random-looking string used as a `choice` or a `ref`.

Errors, stderr and the history never contain the refused value. A refused file
is not stripped or rewritten; it stays exactly as it was.

## Provenance and history

- `provenance(loaded)` returns `{source, sha256, base, schema_version,
  overrides}`. The result of every settings-reading command carries it as a
top-level `settings` key (the text reports of `maintain`, `baseline` and
`fleet` end with a `settings: <source>` line instead), and each command's
`runs.jsonl` record carries it as `settings`.
`VULCAN_SETTINGS_TRACE=1` prints `vulcan: settings loaded (<source>)` on
stderr for each load.
- Every accepted write appends
  `{ts, actor, layer, field, before, after, weakened_required, file_sha_before, file_sha_after}`
  to `$VULCAN_HOME/settings-history.jsonl` (mode `0600`).
- A rejection appends only `{ts, actor, path, rule}`.
- `settings init` appends one line for the whole walk:
  `{ts, actor: "init", field: "init", base, kept, changed, not_chosen, weakened_required, file_sha_before, file_sha_after}`,
  where `kept`, `changed` and `not_chosen` are lists of layer ids.
- Several fields changed by one `settings set` are still one line: `field` is
  the comma-joined field names and `before` / `after` are objects keyed by them.
- Setting a value that is already in effect writes nothing and appends nothing.
- `settings show` prints the last line as `last change: …`.

## Commands

```sh
vulcan settings init [--set ours|plain] [--yes] [--force]
vulcan settings show [--json] [--repo <owner/repo> [--branch <wb>]]
vulcan settings get <layer> [--json]
vulcan settings set <layer> [--choice X] [--strictness Y] [--why "..."] \
    [--detail k=v ...] [--source S] [--ref NAME ...] [--yes]
vulcan settings accept-deviation <owner/repo> <layer> [--branch <wb>]
vulcan settings differences [<owner/repo> ...] [--repos a/b,c/d] [--gods-yaml <path>] [--no-multica] [--json]
```

`show` and `get` only read. `show` prints each layer's source (`shipped:<set>`,
`owner:<path>` or `override:<repo>@<sha>`) and the last history entry. With
`--repo` it also applies that repo's `.vulcan/settings.yaml` as read from the
merged working branch (`origin/dev`, `development` or `develop`, never a PR
branch or the working tree) and lists any deviations from required layers.

### `settings init`

Writes the owner file the first time, by walking the 16 layers in order
(the same order as the UI). `--set` picks the shipped set the walk starts from
(`ours` by default). Each step shows the layer, its possible choices, the set's
value with its strictness and why, and asks once:

- **Enter** keeps the set's value.
- **Typing** a choice (for `models_keys`, a source) changes it. The walk then
  asks for the strictness (Enter keeps the set's), and a one-line why, which
  is required. For `models_keys` it also asks for reference names. The set's
  why and details are not carried over to a changed choice.
- **`s`** skips the layer and records `{not_chosen: true}`. A skipped layer is
  never written as off, none or an empty string.

A layer the set leaves open (`not_chosen` in the set file) is shown with no
value. Enter or `s` leaves it not chosen; typing a choice chooses it, with
`preferred` as the default strictness. An answered layer is only ever
prefilled from the set file, never from what repos use.

When the walk ends, the whole document is validated once, secrets scan first,
and written once, atomically, with mode `0600` and `base` set to the set's
name. Places come from that base. A refused answer is never printed or
logged: the error names the path and the rule, and nothing is written.
Interrupting the walk (Ctrl-C, or end of input) also writes nothing and exits
with status 130.

`--set X --yes` writes set X unchanged without asking anything.

`init` refuses inside the Vulcan container (`VULCAN_CONTAINER=1`), and when
the owner file is inside the code root. If an owner file already exists it
refuses and points at `vulcan settings set`. `--force` walks again and
replaces the file; the walk still starts from the chosen set, not from the old
file. A read-only file or a file that changed during the walk is refused, and
lowering a `required` layer of the old file is listed in the output and
recorded as `weakened_required: true`.

### `settings set`

Changes one layer of the owner file:

1. It refuses inside the Vulcan container (`VULCAN_CONTAINER=1`), when there
   is no owner file (run `vulcan settings init` first), and when the owner file is
   read-only.
2. It re-reads the file, applies the flags to that layer and validates the
   whole merged document, secrets scan first. `--detail` merges into the
   layer's details; `--ref` replaces `refs`. `--source` and `--ref` apply to
   `models_keys` only, `--choice` to every other layer. A layer the owner file
   does not hold yet starts from the shipped record; an open layer needs a
   choice, a strictness and a why.
3. Lowering a `required` layer (lower strictness, another choice, or another
   `models_keys` source) asks you to type the layer name. Without a terminal
   it refuses unless you pass `--yes`. The history line then has
   `weakened_required: true`.
4. It checks the file's sha again just before writing. If the file changed
   since it was read, it refuses rather than lose the other update.
5. It writes the file atomically with mode `0600` and appends one history line.

A refused value is never printed or logged: the error gives the path and the
rule only. If a refused value looks like a credential, `set` also warns that
it came in on the command line and may be in your shell history, so rotate it.

`accepted_deviations` cannot be changed with `set`.

### `settings differences`

Lists, for each repo, every override entry on its merged working branch:
layer, owner value, repo value, strictness, reason (sanitised) and status
(`applied`, `applied, reason missing (advisory)`, `deviation (blocking)`,
`deviation, accepted (advisory)` or `refused: …`). With no repo arguments it
reads the same repo list as `baseline`. It exits 1 when a repo can't be read,
an override is refused or a deviation is blocking.

```text
mdostal/ov-app (origin/dev@0123456789ab):
  - merge_gate: owner verify-plus-pantheon-gate, repo verify-local, required; deviation (blocking); reason: no gate yet
acme/plain (origin/dev@89abcdef0123): no override
```

### `settings accept-deviation`

Accepts a repo's override of a required layer. It reads the repo's
`.vulcan/settings.yaml` from the merged working branch of the checkout at
`$VULCAN_CODE_ROOT/<repo>`, finds the deviation for that layer and adds
`{repo, layer, reason_sha256, accepted_at}` to `accepted_deviations`.
`reason_sha256` is the sha256 of the override's `reason`. When the repo edits
the reason, the hash no longer matches and the deviation shows as not accepted
until you run `accept-deviation` again. That replaces the old entry. Running it
twice on the same reason writes nothing. The container, read-only and
changed-on-disk refusals of `set` apply here too. Example output with no owner file:

```text
settings: shipped:ours (no owner file)
base: ours
sha256: …

tickets: multica, preferred
  why: Work is tracked on Multica tickets; the ticket gate warns rather than blocks.
  details: gate_mode warning
  source: shipped:ours (no owner file)
when_python: open (not chosen yet)
  source: shipped:ours (no owner file)
```

## The settings screen

The app's **Settings** page (`/settings`, between Workspaces and Repo config in
the menu) shows the same layers as `vulcan settings show`, read from the
server's `GET /settings`. The app keeps no list of layers: every row, title,
choice list and strictness comes from the server.

![The Settings page in the light theme: the file facts, the rack of layers, what blocks and what is not chosen, the app icon, then one row per layer with its choice, strictness and why](assets/screens/1-settings-light.png)

The page follows the system's light or dark setting, and on a phone the rows
stack and the why line wraps:

| Dark | Phone |
|---|---|
| ![The Settings page in the dark theme](assets/screens/1-settings-dark.png) | ![The Settings page on a phone](assets/screens/1-settings-phone-light.png) |

Above the rows, a **rack** of cells shows every layer at once, one cell per
layer the server sends, filled by its strictness (a dashed cell is Not chosen).
A cell jumps to its row. At 390 px wide the rack shrinks to a small picture,
since the rows say the same in words. Under it:

- **Blocking** lists each repo that blocks and why ("example/shop blocks:
  Merge gate, no reason written"), linking to that layer on Repo differences.
- **Not chosen** lists the open layers, linking to their rows.
- One line says how many (other) repos differ, by Advisory and Information,
  and links to **See all repo differences**.

Each panel shows only when it has rows. A row a repo differs on carries a
Blocking, Advisory or Information badge and "1 repo, no reason written" or
"3 repos differ", linking to Repo differences for that layer; the rack cell
of a Blocking or Advisory layer carries a small mark. This all comes from
`GET /settings/differences`; when that can't be read, the layers still show.
The setup review (below) shows the same rack over its rows.

Each row shows the layer's one-line description under its title, then the
choice by its label (the id is kept as the hover title), its strictness as a
word with bars, the why line, any details and where the value comes from.
The walk, its review and the repo differences screen show labels the same
way. A layer nobody has chosen shows
**Not chosen**, never "no", "none", "off" or a blank.

**Edit** (or **Choose** on an open layer) opens the layer's form in its row.
**Save layer** sends only the fields that changed to
`PATCH /settings/layers/<layer>`, with the file's last `ETag` as `If-Match`.
**Mark as not chosen** clears the layer.

![A layer open for editing, with its choice, strictness, why and Save layer](assets/screens/1b-settings-edit-light.png)

- Lowering a `required` layer (a lower strictness, a new choice, or not chosen)
  asks first. Only **Lower to …** sends the change, with `confirm_weaken`.
- If the file changed on disk since the page read it (412), the page reads it
  again and says so. Make the change again.
- A refused value (422) is listed by path and rule. What you typed stays.
- Saving needs the server token from `$VULCAN_HOME/server-token`. When the
  server asks for it (401), paste it into the row. The page keeps it in memory
  only, never in browser storage, until Vulcan is closed.
- With no owner file, or a read-only one, the rows show without Edit. With no
  owner file the page says so and links to **Set up settings** (below); running
  `vulcan settings init` in a terminal does the same.

### Setting up from the app

**Set up settings** (`/settings/setup`) is the app's version of
`vulcan settings init`. It only appears while there is no owner file; with one,
it points back to Settings.

![Set up settings: pick Ours or Plain, compare the two sets, or review all layers now](assets/screens/2-setup-light.png)

1. **Pick a set**: Ours or Plain. Each card's description and its chosen / not
   chosen counts come from the server's `GET /settings/sets`, which reads the
   shipped set files.
2. **Walk the layers** in the same order as the CLI. The page shows "Step N of
   M" and a step list. Each step is filled in from the set. **Keep and
   continue** keeps it, and once anything changes the button reads **Save
   choice and continue**. A layer the set leaves open shows empty fields.
   **Skip this layer** records `{not_chosen: true}`, and if the layer has a
   value it asks first. **Back** keeps later answers, and you can jump back
   to any step you have already seen from the step list.
3. **Review** opens with "Based on Ours: N kept, N changed, N not chosen."
   Changed and not-chosen layers come first, each with an **Edit** button; the
   kept ones are folded under "N kept from Ours". The save bar names the one
   file it writes (`~/…`) and reads **Save settings**, then **Back**.
   **Save settings** is the only write.

| A step | Review |
|---|---|
| ![A walk step: "Our choice", Keep and continue, Skip this layer, Back](assets/screens/2b-setup-step-light.png) | ![The review: changed rows first, kept rows folded, Save settings](assets/screens/2c-setup-review-light.png) |

The save sends `{set, layers}` to `POST /settings/init`. That route calls the
same `runSettingsInit` as the CLI, so the file goes through the same validator
and is written the same way: atomically, mode `0600`, with `base` recorded. It
appends one history line, with `actor: "server"` and `field: "init"`. The route
needs the server token and the app's Host/Origin. It answers 409 when an owner
file already exists or Vulcan is running in the container, and it never
overwrites a file (there is no `force`). A 422 names the failing layer, and the
page goes back to that step and shows the message there.

Nothing is written before **Save settings**. If you leave the walk early, there
is still no file. While the walk holds answers, an in-app link or closing the
tab asks first. There are no drafts in this version.

**App icon**, above the layers, picks the app's icon: **The maker** (the
default) or **The furnace**. Both are shown as pictures with their names in a
radio group (arrow keys move, Space picks), and the one in use is marked with
a tick and the words **In use**. Each picture uses its own light or dark file
to suit the page, and the bar always shows the icon's tile. **Save icon**
sends `PATCH /settings/app`; the bar, the browser tab and, in the desktop
app, the running window's icon change at once, with no reload. The window
icon changes on Windows and Linux. The installed app's icon (Finder, Start
menu, a launcher, the macOS dock) stays the maker, and the screen says so.

Text from the file is always shown as text, never as HTML. The desktop app has
a content security policy (`src-tauri/tauri.conf.json`) as a second guard.

## The repo differences screen

**Repo differences** (`/settings/differences`, linked from the Settings page)
shows the same report as `vulcan settings differences`, read from the server's
`GET /settings/differences`. Each row is one override entry that differs from
your settings: the repo and the commit its `.vulcan/settings.yaml` was read at,
the layer, what the repo has, your setting and its strictness, the repo's
reason, and the status the server gave. Blocking rows come first, and paths
under your home directory show as `~/…`.

![Repo differences: Blocking rows first, each with the repo, layer, both values and the reason](assets/screens/3-differences-light.png)

The status is always a word, never a colour alone:

- **Blocking**: a Required layer the repo differs on and you haven't accepted,
  or an override file Vulcan refused.
- **Advisory**: a Preferred layer, a difference you accepted, or one with no
  reason written.
- **Information**: shown so that you know.

Filter by layer (`?layer=<id>` picks one) and show all rows, only rows with no
reason, or only Required layers. **Check again** reads the report again. Repos
whose override couldn't be read are listed under the table. When nothing
differs, the page says every repo follows the owner settings.

The page is read-only. It never writes a repo override and never accepts a
difference: accept one on the command line with
`vulcan settings accept-deviation <repo> <layer>`, which the page shows next to
each blocking row. Reasons come from other repos, so they are shown as plain
text: HTML, Markdown and @mentions are just characters.
