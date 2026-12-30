# Self-update standard

Every product updates itself, so a new release reaches installed copies without anybody doing it
by hand (owner, 2026-12-30, vulcan#64). This page is the standard every product follows. The plan
behind it, with the stories and the reasoning, is [Safe self-update](plans/self-update.md); its
grill record is `.pHive/epics/vulcan-self-update/docs/grill-record.md`.

Two formats belong to the standard. Vulcan holds them as JSON Schema and as validators:

| Format                      | Schema                          | Validator (`lib/release-manifest.mjs`)      |
| --------------------------- | ------------------------------- | ------------------------------------------- |
| `pantheon.release/v1`       | `schemas/release.v1.json`       | `validateReleaseManifest(doc, { product })` |
| `pantheon.update-status/v1` | `schemas/update-status.v1.json` | `validateUpdateStatus(doc)`                 |

Both validators return `{ valid, errors }`. Each error has a stable `reason` (for example
`bad_kind`, `breaking_without_breaks`, `bad_file_sha256`, `bad_outcome`), the `path` it points at
(`files[0].sha256`) and a message. They report every problem, and never throw on bad input.

## The release manifest

Every release carries `release.json` and `release.json.sig` beside the files it ships. Sosia
already writes this format (`mdostal/sosia` `src/app/update.ts`), and a Sosia manifest is valid v1
as it is.

```json
{
  "schema": "pantheon.release/v1",
  "product": "mdostal/gigradar",
  "version": "1.8.0",
  "kind": "breaking",
  "commit": "9f2c1e4",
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

| Field               | Required | Rule                                                                                                           |
| ------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `schema`            | yes      | exactly `pantheon.release/v1`                                                                                  |
| `product`           | yes      | `owner/repo`. The updater refuses a manifest for another product.                                              |
| `version`           | yes      | `1.2.3`                                                                                                        |
| `kind`              | yes      | `easy` or `breaking`                                                                                           |
| `commit`            | yes      | the commit released, lowercase hex                                                                             |
| `summary`           | yes      | one line, shown in the notice                                                                                  |
| `changes`           | yes      | list of strings                                                                                                |
| `breaks`            | yes      | list of `{ area, what, plain }`. Non-empty when `kind` is `breaking`. `plain` is the sentence the person sees. |
| `min_from`          | yes      | the oldest version that can update straight to this one; not newer than `version`                              |
| `data_reversible`   | yes      | `false` means a rollback needs the snapshot, not only the previous program                                     |
| `checks`            | yes      | `gate` is `passed` (nothing else is offered); `steps` lists the gate steps that ran; `gate_run` optional       |
| `breaking_versions` | yes      | every breaking release so far, this one included when it is breaking; none newer than `version`                |
| `files`             | yes      | at least one `{ name, sha256, size }`: a plain unique file name, 64 lowercase hex, whole bytes                 |
| `migrations`        | no       | list of migration names                                                                                        |
| `surface`           | no       | the surface file the release guard reads                                                                       |

Fields a later v1 adds are ignored by readers, as Sosia's parser ignores them, so an older updater
keeps reading a newer manifest. A change that old readers must not ignore is v2.

**Anything that isn't a valid manifest counts as breaking**: a missing manifest, a bad signature, a
schema error or an unknown `kind`.

The release script copies `breaking_versions` forward from the previous release and refuses to
release when it can't read it. The release guard fails when the list shrinks.

## Signing

- **Ed25519, one key per product.** The release script signs the exact bytes of `release.json` into
  `release.json.sig` (base64). The manifest lists every file with its `sha256` and `size`, so that
  one signature covers the whole release. The updater refuses a file that doesn't match its entry.
- **The public half ships in the product**, at the path `update.config.json` names (for example
  `src/app/update-key.pem`). Until it is there, the product doesn't look for releases.
- **The private half lives in Portunus** and is read at release time. It is never written into a
  repo or printed.
- **Rotation:** a release signed by the old key ships the new public key. A lost key strands every
  installed copy, so `keygen` refuses to overwrite a key and the rotation path is tested.

The updater verifies the signature before it reads anything in the manifest. Installed copies need
no git, no tags and no extra tool: Node's `crypto` verifies Ed25519.

## Finding a release

- **Releases come from `main`.** Promotion to `main` is a human merge ([From ticket to main](promotion.md)),
  and making the release (`scripts/release --publish`) is a hand step after it. `vulcan maintain`
  reports a `main` that is ahead of the newest release.
- **The release address is configuration**: `update.config.json` `release.address`. Public repos
  use `https://github.com/<owner>/<repo>/releases/latest/download/`.
- **Looking:** on start and on a timer, while the off switch is on. The product fetches
  `release.json` and `release.json.sig` (two requests, nothing of its own sent) and verifies them.
- **Private repositories** get no updates. Report `update.address` for an unreadable
  release address. See [D7](#release-visibility-d7).

## Classifying an update

From the newest manifest alone, with no second request:

- **The update is breaking** when the target's `kind` is `breaking`, or any version in
  `breaking_versions` is above the installed version and at or below the target. The person sees
  the target's `breaks`, plus one line for each breaking version skipped over.
- **Too old:** if the installed version is older than the target's `min_from`, the person is told
  to take an intermediate release first. The updater does so by itself when those steps are easy.
- **Refused:** a target older than the installed version, or a manifest for another product.

## The two flows

|            | Easy                                                                | Breaking                                                            |
| ---------- | ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Who starts | **The updater, by itself, when the product is idle**                | The person, after "This will break X" in plain words and Confirm    |
| Before     | Keep the previous version on disk                                   | Wait until idle, take and verify a snapshot (data, config, version) |
| Steps      | Fetch, verify, build beside the running copy, swap, restart         | Stop, fetch, verify, build, migrate, start                          |
| After      | Health check, then a one-time notice: "Updated to 1.7.3: <summary>" | Health check, then the same notice                                  |
| On failure | Swap back to the previous version and say so                        | Restore the snapshot and the previous version, and say so           |

- **Easy updates install by themselves only behind the release guard.** An easy release installs
  without asking only when its `checks.steps` contains `release-guard`. Otherwise it is offered
  with a button, without a snapshot.
- **Idle first.** The product's `busy()` hook reports running jobs, unsaved input and recordings.
  The updater waits for idle and never restarts mid-work. A breaking update the person confirmed
  while busy waits for idle too.
- **Health decides.** After the restart, the product's `health()` check runs within a time limit.
  A failure rolls back by itself and records why (`last_result.outcome` `rolled_back`).
- **Snapshots are kept 14 days**, and always at least the newest one, configurable per product.
  Secrets stay as references or stay encrypted, as they already are. Restoring is part of the
  product's test suite.
- **Hosted products** have no per-person button. Easy releases apply for everybody when idle.
  Breaking ones are announced to tenants in advance and confirmed by the operator, with one
  snapshot and one restore per tenant.

Products supply the hooks `busy()`, `snapshot()`, `restore()`, `migrate(from, to)` and `health()`.
The shared updater (story su-02 onward) does the rest.

## The off switch

Per install: `updates: false` in the install's `settings.json`. Off means **no looking, no download
and no install**. The status reports `updates: "off"`. Turning it off never deletes a restore
point.

## Update status

Every product reports its updates in one format, `pantheon.update-status/v1`, so `vulcan maintain`,
the board and the installed check (vulcan#136) read the same thing:

- **Services and containers:** `GET /.well-known/pantheon-update` returns the JSON.
- **Desktop and CLI-only installs:** the same JSON in `update-status.json` under the product's data
  dir.

```json
{
  "schema": "pantheon.update-status/v1",
  "updates": "on",
  "installed": "1.7.2",
  "latest": "1.8.0",
  "latest_kind": "breaking",
  "merged": "dev@4b1d0aa",
  "last_result": {
    "at": "2026-12-28T10:00:00Z",
    "from": "1.7.1",
    "to": "1.7.2",
    "outcome": "ok",
    "how": "auto"
  },
  "notice": { "version": "1.7.2", "summary": "Faster scans.", "shown": false },
  "restore_point": {
    "version": "1.7.1",
    "taken_at": "2026-12-28T09:59:12Z",
    "expires_at": "2027-01-11T09:59:12Z"
  }
}
```

| Field           | Required           | Rule                                                                                                                 |
| --------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `schema`        | yes                | exactly `pantheon.update-status/v1`                                                                                  |
| `updates`       | yes                | `on` or `off` (the off switch)                                                                                       |
| `installed`     | yes                | `1.2.3`                                                                                                              |
| `latest`        | yes, may be `null` | the newest release seen; `null` when it never looked                                                                 |
| `latest_kind`   | no                 | `easy` or `breaking`, for the update from `installed` to `latest`                                                    |
| `merged`        | no                 | what the working branch has merged, such as `dev@4b1d0aa`                                                            |
| `last_result`   | yes, may be `null` | `{ at, from, to, outcome, how, why? }`. `outcome` is `ok`, `rolled_back` or `failed`; `how` is `auto` or `confirmed` |
| `notice`        | yes, may be `null` | `{ version, summary, shown }`. The product shows it once, at the next start or UI visit, then sets `shown: true`     |
| `restore_point` | yes, may be `null` | `{ version, taken_at, expires_at }`; `expires_at` is 14 days after `taken_at` by default                             |

Times are RFC 3339 date-times with a zone.

## Release visibility (D7)

On 2026-12-30 the owner chose MIT source and signed GitHub Releases in each
product’s own public repository. Installed copies can fetch and verify releases
without signing in. Use no private host, separate release repository or installed
token. Keep the installation, database and backups on the owner’s computer and
network. Publish only the distributable package, manifest and signature.

Before making **any** private repository public, follow
[Sosia’s checklist](https://github.com/mdostal/sosia/blob/main/docs/going-public.md).
Check every branch, tag, commit and message, every pull request, issue and review,
and manually inspect screenshots and binaries. Compare with the owner’s real data
locally, reporting locations only. Resolve findings and obtain explicit owner
approval for that repository. Sosia’s approval covers Sosia alone.

Only the owner changes visibility. Until then, keep builds local. The publisher
must confirm public visibility before uploading. Set `release.address` to the
product URL above and verify anonymous discovery against the shipped public key.

## Decisions

| #   | Decision                                                                                                                                        |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Ed25519 over the bytes of `release.json`, file hashes in the manifest, public key in the product, one key per product, private half in Portunus |
| D2  | One shared updater in its own private repo, core extracted from Sosia                                                                           |
| D3  | Releases from `main`; making the release stays a hand step after the promotion merge                                                            |
| D4  | Easy updates install by themselves when idle and say so afterwards; breaking ones ask; the off switch stays                                     |
| D5  | Snapshots kept 14 days, always at least the newest                                                                                              |
| D6  | Hosted: easy ones apply when idle; breaking ones are announced to tenants and confirmed by the operator                                         |
| D7  | MIT source and signed releases share the product’s public GitHub repository. Private repositories get no updates.                               |
