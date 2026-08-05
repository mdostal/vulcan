# Product Brief: Vulcan

**Project:** Vulcan — Provisioning God  
**Type:** Framework / Developer Tool  
**Target Repo:** mdostal/vulcan  
**Date:** 2026-07-27

## Problem

New gods/plugins/tools in the pantheon ecosystem are provisioned manually across 4+ systems, leading to:
- Ad-hoc repo creation with inconsistent structure
- Manual wiring of Multica agents, Auriga routing, and metadata
- "Story built in wrong repo" bug class — no deterministic binding between ticket areas and repos
- High friction for new developers creating gods/plugins

## Target Users

**Primary:** Pantheon developers creating new gods/plugins/tools  
**Secondary:** Meta-team managing cross-project infrastructure consistency

## Core Features

### P0 (v1 MVP)

1. **Atomic Provisioning Flow**
   - Create GitHub repo (mdostal/* namespace)
   - Scaffold standalone-plugin skeleton (own memory/config, plug-and-play)
   - Create Multica agent via agent-create API
   - Write Auriga routing config
   - Update gods/plugins metadata (pantheon.gods.yaml / plugins.manifest.yaml)
   - Register in Consus knowledge graph
   - All-or-nothing: rollback on partial failure

2. **Hard-Lock Routing**
   - Deterministic binding: {ticket area ↔ repo ↔ agent ↔ route}
   - Enforcement: verify story dispatch only to bound repo/agent
   - Prevention: eliminate "wrong repo" bug class

3. **Idempotent Re-Provisioning**
   - Safe to re-run without breaking existing state
   - Detect and skip already-provisioned components
   - Update-in-place for config drift

### P1 (v1 Nice-to-Have)

4. **Drift Detection**
   - Identify repos out of sync with expected provisioning state
   - Report missing bindings (agent exists but no routing config, etc.)

5. **Verification Command**
   - Check all bindings are correct for existing god/plugin
   - Validate: repo exists, agent exists, routing config present, metadata registered

### P2 (Defer to v2+)

- Auto-repair for detected drift
- Bulk re-provisioning for existing gods
- Custom skeleton templates beyond standalone-plugin
- Web UI (v1 is CLI-only)

## Success Metrics

**Primary:**
- Zero "wrong repo" bugs after Vulcan adoption
- 100% of new gods/plugins provisioned through Vulcan

**Secondary:**
- Provisioning time <2 minutes per god/plugin
- Idempotent re-run with zero manual intervention

## Scope Boundaries

**In Scope:**
- Provisioning: create repos, scaffold code, wire integrations, register metadata
- Hard-lock enforcement and verification
- Drift detection

**Out of Scope:**
- CI/CD pipelines (not a build/test/deploy system)
- Secrets management (that's Portunus)
- Routing execution (that's Auriga — Vulcan writes config only)

## Technical Approach

- **Platform:** Node.js/TypeScript CLI tool + library
- **Integrations:** GitHub API, Multica agent-create API, Auriga config files, gods/plugins metadata YAML, Consus knowledge graph
- **Philosophy:** Dynamic/generic core → filled with pantheon-specific logic → OSS-ready

## Next Steps

1. **PRD:** Expand features into detailed requirements with acceptance criteria
2. **Architecture:** Design provisioning pipeline, rollback strategy, integration contracts
3. **Implementation:** Decompose into epics and stories
