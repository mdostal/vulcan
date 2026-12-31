# Product Requirements Document: Vulcan

**Version:** 1.0  
**Date:** 2026-07-27  
**Status:** Draft

## Overview

Vulcan is a provisioning framework for the pantheon ecosystem that creates deterministic, hard-locked bindings between gods/plugins and their infrastructure (repos, agents, routing, metadata).

## Requirements

### REQ-1: Atomic Provisioning Flow

**Description:** Provision a complete god/plugin in a single atomic operation.

**User Value:** Eliminates manual multi-system wiring and prevents partial/incomplete provisioning.

**Acceptance Criteria:**

```gherkin
Given a god/plugin name and configuration
When I run `vulcan provision <name>`
Then the following occur atomically:
  - GitHub repo created at mdostal/<name>
  - Standalone-plugin skeleton scaffolded
  - Multica agent created via agent-create API
  - Auriga routing config written
  - Gods/plugins metadata updated
  - Consus knowledge graph entry registered
And if ANY step fails, ALL changes are rolled back
And the command exits with clear error indicating which step failed
```

### REQ-2: Standalone-Plugin Skeleton

**Description:** Scaffold a self-contained plugin structure with own memory, config, and plug-and-play interfaces.

**User Value:** New plugins follow consistent structure and can be developed independently.

**Acceptance Criteria:**

```gherkin
Given a provisioned god/plugin repo
When I inspect the scaffolded structure
Then it contains:
  - package.json with plugin metadata
  - src/ directory with index entry point
  - memory/ directory for plugin-specific memory
  - config/ directory for plugin-specific config
  - README.md with quickstart instructions
  - .gitignore with Node/TypeScript defaults
  - tsconfig.json aligned with pantheon standards
And the skeleton compiles without errors
And all paths use relative references (portable)
```

### REQ-3: Hard-Lock Routing

**Description:** Create deterministic binding between ticket areas, repos, agents, and routes.

**User Value:** Eliminates "story built in wrong repo" bugs by enforcing routing at provision time.

**Acceptance Criteria:**

```gherkin
Given a provisioned god/plugin
When I query the routing configuration
Then I see:
  - Ticket area → repo mapping in Auriga config
  - Repo → agent binding in Multica registry
  - Agent → route mapping in gods metadata
And when a story targets this god's ticket area
Then it MUST dispatch to the bound repo/agent
And attempting to dispatch to a different repo/agent fails with error
```

### REQ-4: Idempotent Re-Provisioning

**Description:** Running provision command multiple times is safe and corrects drift.

**User Value:** Drift correction without manual intervention; safe to re-run after partial failures.

**Acceptance Criteria:**

```gherkin
Given a god/plugin that is already fully provisioned
When I run `vulcan provision <name>` again
Then the command:
  - Detects existing repo and skips creation
  - Detects existing agent and skips creation
  - Updates routing config if changed
  - Updates metadata if changed
  - Completes successfully with "Already provisioned, verified bindings"
And no duplicate entries are created
And existing state is preserved
```

### REQ-5: Rollback on Failure

**Description:** If provisioning fails partway, all changes are rolled back.

**User Value:** Prevents orphaned resources (repo exists but no agent, etc.).

**Acceptance Criteria:**

```gherkin
Given provisioning fails after creating repo but before creating agent
When the rollback executes
Then:
  - The created repo is deleted from GitHub
  - No routing config is written
  - No metadata entries are created
  - No Consus entries are created
And the system is in the same state as before provision started
And the error message indicates which step failed and why
```

### REQ-6: Integration with Multica Agent API

**Description:** Create aligned Multica agent via agent-create API.

**User Value:** Agent is ready to receive work immediately after provisioning.

**Acceptance Criteria:**

```gherkin
Given a god/plugin name and domain
When provisioning creates the Multica agent
Then the agent:
  - Is registered in Multica's agent registry
  - Has alignment constraints matching the god's domain
  - Has memory path pointing to the god's repo memory/
  - Has tool access configured per god's requirements
And the agent can be invoked via `multica invoke <agent-name>`
```

### REQ-7: Integration with Auriga Routing

**Description:** Write routing configuration so Auriga routes stories to the correct repo.

**User Value:** Stories automatically land in the right repo based on ticket area.

**Acceptance Criteria:**

