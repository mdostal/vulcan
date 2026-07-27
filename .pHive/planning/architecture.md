# Architecture: Vulcan

**Version:** 1.0  
**Date:** 2026-07-27

## Overview

Vulcan is a Node.js/TypeScript CLI tool and library that orchestrates atomic provisioning of gods/plugins across 5 integration points: GitHub, Multica, Auriga, gods metadata, and Consus.

## Tech Stack

### Core Platform
- **Language:** TypeScript 5.x
- **Runtime:** Node.js 20.x (LTS)
- **Package Manager:** npm
- **Build Tool:** tsc (TypeScript compiler)
- **CLI Framework:** Commander.js (arg parsing) + Inquirer.js (interactive prompts)

### Testing
- **Unit Tests:** Vitest (fast, TypeScript-native)
- **Integration Tests:** Vitest with fixture repos
- **E2E Tests:** Bash scripts exercising real GitHub API (with test org)
- **Mocking:** vi.mock() for external APIs

### Dependencies
- **GitHub API:** @octokit/rest (official GitHub SDK)
- **YAML:** js-yaml (parse/write gods metadata)
- **HTTP Client:** node-fetch (Multica/Consus API calls)
- **Logging:** pino (structured JSON logs)
- **Config:** cosmiconfig (load .vulcanrc, vulcan.config.js)

### Code Quality
- **Linter:** ESLint with @typescript-eslint
- **Formatter:** Prettier
- **Pre-commit:** Husky + lint-staged

## Component Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        CLI Entry Point                       │
│                   (src/cli/index.ts)                         │
└───────────────┬─────────────────────────────────────────────┘
                │
                ├─> vulcan provision <name>
                ├─> vulcan verify <name>
                ├─> vulcan drift-check <name>
                └─> vulcan rollback <name> --to-step <step>
                │
                v
┌───────────────────────────────────────────────────────────────┐
│                    Orchestrator                               │
│              (src/orchestrator/index.ts)                      │
│                                                               │
│  - Coordinates provisioning pipeline                          │
│  - Executes steps in order                                    │
│  - Handles rollback on failure                                │
│  - Logs all operations                                        │
└───────────────┬───────────────────────────────────────────────┘
                │
                ├──> Step 1: GitHub Repo Creation
                ├──> Step 2: Skeleton Scaffolding
                ├──> Step 3: Multica Agent Creation
                ├──> Step 4: Auriga Routing Config
                ├──> Step 5: Gods Metadata Update
                └──> Step 6: Consus Registration
                │
                v
┌───────────────────────────────────────────────────────────────┐
│                    Integration Layer                          │
│              (src/integrations/)                              │
│                                                               │
│  - github.ts      → GitHub API client                         │
│  - multica.ts     → Multica agent-create API                  │
│  - auriga.ts      → Auriga config writer                      │
│  - metadata.ts    → Gods/plugins YAML manager                 │
│  - consus.ts      → Consus knowledge graph API                │
└───────────────────────────────────────────────────────────────┘
```

## Data Model

### Provision Request
```typescript
interface ProvisionRequest {
  name: string;                  // God/plugin name (kebab-case)
  domain: string;                // Domain area (e.g., "provisioning")
  ticketArea: string;            // Auriga ticket area (e.g., "vulcan")
  description: string;           // Human-readable description
  skeleton: 'standalone-plugin'; // Template type (only one in v1)
  toolAccess?: string[];         // Optional tool access for agent
}
```

### Provision Result
```typescript
interface ProvisionResult {
  success: boolean;
  steps: StepResult[];
  rollback?: RollbackResult;
  elapsed: number; // milliseconds
}

