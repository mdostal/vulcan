# Vulcan Docs

**Vulcan** is the Pantheon's **Builder** god — it provisions and maintains repos, workspaces, and capabilities so the swarm can grow without a human doing the manual stand-up ritual each time.

When a story targets a repo that doesn't exist or isn't provisioned yet, Pantheon triggers Vulcan first, as a containerized one-shot run. Vulcan creates the GitHub repo, seeds the default branch, checks it out locally, registers it in Multica, and wires the workspace — so the build story has somewhere to land.

```
Pantheon (unprovisioned target_repo) → Vulcan one-shot run (provision) → repo swarm (kickoff → plan → execute → …)
```

Vulcan is not a long-running service: each run does one job and exits. See [ADR 0001](decisions/0001-pant-899-runtime-ui-maintain.md) for this and the other PANT-899 decisions.

## What Vulcan does

- **Repo provisioning** — creates GitHub repos, seeds branches, configures merge settings, sets up CI workflow stubs
- **Capability management** — installs Claude Code skills and MCP servers into a project's workspace
- **Workspace sync** — pushes workspace metadata out to Multica, Pantheon, Linear, or Jira via pluggable adapters
- **Desktop app** — a Tauri-wrapped dashboard for visual workspace management (frozen except settings, ADR 0002: bug fixes only elsewhere)

## Quick navigation

| I want to…                         | Go to                            |
|------------------------------------|----------------------------------|
| Get started fast                   | [Quickstart](quickstart.md)      |
| Provision a new repo               | [provision](commands/provision.md) |
| Check a repo's state               | [status](commands/status.md)    |
| Install a skill or MCP             | [skill](commands/skill.md) / [mcp](commands/mcp.md) |
| Know what a repo check-up checks   | [Repo check-up rules](checkup.md) |
| Understand the internals           | [Architecture](architecture.md) |
| Add a new adapter                  | [Workspace Adapters](adapters.md) |
| Contribute                         | [Contributing](contributing.md) |

## Version

Current release: **v0.5.0**
