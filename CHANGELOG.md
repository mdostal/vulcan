# Changelog

All notable changes to Vulcan are documented in this file.

## [Unreleased]

### Added

- **`vulcan branches` (PANT-4965).** Lists every branch on GitHub older than 7 days with no open
  pull request, across the fleet, with its size, its ticket and the share of its added lines the
  main line already has. `--file-tickets` keeps one ticket per repo with that list, and
  `--note-tickets` names each ticket-named branch on its own ticket, so a run that ended without a
  pull request is not forgotten. `--apply --verdicts <file>` deletes a branch only on a reviewer's
  verdict whose proof Vulcan checks again, after an `archive/<branch>` tag is read back, and only if
  the branch has not moved. A daily systemd timer runs the list and the tickets, never `--apply`.
  See `docs/commands/branches.md`.

- **`vulcan reap --apply` and `vulcan reap --remote` (PANT-4930).** `--apply` removes merged
  worktrees and local branches, each checked again just before it goes. `--remote` does the same for
  branches on GitHub across the fleet: only the exact head of a merged pull request, or a branch
  whose commits are all in the main line, and only while it still points at the commit that was
  checked. Every removal is logged first, with the command that undoes it. Both only report without
  `--apply`. The rule files now say who cleans up after a merge. See `docs/commands/reap.md`.

- **A private address on your tailnet for each app (PANT-4789).** With Tailscale, an app on the
  local-names list can also open at its own private HTTPS name on your other devices. Off by
  default, with a switch per app and one for all (`vulcan local-names tailnet`, or the page at
  `front-door.localhost`). Only you get in, and people you name. Never public. New products take
  part from day one, and `vulcan maintain` reports products that do not say how they know their
  user there. The helper has to be built once with `scripts/build-tailnet-node`. See
  `docs/local-names.md`, section 9.
- **`vulcan lookalikes`, report-only (PANT-4766).** Groups scripts that look alike across
  repos and scratch, most places first, as candidates for the shared tool set. See
  `docs/commands/lookalikes.md`.

### Fixed

- An owner settings file that also holds the release scheduler's `places.release_schedule` is
  accepted. Before, every command that reads settings refused it.
- Docs site: tab links, the repository name and the footer line now meet 4.5:1, and the docs follow
  the reader's dark setting.
- `scripts/known-outputs.mjs` finds every past version of the rule file on any branch. On `main` it
  found none, so its test failed there; it had also missed one version.

### Changed

- The `ours` rule file has a new section, "Use and grow the shared tool set": search the
  tool set before writing a script, extend what nearly fits, and put new recurring tools
  there (PANT-4766). The `plain` rule file is unchanged.
- The public repository starts from a cleaned copy of the history. Issue and pull request numbers
  in the entries below are from the private repository and no longer open.

## [0.6.0] - 2026-12-31

### Changed

- The default checkout root is now `~/code`. Set `VULCAN_CODE_ROOT` to your previous root before upgrading to reuse existing checkouts and workspace files.

### Fixed

- The container image starts again: it left out `templates/`, so every `docker run vulcan` crashed.

### Added

- **`vulcan app install|start|stop|update|record <product>` (PANT-4453).** A product on
  this computer from its own releases: AppImage or .deb on Linux, .dmg on macOS; start and
  stop through the system; update leaves the data folder alone and, with `--data-dir`,
  proves it. Each action writes evidence; `record` drafts an install-test record from it.
  See `docs/app.md`.

- **maintain reports local names (PANT-4449, ln-05).** `vulcan maintain`,
  `nurse` and `fleet` print a `local names:` section per product: a fixed
  default port (a literal number as the listen/`PORT` default), no name (no
  `local_names` block, or nothing registers on the list) and, for
  `vulcan maintain` on this computer only, a running install that is not on
  the list. Advisory, never drift; exempt libraries and tools are not checked.
  `localNamesPiece()` gives the check-up its `local_names` status
  (docs/local-names.md §7).

