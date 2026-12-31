# ADR 0002: Settings screens reopen the UI for settings only (PANT-3888)

- **Status:** **Accepted** by the owner on 2026-12-28
- **Date:** 2026-12-29
- **Decided by:** the owner: "Vulcan does need to get its setting screen [...] it also needs to run through just like you did the whole brand guide and everything else"
- **Replaces:** the parallel proposal [0002-pant-3887-settings-screen](0002-pant-3887-settings-screen.md)
- **Recorded by:** vulcan-build (PANT-3888)

This ADR supersedes one part of [ADR 0001](0001-pant-899-runtime-ui-maintain.md):
Q4, and only for what is listed below. For everything else ADR 0001 Q4 stands.

## Context

ADR 0001 Q4 (2026-12-08) froze `web/`, `server/` and `src-tauri/` to bug fixes only.
New capability goes into the CLI and `lib/`.

vulcan#89 asks for one owner-wide settings file: one choice per layer, with a strictness
(`required`, `preferred`, `allowed`, `off`) and a line saying why. One of its done-when
items is: "The settings can be read and changed in the UI and on the command line." #89
also says: "ADR 0001 (12/08) froze Vulcan's UI. The product standard and this request
both need a settings screen. The plan starts with a new ADR for the owner to accept."

The product standard (`docs/product-standard.md`) says every product has a full UI for
everything it holds and does. Under the freeze, Vulcan's owner-wide settings could only
be read and changed in the CLI.

The settings screens write a file that controls what Vulcan writes into every repo. The
local server is unauthenticated today, and `PATCH /config` merges the request body with
no schema check (`server/index.mjs:345-357`). Opening the UI for settings therefore needs
server guards. The design is in `.pHive/epics/vulcan-settings/docs/design-discussion.md`
(revision 2), section 6.6, and the security audit is `security-review.md` in the same
folder.

## Decision

### Q4 is superseded for the settings screens only

New UI work is allowed in `web/`, `server/` and `src-tauri/` for exactly these items:

- **`/settings`**: every layer with its choice, strictness, why line and how many repos
  differ. One layer is edited and saved at a time.
- **`/settings/setup`**: the first-run walk. Pick a shipped set ("ours" or "plain"), then
  one layer per step with our choice filled in, then review and one save. A skipped layer
  is recorded as `not_chosen`, never as "no".
- **`/settings/differences`**: every repo that differs from the settings, with its reason.
  Read-only.
- **A server settings route** (`GET /settings`, `PATCH /settings/layers/:layer`, and a
  read of repo differences) that is a thin wrapper over `lib/settings.mjs`, with these
  guards:
  - stays bound to `127.0.0.1`;
  - an app-wide `onRequest` hook checks `Host`, and checks `Origin` against an explicit
    allowlist on state-changing requests;
  - no permissive CORS (no `*`, no reflected Origin, no credentials);
  - JSON only, 64 KiB body limit, the merged document validated by the one shared
    validator including the secret scan, unknown keys rejected;
  - `ETag` / `If-Match` against lost updates;
  - the file path is fixed at server start, never taken from a request;
  - lowering a `required` layer needs an explicit confirmation field;
  - writes need the local bearer token from `$VULCAN_HOME/server-token` (B8, accepted).
- **The minimum shared component extraction** the screens need: one shared
  `web/src/components/EditableField.tsx`. Moving the existing Config and WorkspaceDetail
  screens onto it is optional.

### The brand and look of the whole app are in scope too

Added with the owner's acceptance. `web/` has no stylesheet today. The app gets its brand,
logo, motion rules and tokens first, through the hive's skills, and the existing screens
(workspaces, one workspace, project map, repo config) are drawn and styled with them, in
light and dark. Their behaviour does not change. This replaces owner question B15.

A second epic, taking in a repo and offering what it is missing (triage `t-002`), needs
screens of its own. Its plan brings its own ADR.

### Everything else stays frozen per ADR 0001 Q4

No other new UI features in `web/`, `server/` or `src-tauri/`. The existing `/config`
screen keeps its behaviour (its nav label may change to "Repo config"). The UI is not
moving to Janus as part of this decision. Mechanical edits to `server/` forced by `lib/`
refactors in the settings epic count as bug-fix class: no new route, no new behaviour.

### Gates on the UI stories

The UI stories in epic `vulcan-settings` do not start until both hold:

1. The owner has accepted this ADR. Done on 2026-12-28.
2. The brand is settled, the owner has picked the logo, and the screens are drawn with
   `/plugin-hive:design` and judged by Ariadne in light and dark (vs-17, vs-18). The owner
   is shown the drawings; building does not wait for a separate approval.

The settings model, rule generation and CLI stories are not gated by this ADR.

### Note: ADR 0001 Q5 text is stale

ADR 0001 Q5 describes `maintain()` checking "the canonical `ci.yml`/`promote.yml`
workflows that `provision` sets up". That no longer matches the repos' rule that GitHub
Actions is not used and that `vulcan maintain` reports an existing `.github/workflows`
directory as drift. This ADR does not change ADR 0001; the note is here so a reader does
not take Q5's wording as current.

## Consequences

- Once accepted, PRs that add the settings screens, the settings server route and the
  shared `EditableField` are in scope. Other UI feature PRs are still declined (see
  [Contributing](../contributing.md#ui-frozen-bug-fixes-only-pant-899)).
- After acceptance, the "frozen" wording in `CONTRIBUTING.md`, `docs/contributing.md`,
  `VISION.md`, `README.md`, `docs/index.md`, `docs/architecture.md` and the ADR nav in
  `mkdocs.yml` is updated to say "frozen except settings (ADR 0002)". Not before.
- The server gains a Host/Origin hook for the whole app, which also covers today's
  `/config` and `/workspaces` routes.
