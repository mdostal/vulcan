# Plan: safe self-update for every product (#64)

- **Status:** Planned. The epic is `.pHive/epics/vulcan-self-update/`, and each story has a build ticket. Nothing is built yet.
- **Tickets:** PANT-3798 (first plan), PANT-4429 (grill, update, tickets) / [mdostal/vulcan#64](https://github.com/mdostal/vulcan/issues/64)
- **Grill record:** `.pHive/epics/vulcan-self-update/docs/grill-record.md` (G1 to G14). It was grilled against the owner's decision of 2026-12-30 (newest comment on #64).
- **First adopter:** [mdostal/gigradar#667](https://github.com/mdostal/gigradar/issues/667)
- **Related:** #61 (dev to main promotion), #62 (fleet-wide check, now `vulcan fleet`), #134 (local names), #135 (connections), #136 (installed means installed)

The owner decided on 2026-12-30: every product updates itself, so new releases reach installed copies without anybody doing it by hand. This plan covers the standard, the manifest and status formats, how the work splits into stories, and the decisions taken. The standard and manifest sections become `docs/self-update.md` in story su-01.

## What exists today

Checked on `dev` at `f41bc57`:

- `vulcan provision` (`lib/provision.mjs`) creates the repo, `dev`, branch policy, the Multica registration and the Pantheon gate entry. It writes no release or update files into the product.
- `vulcan maintain` (`lib/maintain.mjs`) checks one repo. `vulcan fleet` (`lib/fleet-check.mjs`) runs baseline and maintain over every repo. Neither has update checks.
- GitHub Actions is not used (PANT-2260). The merge gate is Pantheon's `gate_steps`, run locally. Nothing here may rely on Actions.
- ADR 0001 keeps Vulcan a one-shot runner. Vulcan provisions and audits. It does not become the runtime inside every product.
- **Sosia already does most of this** (`mdostal/sosia` `src/app/update.ts`, `CONTRIBUTING.md` "Making a release"): a `pantheon.release/v1` manifest signed with Ed25519, `files[]` with hashes, `breaking_versions`, `min_from`, an off switch, and a release script run on the owner's machine. The shared core is extracted from it rather than written again.
- gigradar ships Tauri updater releases (`latest.json`, `*.app.tar.gz.sig`) on GitHub Releases. It is public, so they download without signing in.

## The standard

### Release manifest

Every release carries `release.json` and `release.json.sig` beside the files it ships. Schema `pantheon.release/v1`, with the fields Sosia already writes as the core:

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
  "checks": { "gate": "passed", "steps": ["verify", "release-guard"] },
  "breaking_versions": ["1.2.0", "1.8.0"],
  "files": [{ "name": "gigradar-1.8.0.tgz", "sha256": "…64 hex…", "size": 1234567 }],
  "migrations": ["0012_inbox"],
  "surface": "surface.json"
}
```

Rules:

- **Required:** everything above except `migrations`, `surface` and `checks.gate_run`, which are optional. A Sosia manifest is valid v1 as it is (grill G3).
- `kind` is `easy` or `breaking`. Anything else, a missing manifest, a bad signature or a schema error means **breaking**.
- `breaks` must be non-empty when `kind` is `breaking`, and each entry needs a `plain` sentence. That sentence is what the person sees.
- `min_from` is the oldest version that can update straight to this one. Older installs take an intermediate release first.
- `data_reversible: false` means a rollback needs the snapshot, not just the previous program.
- `checks.gate` must be `passed`. The updater never offers a release without it.
- `breaking_versions` lists every breaking release so far, this one included if it is breaking. The release script copies it forward from the previous release and refuses to release when it can't read it. The release guard fails when it shrinks (G4).
- `files` names every file the release ships, with `sha256` and `size`. The updater refuses a file that doesn't match.

### Signing (D1)

- One Ed25519 key per product. The release script signs the exact bytes of `release.json` into `release.json.sig` (base64).
- The public half ships in the product (path declared in `update.config.json`, e.g. `src/app/update-key.pem`). Until it is there, the product doesn't look for releases.
- The private half lives in Portunus and is read at release time. It is never written into a repo or printed.
- **Rotation:** a release signed by the old key ships the new public key. Losing a key strands every installed copy, so `keygen` refuses to overwrite and the rotation path is tested (G13).

Installed copies need no git, no tags and no extra tool. Node's `crypto` verifies Ed25519.

### Finding a release

- Releases come from `main` (D3). Promotion to `main` is a human merge (#61 option A), and making the release stays a hand step after it (`scripts/release --publish`), as in Sosia. `maintain` reports a `main` that is ahead of the newest release (G12).
- The release address is configuration (`update.config.json` `release.address`). Public repos use `https://github.com/<owner>/<repo>/releases/latest/download/`.
- **Private repos can't be read without signing in** (Sosia answers 404, and 60 of the owner's 100 repos are private). Where their releases go is the owner's decision D7 (story su-08). Until then, `maintain` reports `update.address` for them (G5).
- The product looks on start and on a timer, when the off switch is on. It fetches `release.json` and its `.sig` (two requests) and verifies them before reading anything else.