- **Changing runs fail closed without an owner settings file (PANT-3955).**
  `provision`, `import`, `kickoff`, `baseline --apply`, `maintain --fix`,
  `nurse` and `fleet --apply` now refuse before any `gh`, `git` or `multica`
  call when no owner file resolves, and name the paths tried. The interim
  fallback to shipped ours for changing runs is gone. `VULCAN_SETTINGS_SET=ours|plain`
  or the new `--settings-set ours|plain` flag is the only explicit fallback, and
  `settings.source` records it. The image now ships `settings/`, sets
  `VULCAN_SETTINGS=/etc/vulcan/settings.yaml` and `VULCAN_CONTAINER=1`, and
  `docs/container.md` documents the read-only mount, the S-12 invariant and
  the rollout order (dispatcher change PANT-4060 first).

- **Settings summary (PANT-4054).** Settings and the setup review open with
  a rack of 16 cells, one per layer the server sends, filled by strictness.
  Settings then lists the repos that block and the layers not chosen (each
  panel only when it has rows), says how many other repos differ by
  Advisory and Information with a link to Repo differences, and marks each
  row a repo differs on. Everything comes from `GET /settings` and
  `GET /settings/differences`. See `docs/settings.md`.

- **Plain labels for choices and a line for each layer (PANT-4053).** Every
  settings choice, source, detail and value now has a label, and each layer a
  one-line description. `GET /settings` sends them in `options`, and Settings,
  the setup walk, its review and the repo differences screen show the label
  with the id as a hover hint. The ids in files, commands and the API are
  unchanged. A new `schemaWordProblems()` check keeps the words complete. See
  `docs/settings.md`.

- **Set up settings from the app (PANT-3963, vs-14).** With no owner settings
  file, `/settings` says so and links to `/settings/setup`. There you pick
  Ours or Plain, walk the 16 layers with the set's choice filled in (Skip
  records `not_chosen`, Back keeps later answers) and save once from a
  review. The save goes to the new `POST /settings/init`, which calls the same
  `runSettingsInit` and validator as `vulcan settings init`. It needs the
  server token, refuses with 409 when an owner file exists and appends one
  history line with `actor: "server"`. The new `GET /settings/sets` lists
  each shipped set with its description, counts and walk steps. See
  `docs/settings.md`.

- **Vulcan never overwrites a repo's own rule file (PANT-3950, vs-05).** A
  ways-of-working rule file that is neither today's render nor any output
  Vulcan produced earlier is now `repo_owned`: `baseline`, `maintain`,
  `nurse` and `fleet` report the repo ok (exit 0, an advisory), push nothing,
  open no PR and file no fleet ticket. Before, any difference was drift and
  got an update PR over the repo's edits. Known outputs come from the new
  `templates/known-outputs.json` (every past template and pointer version,
  built from git history by `scripts/known-outputs.mjs`) and
  `$VULCAN_HOME/rendered.jsonl` (each render Vulcan writes). A missing file
  is still written and a known past output still gets an update PR.
  `hive.config.yaml` gets `task_tracking.adapter` only when `tickets.choice`
  is `multica`, and a CLAUDE.md that already names a rule path keeps its
  text. See `docs/settings.md`.

