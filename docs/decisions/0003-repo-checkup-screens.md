# ADR 0003: Repo check-up screens reopen the UI for `/repos` only (PANT-3966)

- **Status:** **Proposed**. The owner agreed on 2026-12-29 to decide after seeing rc-10b's
  drawings (Q18)
- **Date:** 2026-12-29
- **Decided by:** not yet decided. The plan itself is accepted (A0). See
  `.pHive/epics/vulcan-repo-checkup/docs/owner-questions.md` (A0, Q18)
- **Recorded by:** vulcan-build (PANT-3966)

If accepted, this ADR supersedes one more part of
[ADR 0001](0001-pant-899-runtime-ui-maintain.md) Q4, for the items listed below only. It
adds to [ADR 0002](0002-vulcan-settings-ui.md) and changes nothing in it. For everything
else ADR 0001 Q4 stands.

## Context

ADR 0001 Q4 (2026-12-08) froze `web/`, `server/` and `src-tauri/` to bug fixes only.
ADR 0002 lifted that for the settings screens and said: "A second epic, taking in a repo and
offering what it is missing (triage `t-002`), needs screens of its own. Its plan brings its
own ADR." This is that ADR.

vulcan#93 asks Vulcan to keep a list of every repo it knows, check each one piece by piece
(kickoff, brand, logo, motion, tokens, drawings, judgement, tests, checks before merge, docs,
licence, download, self-update), offer to fill each gap, and show the logo panel so the owner
can pick "in Vulcan". It says this works "in the UI and on the command line, from the same
code", and that "a check-up changes nothing in a repo". The product standard
(`docs/product-standard.md`) says every product has a full UI for everything it holds and
does.

This epic is the first time Vulcan reads repos it does not own and shows their content.
Repo files and judge output are untrusted. The design is
`.pHive/epics/vulcan-repo-checkup/docs/design-discussion.md` (revision 2), sections 3.2,
3.8, 3.9 and 3.12. The security audit is `security-review.md` in the same folder.

Facts checked on this branch (from `dev` at `fed917f`):

- The server binds `127.0.0.1` (`server/index.mjs:432`) and has no request guard yet. The
  guards come with vs-12 in epic vulcan-settings, which is not merged.
- The Tauri shell has no content security policy (`src-tauri/tauri.conf.json:31`,
  `"csp": null`).
- The web app has four routes (`web/src/App.tsx:30-33`).
- The brand kit lives in `tools/brand-kit` (`judge.mjs`, `generate.mjs`, `prepare.mjs`,
  `shared.mjs`, `PROMPT.md`). Its `panel.json` holds judges, votes, table, runoff and moved,
  but not the judges' arguments.

## Decision

### Q4 is superseded for the repo check-up screens only

This ADR lifts ADR 0001 Q4 for `/repos*` only. It opens exactly three screens, `/repos`,
`/repos/:owner/:repo` and `/repos/:owner/:repo/panel/:run`, and no other. Every new route sits
behind ADR 0002's guards, which come with vs-12 (next section).

New UI work is allowed in `web/`, `server/` and `src-tauri/` for exactly these items:

- **`/repos`**: every repo Vulcan knows, with status counts (unknown is never counted as
  missing), last check-up, "Add repo", filters and "Check all" (one repo at a time, with Stop).
  Each repo also shows its state (In sync, Different, Not chosen, Not checked) with a why line, and
  the owner's choice for it (Follow my settings, Keep what it has, Leave it alone), made inside the
  row. This was added on 2026-12-29 from the owner's answers; see epic `vulcan-repo-standing`.
- **`/repos/:owner/:repo`**: one row per piece with a word, a mark and a why line. The offer
  opens inside the row. A "Work asked for" section lists the tickets Vulcan filed, from its
  own records.
- **`/repos/:owner/:repo/panel/:run`**: the logo candidates, the score table, the runoff, the
  judges' arguments and the owner's pick.
- **Server routes** that are thin wrappers over `lib/`: `GET /repos`, `POST /repos`,
  `DELETE /repos/:owner/:repo`, `GET` and `POST /repos/:owner/:repo/checkup`,
  `POST /repos/:owner/:repo/pieces/:piece/answer`, `GET /repos/:owner/:repo/panel/:run`,
  `GET /repos/:owner/:repo/panel/:run/marks/:id.png`, `POST /repos/:owner/:repo/panel/:run/pick`,
  and for the state and the choice: `POST /repos/:owner/:repo/state`,
  `GET /repos/:owner/:repo/keep-preview`, `POST /repos/:owner/:repo/choice`. The choice route
  refuses `If-Match: *`.
