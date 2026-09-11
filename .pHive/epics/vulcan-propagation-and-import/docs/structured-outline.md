# Structured Outline: vulcan-propagation-and-import

## 1. Summary

Vulcan splits into two layers: a **standalone bootstrap** (works on any repo —
naming via dispatched Consus decision, branding via dispatched brand-system run,
`dev`/`main` CI/CD convention, a vision scaffold) and an optional **Pantheon
integration** layer (propagation into pantheon-v2's `gods.yaml`, Multica
projects, Mnemosyne scopes, a dispatchable build agent). A new `vulcan import
<owner/repo>` command reuses the same idempotent `probeState`/`planProvision`
gap-detection to bring existing repos to the same end state safely.

## 2. Approach detail (per layer)

### Layer 1 — Execution primitives (`lib/exec.mjs`)

`runHttp(method, url, { headers, body, timeoutMs })` — a `fetch`-based wrapper
returning the same `{ code, stdout, stderr }` shape as `run()` so callers don't
need a second error-handling convention. `code` is the HTTP status on success,
`1` on network/timeout failure with the error message in `stderr`. No retry
logic beyond what individual callers add — this is a thin primitive, not a
client library.

### Layer 2 — Dispatch-and-defer (shared)

`dispatchAndDefer({ taskBrief, decisionSpec })`:
1. `multica issue create` (shells out via existing `run()`) with `taskBrief`,
   assigned to a naming/branding-capable agent.
2. `runHttp('POST', CONSUS_URL + '/api/decisions', decisionSpec)` to file the
   real decision (`decision_type: choose`, options populated once the dispatched
   task returns — MVP writes the decision with placeholder options and a
   `pending_task_id` field; a follow-up poll/webhook to fill in real options is
   explicitly deferred, see Risk Registry R-3).
3. Returns `{ ok, decisionId, decisionUrl, taskId }`.

### Layer 3 — Standalone bootstrap steps (`lib/provision.mjs`)

- `resolve-name` — if `--name` absent, calls `dispatchAndDefer`, blocks
  `create-github-repo` until a name is supplied (re-invocation with `--name`,
  not polling — MVP scope, see Risk Registry R-3).
- `seed-dev-branch` — same clone→branch→commit→push shape as
  `seed-default-branch`, one branch over (`dev` off `main`).
- `configure-branch-policy` — `gh api repos/:owner/:repo -X PATCH
  -f allow_rebase_merge=false -f allow_squash_merge=false
  -f allow_merge_commit=true -f delete_branch_on_merge=false`, plus a minimal
  `.github/workflows/` scaffold recording the convention as code.
- `setup-branding` — dispatches `/plugin-hive:brand-system` as a task via the
  same `dispatchAndDefer` primitive (brief = the brand-system skill's expected
  input shape), decision = the resulting `concept_directions`.
- `setup-vision` — writes a placeholder `.pHive/project-profile.yaml` with an
  empty/pending `north_star` block matching the real kickoff schema. No
  content authored by Vulcan itself.
- `vulcan kickoff` (new CLI command, not a provision step) — runs
  `/hive:kickoff`'s Phase 3b north-star questions interactively against the
  freshly-provisioned repo.

### Layer 4 — Pantheon integration steps (`--pantheon-home`-gated)

- `link-pantheon-repos` — local filesystem symlink into
  `PANTHEON_REPOS_DIR`.
- `register-gods-yaml` — **per operator decision: opens a real PR** against
  pantheon-v2 (branch `vulcan/register-<repo>`, commit the `gods.yaml` patch,
  push, `gh pr create --repo <pantheon-v2-slug>`). This is a materially bigger
  story than a local file write — it is pantheon-v2's own established
  cross-repo-change shape reused, not invented fresh.
- `create-multica-project` — `multica project create --workspace <profile>`,
  extends `provision()`'s existing `profile` option with an explicit
  `--workspace` flag (future-proofs for the still-open pant-124 outcome per
  grill Finding 2).
- `register-mnemosyne-scope` — `runHttp('POST', MNEMOSYNE_URL + '/lanes',
  {name, collection})`.
- `create-dispatch-agent` — `multica agent create`, instructions derived by
  reading a live reference agent (`multica agent get auriga-build`) rather
  than hardcoding a template.

### Layer 5 — Vulcan's own memory

Extends the existing flat-file meta-manifest (`Dostal-Pantheon-Hive-v1/repos.yaml`)
with a per-item status map (one entry per checklist item across layers 3+4:
`done | missing | pending-decision`). `probeState()` reads this map; every new
step's gap-detection routes through it the same way v1's original 5 steps did.

### Layer 6 — CLI surface (`bin/vulcan.mjs`)

10 new independent subcommands (one per checklist item), `vulcan import
<owner/repo>`, `vulcan kickoff`, and new flags: `--pantheon-home`,
`--workspace`, `--verify-only`, `--name`.

### Import mode

