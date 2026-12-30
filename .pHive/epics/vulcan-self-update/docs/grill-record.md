# Grill Record — vulcan-self-update

**Source draft:** `docs/plans/self-update.md` (PANT-3798, at `dev` `f41bc57`)
**Grilled against:** the newest comment on mdostal/vulcan#64 (owner decision of 2026-12-30). That comment wins where the two disagree.
**Ticket:** PANT-4429
**round_number:** 1
**Generated:** 2026-12-30

Claims below were checked against the live resources named in each finding, not assumed.

## Summary

| ID  | Kind               | Finding                                                                   | Resolution                                       |
| --- | ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------ |
| G1  | Decision reversed  | D4: the plan says "always a click"; the owner says easy updates install by themselves | Adopted: easy updates install by themselves when idle, then tell the person |
| G2  | Decision replaced  | D1: the plan proposes SSH-signed tags; the comment proposes Ed25519 over `release.json`, as Sosia does it | Adopted: Sosia's scheme             |
| G3  | Hidden assumption  | `pantheon.release/v1` is already in use: Sosia defines it in code         | The v1 schema must accept Sosia's manifest as it is |
| G4  | Hidden assumption  | Reading "every manifest in the range" costs one request per release       | Adopted Sosia's cumulative `breaking_versions` |
| G5  | Gap                | Private repos: an installed copy can't fetch their releases               | Release address is configuration. **Owner question** (making something public) |
| G6  | Tension            | Auto-installing easy updates makes a wrongly labelled "easy" more dangerous | Auto-install only when the release guard ran on it |
| G7  | Vocabulary         | "Off switch": stops looking, or only stops installing?                    | Sosia's meaning: off stops looking and installing |
| G8  | Gap                | "Says so afterwards" has no place in the status contract                  | Added `notice` to the status contract |
| G9  | Overlap            | #136 (PANT-4427) defines "updates itself" and "says what it is" a second time | One source: #136 reads this standard's status contract |
| G10 | Stale reference    | The plan says fleet listing "rides on #62"; `vulcan fleet` exists now     | Story su-07 uses `lib/fleet-check.mjs` |
| G11 | Hidden assumption  | D2: a Node package plus a Rust crate. The Tauri updater has its own signature format | Desktop adapter keeps Tauri's signature and adds the core's verdict |
| G12 | Tension            | D3 releases from `main`, and the promotion to `main` is human (#61 option A). Who cuts the release? | Release stays a manual step after the promotion merge; `maintain` reports a `main` ahead of the newest release |
| G13 | Irreversible       | Losing the private update key strands every installed copy                | One key per product, private half in Portunus, rotation story |
| G14 | Scope              | Done-when doesn't need the container, desktop and hosted adapters, and gigradar adoption belongs to gigradar#667 | Container, desktop and hosted adapters stay in the epic, deferred (backlog). gigradar gets its issue from the rollout |

## Findings

### G1 — D4 reversed by the owner

The plan (D4) proposes "always a click for now", and the issue's table says "An Update button". The newest comment: *"easy updates install by themselves when the app is idle, and the app says so afterwards. Breaking updates still ask first. An off switch stays."*

- Plan locations: "The two flows" table (`UI: Update button`), D4.
- Resolution: easy updates apply by themselves when the product reports idle, then show a one-time notice. Breaking updates show the plain-words warning and wait for Confirm. The off switch stays per install. A hosted product applies easy updates for everybody, also when idle, and shows its tenants the notice afterwards.

### G2 — D1 replaced: Ed25519 over `release.json`

The comment proposes Sosia's scheme for every product. Checked in `mdostal/sosia` `src/app/update.ts:1-215` and `CONTRIBUTING.md` "Making a release":

- `release.json.sig` is an Ed25519 signature over the exact bytes of `release.json` (`verifyManifest`, `:104`; `signManifest`, `:192`).
- The manifest lists every file with `sha256` and `size` (`files`, `:37`). `checkFile` (`:127`) refuses a file that doesn't match, so one signature covers the whole release.
- The public key ships in the app (`src/app/update-key.pem`). Until it exists, nothing is offered (`look` returns `no_update_key`).
- `scripts/release keygen <file outside the repo>` makes the key. Releases run on the owner's machines and never on Actions.

This needs no git tags on the installed computer, no `allowed_signers` file and no extra tool (Node's `crypto` does Ed25519). Plan sections "Finding a release", the `update.signed` check and D1 are rewritten to match.

### G3 — `pantheon.release/v1` already has a user

Sosia already writes `schema: "pantheon.release/v1"` (`update.ts:13`). Its `Manifest` type (`:22-38`) differs from the plan's example:

- It has `breaking_versions` and `files`, which the plan lacks.
- It lacks `surface`, `migrations` and `checks.gate_run`, which the plan has.

If Vulcan's JSON schema made those required, the first product built to the standard would fail it. Resolution: Sosia's fields are the v1 core. `files`, `breaking_versions` and `checks.steps` are required. `surface`, `migrations` and `checks.gate_run` are optional. su-01 tests the schema against a manifest of Sosia's shape.

### G4 — One request, not one per release

The plan reads every manifest between the installed and the target version. Sosia's manifest carries `breaking_versions`, every breaking release so far, so `judge` (`update.ts:116-123`) sees a skipped breaking release from the newest manifest alone. Adopted. One rule is added: the release script copies the previous release's `breaking_versions` forward and refuses to release when it can't read them. The release guard fails when the list shrinks.

### G5 — Private repos (owner question)

The comment: *"a product whose repository is private ... an installed copy finds no update there."* Checked on 2026-12-30:

- `mdostal/gigradar` is public. `https://github.com/mdostal/gigradar/releases/latest/download/latest.json` answers 200 with no sign-in.
- `mdostal/sosia` is private. Its `releases/latest/download/release.json` answers 404 with no sign-in. (Sosia has no releases yet either, so the 404 doesn't prove which cause wins.)
- `gh repo list mdostal`: 60 private and 40 public repos.

Options:

1. **A release place on the owner's own network** (served from the gate host, reachable over the private network). Nothing becomes public. Installed copies off that network get no updates.
2. **A public release-only repository** (per product, or one shared repository) that holds only the signed files. This makes each product's built program public, which for a JS product is close to its source.
3. **A read token shipped in each installed copy.** That is a secret in plain text on every install, which the standard forbids. Rejected.

Resolution: the core takes the release address from `update.config.json` (`release.address`), as Sosia's `look` already takes `address`. Public repos use GitHub Releases. Which place private products use is **for the owner to decide**, because option 2 makes something public. Story su-08 holds that decision and blocks no other story. Until it is answered, a private product's audit reports `update.address`: no readable release place.

### G6 — Auto-install raises the cost of a wrong "easy"

With a button, a wrong "easy" label still passed a human. With auto-install, nobody sees it. Sosia labels releases from commit subjects (`describeCommits`, `:205`), with no surface check. Resolution: the updater installs an easy release by itself only when the manifest's `checks.steps` contains `release-guard`. Otherwise it treats the release as easy but asks, like a breaking one, without requiring a snapshot. `maintain` reports `update.release-guard` until the guard is a gate step.

### G7 — What the off switch turns off

Sosia: `updates: false` in the install's `settings.json` means it doesn't look at all (`updatesOn`, `:180`; `look` returns `why: "off"`). Adopted as the standard's meaning: off means no looking, no download and no install. The status contract reports `updates: "off"`, so `maintain` and the board can see it. Turning it off never touches a pending restore point.

### G8 — "Says so afterwards"

The plan's status contract has `last_result` but nothing that shows the result to the person once. Added `notice: { version, summary, shown: false }`. The product shows it at the next start or the next UI visit, then sets `shown: true`.

### G9 — Overlap with #136

PANT-4427's branch (`docs/installed.md`, points 4 and 7) defines "updates itself (vulcan#64)" and "says what it is: installed version, newest version and last update result". That second definition would drift from this status contract. Resolution: this epic owns the format (`schemas/update-status.v1.json`), and #136's checks read it. Noted for PANT-4431, which this ticket blocks.

### G10 — `vulcan fleet` exists

The plan has the fleet listing "ride on #62's fleet command". `bin/vulcan.mjs:8` has `vulcan fleet` (baseline + maintain per repo, `lib/fleet-check.mjs`). su-07 adds the update checks to `maintain`, and `fleet` lists them with no second walker.

### G11 — Tauri's own signature

gigradar's release carries `latest.json` and `*.app.tar.gz.sig` (`gh release view v0.59.0 -R mdostal/gigradar`). That is Tauri's updater format, signed with Tauri's own key. Resolution: the desktop adapter keeps Tauri's signature for the bundle, and also requires `release.json` + `.sig` and the core's verdict before Tauri installs. The adapter is deferred (G14), and the Rust port is chosen when it is built.

### G12 — Who cuts the release

D3 (releases from `main`) is adopted. Promotions to `main` are merged by a human (`docs/promotion.md` step 7, #61 option A), so every release is human-approved. Making the release (`scripts/release --publish` with the key) is still a hand step on the owner's machine, as in Sosia. The owner's goal is that releases *reach installed copies* without hand work, and auto-install does that. Automating the release cut itself would need a pantheon-v2 hook and the key on the gate host. It is out of scope, and noted as a follow-up. `maintain` adds `update.release-lag`: `main` has commits after the newest release's `commit`.

### G13 — The key can't be lost

Installed copies only take releases signed with the key they ship. A lost private key means every install needs a hand reinstall. Resolution: one key per product (a leak or loss hits one product). The private half lives in Portunus (`portunus-drop`) and is read at release time, never written into a repo. Rotation: a release signed by the old key ships the new public key. That is su-04's `keygen --rotate` and its test.

### G14 — Scope of this epic

Done-when needs: the standard, a provisioned product doing easy and breaking updates in a test, automatic rollback, the guard, the audit, and one issue per product. Container, desktop and hosted adapters are not in it, and gigradar's adoption is gigradar#667. Resolution: these stay in the epic as su-10, filed `backlog` so they aren't lost. gigradar gets its issue from su-09 like every other product.

## Decisions as taken (written down per PANT-4429)

| #   | Decision                                                                                              | Source |
| --- | ----------------------------------------------------------------------------------------------------- | ------ |
| D1  | Ed25519 signature over the bytes of `release.json`, `files[]` with sha256 and size, public key shipped in the product, one key per product, private half in Portunus | #64 newest comment, G2, G13 |
| D2  | One shared updater package in its own new private repo, outside each product and outside Vulcan's run (ADR 0001). Core extracted from Sosia's `update.ts` | #64 newest comment |
| D3  | Releases from `main`                                                                                  | #64 newest comment |
| D4  | Easy updates install by themselves when idle and say so afterwards; breaking ones ask; off switch stays | owner decision 2026-12-30 |
| D5  | Snapshots kept 14 days, always at least the newest                                                     | #64 newest comment |
| D6  | Hosted: the operator runs the update; easy ones apply when idle, breaking ones are announced to tenants and confirmed by the operator | proposal, taken from the plan |
| D7  | **Open, owner:** where private products put their releases (G5)                                        | su-08 |
