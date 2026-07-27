# Research Brief: Vulcan v1 Provisioning

**Epic**: vulcan-v1-provisioning  
**Date**: 2026-07-27  
**Researcher**: system

## Executive Summary

Vulcan is a greenfield TypeScript/Node.js CLI framework for atomic provisioning of pantheon gods/plugins. The research confirms no existing codebase to analyze — this is a clean-slate build. Key technical decisions come from the architecture document; integration contracts from PRD requirements.

## Codebase Analysis

**Current State**: Empty repository (greenfield). No existing patterns to follow.

**Target Structure** (from architecture.md):
```
src/
├── cli/          # Commander.js entry point
├── orchestrator/ # Step-based pipeline coordinator
└── integrations/ # GitHub, Multica, Auriga, metadata, Consus clients
templates/
└── standalone-plugin/  # Skeleton template
```

## Tech Stack Validation

**Core Platform**:
- **TypeScript 5.x** — Type safety for API contracts (GitHub, Multica, Consus)
- **Node.js 20.x LTS** — Runtime
- **Commander.js** — CLI arg parsing
- **Inquirer.js** — Interactive prompts

**Key Dependencies**:
- `@octokit/rest` — Official GitHub SDK
- `js-yaml` — Parse/write gods metadata
- `node-fetch` — Multica/Consus HTTP
- `pino` — Structured JSON logging
- `cosmiconfig` — Config file loading

**Testing**:
- Vitest (unit + integration)
- Bash E2E scripts (real GitHub API, test org)

**Code Quality**:
- ESLint + @typescript-eslint
- Prettier
- Husky + lint-staged

## Integration Points

### 1. GitHub API (@octokit/rest)
- Create repos: `POST /user/repos`
- Delete repos: `DELETE /repos/{owner}/{repo}` (rollback)
- Commit files: `PUT /repos/{owner}/{repo}/contents/{path}`
- Requires `repo` scope, `GITHUB_TOKEN` env var

### 2. Multica Agent API
- Create agent: `POST /agents` → `{name, domain, alignment, memory_path, tool_access}`
- Delete agent: `DELETE /agents/{id}` (if supported; may not exist)
- List agents: `GET /agents` (verification)
- Requires `MULTICA_API_KEY`, base URL configurable

### 3. Auriga Routing
- **File**: `~/.auriga/routing.yaml` (or `AURIGA_CONFIG` env var)
- **Format**: YAML list of `{area, repo, agent}` entries
- **Write strategy**: Read → append → atomic replace
- No API — direct file write

### 4. Gods Metadata
- **File**: `~/.pantheon/gods.yaml` (or `PANTHEON_METADATA` env var)
- **Format**: YAML list of `{name, repo, agent, domain, status}`
- **Write strategy**: Parse → append entry → write
- No API — direct YAML manipulation via js-yaml

### 5. Consus Knowledge Graph
- Create entity: `POST /knowledge-graph/entities`
- Delete entity: `DELETE /knowledge-graph/entities/{id}` (rollback)
- Query: `GET /knowledge-graph/entities?name={name}` (verification)
- Requires `CONSUS_API_KEY`, base URL configurable

## Rollback Strategy

**Per-step rollback actions** (reverse order on failure):
1. **GitHub repo**: `DELETE /repos/{owner}/{repo}`
2. **Skeleton scaffold**: Implicit (repo delete covers it)
3. **Multica agent**: `DELETE /agents/{id}` if supported, else log orphan
4. **Auriga routing**: Remove added rule, restore original file
5. **Gods metadata**: Remove added entry, restore original YAML
6. **Consus entity**: `DELETE /knowledge-graph/entities/{id}`

**Rollback failures**: Log but continue rolling back other steps. Final state may be "partially rolled back" — better than fully orphaned.

## Security Considerations

- Never log API keys/tokens
- Load credentials from env vars only (no hardcoding)
- Support credential rotation
- Error messages must not include secrets
- Config files with secrets in `.gitignore`

## Open Questions

1. **Multica DELETE support**: Does Multica agent API support `DELETE /agents/{id}`? If not, how do we handle orphaned agents?
2. **Existing repo conflict**: What if a repo with the target name already exists? Fail with clear error, or support takeover?
3. **Partial failure state**: If rollback itself fails partway, what's the recovery path? Manual cleanup docs?
4. **Multi-tenant future**: While v1 hardcodes mdostal/*, what's the migration path to parameterized namespaces in v2?

## Risks

### High Severity
- **Partial provisioning on API failure**: Mitigation: Comprehensive rollback + state tracking
- **Orphaned resources if rollback fails**: Mitigation: `vulcan cleanup-orphans` command, clear error messages
- **Secret leakage in logs/errors**: Mitigation: Redact all tokens in logging layer

### Medium Severity
- **GitHub API rate limits**: Mitigation: Retry with backoff, respect 429 responses
- **Config file corruption**: Mitigation: Backup before write, validate after write
- **Network timeouts**: Mitigation: Configurable timeouts, retry once

## Next Steps

1. Scaffold TypeScript project (tsconfig, package.json, build tooling)
2. Implement core orchestrator with step-based pipeline
3. Add integration clients (GitHub, Multica, Auriga, metadata, Consus)
4. Implement rollback logic per integration
5. Add CLI commands (provision, verify, drift-check)
6. Comprehensive testing (unit, integration, E2E with test org)