# Vulcan Vision

## Current State (v0.1.0)
Vulcan successfully acts as the provisioning layer for Pantheon. It handles the MVP of standing up new repos, branching, multica registration, and capability bootstrapping (skill installs).

## Goals
1. **Zero-Touch Swarm Scaling**: Completely remove the human element from bootstrapping new Pantheon projects.
2. **Capability Parity**: Ensure every repository is instantly wired with the specific tools, MCPs, and skills it requires to accomplish its build tasks.
3. **Idempotency**: All operations must be replayable without side-effect collisions.

## Long-term Vision
- **Automated Fleet Maintenance**: Vulcan will evolve from a pure provisioning tool to an active maintainer, routinely checking capability alignment and updating project structures as Pantheon conventions evolve.
- **Advanced State Management**: Tracking project topologies not just locally but synchronizing across distributed worker environments.

## Toggles, A/B, and Metrics
Currently, Vulcan executes linearly based on command-line flags.
As we introduce more complex provisioning strategies, we will adopt the standard Pantheon toggle guidelines:
- **Toggles**: Use environment-driven toggles for experimental provisioning paths (e.g., swapping standard clone with shallow clones).
- **A/B**: Compare provisioning performance/reliability across different strategies.
- **Metrics**: Track Time-To-Ready (TTR) for new repos, capability installation success rates, and CLI execution duration.