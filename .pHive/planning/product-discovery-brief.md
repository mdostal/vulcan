# Product Discovery Brief: Vulcan

**Date:** 2026-07-27  
**Type:** Framework / Developer Tool  
**Status:** Greenfield

## Problem Space

New gods/plugins/tools in the pantheon ecosystem have no deterministic "place to land and build." Currently:
- Repos are picked ad-hoc
- Multica agents, Auriga routing, and gods metadata are wired manually (or not at all)
- Stories drift and build in the wrong repo ("story built in wrong repo" bug class)
- No single component guarantees each unit of work has a correct, pre-wired home

**Root cause:** Missing provisioning layer that creates and binds the complete context (repo + agent + routing + metadata) atomically.

## Target Users

**Primary Persona:** Pantheon developers creating new gods/plugins/tools
- Need: Deterministic scaffolding that ensures new work lands in the right place
- Pain: Manual wiring across 4+ systems (repo, Multica, Auriga, metadata) is error-prone
- Workflow: Create new capability → scaffold skeleton → wire integrations → register in ecosystem

**Secondary Persona:** Meta-team members managing cross-project infrastructure
- Need: Consistent provisioning across all gods/plugins
- Pain: Drift in how different components are structured and wired
- Workflow: Audit ecosystem consistency, ensure all components follow the same patterns

## Competitive Landscape

**Existing Solutions:**
- **Manual scaffolding:** Current state — create repo manually, copy skeleton from another project, wire configs by hand
- **Cookiecutter / Yeoman:** Generic project templating tools — don't understand the pantheon-specific wiring (Multica agents, Auriga routing, gods metadata)
- **GitHub Templates:** Repo-level only — no agent/routing/metadata binding

**Why existing tools don't solve this:**
- No pantheon-specific knowledge (Multica agent creation, Auriga routing config, gods metadata)
- No hard-lock enforcement between ticket areas and repos
- No idempotent re-provisioning for drift correction

## Differentiators

1. **Hard-lock routing:** Deterministic binding of {ticket area ↔ repo ↔ agent ↔ route} — prevents "wrong repo" bugs
2. **Pantheon-native:** Understands Multica agents, Auriga routing, gods metadata, Consus knowledge
3. **Idempotent:** Can be re-run to correct drift without breaking existing state
4. **Standalone-first:** Scaffolds standalone-plugin skeletons (own memory/config, plug-and-play)
5. **OSS-ready:** Generic/dynamic core → filled with pantheon-specific provisioning → opened to public

## Success Metrics

**Primary:**
- Zero "story built in wrong repo" bugs after Vulcan adoption
- 100% of new gods/plugins provisioned through Vulcan (no manual repo creation)

**Secondary:**
- Provisioning time: <2 minutes from "create new god" to "ready to build first story"
- Re-provisioning (drift correction) is idempotent with zero manual intervention

**Qualitative:**
- New pantheon developers can create gods without needing to understand Multica/Auriga/Consus internals
- Meta-team can audit ecosystem consistency by checking Vulcan provisioning state

## MVP Boundaries (v1 Scope)

**P0 (Must Have for v1):**
- Provision flow: create repo → scaffold standalone-plugin skeleton → create Multica agent → write Auriga routing config → update gods metadata → register in Consus
- Hard-lock enforcement: verify story dispatches only to bound repo/agent
- Idempotent re-run: safe to run multiple times without breaking state
- Integration with: Auriga (router config), Multica (agent-create API), gods/plugins metadata, Consus (knowledge home)

**P1 (Should Have for v1):**
- Drift detection: identify when existing repos are out of sync with expected provisioning state
- Verification command: check that all bindings are correct for an existing god/plugin

**P2 (Nice to Have, Defer to v2):**
- Auto-repair: automatically fix drift when detected
- Bulk re-provisioning: apply Vulcan standards to all existing gods retroactively
- Custom skeleton templates beyond standalone-plugin default
- Web UI for provisioning (CLI-first for v1)

**Out of Scope (Explicitly NOT in v1):**
- CI/CD pipeline management (not a build/test/deploy system)
- Secrets management (that's Portunus)
- Routing execution (that's Auriga — Vulcan WRITES config, doesn't route)

## Technical Constraints

**Integration Points (Hard Requirements):**
- Must create GitHub repos via GitHub API (target: mdostal/* namespace)
- Must call Multica agent-create API to provision aligned agents
- Must write Auriga routing config to correct location
- Must update gods/plugins metadata files (pantheon.gods.yaml / plugins.manifest.yaml)
- Must register in Consus knowledge graph

**Platform:**
- CLI-first (Node.js / TypeScript likely, aligned with existing tooling)
- Idempotent operations (safe to re-run)
- Works with existing pantheon infrastructure (no new runtime dependencies)

**Non-Functional:**
- Fast provisioning (<2 min per god/plugin)
- Clear error messages when provisioning fails partway
- Rollback capability if provisioning fails (don't leave half-wired state)

## Open Questions

1. **Rollback strategy:** If Multica agent creation succeeds but Auriga config write fails, do we delete the agent or leave it orphaned?
2. **Existing repos:** How does Vulcan handle repos that already exist but aren't fully wired? Adopt-in-place or require clean slate?
3. **Skeleton customization:** Should v1 support custom skeletons or only the standalone-plugin default?
4. **Naming conflicts:** What happens if a god name is already taken in GitHub?
5. **Multi-repo gods:** Some gods might need multiple repos (e.g., frontend + backend) — does Vulcan handle 1:N provisioning or only 1:1?

## Key Decisions (from Discovery)

- **Target repo:** mdostal/vulcan (already exists) — build dynamic/generic core first, then add pantheon-specific provisioning
- **Public OSS:** Start internal, open to public as we generalize
- **Hard-lock is the killer feature:** Deterministic routing prevents the "wrong repo" bug class
- **Framework, not service:** Vulcan is a CLI tool / library, not a running service

## Next Steps

1. **Product Brief:** Synthesize this discovery into a concise brief
2. **PRD:** Expand P0/P1 features into detailed requirements with acceptance criteria
3. **Architecture:** Design the provisioning pipeline, integration contracts, and rollback strategy
4. **Epics & Stories:** Decompose into implementable units via /plugin-hive:plan
