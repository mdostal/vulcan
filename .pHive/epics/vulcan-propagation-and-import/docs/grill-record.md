---
round_number: 1
unresolved_count: 4
---

# Grill Record: vulcan-propagation-and-import

Adversarial review of `docs/design-discussion.md` + `docs/research-brief.md` against the real current code (`lib/provision.mjs`, `lib/exec.mjs`, `lib/capabilities.mjs`, `bin/vulcan.mjs`) and pantheon-v2's real integration points.

## Finding 1 — hidden assumption: `run()` cannot do what 3 of the 5 new steps need

**Description:** `lib/exec.mjs`'s `run(cmd, args, opts)` is a pure synchronous CLI-subprocess wrapper (`execFileSync`) — no HTTP, no JSON bodies, no bearer-token auth. The one existing Multica-touching step (`register-multica`) works only because it shells out to the already-authenticated `multica` CLI's `repo add` subcommand. The design's three new steps needing real APIs are NOT symmetric with that: `register-mnemosyne-scope` calls Mnemosyne's raw HTTP `POST /lanes` directly (Mnemosyne has no CLI at all — it's a bespoke on-hive service reachable only by `curl`/`fetch`); `create-multica-project` and `create-dispatch-agent` need Multica's REST API with a PAT bearer token, and the design brief never checked whether `multica project create` / `multica agent create` CLI subcommands even exist as an alternative to raw HTTP. Vulcan today has zero HTTP-client code anywhere in its 419-line lib/. The design frames this as "extend the existing step-planner with 5 more steps" (i.e., additive, same shape) when at least 3 of the 5 need a materially different execution primitive that doesn't exist yet.

**Question for the planner:** Does the `multica` CLI have project/agent subcommands Vulcan could shell out to (matching the existing `register-multica` pattern), or does this genuinely require adding a new `runHttp()`-style primitive (fetch + auth) to `lib/exec.mjs`? Either answer is fine, but the design should say which, since it changes the shape of at least 2 new stories (a new execution primitive + credential handling, before any of the 3 API-touching steps can be built).

## Finding 2 — unresolved tension: the "no dependency on pant-124" claim doesn't survive its own Option C

**Description:** The design explicitly asserts independence from the still-open `pant-124-workspace-project-hierarchy-cba-v2` decision, reasoning that `create-multica-project` "operates at the single-repo level regardless of the broader hierarchy question." But `provision()`'s real current code hardcodes `profile = opts.profile || 'dostal'` — a single implicit workspace. If pant-124 resolves to Option C (workspace-per-tenant: separate `pantheon`/`dostal-tech`/`personal`/`firefly-events` workspaces), then importing a real dostal-tech or personal repo requires `create-multica-project` to target a DIFFERENT workspace than Pantheon's own — and neither `provision()`'s existing profile parameter nor the design's step description says how that workspace gets selected. The claim of independence is true for Option B (the currently-recommended, still-flat-workspace path) but not demonstrated for Option C, which the design doc itself lists as a real, live option elsewhere in this session's own research.

**Question for the planner:** Should `vulcan import`/`provision` take an explicit `--workspace`/`--tenant` parameter now (future-proofing for either pant-124 outcome), or is deferring workspace-selection entirely until pant-124 resolves the deliberate, accepted scope boundary? Either is defensible, but the design's blanket "no dependency" claim should be narrowed to name which outcome it actually holds for.

## Finding 3 — hidden assumption: "derive from a live reference agent" presumes capability that doesn't exist

**Description:** Open question 1 frames the choice as a style question — hardcode the agent-instructions template vs. read a live agent's current instructions via the Multica API and derive from that. But per Finding 1, Vulcan has NO existing Multica API client at all. "Read a live agent's instructions via the API" is not a style variant of `create-dispatch-agent` — it's a second, additional real capability (an authenticated GET) stacked on top of the first (an authenticated POST to create one). The design doc surfaces this as an open preference question rather than naming it as what it actually is: a real prerequisite-capability decision that affects story sequencing.

**Question for the planner:** If "derive from a live reference agent" is the preferred direction, should that be its own explicit story (build a minimal read-only Multica agent-list client first, prove it against the 7 real agents already in place), landing before `create-dispatch-agent` itself, rather than folded into the same story?

## Finding 4 — convention violation / hidden assumption: cross-repo write mechanics are entirely unaddressed

**Description:** `register-gods-yaml` is described as writing "a real `pantheon.gods.yaml` entry" once a `--pantheon-home`/`VULCAN_PANTHEON_HOME` path resolves WHERE pantheon-v2 lives. That resolves path-finding, but pantheon-v2 is a separate git repo with its own branch/PR conventions (confirmed this session: even trivial nurse-loop fixes there go through explicit commit+push to `main`, and larger changes go through full `/plan`→`/execute`→PR ceremony). The design is silent on whether Vulcan (a) commits directly to pantheon-v2's `main` from an arbitrary operator's local checkout (risky — no review, and diverges from every other pantheon-v2 change this session made through a real PR), (b) opens a real PR (requires Vulcan to also handle branch-naming, push, and `gh pr create` against a SECOND repo, a materially bigger lift than the local-file steps v1 already has), or (c) just writes the file locally and tells the operator to commit it themselves (weakest form of "propagation," arguably not satisfying "gets propagated" as the operator described it). Each option has real, different implementation cost and risk; the design doesn't pick one or acknowledge the choice exists.

**Question for the planner:** Which of (a)/(b)/(c) is intended? This directly determines whether `register-gods-yaml` is a small story (write a local file) or a much larger one (full cross-repo branch+PR flow matching pantheon-v2's own established conventions).

## Non-blocking notes (not counted in unresolved_count)

- **Scale of rewrite, confirmed real but not itself a blocking question:** given findings 1 and 4, "extend the existing 199-line planner" undersells the real lift — at least 2 of the 5 new steps (the HTTP-capable ones, and the cross-repo-PR version of register-gods-yaml if option (b) above is chosen) are closer to new subsystems than incremental additions. Worth reflecting in the H/V slice plan (e.g., "local-only propagation" as an earlier, thinner slice than "full cross-system propagation with new HTTP client + cross-repo PRs") rather than treating all 5 steps as equal-weight siblings — this is a natural consequence of findings 1+4, not a new independent finding.
- **Verified true, not challenged:** the core "extend `planProvision()`/`provision()` rather than a parallel mechanism" architectural choice itself is sound — the existing step-planner's shape (probe → plan-the-gaps → execute-only-missing) genuinely does generalize to more step types without needing its own redesign; only the *execution* of 3 particular steps needs new capability, not the *planning* logic around them.