### Classifying a jump

From the newest manifest alone:

- The update is breaking when the target is breaking, or any version in `breaking_versions` is above the installed version and at or below the target. The person sees the target's `breaks`, plus one line per skipped breaking version.
- If the installed version is older than the target's `min_from`, the updater tells the person to take an intermediate release first, and does so by itself for easy steps.
- An installed version that is newer than the target, or a manifest for another product, is refused.

### The two flows (D4)

|            | Easy                                                                         | Breaking                                                         |
| ---------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Who starts | **The updater, by itself, when the product is idle**                         | The person, after "This will break X" in plain words and Confirm |
| Before     | Keep the previous version on disk                                            | Wait until idle, take and verify a snapshot (data, config, version) |
| Steps      | Fetch, verify, build beside the running copy, swap, restart                   | Stop, fetch, verify, build, migrate, start                       |
| After      | Health check, then a one-time notice: "Updated to 1.7.3: <summary>"           | Health check, then the same notice                               |
| On failure | Swap back to the previous version and say so                                 | Restore the snapshot and the previous version, and say so        |

- **Auto-install needs the guard.** An easy release installs by itself only when its `checks.steps` contains `release-guard`. Otherwise it is offered with a button (no snapshot needed) (G6).
- **Off switch.** Per install (`settings.json` `updates: false`, Sosia's meaning): no looking, no download, no install. It never deletes a restore point (G7).
- **Idle first.** The product's `busy()` hook reports running jobs, unsaved input and recordings. The updater waits and never restarts mid-work. A breaking update the person confirmed while busy waits for idle too.
- **Health decides.** After restart the product's health check runs within a time limit. Failure rolls back by itself and records why.
- **Snapshots** are kept 14 days and always at least the newest (D5), configurable per product. Secrets stay as references or stay encrypted as they already are. Restoring is part of the test suite.
- **Hosted products** (D6): there's no per-person button. Easy releases apply for everybody when idle. Breaking ones are announced to tenants in advance and confirmed by the operator, with one snapshot per tenant and a restore per tenant on failure.

### Update status contract

Each product exposes the same status (`schemas/update-status.v1.json`), so `maintain`, the board and #136's installed check read one format (G9):

- Services and containers: `GET /.well-known/pantheon-update`, returning JSON.
- Desktop and CLI-only installs: the same JSON in `update-status.json` under the product's data dir.

```json
{
  "schema": "pantheon.update-status/v1",
  "updates": "on",
  "installed": "1.7.2",
  "latest": "1.8.0",
  "latest_kind": "breaking",
  "merged": "dev@4b1d0aa",
  "last_result": { "at": "2026-12-28T10:00:00Z", "from": "1.7.1", "to": "1.7.2", "outcome": "ok", "how": "auto" },
  "notice": { "version": "1.7.2", "summary": "Faster scans.", "shown": false },
  "restore_point": {
    "version": "1.7.1",
    "taken_at": "2026-12-28T09:59:12Z",
    "expires_at": "2027-01-11T09:59:12Z"
  }
}
```

`outcome` is `ok`, `rolled_back` or `failed`. `how` is `auto` or `confirmed`. The product shows `notice` once, then sets `shown: true` (G8).

## What gets built

### 1. Standard and schemas (Vulcan)

`docs/self-update.md`, `schemas/release.v1.json`, `schemas/update-status.v1.json`, and `lib/release-manifest.mjs` with `validateReleaseManifest()` and `validateUpdateStatus()`. Vulcan's own audit and guard use them.

### 2. Shared updater (D2)

A new private repo (working name `mdostal/updater`), provisioned through `vulcan provision`, so it is outside each product and outside Vulcan's run (ADR 0001). Products depend on it as a git dependency pinned to a release tag. A public npm package would make it public, so that waits for the owner.

- **Core**, extracted from Sosia's `update.ts`: verify, judge, `checkFile`, look (with an injected `get`), the off switch, the release command (`keygen`, `keygen --rotate`, `release`, `release --publish`), and the flow orchestration (idle, snapshot, swap, health, rollback, retention, status contract, notice).
- **Service adapter** (one machine): builds beside the running copy, swaps a `current` symlink, restarts through the product's supervisor, and moves every process on the same data together.
- **Later, when a product of that shape adopts** (su-10): a container adapter, a desktop adapter (Tauri keeps its own bundle signature, and the core's verdict decides first, G11) and a hosted adapter.

Products supply hooks: `busy()`, `snapshot()`, `restore()`, `migrate(from, to)`, `health()`.

### 3. Release guard (Vulcan)

`vulcan release-guard` (a CLI command and a gate step) compares the previous release's surface with the candidate's:

- **Config keys:** from the config schema, or the keys `scripts/release-surface` prints.
- **API routes:** method and path.
- **MCP tools:** names and required input fields.
- **Stored data:** a schema version, plus one real test where the previous release opens data the candidate wrote.
- **`breaking_versions`:** never shrinks.

It fails when anything was removed or renamed, or a required field was added, and the manifest says `easy`. An empty surface also fails. A release marked `breaking` passes only if `breaks` names what changed.

### 4. Template through `provision`

The `scaffold-update-contract` step opens a PR on the product's working branch with:

- `release.json` starting at `0.1.0`, `easy`
- `update.config.json`: shape, release address, public key path, health, busy, snapshot and restore
- the updater dependency
- a `scripts/release-surface` stub
- a `release-guard` gate step, through `register-gate-steps`

It probes first, is idempotent, and opens a PR rather than pushing. `vulcan import` gets it too, off by default.

### 5. Audit through `maintain` and `fleet`

| Check                  | Expected                                                                       | Fixable                            |
| ---------------------- | ------------------------------------------------------------------------------ | ---------------------------------- |
| `update.manifest`      | `release.json` on the working branch, valid v1                                 | yes: `scaffold-update-contract` PR |
| `update.config`        | `update.config.json` with shape, address, key, health, busy, snapshot, restore | yes: same PR                       |
| `update.key`           | the public key file named in the config exists                                 | no                                 |
| `update.address`       | the release address answers without signing in                                 | no                                 |
| `update.release-guard` | `release-guard` in `gate_steps`                                                | yes: `register-gate-steps`         |
| `update.restore-test`  | a restore test named in `update.config.json` exists                            | no                                 |
| `update.signed`        | the newest release's `release.json.sig` verifies against the shipped key       | no                                 |
| `update.release-lag`   | `main` has no commits after the newest release's `commit`                       | no                                 |
| `update.lag`           | a reachable installed copy is not behind the newest release by more than a threshold | no                         |

Exempt products (libraries, one-off tools) declare `"exempt": "<reason>"` in `update.config.json` or their `pantheon.gods.yaml` entry. `vulcan fleet` lists the update state of every product from the same checks.

## Stories and tickets

The epic lists them in `.pHive/epics/vulcan-self-update/epic.yaml`. Each story is one PR with its own build ticket, and later ones are blocked by earlier ones.

| Story | What                                                                                         | Blocked by          |
| ----- | -------------------------------------------------------------------------------------------- | ------------------- |
| su-01 | Standard, schemas and validators (Vulcan)                                                    | none                |
| su-02 | Updater repo and core: verify, judge, look, off switch (extracted from Sosia)                | su-01               |
| su-03 | Release guard (Vulcan)                                                                       | su-01               |
| su-04 | Release command: keygen, rotation, sign, `breaking_versions` carried forward, `checks.steps` | su-02               |
| su-05 | Flows and the service adapter: auto easy, confirmed breaking, snapshot, health, rollback, status, notice | su-02       |
| su-06 | Provision template (`scaffold-update-contract`) and the guard gate step; a provisioned fixture does both updates | su-03, su-04, su-05 |
| su-07 | `maintain` and `fleet` update checks                                                         | su-01, su-06        |
| su-08 | Release place for private products (**owner decision D7**)                                   | su-02               |
| su-09 | Fleet rollout: one issue in each product missing the contract                                | su-07               |
| su-10 | Container, desktop and hosted adapters (backlog until a product of that shape adopts)        | su-05               |

## Done when (from #64), mapped to stories

| Criterion                                                                 | Story       |
| ------------------------------------------------------------------------- | ----------- |
| Standard and manifest format in `docs/`                                   | su-01       |
| A newly provisioned product does an easy and a breaking update, in a test | su-05, su-06 |
| A broken release rolls back by itself with data intact                    | su-05       |
| The release guard catches a breaking change labelled easy                 | su-03       |
| `vulcan maintain` lists the update state of every product                 | su-07       |
| An issue exists in each product that is missing it                        | su-09       |

## Decisions

| #   | Decision                                                                                                                                      | From                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| D1  | Ed25519 over the bytes of `release.json`, file hashes in the manifest, public key in the product, one key per product, private half in Portunus | #64 newest comment, G2, G13 |
| D2  | One shared updater in its own private repo, outside products and outside Vulcan's run, core extracted from Sosia                               | #64 newest comment        |
| D3  | Releases from `main`; making the release stays a hand step after the promotion merge                                                          | #64 newest comment, G12   |
| D4  | Easy updates install by themselves when idle and say so afterwards; breaking ones ask; off switch stays                                        | owner, 2026-12-30         |
| D5  | Snapshots 14 days, always at least the newest                                                                                                  | #64 newest comment        |
| D6  | Hosted: easy ones apply when idle; breaking ones are announced to tenants and confirmed by the operator                                        | plan proposal             |
| D7  | **Open, for the owner:** where private products publish releases that installed copies can read                                                | su-08, G5                 |

## Risks

- **Surface extraction is per product.** The guard is only as good as `scripts/release-surface`. Mitigation: start with config, routes and MCP tools, and fail an empty surface.
- **Data back-compat is the hard part.** Products without a schema version can't pass the stored-data check until they add one. Until then their releases count as breaking, and nothing installs by itself.
- **A wrong idle report** still restarts mid-work. su-05's tests include a busy fixture.
- **Key loss is permanent** for installed copies. Mitigation: Portunus, refuse-to-overwrite, tested rotation.
- **Hive constraints.** The fixture-product tests are small temp-dir runs with no heavy builds.
