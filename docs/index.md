# Vulcan Docs

**Say once how your repos are made.** Vulcan creates GitHub repos to the standard you choose, writes the rules your
coding agents read, and shows you which repos differ.

Each run does one job and exits; there is no service to keep running. Start with the [Quickstart](quickstart.md).

## What Vulcan does

- **Repos**: creates a GitHub repo, seeds its branches, sets the merge button and clones it. It writes no GitHub Actions workflows.
- **Settings**: keeps your 16 choices in one file, each with how strict it is and why
- **Differences**: shows where a repo departs from your settings, and the reason it gives
- **Skills and MCP servers**: installs Claude Code skills and MCP servers into a project
- **Workspaces**: sends workspace metadata to Multica or Pantheon through adapters. The Linear and Jira adapters are stubs
- **Desktop app**: a Tauri app for the settings and workspaces, built from source

Vulcan is also the builder in Pantheon, its author's set of tools for running coding agents. See
[ADR 0001](decisions/0001-pant-899-runtime-ui-maintain.md).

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

Current release: **v0.6.0**