interface StepResult {
  step: string;
  status: 'success' | 'failed' | 'skipped' | 'rolled_back';
  output?: any;
  error?: Error;
  timestamp: string;
}
```

### Hard-Lock Binding
```typescript
interface Binding {
  ticketArea: string;  // "vulcan"
  repo: string;        // "mdostal/vulcan"
  agent: string;       // "vulcan-agent"
  route: string;       // Auriga route path
  metadata: string;    // pantheon.gods.yaml or plugins.manifest.yaml
  consus: string;      // Consus entity ID
}
```

## Provisioning Pipeline

### Execution Order (Success Path)

1. **Validate Input**
   - Check god/plugin name format (kebab-case, no special chars)
   - Check GitHub credentials available
   - Check Multica API reachable
   - Preflight check: does god already exist?

2. **Create GitHub Repo**
   - Call GitHub API: `POST /user/repos` or `/orgs/{org}/repos`
   - Set repo name: `{name}`
   - Set description from ProvisionRequest
   - Initialize with README.md
   - **Rollback:** Delete repo via `DELETE /repos/{owner}/{repo}`

3. **Scaffold Skeleton**
   - Clone template from `templates/standalone-plugin/`
   - Replace placeholders: `{{NAME}}`, `{{DOMAIN}}`, `{{DESCRIPTION}}`
   - Commit scaffolded files to repo
   - **Rollback:** Delete repo (handled by step 2 rollback)

4. **Create Multica Agent**
   - Call Multica API: `POST /agents`
   - Payload: `{name, domain, alignment, memory_path, tool_access}`
   - Store agent ID in state
   - **Rollback:** `DELETE /agents/{id}` (if supported) OR flag as orphaned

5. **Write Auriga Routing Config**
   - Load existing Auriga config from known path
   - Add routing rule: `{ticketArea} → {repo}`
   - Write back to file
   - **Rollback:** Remove added rule, restore original config

6. **Update Gods Metadata**
   - Load `pantheon.gods.yaml` or `plugins.manifest.yaml`
   - Add entry: `{name, repo, agent, domain, status: active}`
   - Write back to file
   - **Rollback:** Remove added entry, restore original YAML

7. **Register in Consus**
   - Call Consus API: `POST /knowledge-graph/entities`
   - Payload: `{type: 'god', name, attributes: {repo, agent, domain}}`
   - **Rollback:** `DELETE /knowledge-graph/entities/{id}`

8. **Finalize**
   - Log complete provisioning state
   - Write binding to local state file (`.vulcan/state/{name}.json`)
   - Output success message with next steps

### Rollback Strategy

**Rollback Trigger:** Any step fails with non-recoverable error.

**Rollback Order:** Reverse of execution order (step 7 → 6 → 5 → 4 → 3 → 2).

**Rollback Granularity:** Per-step. If step 4 fails, rollback steps 3, 2 (skip steps 5-7 since they didn't run).

**Rollback Failures:** If rollback step fails, log error but continue rolling back other steps. Final state may be partially rolled back (better than fully orphaned).

**Orphan Detection:** `vulcan drift-check` identifies resources that exist but lack bindings (e.g., agent exists but no routing config).

## API Contracts

### GitHub API
- **Create Repo:** `POST /user/repos` → `{name, description, private: false, auto_init: true}`
- **Delete Repo:** `DELETE /repos/{owner}/{repo}` (requires confirmation in CLI)
- **Commit Files:** `PUT /repos/{owner}/{repo}/contents/{path}` (via Octokit)

### Multica API
- **Create Agent:** `POST /agents` → `{name, domain, alignment, memory_path, tool_access}`
- **Delete Agent:** `DELETE /agents/{id}` (if supported; may be unimplemented)
- **List Agents:** `GET /agents` (for verification)

### Auriga Routing
- **Config File:** `~/.auriga/routing.yaml` (or path from env var `AURIGA_CONFIG`)
- **Format:**
  ```yaml
  routes:
    - area: vulcan
      repo: mdostal/vulcan
      agent: vulcan-agent
  ```
- **Write Strategy:** Read → append → write (atomic file replace)

### Gods Metadata
- **File:** `~/.pantheon/gods.yaml` or detected from env `PANTHEON_METADATA`
- **Format:**
  ```yaml
  gods:
    - name: vulcan
      repo: mdostal/vulcan
      agent: vulcan-agent
      domain: provisioning
      status: active
  ```
- **Write Strategy:** Parse YAML → append entry → stringify → write

### Consus Knowledge Graph
- **Create Entity:** `POST /knowledge-graph/entities` → `{type, name, attributes, relationships}`
- **Delete Entity:** `DELETE /knowledge-graph/entities/{id}`
- **Query Entity:** `GET /knowledge-graph/entities?name={name}`

## Configuration

### User Config (`.vulcanrc`)
```json
{
  "github": {
    "org": "mdostal",
    "token": "${GITHUB_TOKEN}"
  },
  "multica": {
    "apiUrl": "http://localhost:8080",
    "apiKey": "${MULTICA_API_KEY}"
  },
  "auriga": {
    "configPath": "~/.auriga/routing.yaml"
  },
  "pantheon": {
    "metadataPath": "~/.pantheon/gods.yaml"
  },
  "consus": {
    "apiUrl": "http://localhost:9090",
    "apiKey": "${CONSUS_API_KEY}"
  },
  "skeleton": "standalone-plugin"
}
```

### Environment Variables
- `GITHUB_TOKEN` — GitHub personal access token (required)
- `MULTICA_API_KEY` — Multica API key (required)
- `CONSUS_API_KEY` — Consus API key (required)
- `VULCAN_LOG_LEVEL` — Logging level (debug, info, warn, error)
- `VULCAN_STATE_DIR` — Where to store local state (default: `.vulcan/state`)

## Error Handling

### Error Categories

1. **Validation Errors** (user input)
   - Invalid god name format
   - Missing required config
   - Action: Exit with helpful message, no rollback needed

2. **Integration Errors** (external API failures)
   - GitHub API rate limit
   - Multica agent creation timeout
   - Action: Retry once, then rollback if still failing

3. **State Errors** (file system issues)
   - Cannot write Auriga config (permissions)
   - Cannot parse gods metadata YAML (corrupt file)
   - Action: Rollback, then exit with error

4. **Rollback Errors** (cleanup failures)
   - Cannot delete GitHub repo (maybe already deleted manually)
   - Cannot remove Consus entry (API down)
   - Action: Log error, continue rollback, flag as "partially rolled back"

### Retry Strategy
- **GitHub API:** Retry once on 5xx, respect rate limits (429)
- **Multica API:** Retry once on timeout or 5xx
- **File writes:** No retry (fail fast, rollback)

## Security

### Credentials
- Never log API keys or tokens
- Load from environment variables or secure config (not committed to git)
- Support credential rotation (no hardcoded keys)

### GitHub Permissions
- Requires: `repo` scope (create/delete repos)
- Minimum privilege: create repos in user namespace or specified org

### Consus/Multica Permissions
- Requires: agent-create permission (Multica)
- Requires: knowledge-graph-write permission (Consus)

## Deployment

### Installation
```bash
npm install -g vulcan
# OR
npx vulcan provision <name>
```

### Updates
```bash
npm update -g vulcan
```

### Compatibility
- Node.js 20.x (LTS) required
- Works on macOS, Linux, Windows (via WSL)

## Open Questions & Decisions

### Q: Rollback orphaned agents?
**Decision:** If Multica supports `DELETE /agents/{id}`, use it. Otherwise, log as orphaned and provide `vulcan cleanup-orphans` command.

### Q: Support existing repos?
**Decision:** v1 requires clean slate. v2 will add "adopt-in-place" mode.

### Q: Naming conflicts?
**Decision:** Fail with clear error. User must choose different name or delete existing repo manually.

### Q: Multi-tenant support?
**Decision:** v1 hardcodes `mdostal/*` namespace. v2 will parameterize via config.

## Alternatives Considered

### Alternative 1: Bash script instead of TypeScript
- **Pros:** Simpler, no build step
- **Cons:** Poor error handling, hard to test, no type safety for APIs
- **Decision:** Rejected — TypeScript's type safety crucial for API contracts

### Alternative 2: Monolithic provision script instead of step-based pipeline
- **Pros:** Simpler orchestration
- **Cons:** No granular rollback, hard to debug partial failures
- **Decision:** Rejected — rollback requires step isolation

### Alternative 3: Terraform-like declarative config
- **Pros:** Declarative state management
- **Cons:** Overkill for v1, slower iteration
- **Decision:** Deferred to v2+ if needed

## Next Steps

1. **Scaffold repo:** Initialize mdostal/vulcan with skeleton
2. **Implement core:** Orchestrator + integration layer
3. **Add tests:** Unit tests for each integration, E2E for full pipeline
4. **Documentation:** CLI usage, config reference, troubleshooting guide
5. **Dogfood:** Use Vulcan to provision next new god/plugin
