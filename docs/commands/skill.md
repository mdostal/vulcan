# vulcan skill

Install and list Claude Code skills in a project's workspace.

## Synopsis

```
vulcan skill install <src-dir> [--user] [--name <name>]
vulcan skill list [--user]
```

## install

Copies a skill tree into the project's (or user's) `.claude/skills/` directory.

### Arguments

| Argument / Flag | Description                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------- |
| `<src-dir>`     | Path to the skill source directory. Must contain a `SKILL.md` at its root.                   |
| `--name <name>` | Override the skill name (default: directory basename)                                        |
| `--user`        | Install to the user-level `~/.claude/skills/` instead of the project-level `.claude/skills/` |

### How skills are resolved by Claude Code

Claude Code discovers skills by scanning `.claude/skills/` (project-level) and `~/.claude/skills/` (user-level). Each skill directory must contain a `SKILL.md` file — that file is the skill's instruction set loaded when the skill is invoked.

`vulcan skill install` copies the full source directory into the target skills folder. The destination path is `<target>/<name>/`, where `<name>` defaults to the source directory's basename unless `--name` overrides it.

### Examples

```bash
# Install a project-level skill
vulcan skill install ./skills/my-skill

# Install with an explicit name
vulcan skill install ./skills/my-skill --name better-name

# Install globally for the current user
vulcan skill install ./skills/my-skill --user
```

## list

Lists all installed skills in the project-level (or user-level) skills directory.

```bash
vulcan skill list
vulcan skill list --user
```

Output is a JSON array of skill names:

```json
["code-review", "deploy", "init"]
```

## Related

- [`vulcan mcp`](mcp.md) — add MCP servers alongside skills
