# Vulcan Architecture

Vulcan acts as the provisioning layer of the Pantheon. While the Orchestrator (like Auriga) routes stories and handles task assignment, Vulcan creates the physical structure where those tasks take place.

## Component Flow

```mermaid
graph TD
    A[Orchestrator/Auriga] -->|1. Routes Story| B{Repo Exists?}
    B -- No --> C[Vulcan Provisioner]
    C -->|2. Creates GitHub Repo| D[GitHub API]
    C -->|3. Local Clone & Setup| E[Local Filesystem]
    C -->|4. Registers in Multica| F[Multica CLI]
    C -->|5. Updates Manifest| G[repos.yaml]
    B -- Yes --> H[Agent Execution]
    E --> H
    F --> H
```

## Capability Management

Vulcan is not just about repositories. It manages **capabilities** (Skills, Tools, MCPs) for each project.

```mermaid
graph LR
    V[Vulcan CLI] --> S[Skill Installer]
    V --> M[MCP Setup]
    S --> D[.claude/skills]
    M --> P[Portunus Routing]
```

## Separation of Concerns

1. **Planner**: Unit-tested logic that decides *what* needs to be done.
2. **Runner**: Injectable execution layer that handles side-effects (Git, GitHub CLI, Multica CLI, FS operations).

This ensures Vulcan itself is tested without touching actual network endpoints in standard test suites.