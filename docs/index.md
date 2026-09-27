# Vulcan Docs

**Vulcan** is the Pantheon's **Builder** god — it provisions and maintains repos, workspaces, and capabilities so the swarm can grow without a human doing the manual stand-up ritual each time.

When the orchestrator (Auriga) routes a story to a repo that doesn't exist yet, it calls Vulcan first. Vulcan creates the GitHub repo, seeds the default branch, checks it out locally, registers it in Multica, and wires the workspace — so the build story has somewhere to land.

```
Orchestrator → Vulcan (provision) → repo swarm (kickoff → plan → execute → …)
```

## What Vulcan does

- **Repo provisioning** — creates GitHub repos, seeds branches, configures merge settings, sets up CI workflow stubs
- **Capability management** — installs Claude Code skills and MCP servers into a project's workspace
- **Workspace sync** — pushes workspace metadata out to Multica, Pantheon, Linear, or Jira via pluggable adapters
- **Desktop app** — a Tauri-wrapped dashboard for visual workspace management

## Quick navigation

| I want to…                         | Go to                            |
|------------------------------------|----------------------------------|
| Get started fast                   | [Quickstart](quickstart.md)      |
| Provision a new repo               | [provision](commands/provision.md) |
| Check a repo's state               | [status](commands/status.md)    |
| Install a skill or MCP             | [skill](commands/skill.md) / [mcp](commands/mcp.md) |
| Understand the internals           | [Architecture](architecture.md) |
| Add a new adapter                  | [Workspace Adapters](adapters.md) |
| Contribute                         | [Contributing](contributing.md) |

## Version

Current release: **v0.5.0**