- **`vulcan reap`, report-only (PANT-3800, vulcan#55).** Lists the linked
  worktrees under the code root whose PR is merged (or closed past a grace
  period), with nothing unpushed (`HEAD` is the PR's `headRefOid` or an
  ancestor, so squash merges count), no tracked changes and no process or
  systemd unit using them, plus stale scratch caches and merged task dirs.
  Prints the commands a removal would run, the bytes it would free and
  everything kept with its reason, and alerts (exit 1) at 85% disk use. It
  removes nothing; `--apply` is refused until the plan has been checked.

- **One fleet-wide process check (PANT-3795, vulcan#62).** New `vulcan fleet`
  runs baseline's Ways of Working audit and maintain's checks (branch policy,
  workflows, local verification, branch protection, gate_steps/promotion with
  `--pantheon-home`) for every repo and prints one row per repo. It is
  report-only by default. `--apply` runs `maintain --fix` plus nurse's
  idempotent PR on managed repos, and needs `--repos` or `--fleet-wide`.
  A `fleet: managed|audit-only|exclude` key on `pantheon.gods.yaml` and
  `pantheon.client-repos.yaml` entries sets each repo's mode. Client repos
  default to audit-only, `--audit-only`/`--exclude` override, and
  `vulcan baseline` honours the key too. A state file
  (`$VULCAN_HOME/fleet-state.json`) shows new and resolved drift.
  `--file-tickets` files one Multica ticket per drifted managed repo, tagged
  `vulcan_fleet_drift`; a re-run files nothing and adds only new drift as a
  comment. A systemd user timer in `scripts/schedule/` runs the check daily
  without GitHub Actions.

- **One-command product setup (PANT-3789, vulcan#70).** `--kickoff` on
  `provision`, `import` and now `nurse` writes the whole Hive file set in the
  one ways-of-working PR: `hive.config.yaml` shared defaults (missing keys
  only, every existing value and comment kept), `.pHive/project-profile.yaml`
  from a repo scan (never rewriting an answer), `CONTEXT.md`, cross-cutting
  concerns, a team file and `scripts/gate-summary` (vulcan#59). It then files
  every story in `.pHive/epics` as a Multica ticket with `--blocked-by` links,
  tagged `vulcan_story` metadata so a re-run files nothing, and assigns the
  first ready story to `<repo>-build`. `vulcan kickoff` asks only the
  north-star questions still open (`--all` re-asks).

- **GitHub Actions migration (PANT-3796, vulcan#60).** `vulcan maintain`
  classifies each `.github/workflows` file as gate, promotion, deploy, release
  or other (one `github-workflows.<file>` finding each, with its `kind` and
  `action`) instead of reporting the directory. `vulcan nurse` opens a PR
  (branch `vulcan/remove-github-actions`) removing gate and promotion
  workflows only once the repo's replacement is registered (`gate_steps`, and
  `working_branch` for promotion), dropping README/docs badges and links to
  them in the same PR and listing remaining prose mentions. Deploy, release
  and other workflows are never removed automatically; a `workflow_exceptions`
  list (`{ file, reason, replacement? }`) on the repo's `pantheon.gods.yaml`
  entry keeps a file explicitly. New read-only `vulcan workflows
[<owner/repo>...]` reports the classification fleet-wide. Vulcan itself now
  carries `scripts/verify` and `.githooks/pre-push`.
- **Local verification scaffold and audit (PANT-3794, vulcan#59).** `vulcan
nurse` and `vulcan provision --kickoff` add `scripts/verify` (detected from
  the stack: node, python, go, rust or a Makefile `test` target) and a
  `.githooks/pre-push` that runs it and refuses direct pushes to `main` and the
  working branch, in the one ways-of-working PR; an already-open PR gets the
  missing files pushed onto its branch. Existing files are never overwritten. A
  repo with no detectable tests gets a finding, not a script that passes
  trivially. `vulcan maintain` reports `verify-script`, `pre-push-hook` and
  `branch-protection.<branch>` drift; `--fix` protects unprotected branches,
  and a plan that can't protect them gets an advisory `not-enforceable`
  finding that doesn't fail the check.

### Changed

- **One working-branch resolver; no false dev-branch drift (PANT-3792).**
  `maintain`, `nurse`, `provision` and the ways-of-working wiring resolve the
  working branch through `lib/working-branch.mjs`: the registry's
  `working_branch` first, then `dev` / `development` / `develop`, each probed
  by name. The branch list (first 30 only) is no longer read for it, so repos
  with many branches stop reporting a missing `dev`. `maintain`'s
  `dev-branch` check is now `working-branch-remote` (distinct from the
  promotion audit's registry `working-branch` finding), fixable only when that
  branch is `dev`; workflows, `scripts/verify`, the pre-push hook, branch
  protection and the product profile are read on the resolved branch;
  `nurse` opens its PR on it unless `--base` is given. `seedDevBranch`
  refuses when the remote already has `dev`.

- **No GitHub Actions scaffold; Pantheon gate steps instead (PANT-2260).**
  GitHub Actions is not used (operator ruling 2026-12-12): tests run locally
  and the merge gate is Pantheon's. `provision`/`import` no longer commit
  `ci.yml`/`promote.yml` on a `vulcan/scaffold-ci-workflows` PR (the
  merge-button settings are still applied), and no code path writes under
  `.github/workflows`. With `--pantheon-home`, the repo's `pantheon.gods.yaml`
  entry (the tenant registry seed) now carries `gate_steps`: one per
  `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo
  has that script on `dev`; an existing entry without them gets them through
  the new `register-gate-steps` step (a pantheon-v2 PR). `vulcan maintain`
  drops the `ci-workflow:*` checks, reports a `.github/workflows` directory
  as drift to remove, and with `--pantheon-home` reports missing `gate_steps`
  (fixable by `--fix`).

### Added

- **Connect a product's GitHub issues to the Pantheon board (PANT-3790).**
  With `--pantheon-home` and `PANTHEON_WEBHOOK_URL` set, `provision`/`import`
  install one Pantheon webhook for `issues`, signed with the Portunus secret
  `github-webhook` (piped to `gh` on stdin, never in argv). The first ping must
  be answered `202`. Issues that were already open are then backfilled through
  core-api's idempotent `issues/import-open` route. `vulcan maintain`
  reports a missing or failing hook (`issues-webhook`) and open issues without
  a ticket (`untracked-issues`); `--fix` repairs both. A healthy repo is left
  untouched, so a second run changes nothing. `maintain()` is now async.
  `run()` accepts `opts.input` for stdin.
- **`vulcan agents provision` (PANT-3797, vulcan#16).** Creates the Multica
  agents a workspace is missing: one per god that `pantheon.gods.yaml` maps to
  a `multica_agent`, so a fresh workspace (runtimes online, zero agents) can
  dispatch tickets. Each new agent is open to the workspace, has a model
  (`--model` / `VULCAN_AGENT_MODEL`) and runs on an online runtime of the
  preferred provider (`--runtime-id`, `--provider`, default claude). It counts
  only after it is read back. Existing agents are reported, never changed;
  `--dry` creates nothing. See `docs/commands/agents.md`.

- **`vulcan maintain <owner/repo> [--json] [--fix]` (PANT-2115).** The first
  slice of the BuilderContract `maintain()`: a one-shot drift check of the
  `dev` branch, the merge-button policy and the canonical `ci.yml`/`promote.yml`
  on `dev`, one finding per drifted item, exit 1 on drift. `--fix` reapplies
  only the drifted provisioning steps through the same executors `provision`
  uses (now exported from `lib/provision.mjs`), then re-checks. A modified
  workflow is reported but never overwritten.

- **`--profile` / `VULCAN_MULTICA_PROFILE` (PANT-1312).** The Multica profile
  was hard-coded to `dostal`; on a box without that profile, `probeState`
  read a registered repo as not registered. `provision`, `import`, `status`
  and `workspace sync` now take `--profile <name>` (or the env var); with
  neither, no `--profile` is passed and the CLI's default config is used. A
  named profile that doesn't exist throws before any step runs, and a failed
  `multica repo list` is reported as `multicaRegistryError` in the state.

- **Run log + `vulcan metrics` (PANT-897).** `provision`, `import`, `verify` and
  `skill install` each append one redacted JSON line (per-step ok/duration/detail)
  to `${VULCAN_HOME:-~/.vulcan}/runs.jsonl`; `vulcan metrics [--since] [--json]`
  reports run count, success rate, p50/p95 Time-To-Ready and ranked step failures.
  See `docs/metrics.md`.
- **`vulcan-brand-and-dashboard` epic (d-01 through d-09).** Vulcan's first
  front-end: a React 18 + Vite dashboard (`web/`) consuming the already-shipped
  local API server, with screens for workspace list/create, workspace
  detail/edit (metadata, branding, vision, checklist), a defaults/config
  editor, a `@xyflow/react` project map graph view, and adapter sync
  (multica/pantheon/linear/jira) — surfacing everything the CLI can do,
  visually. The server gained thin `PATCH` endpoints (`/workspaces/:id`,
  `/config`, `/projects/:owner/:repo/profile`) with true partial-merge
  semantics, proven by dedicated unspecified-fields-survive tests. Wrapped in
  a real Tauri desktop app (`src-tauri/`) matching every other Pantheon god's
  distribution pattern — `server/` runs as a sidecar process, verified to
  start on launch and terminate cleanly on quit against a real built binary,
  not just scaffolded. A real brand identity (`.pHive/brand/`, `branding/`) —
  colors, typography, five logo concepts, a Wordmark+Symbol mark applied to
  the public GitHub Pages docs site — makes Vulcan the second Pantheon god
  (after Consus) with a complete brand-system pipeline run against it. The
  epic's capstone (Vulcan registering itself into Pantheon using its own
  propagation layer, d-10) is a deliberate, human-confirmed operational step
  outside this code release — see the epic's own story tracking for status.

### Changed

- Applies the epic's planned minor version bump (0.4.0 → 0.5.0).

### Fixed

- **maintain `gate-steps` reads pantheon-v2's real working branch (PANT-3793,
  vulcan#58).** pantheon-v2's default branch now comes from GitHub or the
  remote's HEAD before the checkout's stale `origin/HEAD`, and a branch whose
  fetch fails is read through the GitHub API. Registration PRs
  (`register-gods-yaml`, `register-gate-steps`) refuse to target `main` or
  `master`. The `host:` entry and `pantheon.client-repos.yaml` count as
  registrations (the promotion audit reads a client's `branch`), and a repo
  registered only in Multica gets a distinct finding that says where to
  register it.

- **`create-dispatch-agent` finds its reference agent and gives the new agent
  its own identity (PANT-1313).** The step ran `multica agent get auriga-build`,
  which the CLI rejects (`invalid agent id`: `agent get` takes an id). A
  reference agent name is now resolved to an id with `multica agent list`
  (archived agents never match, a name shared by two agents is an error), and
  the new `--reference-agent <name-or-id>` flag on `provision`/`import` picks
  another reference (default `auriga-build`). The copied instructions used to
  keep the reference agent's id in the identity line and the `Pantheon-Agent`
  commit trailer; after `multica agent create`, `multica agent update` now
  rewrites both to the new agent's own name and id. If that update fails the
  step fails, and the agent holds a pending marker instead of another agent's
  id.
- **`configure-branch-policy` no longer commits CI stubs on the caller's
  current branch (PANT-1314).** The `ci.yml`/`promote.yml` scaffold is now made
  in a temporary clone of `dev`, pushed as `vulcan/scaffold-ci-workflows` and
  opened as a PR into `dev`; the caller's checkout and branch are not touched.
  Whether a file is missing is read from `dev`, only missing files are added,
  and an already-open scaffold PR is adopted rather than duplicated.
- **`record-meta` writes the repo url with its owner, and `repos.yaml` is
  committed or reported (PANT-1315).** A status write from an earlier step
  (`seed-dev-branch`) created the `repos.yaml` entry as
  `url: git@github.com:<repo>.git`; the url is now always
  `git@github.com:<owner>/<repo>.git`. The file always ends with one newline
  (item statuses added to the last entry used to land after a blank line and
  drop it). After its last write, `provision`/`import` commits `repos.yaml`
  in the meta repo (that file only, local commit, not pushed) and reports the
  outcome as `meta: { file, changed, committed, detail }` and on the
  `record-meta` step; when it can't commit, the detail says
  `repos.yaml is NOT committed: <why>`.
- **`register-gods-yaml` no longer corrupts `pantheon.gods.yaml` (PANT-1310).**
  It used to re-dump the whole file with `yaml.dump`, deleting every comment,
  and appended a `{ name, url }` entry that god-project-reconciler skipped (no
  `repo`/`phase`). It now splices the new entry into the end of the `gods:`
  block as text and leaves every other byte alone, and writes the registry
  schema: `name`, `repo` (owner/name), `local`, a `role` placeholder, `phase`
  (`--phase`, default `building`), `shape` (`--shape`, default `service`),
  `working_branch: dev`, `multica_agent: null`, `multica_project: null`. An
  entry whose `repo` matches the slug also counts as already registered.

- **`register-mnemosyne-scope` now matches the deployed Mnemosyne (PANT-894).**
  The existence probe reads `GET /scopes` (Mnemosyne has no `GET /lanes/:name`
  route, so the old probe always 404'd and re-POSTed), a `409` from the
  add-only `POST /lanes` is recorded as an idempotent no-op success, and
  `MNEMOSYNE_URL` now defaults to `http://localhost:8477` (Mnemosyne's real
  port) instead of `:4100`.

## [0.4.0] - 2026-09-11

### Added

- **`vulcan-workspace-adapters` epic complete.** A new workspace entity above
  individual repos (`lib/workspace.mjs` — metadata, a branding/vision
  scaffold, a project list, a checklist) exposed via
  `vulcan workspace create/list/add-project/status/sync`. A pluggable adapter
  ABI (`lib/adapters/base.mjs`, mirroring the request/response shape of
  Hive's own tracker-adapter module) with a real Multica adapter, a Pantheon
  adapter supporting both direct request/response calls and periodic
  reconcile-loop invocation (mirroring pantheon-v2's own
  `god-project-reconciler.ts`), and interface-only Linear/Jira stubs proving
  the seam without committing to untested third-party integration. A small
  local Fastify API server (`server/`, `npm run dev:server`) exposes the same
  full surface over HTTP — the foundation a follow-up dashboard front-end
  epic (`vulcan-brand-and-dashboard`) will build against. Deliberately
  backend-only and CLI/HTTP-testable throughout; no live external calls were
  made during epic implementation.

### Changed

- Applies the epic's planned minor version bump (0.3.0 → 0.4.0).

## [0.3.0] - 2026-09-11

### Added

- **`vulcan-propagation-and-import` epic complete.** Vulcan is now two layers:
  a standalone bootstrap (works on any repo, Pantheon or not — `resolve-name`
  and `setup-branding` dispatch real Multica tasks and file Consus decisions
  rather than deciding anything themselves; `seed-dev-branch` +
  `configure-branch-policy` establish the `dev`/`main` merge-commit CI/CD
  convention; `setup-vision` scaffolds a pending north-star profile filled in
  later by the new `vulcan kickoff` command) and an optional
  `--pantheon-home`-gated Pantheon-integration layer (`link-pantheon-repos`,
  `register-gods-yaml` — opens a real PR against pantheon-v2 rather than
  committing directly, `create-multica-project`, `register-mnemosyne-scope`,
  `create-dispatch-agent` — derives instructions from a live reference agent).
  Vulcan's own per-item status memory (`lib/meta-manifest.mjs`) now drives
  gap-detection across all 15 checklist items, and `vulcan import <owner/repo>`
  reuses that same detection to bring existing repos to the same end state
  safely, with a `--verify-only` zero-mutation preview. All new execution
  primitives (`runHttp`, the Multica/Consus dispatch-and-defer flow, the
  cross-repo PR flow) are implemented and tested against injected fakes only —
  no live external calls were made during epic implementation.

### Changed

- Applies the epic's planned minor version bump (0.2.0 → 0.3.0).

## [0.2.0] - 2026-09-11

### Added

- **`vulcan-v1-provisioning` epic complete.** GitHub, Multica, Auriga/metadata, and
  Consus integration clients; the step-based provisioning orchestrator with
  rollback and idempotent re-run detection; the `vulcan provision` CLI command;
  `vulcan verify` and `vulcan drift-check` commands; the standalone-plugin
  skeleton template; and an e2e test suite exercising the full
  provision → verify → drift-check → rollback lifecycle against injected
  fakes (no live GitHub API calls). Delivered across PRs #7–#15 into `dev`,
  promoted to `main` via PR #5.

## [0.1.0] - 2026-08-11

### Added

- Initial minimal working provisioning + capability CLI: `vulcan provision`,
  `vulcan status`, `vulcan skill install/list`, `vulcan mcp add`.
