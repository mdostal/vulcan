# vulcan

**Vulcan** — the Pantheon's **Builder** god (Roman god of the forge; the Hephaestus equivalent).

## What Vulcan does
Vulcan **provisions and maintains** the repos and workspaces of the Pantheon as it grows.
It automates the manual stand-up ritual — the exact thing done by hand today:

```
pull down the repo → /hive:kickoff → /hive:multica-init → wire the hive/workspace
→ register it in the meta repo → keep it healthy
```

The **orchestrator hands off** to Vulcan ("set up repo X"); Vulcan builds and stands up the
running workspace, then hands it back. New repo · new project · new node → Vulcan brings it online.

## Where it sits
```
Orchestrator (routes / hands off — never does)
   → Vulcan (provisions · builds · maintains repos + workspaces)
      → that repo's own swarm (kickoff → plan → execute → review → test → ship)
```

Vulcan is the **meta-repo setup capability given a face** — it "comes in, sets up the Pantheon,
and stands up / maintains the other repos as we expand, grow the workspace, add projects."

## Discipline (same as the rest of the Pantheon)
named → interfaced → FULL TDD → locked. Plugin with a contract (swappable). Local CI per PR
(no GHA). Rogue-overwrite guardrails. Built on the **plugin-hive** spine.

_Lives beside the meta repo (`Dostal-Pantheon-Hive-v1`). Fresh on `dostal@hive`._
