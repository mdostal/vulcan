# Plan: safe self-update for every product (PANT-3798, #64)

- **Status:** Proposed. Nothing here is built yet.
- **Ticket:** PANT-3798 / [mdostal/vulcan#64](https://github.com/mdostal/vulcan/issues/64)
- **First adopter:** [mdostal/gigradar#667](https://github.com/mdostal/gigradar/issues/667)
- **Related:** #61 (dev to main promotion), #62 (fleet-wide baseline check)

This is the plan the ticket asks for before anybody builds it. It covers the standard, the manifest format, how the work splits into stories, and the decisions the operator has to make first. The standard and manifest sections are written so they can become `docs/self-update.md` once the decisions are made.

## What exists today

Checked on `dev` at `c222cfe`:

- `vulcan provision` (`lib/provision.mjs`) creates the repo, `dev`, branch policy, the Multica registration and the Pantheon gate entry. It writes no release or update files into the product.
- `vulcan maintain` (`lib/maintain.mjs`) checks one repo for branch policy, `.github/workflows` and `gate_steps`. It reads live state through `gh api` and the pantheon-v2 checkout. It has no update checks.
- `vulcan baseline` (`lib/fleet-baseline.mjs`) walks the fleet from `pantheon.gods.yaml` plus `multica repo list`, but checks only the ways-of-working files.
- GitHub Actions is not used (PANT-2260). The merge gate is Pantheon's `gate_steps`, run locally. So nothing in this plan may rely on Actions, and that rules out GitHub artifact attestations, which need an Actions OIDC token.
- ADR 0001 keeps Vulcan a one-shot runner and freezes `web/`, `server/` and `src-tauri/`. Vulcan provisions and audits. It should not become the runtime that lives inside every product.
- gigradar already has a desktop updater (`src-tauri/src/updater.rs`, per #667) and an install that ran 665 commits behind `dev`. That is the gap this fixes.

## The standard

### Release manifest

Every release ships one file, `release.json`, attached to the release and also committed at the release tag. Draft schema `pantheon.release/v1`:

```json
{
  "schema": "pantheon.release/v1",
  "product": "mdostal/gigradar",
  "version": "1.8.0",
  "kind": "breaking",
  "commit": "9f2c1e4...",
  "summary": "Faster scans and a new inbox view.",
  "changes": ["Scans run in parallel.", "New inbox view."],
  "breaks": [
    {
      "area": "config",
      "what": "scan.threads is now scan.workers",
      "plain": "Your custom scan speed setting will be reset."
    }
  ],
  "min_from": "1.5.0",
  "data_reversible": false,
  "migrations": ["0012_inbox"],
  "checks": {
    "gate": "passed",
    "gate_run": "pantheon gate run id",
    "steps": ["test", "typecheck", "evals"]
  },
  "surface": "surface.json"
}
```

Rules:

- `kind` is `easy` or `breaking`. Anything else, a missing manifest, a bad signature or a schema error means **breaking**.
- `breaks` must be non-empty when `kind` is `breaking`, and each entry needs a `plain` sentence. That sentence is what the person sees.
- `min_from` is the oldest version that can update straight to this one. Older installs must step through an intermediate release.
- `data_reversible: false` means a rollback needs the snapshot, not just the previous binary.
- `checks.gate` must be `passed`. The updater never offers a release without it.
- `surface` points to the release surface file the release guard compares (see below).

### Finding a release

- The channel is the product's GitHub Releases on tags cut from `main` (depends on #61). A `prerelease` flag makes a beta channel later if it is wanted.
- The product checks the channel on start and on a timer, and says so in its own UI. It never downloads code it has not verified.
- Verified means: the tag is signed by a key in the product's `allowed_signers`, and `release.json` matches the tag's commit. The signing mechanism is decision D1.

### Classifying a jump

The updater reads every manifest between the installed version and the target:

- One `breaking` in the range makes the whole update breaking. The person sees every `breaks` entry in the range.
- If the installed version is older than the target's `min_from`, the updater stops at the newest release that accepts it, then continues from there.
- A gap in the chain (a release with no manifest) is breaking.

### The two flows

|            | Easy                                                        | Breaking                                                            |
| ---------- | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| UI         | Update button                                               | "This will break X" in plain words, then Confirm                    |
| Before     | Keep the previous version on disk                           | Wait until idle, take and verify a snapshot (data, config, version) |
| Steps      | Fetch, verify, build beside the running copy, swap, restart | Stop, fetch, verify, build, migrate, start                          |
| After      | Health check                                                | Health check                                                        |
| On failure | Swap back to the previous version                           | Restore the snapshot and the previous version                       |

Shared rules:

- **Idle first.** The product reports busy work (running jobs, unsaved input, recordings). The updater waits, or asks, and never restarts mid-work.
- **Health decides.** After restart the product's health check runs within a time limit. Failure rolls back on its own and records why.
- **Status is separate from merged code.** Every product exposes: installed version, newest verified version, newest merged commit on the working branch, last update result and time, and whether a restore point exists.
- **Snapshots** are kept for a configured time (default proposed: 14 days, at least the last one). Secrets stay as references or stay encrypted as they already are. Nothing is written in plain text. Restoring is part of the test suite.

### Update status contract

Each product exposes the same status, so `maintain` and the board can read it:

- Services and containers: `GET /.well-known/pantheon-update` returning JSON.
- Desktop and CLI-only installs: the same JSON in a file under the product's data dir (`update-status.json`).

```json
{
  "installed": "1.7.2",
  "latest": "1.8.0",
  "latest_kind": "breaking",
  "merged": "dev@4b1d0aa",
  "last_result": { "at": "2026-12-28T10:00:00Z", "from": "1.7.1", "to": "1.7.2", "outcome": "ok" },
  "restore_point": {
    "version": "1.7.1",
    "taken_at": "2026-12-28T09:59:12Z",
    "expires_at": "2027-01-11T09:59:12Z"
  }
}
```

## What Vulcan builds

### 1. Template, through `provision`

A new provisioning step, `scaffold-update-contract`, opens a PR on the product's working branch with:

- `release.json` (starting at `0.1.0`, `easy`) and a `scripts/release` that writes the manifest and the surface file, signs the tag and creates the release.
- `scripts/release-surface` stub that prints the product's surface (see the guard).
- `update.config.json` declaring the product's shape (service, container, desktop, hosted), its health check, its busy check, and its snapshot and restore commands.
- A `release-guard` gate step added to `gate_steps` through the existing `register-gate-steps` path.

It follows the existing step style: probe first, idempotent, a PR rather than a push. `vulcan import` gets it too, off by default like the other seeding steps.

### 2. Shared updater

One updater that products adopt instead of writing their own. It has one core and thin adapters per shape:

- **Core** (manifest fetch, signature check, range classification, snapshot and restore orchestration, health and rollback, status contract). Node, since most products are Node.
- **Service on one machine:** builds the new version beside the running one, swaps a `current` symlink, restarts through the product's supervisor (launchd or systemd), and moves every process on the same data together (gigradar's dashboard, scheduler and MCP server).
- **Container:** pulls the new image by digest, snapshots the volume, starts the new container, health check, then removes the old one or brings it back.
- **Desktop app (Tauri):** keeps Tauri's updater for the binary download and swap, but takes the verdict (easy or breaking, allowed or not) and the snapshot from the core, through a small sidecar or a Rust port of the classifier. gigradar's `updater.rs` moves onto this.
- **Hosted web app:** no button. The operator runs the update for everybody. The core takes a snapshot per tenant, shows tenants a notice for breaking releases in advance, and restores per tenant on failure.

Products supply only hooks: `busy()`, `snapshot()`, `restore()`, `migrate(from, to)`, `health()`. Where the updater lives is decision D2.

### 3. Release guard

`vulcan release-guard` (a CLI command, runnable as a gate step) compares the surface of the previous release with the candidate:

- **Config keys:** from the product's config schema, or the keys `scripts/release-surface` prints.
- **API routes:** method and path, from an OpenAPI file or the surface script.
- **MCP tools:** names and required input fields, from `tools/list`.
- **Stored data:** a schema version, plus one real test: the previous release opens a database written by the candidate (and the candidate opens the previous one). gigradar's `schema.ts` has no schema version yet, so gigradar adds one first.

It fails when anything was removed or renamed, or a required field was added, and the manifest says `easy`. Additions are fine. A release marked `breaking` passes, but only if `breaks` names what changed.

### 4. Audit, through `maintain`

New `maintain` checks, one finding each, same shape as today's:

| Check                  | Expected                                                                                                      | Fixable                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `update.manifest`      | `release.json` on the working branch, valid against the schema                                                | yes: `scaffold-update-contract` PR |
| `update.config`        | `update.config.json` with shape, health, busy, snapshot and restore                                           | yes: same PR                       |
| `update.release-guard` | `release-guard` in `gate_steps`                                                                               | yes: `register-gate-steps`         |
| `update.restore-test`  | a test that restores a snapshot, named in `update.config.json`                                                | no                                 |
| `update.signed`        | the newest release tag is signed by an allowed key                                                            | no                                 |
| `update.lag`           | installed version (status contract, when reachable) is not behind the newest release by more than a threshold | no                                 |

Exempt products (libraries, one-off tools) declare `"exempt": "<reason>"` in `update.config.json` or in their `pantheon.gods.yaml` entry. `maintain` reports them as exempt with the reason. The fleet-wide listing rides on #62's fleet command rather than a second walker.

## Stories, in order

Each is one small PR. Later ones depend on earlier ones.

1. **Standard and schema** (Vulcan): `docs/self-update.md`, `schemas/release.v1.json`, `schemas/update-status.v1.json`, and a `validateReleaseManifest()` in `lib/`. Needs D1 to D3 answered.
2. **Classifier** (shared updater core): range classification, `min_from` stepping, "missing means breaking". Pure functions, fully unit tested.
3. **Release guard** (Vulcan): `vulcan release-guard`, surface diff, with tests for a renamed config key, a removed route, a removed MCP tool and an unreadable schema, each labelled easy.
4. **Updater core and service adapter**: fetch, verify, snapshot, swap, health, rollback, status contract. Test with a fixture product in a temp dir: an easy update, a breaking update, and a deliberately broken release that rolls back with its data intact.
5. **Provision template** (Vulcan): `scaffold-update-contract` step and the `release-guard` gate step. Test: a freshly provisioned fixture product runs story 4's easy and breaking tests.
6. **maintain checks** (Vulcan): the table above, plus exemptions.
7. **gigradar adoption** (gigradar#667): schema version, hooks, service adapter, desktop updater moved onto the core, dashboard status and Restore button.
8. **Container, desktop and hosted adapters**: one story each, picked up when a product of that shape adopts.
9. **Fleet rollout**: run the audit over the fleet (through #62) and open one issue in each product that lacks the contract, unless it is exempt.

## Done when (from the ticket), mapped to stories

| Criterion                                                                 | Story       |
| ------------------------------------------------------------------------- | ----------- |
| Standard and manifest format in `docs/`                                   | 1           |
| A newly provisioned product does an easy and a breaking update, in a test | 4, 5        |
| A broken release rolls back by itself with data intact                    | 4           |
| The release guard catches a breaking change labelled easy                 | 3           |
| `vulcan maintain` lists the update state of every product                 | 6, with #62 |
| An issue exists in each product that is missing it                        | 9           |

## Decisions needed before building

- **D1. Signing.** Proposed: SSH-signed git tags (`git tag -s` with `gpg.format=ssh`), verified against an `allowed_signers` file shipped in the product, with `release.json` hashed into the tag message. No new tooling and no Actions. Alternatives: minisign over `release.json`, or Sigstore keyless (needs an OIDC identity outside Actions). Also: which key signs (the operator's, or a release key held on dragon where the gate runs)?
- **D2. Where the updater lives.** Proposed: a new repo (working name `mdostal/updater`, or a god if the operator wants one) holding the core and adapters, published as an npm package and a Rust crate. Keeping it out of Vulcan respects ADR 0001: Vulcan provisions and audits, it does not run inside products. Alternative: a `packages/updater` folder in Vulcan.
- **D3. Release channel.** Proposed: GitHub Releases on tags cut from `main`. That ties this to #61: if promotions to `main` stay human-merged (#61 option A), every release is human-approved too. Is that intended, or should releases come from `dev`?
- **D4. Do easy updates ever apply on their own?** The ticket says an Update button. Proposed: always a click for now, with an opt-in "apply easy updates when idle" setting later.
- **D5. Snapshot retention default.** Proposed: 14 days and at least the newest snapshot, configurable per product.
- **D6. Hosted products.** Which products count as hosted web apps (for the per-tenant flow), and who confirms a breaking update for them: the operator, or each tenant admin?

## Risks

- **Surface extraction is per product.** The guard is only as good as `scripts/release-surface`. Mitigation: start with config, routes and MCP tools, which most products can list from code, and make an empty surface fail the guard.
- **Data back-compat is the hard part.** Products without a schema version (gigradar today) can't pass the stored-data check until they add one. That is intended: until then their releases count as breaking.
- **Long-running work.** Busy checks are product code. A product that reports idle wrongly can still restart mid-work. Story 4's tests include a busy fixture to keep the contract honest.
- **Hive constraints.** None of this needs heavy builds on hive; the fixture-product tests are small temp-dir runs.
