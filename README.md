# Vulcan

<img src="docs/assets/app-icon.svg" width="96" height="96" alt="The Vulcan logo: a small smith standing inside a helmet, holding it up.">

[![License: MIT](https://img.shields.io/badge/License-MIT-3E6690.svg)](LICENSE)

**Say once how your repos are made.** Vulcan creates GitHub repos to the standard you choose, writes the rules your
coding agents read, and shows you which repos differ.

- [Website](https://mdostal.github.io/vulcan/)
- [Documentation](https://mdostal.github.io/vulcan/docs/)
- [What is not ready yet](#not-ready-yet)

## What you get

- **One settings file, 16 choices.** Branches, the check before a merge, where keys come from, how agents work, and
  more. For each one you say how strict it is and why. "Not chosen" is a valid answer: Vulcan then writes and checks
  nothing there.
- **A plan before every run.** `--dry` lists each step and changes nothing on GitHub. A real run does only what is
  missing, so you can run it again.
- **A list of differences.** A repo may differ from your settings and give a reason. Vulcan reports it and leaves the
  repo's own choice alone.

## Quickstart

You need Node.js 20.17 or later, and git. This part needs no GitHub login.

```bash
git clone https://github.com/mdostal/vulcan.git
cd vulcan
npm ci --omit=dev

# Write your settings to ~/.vulcan/settings.yaml, starting from the "plain" set
node bin/vulcan.mjs settings init --set plain --yes

# See the plan for a new repo. Nothing is created.
node bin/vulcan.mjs provision your-name/my-repo --dry
```

When the plan looks right, sign in with `gh auth login` (choose SSH) and run the last command without `--dry`. The new
repo is private unless you add `--public`.

To type `vulcan` instead of `node bin/vulcan.mjs`, run `npm link` once in the clone. The rest of this page assumes you
did.

Start from `plain` as above. With no settings file, Vulcan uses the set named `ours`, which belongs to the author's own
setup and expects tools such as [Multica](https://github.com/multica-ai/multica) and
[Mnemosyne](https://github.com/mdostal/mnemosyne). A run that changes something refuses to start until you choose a set.

## Not ready yet

- **Seven settings are only recorded.** Main language, when Python is right, how programs talk, UI framework, local store,
  licence and updates can be chosen and compared across repos. Vulcan writes nothing into a repo for them yet.
- **No installer.** Vulcan runs from a clone. The desktop app has to be built from source; there is no signed download.
- **The shipped sets lean on their author's tools.** `plain` asks agents to work through the open source
  [Hive plugin](https://github.com/firefly-events/plugin-hive); choose `own-process` for `way_of_working` to leave it out.
- **Linear and Jira are stubs.** You can name them, but nothing is sent to them.
- **`maintain` is partial.** It does not check installed skills, MCP servers or the ticket system registration.
- **Nothing removes a repo.** `teardown()` is planned.

## Where it fits

Vulcan works on its own. It is also the builder in Pantheon, its author's set of tools for running coding agents: when
a story names a repo that does not exist yet, Vulcan makes it first, as a one-shot run that reports its result and
exits. That trigger is still in progress (see
[ADR 0001](docs/decisions/0001-pant-899-runtime-ui-maintain.md)). The parts of this page that mention `--pantheon-home`,
Multica or Mnemosyne only matter there.

## How to Use

Vulcan offers two main surfaces:

### 1. Repo + Workspace Provisioning

```bash
vulcan provision <owner/repo> [--public] [--no-seed] [--kickoff] [--description "..."] [--dry]
vulcan status    <owner/repo>          # observed state (exists? branch? checkout? registry? meta?)
vulcan verify    <owner/repo>          # smoke-test buildability: clone→branch→commit→push→PR→cleanup
vulcan maintain  <owner/repo> [--fix]  # branch policy, local verification, gate_steps, workflows + dev->main promotion drift; exit 1 on drift, --fix reapplies
vulcan workflows [<owner/repo>...]     # classify every .github/workflows file (gate, promotion, deploy, release, other); read-only
vulcan fleet     [--repos a/b] [--apply] # baseline + maintain for every repo, one row each; report-only by default, --file-tickets turns drift into Multica tickets
vulcan reap      [--remote] [--apply]  # merged worktrees and branches, here or on GitHub; reports unless --apply
vulcan branches  [--file-tickets] [--note-tickets] # never-merged branches: size, ticket, share on the main line; deletes only on a checked verdict
vulcan lookalikes [--scratch-root <dir>] # report-only: scripts that look alike across repos, candidates for a shared tool
```

The `provision` command ensures:

1. GitHub repo exists.
2. Default branch is seeded (to allow PRs).
3. `dev` integration branch is seeded off the default branch.
4. Local checkout is ready, at `<code-root>/<repo>`. The code root is `~/code`; set `--code-root <dir>` or `VULCAN_CODE_ROOT` to use another (an existing checkout there is reused, never re-cloned). The meta manifest repo follows it (`<code-root>/Dostal-Pantheon-Hive-v1`) unless `--meta-repo` / `VULCAN_META_REPO` says otherwise.
5. The repo's merge-button settings are set to the `dev`/`main` convention (PRs into `dev`, merge commits — not rebase or squash — with `dev`→`main` PRs as the release gate). This is a `gh api repos/:owner/:repo -X PATCH` on the repo's default/allowed merge behavior — **not** a branch-protection rule (a separate, heavier GitHub API) — so it sets what the merge button defaults to, not a hard technical block.
6. Repo is registered in Multica (`multica repo add`). Every Multica call targets the CLI's default config unless `--profile <name>` or `VULCAN_MULTICA_PROFILE` names a profile; a named profile with no `~/.multica/profiles/<name>/config.json` fails the run up front instead of reading as "not registered".
7. Repo is added to the meta manifest (`repos.yaml`, url `git@github.com:<owner>/<repo>.git`). Vulcan then commits `repos.yaml` in the meta repo (that file only; a local commit, not pushed). The report's `meta` field and the `record-meta` step say whether it is committed; if not, they say `repos.yaml is NOT committed: <why>`.

Vulcan scaffolds no GitHub Actions workflows: tests run locally and the merge gate is Pantheon's (the tenant registry's `gate_steps`, the PR-body gate block, the review closer). With `--pantheon-home`, the repo's `pantheon.gods.yaml` entry (the registry seed, added through a pantheon-v2 PR) carries `gate_steps`: one per `--gate-step <step>=<command>`, or `verify` → `scripts/verify` when the repo has that script on `dev`. An entry without `gate_steps` gets them through the `register-gate-steps` step, also a pantheon-v2 PR. A declared step whose command runs a script in the repo (`scripts/verify`, `./bin/check`) is registered only when that script is on `dev`; otherwise the step reports it as missing and leaves it out.

`--kickoff` (on `provision`, `import` and `nurse`) sets a product up completely in that one PR: `hive.config.yaml` shared defaults, a scanned `.pHive/project-profile.yaml`, `CONTEXT.md`, cross-cutting concerns, a team file and `scripts/gate-summary`, never changing a value the repo already has. It then files the stories in `.pHive/epics` as Multica tickets with their dependencies and assigns the first ready one to `<repo>-build`; a second run changes nothing. See [provision: Kickoff](docs/commands/provision.md#kickoff).

`vulcan nurse` and `vulcan provision --kickoff` also add local verification in the same ways-of-working PR: a `scripts/verify` detected from the repo's stack and a `.githooks/pre-push` that runs it and refuses direct pushes to `main` and `dev` (enable it with `git config core.hooksPath .githooks`). Neither overwrites an existing file. A repo with no detectable tests gets a finding instead of a script that passes trivially. `vulcan maintain` reports a missing or non-executable script or hook, and unprotected branches (`--fix` protects them; a plan that can't is reported as an advisory `not-enforceable` finding). See [maintain](docs/commands/maintain.md).

`vulcan fleet` runs the baseline and maintain checks across the whole fleet in one command, with one row per repo. It is report-only by default. `--apply` changes only the repos named with `--repos`, or every managed repo with `--fleet-wide`. A `fleet: audit-only|exclude` key on a registry entry keeps third-party and client repos out of apply, and out of the run altogether for `exclude`. A state file shows new drift since the last run, and `--file-tickets` files one Multica ticket per drifted repo. A systemd user timer in `scripts/schedule/` runs it daily; GitHub Actions is not used. See [fleet](docs/commands/fleet.md).

Leftover GitHub Actions workflows are migrated, not deleted blindly: `vulcan maintain` classifies each file as gate, promotion, deploy, release or other. `vulcan nurse` opens a PR removing gate and promotion workflows only once the repo's replacement is registered (`gate_steps`, plus `working_branch` for promotion), and fixes the badges and doc links that pointed at them in the same PR. Deploy and release workflows are never removed automatically; each needs a documented replacement or a `workflow_exceptions` entry in the repo's `pantheon.gods.yaml` entry.

With `--pantheon-home`, the Multica project, the Mnemosyne scope and the `<repo>-build` dispatch agent are made before the `pantheon.gods.yaml` entry, so the entry can name them. The entry's `role` is the first line of `--description` (a TODO placeholder only when none was given), with `human_merge: false`, `multica_project` and `multica_agent`. The dispatch agent is created open to the workspace with the reference agent's model (`VULCAN_AGENT_MODEL` when the reference agent names none; no agent is created without a model). Every one of these steps reads its result back (`multica project list`, `multica agent get`, `GET /api/memory/scopes`, the pushed `pantheon.gods.yaml`) and reports ok only when the read-back matches. The pantheon-v2 PRs are made from a throwaway clone; the shared pantheon-v2 checkout is never switched. The core-api caller token for the Mnemosyne step and the branding ticket comes from `PANTHEON_CALLER_TOKEN` or a Portunus reference in `PANTHEON_CALLER_TOKEN_REF`; see [core-api token](docs/core-api-token.md).

### Container (one-shot runner)

Pantheon runs Vulcan as a container, once per unprovisioned `target_repo`:

```bash
docker build -t vulcan .
docker run --rm -e GH_TOKEN -e MULTICA_TOKEN -e MULTICA_SERVER_URL -e MULTICA_WORKSPACE_ID \
  vulcan provision your-name/my-repo --json
```

With `--json`, `provision` (and `import`) print exactly one JSON document
(`ok`, `steps`, `failed`, `run_log`, ...) and exit `0` only when `ok`.
Credentials come from env vars or mounts, never the image. See
[Container](docs/container.md) for the result format and the full credential list.

### 2. Capability Management

```bash
vulcan skill install <src-dir> [--user] [--name X]   # copy a SKILL.md tree into .claude/skills
vulcan skill list [--user]
vulcan mcp add <name> <command> [args...] [--scope project|user]
```

Every `provision`, `import`, `verify` and `skill install` run is appended to a local run log (`${VULCAN_HOME:-~/.vulcan}/runs.jsonl`); `vulcan metrics [--since <iso>] [--json]` summarizes it (success rate, p50/p95 Time-To-Ready, ranked step failures). See [Metrics](docs/metrics.md).

### 3. Workspaces & Adapter Sync

A workspace is a lightweight entity above individual repos — metadata, a
branding/vision scaffold, and a list of projects — that can be synced out to
external systems (Multica, Pantheon, and eventually Linear/Jira) through a
pluggable adapter, without Vulcan hardcoding any one of them.

```bash
vulcan workspace create <id> --name <name> [--description "..."]
vulcan workspace list
vulcan workspace add-project <workspace-id> <owner/repo>
vulcan workspace status <workspace-id>                 # metadata/branding/vision/adapters checklist
vulcan workspace sync <workspace-id> --adapter <multica|pantheon|linear|jira|path/to/custom.mjs> \
                                       [--pantheon-home <path>] [--workspace <multica-workspace>]
```

`sync` loads the named adapter, calls it once per project in the workspace,
and continues past any single project's failure so one bad sync never blocks
the rest — the per-project results are printed as JSON. Linear and Jira ship
as interface-only stubs today (they answer `capabilities()` truthfully with
zero supported methods and return a clear "not yet implemented" error for
anything else) — a real third adapter is a drop-in against the same contract
documented in `lib/adapters/base.mjs`.

A small local API server mirrors this same surface over HTTP for the
dashboard (frozen except settings, see below):

```bash
npm run dev:server   # binds 127.0.0.1:4200 by default (PORT env var to override)
```

Routes: `POST /workspaces`, `GET /workspaces`, `GET /workspaces/:id`,
`GET /workspaces/:id/status`, `POST /workspaces/:id/sync`,
`GET /workspaces/:id/projects/:owner/:repo/status`.

The server resolves its paths the same way the CLI does: `VULCAN_CODE_ROOT`
(checkouts), `VULCAN_META_REPO` (default `<code-root>/Dostal-Pantheon-Hive-v1`)
and `VULCAN_WORKSPACES_FILE` (default `<meta-repo>/workspaces.yaml`). The
startup log line prints all three, e.g. for
`VULCAN_CODE_ROOT=~/code npm run dev:server`. The `vulcan workspace` commands also read `VULCAN_WORKSPACES_FILE`.

### 4. Desktop App (Tauri)

> **UI frozen except settings (PANT-899, ADR 0002).** `web/`, `server/` and
> `src-tauri/` get bug fixes only, no new UI features, except the settings
> screens. See [ADR 0001](docs/decisions/0001-pant-899-runtime-ui-maintain.md)
> and [ADR 0002](docs/decisions/0002-vulcan-settings-ui.md).

Vulcan's dashboard (`web/`) and its API server (`server/index.mjs`) also ship
as a native desktop app, wrapped with [Tauri](https://tauri.app) — matching
every other Pantheon god's distribution pattern (none of them ship as a
public web host). `server/index.mjs` runs as a local sidecar process the
Tauri shell spawns on launch (`node server/index.mjs`, via the shell
plugin — see `src-tauri/src/lib.rs`'s module doc comment for exactly why)
and kills again on quit.

The settings screens are the ones that change: **Settings**, **Set up
settings** (pick a set, walk the layers, review, save one file) and **Repo
differences**. [docs/settings.md](docs/settings.md#the-settings-screen) walks
through each one with screenshots in light, dark and phone sizes.

| Settings                                                       | Setup review                                                                     | Repo differences                                                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![The Settings page](docs/assets/screens/1-settings-light.png) | ![The setup review before saving](docs/assets/screens/2c-setup-review-light.png) | ![Repo differences, Blocking rows first](docs/assets/screens/3-differences-light.png) |

```bash
npm run tauri dev             # opens the desktop window, web/ dev server + sidecar both live
npm run tauri build            # release bundle
npm run tauri build -- --debug # unoptimized build, much faster, still a real launchable bundle
```

This requires a local Rust/Cargo toolchain (and, on macOS, the Xcode command
line tools — `xcode-select -p` should print a path) in addition to Node.
A signed release/distribution pipeline is not shipped, and is out of scope
while the UI is frozen (settings excepted, ADR 0002).

## Contract

Vulcan implements the Pantheon `BuilderContract` and can be cleanly swapped with other implementations as needed.

**Implemented:**

| Method                                                                                                                             | CLI                                 | Code                                  |
| ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------- |
| `provision(repo)`                                                                                                                  | `vulcan provision`, `vulcan import` | `lib/provision.mjs`                   |
| `verify(repo)`                                                                                                                     | `vulcan verify`                     | `lib/provision.mjs`                   |
| `status(repo)`                                                                                                                     | `vulcan status`                     | `probeState()` in `lib/provision.mjs` |
| `maintain(repo)` (branch policy, local verification, gate, workflows, promotion audit; see [docs/promotion.md](docs/promotion.md)) | `vulcan maintain`                   | `lib/maintain.mjs`                    |
| `installSkill()`                                                                                                                   | `vulcan skill install`              | `lib/capabilities.mjs`                |
| `addMcp()`                                                                                                                         | `vulcan mcp add`                    | `lib/capabilities.mjs`                |

**Planned (not yet implemented), in this order (PANT-899):**

1. `maintain()` beyond branch policy, local verification, the gate and workflows (`vulcan maintain`, PANT-2115): skills, MCPs, the Multica registration and the meta manifest aren't checked yet.
2. `teardown()`: deprovision a repo cleanly.

See [VISION.md](./VISION.md) for the current state and roadmap.

## Licence and support

MIT, see [LICENSE](LICENSE). Report a problem in the [issues](https://github.com/mdostal/vulcan/issues).

If Vulcan helps you, you can support its development:

- [Buy Me a Coffee](https://www.buymeacoffee.com/mdostal)

See [CONTRIBUTING.md](./CONTRIBUTING.md) for how to get involved.