```gherkin
Given a provisioned god/plugin with ticket area "vulcan"
When Auriga evaluates a story tagged "area:vulcan"
Then Auriga routes to the bound repo (mdostal/vulcan)
And the routing config is in the correct format for Auriga to parse
And routing config includes fallback behavior (if area unmatched)
```

### REQ-8: Integration with Gods Metadata

**Description:** Update pantheon.gods.yaml or plugins.manifest.yaml with new god/plugin entry.

**User Value:** God/plugin is discoverable by ecosystem tooling and documentation.

**Acceptance Criteria:**

```gherkin
Given a provisioned god named "vulcan"
When I inspect pantheon.gods.yaml
Then it contains an entry:
  - name: vulcan
  - repo: mdostal/vulcan
  - agent: vulcan-agent
  - domain: provisioning
  - status: active
And the entry is valid YAML
And the file is formatted consistently with existing entries
```

### REQ-9: Integration with Consus Knowledge Graph

**Description:** Register god/plugin in Consus knowledge home.

**User Value:** God/plugin metadata is available for cross-project queries and meta-team analysis.

**Acceptance Criteria:**

```gherkin
Given a provisioned god/plugin
When I query Consus for the god's entry
Then it returns:
  - Entity: god/<name>
  - Attributes: repo, agent, domain, ticket_area
  - Relationships: part_of pantheon, uses Multica, routes_via Auriga
And the entry is in the Consus knowledge graph schema
```

### REQ-10: Drift Detection

**Description:** Identify when existing repos are out of sync with expected provisioning state.

**User Value:** Surface config drift before it causes bugs.

**Acceptance Criteria:**

```gherkin
Given a god/plugin that was manually modified after provisioning
When I run `vulcan drift-check <name>`
Then the command reports:
  - Repo exists: yes/no
  - Agent exists: yes/no
  - Routing config present: yes/no
  - Metadata entry present: yes/no
  - Consus entry present: yes/no
And for each missing/mismatched component, shows expected vs actual state
And exits with non-zero if drift detected
```

### REQ-11: Verification Command

**Description:** Verify all bindings are correct for an existing god/plugin.

**User Value:** Confidence that provisioning is complete and correct.

**Acceptance Criteria:**

```gherkin
Given a provisioned god/plugin
When I run `vulcan verify <name>`
Then the command checks:
  - GitHub repo exists and is accessible
  - Multica agent exists and is aligned
  - Auriga routing config routes to correct repo
  - Gods metadata entry is present and valid
  - Consus knowledge graph entry is present
And outputs "✓ All bindings verified" if all checks pass
And outputs specific failures if any check fails
And exits with zero if all pass, non-zero if any fail
```

## Non-Functional Requirements

### NFR-1: Performance
- Provisioning completes in <2 minutes per god/plugin
- Drift-check completes in <10 seconds
- Verification completes in <5 seconds

### NFR-2: Error Handling
- All errors include actionable messages (not just stack traces)
- Rollback failures are logged but don't block user notification
- Network timeouts have clear retry guidance

### NFR-3: Idempotency
- All operations are safe to re-run
- Re-running preserves existing state unless explicitly changed

### NFR-4: Auditability
- All provisioning operations are logged with timestamps
- Logs include: what was created, when, by whom, with what config
- Logs are machine-readable (JSON) for meta-team analysis

## Out of Scope (v1)

- Auto-repair for drift (detection only)
- Bulk re-provisioning of existing gods
- Custom skeleton templates (only standalone-plugin)
- Web UI (CLI only)
- Multi-repo gods (1:1 only)
- Secret provisioning (delegated to Portunus)
- CI/CD pipeline setup (separate concern)

## Dependencies

- GitHub API access (create repos, manage teams)
- Multica agent-create API (provision aligned agents)
- Auriga routing config format (write-compatible)
- Gods/plugins metadata schema (pantheon.gods.yaml format)
- Consus knowledge graph API (write entries)

## Open Questions

1. **Rollback partial failures:** If agent creation succeeds but routing config write fails, do we delete the agent or leave orphaned?
2. **Existing repos:** Should Vulcan support "adopt-in-place" for manually created repos, or require clean slate?
3. **Naming conflicts:** What if god name already exists in GitHub? Fail, or support suffix/namespace?
4. **Multi-tenant:** Should Vulcan support provisioning for different GitHub orgs/users, or hardcode mdostal/*?

## Acceptance

This PRD is approved when:
- All P0 requirements have acceptance criteria
- Architecture design addresses all integration points
- Rollback strategy is defined for each integration point
