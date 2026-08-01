# Vulcan — North Star (Builder god)

## Mission

Be the Pantheon's **Builder**: stand up and maintain repos + workspaces so the system can grow
without a human doing the manual setup ritual each time.

## What it automates (the manual ritual today)

1. Pull down / create the target repo (at the canonical `~/Documents/work/dostal/code`).
2. `/hive:kickoff` — shape the repo's north star / project profile.
3. `/hive:multica-init --server-url http://127.0.0.1:8090` — clean workspace + agents on OUR substrate.
4. Wire in the hive/workspace (plugin-hive installed, board bound, runtimes attached).
5. Register the repo in the meta repo manifest (`Dostal-Pantheon-Hive-v1/repos.yaml`).
6. Maintain: keep it healthy, re-provision on a new node/machine, tear down cleanly.

## Fit

The orchestrator **only routes/hands off**; Vulcan **does the setup**. Chain:
`Orchestrator → Vulcan (provision) → repo swarm (kickoff→plan→execute→…)`.

## Contract (swappable, like every Pantheon plugin)

A `BuilderContract`: `provision(repo, target) · wire_workspace() · register_in_meta() · maintain() · teardown()`.
Vulcan is our default implementation; it can be swapped like Auriga (orchestrator) or Hellsing (zombie-killer).

## Discipline

named → interfaced → FULL TDD → locked, before moving up. No GHA (local CI). Rogue-overwrite guardrails.
