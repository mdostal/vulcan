# Quickstart

## What you need

- Node.js 20 or later
- `git`
- For a real run: the [GitHub CLI](https://cli.github.com/) (`gh`), signed in, with SSH access to GitHub

The `multica` CLI is needed only when your settings choose Multica for tickets.

## Install

```bash
git clone https://github.com/mdostal/vulcan.git
cd vulcan
npm ci --omit=dev
```

This does not put `vulcan` on your PATH. Run it as `node bin/vulcan.mjs`, or link it once:

```bash
npm link
```

The rest of this page assumes you linked it.

## Choose your settings

```bash
vulcan settings init --set plain --yes
```

This writes `~/.vulcan/settings.yaml` from the neutral `plain` set. Leave out `--yes` to walk through the 16 settings one
by one. See [Settings](settings.md).

## See the plan

```bash
vulcan provision your-name/my-repo --dry
```

A dry run looks at what is there and prints the steps that are missing. It creates nothing.

## Provision a new repo

```bash
vulcan provision your-name/my-repo
```

With the `plain` set this single command:

1. Creates `your-name/my-repo` on GitHub if it doesn't exist (private, unless you add `--public`)
2. Seeds a `main` branch with an initial commit
3. Creates a `dev` branch off `main`
4. Clones the repo to `~/code/my-repo`, or reuses a checkout that is already there (move the root with `--code-root <dir>` or `VULCAN_CODE_ROOT`)
5. Sets the repo's merge button to merge commits
6. Adds a project profile for you to fill in

Settings that choose Multica, or a meta repo, add steps for them. No GitHub Actions workflows are written. See
[provision](commands/provision.md) for every step and option.

## Check a repo's state

```bash
vulcan status your-name/my-repo
```

Output is a JSON checklist showing which provisioning steps are complete and which are missing.

## Verify buildability

```bash
vulcan verify your-name/my-repo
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
npm ci
npm test
```

The tests need the development packages too, so this is `npm ci` without `--omit=dev`. `npm test` runs the Node `--test` suites for the MJS modules in `test/`.
