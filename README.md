# vulcan

**Vulcan** — the Pantheon's **Builder** god (Roman god of the forge; the Hephaestus
equivalent). Vulcan **provisions and maintains** the repos, workspaces, and
capabilities of the Pantheon as it grows, so the swarm expands without a human
doing the manual stand-up ritual each time.

```
Orchestrator (routes / hands off — never does)
   → Vulcan (provisions · wires · maintains repos + workspaces + capabilities)
      → that repo's own swarm (kickoff → plan → execute → review → test → ship)
```

New repo · new project · new node · new capability → Vulcan brings it online.

---

## Status: MVP implemented (v0.1.0)

Vulcan started as spec-only (README + north-star). This release ships a **runnable,
tested provisioning CLI**. Two surfaces:

| Surface                                           | State                                                         | Entry                                    |
| ------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------- |
| **Repo + workspace provisioning**                 | **implemented**                                               | `vulcan provision` · `verify` · `status` |
| **Capability management** (skills / tools / MCPs) | **skill install implemented; tools/MCP interface scaffolded** | `vulcan skill` · `vulcan mcp`            |

Dependency-free (Node ≥ 20, built-in test runner). All side effects funnel through an
injectable `run()` so the planner is unit-tested without touching git/gh/multica.

---

## Surface 1 — Repo + workspace provisioning

```
vulcan provision <owner/repo> [--public] [--no-seed] [--kickoff] [--description "..."] [--dry]
vulcan status    <owner/repo>          # observed state (exists? branch? checkout? registry? meta?)
vulcan verify    <owner/repo>          # smoke-test buildability: clone→branch→commit→push→PR→cleanup
```

`provision` is **idempotent** — it probes current state and runs only the missing
steps. The **key outcome** is a repo whose build stories actually land:

1. **GitHub repo exists** — `gh repo create <owner/repo> --private` if missing (right
   account: the `mdostal` gh login; right visibility flag).
2. **Default branch seeded** — an empty repo has no base branch, so agent PRs cannot
   open (this is exactly what blocked money-lab / PAN-6605). Vulcan seeds an initial
   `main` (a README, never feature code). `--no-seed` skips this for wiring-only runs.
3. **Local checkout** at the canonical code root
   `~/Documents/work/dostal/code/<repo>` — clone if absent, else fetch.
4. **Multica registry** — `multica --profile dostal repo add <ssh-url>` so the
   workspace knows the repo and `target_repo:` dispatch resolves.
5. **Meta manifest** — append the repo to `Dostal-Pantheon-Hive-v1/repos.yaml`.

### Hive wiring (`--kickoff`)

`/hive:kickoff` and `/hive:multica-init` are interactive Hive skills. `--kickoff`
records the intent; run them in the fresh checkout to finish project shaping:

```
cd ~/Documents/work/dostal/code/<repo>
# /hive:kickoff                  → north-star / project-profile
# /hive:multica-init --server-url http://127.0.0.1:8090   → clean workspace + agents
```

The deterministic wiring above (valid remote + default branch + registry + meta) is
what makes stories **land**; kickoff/multica-init shape the project on top of it.

---

## Surface 2 — Capability management (skills · tools · MCPs)

Vulcan also installs/updates the capabilities a repo or node needs (memory:
_vulcan-provisioner-capability-manager_).

```
vulcan skill install <src-dir> [--user] [--name X]   # copy a SKILL.md tree into .claude/skills
vulcan skill list [--user]
vulcan mcp add <name> <command> [args...] [--scope project|user]   # opt-in driver
```

- **skill install / list** — implemented (project or user scope).
- **mcp add** — command shape fixed + unit-tested (`claude mcp add …`); the driver is
  opt-in because MCP wiring is node/secret-sensitive (route secrets via Portunus, not
  the CLI).
- **tools** — interface scaffolded (same `run()` contract); driver deferred.

---

## The Auriga → Vulcan hook

The orchestrator only routes; Vulcan does the setup. When a routed story carries a
`target_repo:` that doesn't exist / isn't provisioned yet, Auriga calls Vulcan
**before** dispatch so the build has somewhere to land.

Vulcan exposes this as a plain callable — `vulcan provision <slug>` (or the
`ensureTargetRepo()` helper in `auriga/src/router/lib/vulcan-hook.mjs`). The router
change is a single guarded line in the todo-dispatch loop; see that file's header for
the exact insertion point. Kept separate so it composes with the router's other
passes without churn.

---

## Contract (swappable, like every Pantheon plugin)

`BuilderContract`: `provision(repo) · verify(repo) · status(repo) · installSkill() ·
addMcp() · maintain() · teardown()`. Vulcan is the default implementation; it can be
swapped like Auriga (orchestrator) or Hellsing (zombie-killer).

## Discipline

named → interfaced → TDD → locked. Plugin with a contract (swappable). Local CI per
PR (no GHA). Idempotent + rogue-overwrite-safe (never force-pushes, never seeds a repo
that already has a branch). Built beside the meta repo, fresh on `dostal@hive`.

## Develop

```
npm test          # node --test — planner + capability unit tests, no network
npm run status -- <owner/repo>
```
