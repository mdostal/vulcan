# vulcan mcp

Add MCP (Model Context Protocol) servers to a project's Claude Code workspace.

## Synopsis

```
vulcan mcp add <name> <command> [args...] [--scope project|user]
```

## What it does

Registers an MCP server in the Claude Code settings (`.claude/settings.json` for project scope, or `~/.claude/settings.json` for user scope). The server is then available as a tool provider to any Claude Code session running in that context.

## Arguments

| Argument / Flag   | Description                                                      |
| ----------------- | ---------------------------------------------------------------- |
| `<name>`          | The MCP server name (used as the key in settings)                |
| `<command>`       | The command to launch the server (e.g., `node`, `python`, `npx`) |
| `[args...]`       | Arguments passed to `<command>`                                  |
| `--scope project` | Register in the project's `.claude/settings.json` (default)      |
| `--scope user`    | Register in `~/.claude/settings.json`                            |

## Examples

```bash
# Add a Node.js MCP server to the project
vulcan mcp add my-server node ./server/mcp-server.js --scope project

# Add a user-global MCP server
vulcan mcp add my-server node /usr/local/lib/my-mcp-server/index.js --scope user

# Add with extra arguments
vulcan mcp add portunus node ./portunus/index.mjs --server http://localhost:8090 --scope project
```

## Output

```json
{
  "name": "my-server",
  "scope": "project",
  "command": "node",
  "args": ["./server/mcp-server.js"],
  "status": "added"
}
```

If a server with the same name already exists, `mcp add` updates it in-place.

## Integration with Portunus

In the Pantheon, MCP routing goes through [Portunus](https://github.com/mdostal/portunus) — the gateway that multiplexes Claude Code tool requests across multiple upstream MCP servers. When Vulcan provisions a new god, it can add the Portunus MCP entry automatically so every agent in that workspace gets the full Pantheon tool surface.

## Related

- [`vulcan skill`](skill.md) — install Claude Code skills
- [`vulcan provision`](provision.md) — full provisioning including capability setup
