# Design Discussion: Vulcan v1 Provisioning

**Epic**: vulcan-v1-provisioning  
**Date**: 2026-07-27  
**Scale**: LARGE (multi-system integration, 5 external APIs, rollback complexity)

## §0 Context

**Goal**: Build a deterministic, atomic provisioning system for pantheon gods/plugins that eliminates "story built in wrong repo" bugs via hard-locked routing.

**North Star** (from project profile):
- **Goal**: Eliminate 'story built in wrong repo' bugs via deterministic atomic provisioning
- **Audience**: Pantheon developers + meta-team
- **Scale**: Low frequency (~monthly), high reliability (zero orphaned resources)
- **Pain**: Manual multi-system wiring is error-prone; no binding enforcement
- **Success**: 100% Vulcan-provisioned gods, rollback always works
- **Avoid**: Over-engineering multi-tenant in v1, skipping rollback tests, hardcoding secrets

## §1 Proposed Approach

### Core Architecture

**Step-based orchestration pipeline** with per-step rollback:

```
validate → create-repo → scaffold → create-agent → write-routing → 
update-metadata → register-consus → finalize
```

Each step is isolated, idempotent, and reversible. Failure at any step triggers reverse-order rollback of completed steps.

**Key Components**:

1. **CLI Layer** (`src/cli/index.ts`) — Commander.js entry point for `provision`, `verify`, `drift-check`, `rollback` commands
2. **Orchestrator** (`src/orchestrator/index.ts`) — Coordinates pipeline, executes steps, handles rollback
3. **Integration Layer** (`src/integrations/`) — Five clients: GitHub, Multica, Auriga, metadata, Consus
4. **Config** (`.vulcanrc`) — User credentials, API endpoints, paths

### Integration Strategy

| System | Method | Rollback |
|--------|--------|----------|
| GitHub | Octokit SDK (`@octokit/rest`) | `DELETE /repos` |
| Multica | HTTP (`node-fetch`) | `DELETE /agents` if supported |
| Auriga | File write (YAML) | Remove rule, restore original |
| Metadata | File write (js-yaml) | Remove entry, restore original |
| Consus | HTTP (`node-fetch`) | `DELETE /entities` |

### Idempotency Design

**Detect-before-create pattern**:
- Check if repo exists → skip creation
- Check if agent exists → skip creation
- Update routing/metadata in place if changed
- Complete successfully even if fully provisioned

**State tracking**: Write binding to `.vulcan/state/{name}.json` on success

### Hard-Lock Mechanism

**Binding schema**:
```typescript
interface Binding {
  ticketArea: string;  // "vulcan"
  repo: string;        // "mdostal/vulcan"
  agent: string;       // "vulcan-agent"
  route: string;       // Auriga route path
  metadata: string;    // pantheon.gods.yaml entry
  consus: string;      // Consus entity ID
}
```

**Enforcement**: Auriga reads routing config → dispatches to bound repo only

## §2 Risks & Mitigations

### High Severity

**R1: Partial provisioning leaves orphaned resources**
- **Scenario**: Agent created, then routing write fails → orphaned agent
- **Mitigation**: Comprehensive rollback; `vulcan cleanup-orphans` command; state tracking
- **Residual**: If rollback itself fails, manual cleanup required (documented)

**R2: Secret leakage in logs or error messages**
- **Scenario**: API key appears in error stack trace
- **Mitigation**: Logging layer redacts all tokens; error messages never include credentials
- **Residual**: Operator must not `console.log(config)` during debugging

### Medium Severity

**R3: GitHub API rate limits block provisioning**
- **Scenario**: Creating multiple gods hits rate limit mid-batch
- **Mitigation**: Respect 429 responses; retry with backoff; batch provisioning pauses
- **Residual**: User must wait for rate limit reset

**R4: Config file corruption during write**
- **Scenario**: Power failure mid-write leaves Auriga config malformed
- **Mitigation**: Atomic file replace (write to temp, rename); backup before write
- **Residual**: Backup restore is manual if both corrupt

## §3 Dependencies

### External Systems (Hard Dependencies)
- GitHub API (repo creation)
- Multica API (agent provisioning)
- Auriga config file (routing)
- Gods metadata file (pantheon.gods.yaml)
- Consus API (knowledge graph)

### Credentials Required
- `GITHUB_TOKEN` with `repo` scope
- `MULTICA_API_KEY`
- `CONSUS_API_KEY`

### Optional Dependencies
- Existing Auriga installation (config path)
- Existing pantheon metadata (gods.yaml path)

## §4 Open Questions

### Q1: Multica agent deletion support?
**Context**: PRD assumes `DELETE /agents/{id}` exists for rollback  
**Options**:
- A: Multica supports DELETE → clean rollback
- B: Multica doesn't support DELETE → log orphan, provide cleanup command
**Recommendation**: Assume B (safer); implement cleanup command regardless

### Q2: Naming conflict resolution?
**Context**: What if `mdostal/vulcan` already exists?  
**Options**:
- A: Fail with clear error (v1 approach)
- B: Support suffix (`vulcan-2`)
- C: Adopt-in-place (complex, defer to v2)
**Recommendation**: A — fail fast, user resolves manually

### Q3: Skeleton customization?
**Context**: Only standalone-plugin in v1, or support custom templates?  
**Options**:
- A: Single template hardcoded (v1)
- B: Support custom templates from `~/.vulcan/templates/`
**Recommendation**: A — keep v1 simple, add template support in v2

### Q4: Multi-repo gods?
**Context**: Some gods may need frontend + backend repos  
**Options**:
- A: 1:1 only (v1)
- B: 1:N provisioning with parent/child binding
**Recommendation**: A — defer multi-repo to v2

## §5 Design Decisions

### D1: TypeScript over Bash
**Decision**: TypeScript + Node.js  
**Rationale**: API contracts require type safety; better error handling than Bash  
**Trade-off**: Build step required (tsc) vs Bash's no-build simplicity

### D2: Step-based pipeline over monolithic provision
**Decision**: Orchestrator executes isolated steps with individual rollback  
**Rationale**: Granular rollback on failure; easier to debug partial failures  
**Trade-off**: More complex orchestration vs simpler monolithic script

### D3: File-based config (Auriga, metadata) over dedicated APIs
**Decision**: Direct YAML manipulation for Auriga/metadata  
**Rationale**: No APIs exist; adding them is out of scope for v1  
**Trade-off**: Atomic file handling complexity vs API error handling

### D4: Hard-coded mdostal/* namespace
**Decision**: v1 only provisions to `mdostal/*` GitHub namespace  
**Rationale**: Avoid multi-tenant complexity; focus on core provisioning  
**Trade-off**: Less flexible vs faster iteration

### D5: CLI-first, no web UI
**Decision**: Node.js CLI only  
**Rationale**: Target users are developers comfortable with CLI  
**Trade-off**: Less accessible to non-technical users (not the audience)

## §6 Scale Assessment

**Complexity**: LARGE
- 5 external integrations (GitHub, Multica, Auriga, metadata, Consus)
- Rollback strategy across all 5 systems
- Security constraints (credential management, secret redaction)
- Idempotency requirements
- State tracking and verification

**Recommendation**: Full H/V planning + structured outline required