`vulcan import <owner/repo>` reuses the extended `probeState`/`planProvision`
(layer 5 coverage across all 10 new items) with import-specific defaults:
`--no-seed`/`--no-seed-dev` (existing repos already have real branches —
seeding is actively wrong) and `--verify-only` (a JSON report of what's
missing/misconfigured, written to a file, before any mutation).

## 3. File manifest

| File | Change |
|---|---|
| `lib/exec.mjs` | add `runHttp()` |
| `lib/dispatch.mjs` (new) | `dispatchAndDefer()` |
| `lib/provision.mjs` | add 10 new steps to the step switch; extend `planProvision()`/`probeState()` for layers 3+4 + layer 5 status map |
| `lib/meta-manifest.mjs` (new, extracted from inline logic in `provision.mjs`) | per-item status read/write helpers |
| `bin/vulcan.mjs` | 10 new subcommands + `import` + `kickoff` + new flags |
| `test/exec.test.mjs` (new) | `runHttp()` unit tests (fake fetch injection) |
| `test/dispatch.test.mjs` (new) | `dispatchAndDefer()` unit tests |
| `test/provision.test.mjs` | extend for all new steps + import mode |
| `test/provision.e2e.test.mjs` | extend for full standalone + Pantheon flow against fakes |
| `docs/*.md` | document new subcommands and the standalone/Pantheon split |

## 4. Risk Registry

| ID | Risk | Severity | Mitigation |
|---|---|---|---|
| R-1 | Cross-repo PR to pantheon-v2 requires real `gh` auth scoped to that repo, distinct from `mdostal/vulcan`'s own auth context | medium | Reuse existing `gh` ambient auth (same pattern as v1); document the requirement; fail with a clear error naming the missing scope rather than a cryptic `gh` error |
| R-2 | `configure-branch-policy`'s GitHub Settings API changes are real, live, and visible on the actual repo the moment a story's integrate step or a manual `vulcan configure-branch-policy` run executes it against a real repo | medium | Story implementation covers this with injected-fake `run()` in tests only; no live invocation happens during epic implementation. Real invocation against `mdostal/vulcan` itself is a deliberate, separate, later action requiring explicit operator confirmation, not something `/execute` triggers automatically |
| R-3 | `resolve-name`/`setup-branding`'s Consus decision is filed with placeholder options until the dispatched Multica task completes — no poll/webhook loop exists yet to fill them in | medium | Explicitly scoped as MVP-deferred (documented above); `create-github-repo` blocks on re-invocation with `--name`, not on polling; a follow-up story can add polling later |
| R-4 | Duplicate propagation — `import` mode re-registering an already-`register-gods-yaml`'d repo, or double-creating a Multica project | high | `probeState()`-style idempotent gap-detection (layer 5) is mandatory for every layer 3/4 step, not optional; each story's acceptance criteria include an idempotent-rerun test |
| R-5 | Mnemosyne's `POST /lanes` API is young/may change shape | low | `runHttp()` isolates the raw call; a schema-validation failure surfaces a clear error rather than crashing silently |
| R-6 | `--workspace`/`--tenant` parameter added now may not match pant-124's eventual resolution | low | Scoped as "add the flag, don't over-design its semantics" per design discussion §4; revisit if pant-124 resolves to something incompatible |

## 5. Elicitation

**Q1: Should `resolve-name`/`setup-branding` poll Consus for the verdict, or require the operator to re-invoke with the resolved value?**
A: Re-invocation (`vulcan provision --name <chosen>`). Polling is deferred (R-3) — it's a real, separate capability (async wait-loop with timeout/cancellation semantics) that shouldn't gate this epic's core scope.

**Q2: Does `register-gods-yaml` commit directly, open a PR, or write-and-defer?**
A: Opens a real PR against pantheon-v2 (operator's explicit choice this session). This makes it the epic's single largest story — full branch/push/PR flow against a second repo, not a local file write.

**Q3: Is a `--workspace`/`--tenant` flag added now, ahead of pant-124's resolution?**
A: Yes — add the flag now (future-proofing), don't over-design its semantics beyond "an explicit override to the existing `profile` default."

**Q4: Flat-file meta-manifest or Mnemosyne-as-memory for Vulcan's own bookkeeping?**
A: Flat-file (extends v1's existing `repos.yaml`). Vulcan's own core bookkeeping must not have a hard runtime dependency on Mnemosyne's uptime, especially since Mnemosyne itself may be the thing being provisioned/checked.

**Q5: Do any of the 10 new checklist items make real, live external calls during story implementation/testing?**
A: No. Every new execution primitive (`runHttp`, `dispatchAndDefer`, the GitHub Settings PATCH, the cross-repo PR flow) is implemented and unit-tested against injected fakes, matching v1's established testing convention. Real invocation against production systems (a real Consus decision, a real pantheon-v2 PR, a real GitHub settings change on `mdostal/vulcan`) is a separate, deliberate, later action — not something this epic's `/execute` run triggers.

## 6. Scale confirmation

**Large** (confirmed, unchanged from design discussion §3): 10 new subcommands
across two architecturally-distinct layers, a new HTTP execution primitive, a
cross-repo PR flow, plus import-mode safety guards.