- **The Tauri content security policy**, set before the screens ship, to at least
  `default-src 'self'; img-src 'self' data:; script-src 'self'; object-src 'none'; frame-src 'none'`.
- **The components** listed in `ui-notes.md` section 10, reusing `EditableField`,
  `ConfirmDialog` and the other settings parts. No second dialog, badge or button family.
- The nav becomes `Workspaces | Repos | Settings | Repo config`.

### The routes reuse ADR 0002's guards and add none of their own

The routes merge only after vs-12. They use its app-wide `onRequest` hook (Host and Origin
checks), its bearer token from `$VULCAN_HOME/server-token`, its 64 KiB JSON-only body rule and
`ETag` / `If-Match`. They add no token, cookie, session or CORS of their own. Route params are
checked by pattern: `:owner/:repo` as a GitHub slug, `:piece` in the piece registry, `:run` as
a UTC time, `:id` as a kit candidate id. No request field picks a file path, a ticket sink or a
target. One test walks every registered route and checks that each non-GET route refuses a
missing token, a foreign `Origin` and a foreign `Host`.

### UI and command line share the same lib code

Every screen calls the same `lib/` function as its command (`vulcan repos`, `vulcan checkup`,
`vulcan offer`, `vulcan panel`). The server sends the piece list, order, statuses, why lines
and offer options; the web app keeps no copy of them. Each screen shows the matching command
in a footer. `vulcan panel run` (which spends model money) is command line only; no route
starts it, and no route takes a key.

### A check-up is read-only against the target repo

