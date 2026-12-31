# Quickstart

## Prerequisites

- Node.js 20+
- `gh` CLI (authenticated)
- `git`
- `multica` CLI (authenticated, for workspace registration)

## Install

```bash
git clone https://github.com/mdostal/vulcan.git
cd vulcan
npm install
```

Optionally link the CLI globally:

```bash
npm link
```

## Provision a new repo

```bash
vulcan provision mdostal/my-new-god
```

This single command:

1. Creates `mdostal/my-new-god` on GitHub (if it doesn't exist)
2. Seeds a `main` branch with an initial commit
3. Creates a `dev` integration branch off `main`
4. Clones the repo to `~/Documents/work/dostal/code/my-new-god` (or reuses an existing checkout there; move the root with `--code-root <dir>` or `VULCAN_CODE_ROOT`, e.g. `/pantheon/code` on dragon)
5. Configures the repo's merge-button behavior (merge commits, `dev`→`main` release gate)
6. Registers the repo in Multica (`multica repo add`)
7. Records it in the meta manifest (`repos.yaml`) and commits that file in the meta repo (local commit, not pushed); the report says so, or says `repos.yaml is NOT committed: <why>`

No GitHub Actions workflows are scaffolded. With `--pantheon-home`, the repo's Pantheon merge gate (`gate_steps`, default `verify` → `scripts/verify`) is registered through a pantheon-v2 PR.

## Check a repo's state

```bash
vulcan status mdostal/my-new-god
```

Output is a JSON checklist showing which provisioning steps are complete and which are missing.

## Verify buildability

```bash
vulcan verify mdostal/my-new-god
```

Runs a live smoke test: creates a branch, commits a file, pushes, opens a PR, then cleans everything up. If this passes, an agent can land build stories here.

## Install a Claude Code skill

```bash
vulcan skill install ./my-skill-dir --name my-skill
```

Copies the skill tree into `.claude/skills/my-skill` in the current project.

## Add an MCP server

```bash
vulcan mcp add my-server node ./my-mcp-server/index.js --scope project
```

## Run tests

```bash
npm test
```

This runs the Node `--test` suites for the MJS modules in `test/`.