A check-up makes only GET calls to GitHub. It imports no write function. A test runs
`checkup` and `checkup --all` with a recording runner and fails on any non-GET `gh` call, any
`git push`, and any Multica call that changes something. The check-up may write one file
outside the repo, `$VULCAN_HOME/checkups/<owner>__<name>.json`. Every local file the epic
writes is listed in [Repo check-up: the rules](../checkup.md#local-files), the one page that
says what a check-up does.

### The panel reads the kit's run folders and serves only checked PNGs

The panel reads `brief.json`, `panel.json` and `marks/<id>.png` from a `tools/brand-kit` run
folder. Vulcan redoes none of the kit's work. The kit gets one change: `tally` also writes the
judges' arguments into `panel.json`.

- Local run folders are read with `lstat`; any symlink is refused. Cached copies of committed
  runs live under `$VULCAN_HOME/cache/`, with paths built only from the checked slug, run and
  id, then checked to stay under the cache root.
- The marks route checks the PNG signature and a 2 MiB cap, and answers `image/png` with
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'` and
  `Content-Disposition: inline`.
- Repo HTML and SVG (`contact-sheet.html`, `brand-guide.html`, any `.svg`) are never served
  and never put in `dangerouslySetInnerHTML`, `srcdoc` or `<object>`. Judge text, brief names
  and reasons render as plain React text.
- Judge output never goes into a ticket.

### The logo pick goes through a PR

The owner's pick writes `selected.yaml` with a YAML serializer from checked fields, on a new
branch `vulcan/logo-pick-<run>` in a throwaway clone (no hooks, no submodules, no code from
the clone run), and opens a PR. The push is a new branch or a fast-forward, never a force, and
never to the working branch. The pick select starts empty; it never defaults to the panel's
winner. The judges advise; only the owner's pick writes the file. Replacing a picked logo
needs an explicit yes, checked in `lib` (a 409 from the route without it). The guard also
reads Vulcan's own record of the pick, so deleting `selected.yaml` does not remove it.

### Archive refs are create-only

Accepting "change" or "rebuild" first creates `archive/<piece>/<UTC>` at the commit the
check-up read, with `POST repos/<r>/git/refs`. If the name exists, a suffix is added. There is
no `PATCH` or `DELETE` on refs, no `--force` and no `+refspec` anywhere in this epic; a test
fails on any of them. If the archive ref cannot be made, no ticket is filed.

### It works without Pantheon

The screens, routes and commands work with an empty `PANTHEON_HOME`, no `multica` on the path
and `VULCAN_SETTINGS_SET=plain`. The repo list is `$VULCAN_HOME/repos.yaml`, joined with
Pantheon's lists only when they are there. Tickets go to the sink the `tickets` settings layer
names (GitHub issues or text output when there is no Multica). Pieces that need Pantheon (gate
steps from `pantheon.gods.yaml`) read "unknown", never "missing". Write actions refuse to run
until an owner settings file or `VULCAN_SETTINGS_SET` is there. Plain-set texts carry no
Pantheon names.

### Everything else stays frozen per ADR 0001 Q4

No other new UI features. The existing screens keep their behaviour. The UI is not moving to
Janus. The kit is not moved into `lib/`.

### Gates on the UI stories

The screen stories (rc-12, rc-13, rc-14, and rs-12 of `vulcan-repo-standing`) do not start until all of these hold:

1. The owner has accepted this ADR (Q18).
2. The app look exists: vs-17 and vs-19 merged (Q26 proposes no plain screens first).
3. rc-10b has drawn the three screens and their states, the repo states and the choice included, with `/plugin-hive:design`, in light
   and dark, at 1200 and 390 px, under `.pHive/design/repo-checkup/`, then
   `/plugin-hive:design-review` and Ariadne (or the Q27 fallback).
4. For the panel screen (rc-13) only: the owner has said yes to its drawing (Q28).

The server routes (rc-11) need gate 1 and vs-12, because `server/` is frozen until this ADR
is accepted. They do not wait for the drawings. The check-up, offer, ticket, archive and panel
`lib/` and CLI stories are not gated by this ADR.

## Consequences

- Once accepted, PRs that add the three screens, the routes above, the Tauri CSP and the
  listed components are in scope. Other UI feature PRs are still declined (see
  [Contributing](../contributing.md#ui-frozen-bug-fixes-only-pant-899)).
- After acceptance, the "frozen except settings (ADR 0002)" wording in the docs becomes
  "frozen except settings and repos (ADR 0002, ADR 0003)", and `mkdocs.yml` lists this ADR.
  Not before.
- Vulcan now serves bytes that come from repos it does not own. Only checked PNGs and text
  cross that line, and that rule must hold for any later screen that shows repo content.
- The Tauri CSP covers the whole app, not only these screens. An existing screen that relies
  on inline script or remote images would break; none is known today.
- Rate limits: a check-up costs about ten GitHub reads; "Check all" runs one repo at a time.
- Archive branches pile up in target repos, one per rebuild. Vulcan never deletes them.

## Alternatives considered

- **Command line only (keep the freeze).** Rejected: #93 asks for the pick "in Vulcan" and
  for the UI, and the product standard asks for a full UI.
- **Separate routes for the offer and for tickets.** Rejected: the offer opens in its row so
  the list stays in view, and tickets are a section of the check-up. A fleet-wide tickets view
  would be a fourth route and a new ADR change.
- **Serve the kit's `contact-sheet.html` or the repo's SVG logos.** Rejected: repo HTML and SVG
  can carry script; `contact-sheet.html` does not escape `'` (`tools/brand-kit/prepare.mjs:102`).
- **Start a panel run from the UI.** Rejected for this epic: it would put a model key behind a
  route. The command line runs it.
- **Write `selected.yaml` straight to the working branch.** Rejected: a PR shows the change,
  and Vulcan never pushes to the working branch.
- **Copy old pieces into the repo before a rebuild, or move or overwrite archive refs.**
  Rejected: a ref at the old commit keeps everything with no copying, and create-only refs
  cannot erase earlier archives.
- **Own auth for the new routes.** Rejected: two guard systems drift apart; ADR 0002's guards
  already cover the whole app.

## What owner answers could change this ADR

- **Q18:** not accepted means the check-up stays CLI only; rc-11 to rc-14 move to a later epic.
- **Q26:** "plain first" drops gate 2 for these screens.
- **Q27:** "wait for Ariadne" makes gate 3 wait for that skill.
- **Q28:** "no" drops gate 4; the panel screen is built after the drawing is shown.
- **Q22:** a typed yes instead of a dialog changes the replace-pick screen, not the server guard.
- **Q21:** "no" drops the "Use my defaults for every gap" button from the check-up screen.
- **Q20:** a different status look changes the marks and the brand addition, not the routes.
- **Q1, Q5, Q6:** a different repo list, ticket sink or key promise changes what "works
  without Pantheon" means in the section above.
- **Q17:** a different archive name changes the ref pattern, not the create-only rule.
- **A0:** no to the plan means this ADR is withdrawn.
