# Owner Questions: vulcan-settings

Source: vulcan#89, triage `t-001`. Same text as section 12 of `design-discussion.md` (revision 2);
section references (§) point there. Numbers are stable: answer by id (A1, B4, ...).
Each question has a proposal and one line why. 20 questions: A1-A5, B1-B15.

## Answers of the owner (2026-12-28)

The owner accepted the proposals below, with these changes and additions. Where this
section and a proposal differ, this section counts.

- **A1, languages:** very flexible. "I'm good with all of them." Node.js stays `preferred`,
  Python is chosen where its libraries are better, and any other language is `allowed` when
  it fits. Vulcan never pushes a rewrite.
- **A2, how programs talk:** as proposed.
- **A3, UI framework:** React with Vite by default; **Next.js for the heavier apps that are
  full apps**; Tauri for the desktop. "I'm fine with it flexing": `preferred`.
- **A4, local store:** SQLite, as proposed.
- **A5, licence:** asked per product, as proposed.
- **Not flexible:** the hive plugin and Mnemosyne memory. Both are `required` in "ours".
- **B1 to B14:** as proposed. B8: the token is used. B13: ADR 0002 is accepted. B14 no
  longer applies.
- **B15 is replaced:** the app goes through the whole brand process first (brand, logo,
  motion, tokens, drawings in light and dark), like Sosia did. See vs-17 to vs-20.
- **Icon (2026-12-28):** the maker in his helmet (6g5c) goes live. The furnace with one eye (3o3b)
  can be chosen in the settings instead. See vs-21.

"Ours" first has to equal today's output (vs-01 to vs-11). The new answers and `memory:
required` change that output on purpose, so they come in one separate, visible step: vs-16.

## Answers of the owner (2026-12-29)

- **Switching sets:** after setup the owner can switch between Ours and Plain, run setup again,
  import what a repo already has and run with it, or say "leave it alone, it's different".
- **Existing repos on `main`** keep working on `main` and keep their own checks until the owner
  says otherwise for each one. They show as yellow (different). No `dev` branch is made in an
  existing repo without the owner's yes. This changes S-8 (vs-03) and unblocks vs-11.
- **The one-sentence refresh** that PANT-4005 brings to votum and sosia is a documented
  exception for vs-11.
- **First save in setup:** the sixteen tiles may take one second to fill in, once. This is an
  exception to the 320 ms limit in `motion.yaml`. With reduced motion nothing moves.

## Part A: To ask (from vulcan#89)

Until the owner answers, each layer stays `not_chosen` in both shipped sets. Nothing is
inferred from what repos happen to use. A proposal below is not applied until accepted.

**A1. When is Python right?** (`when_python`)
Proposal: Node stays the main language; Python is right when the work depends on a library that
only exists, or is much better, in Python (ML, data, PDF, images), or the repo is already
Python. Strictness: `allowed`.
Why: it gives a test anyone can apply and never forces a rewrite.

**A2. How do programs talk to each other?** (`programs_talk`)
Proposal: HTTP on localhost between products, MCP for tools an agent calls, events allowed;
links between products still go through optional adapters (already known, in `interface`).
Strictness: `preferred`.
Why: each product must run alone, and plain HTTP needs nothing else running; agents already use
MCP.

**A3. UI framework and desktop shell.** (`ui_framework`)
Proposal: React with Vite for the web stack, Tauri for the desktop shell. Strictness:
`preferred`.
Why: one default stack lets brand tokens and Ariadne checks be shared, and "ends as a download"
needs a shell. This is a proposal, not a reading of what repos use.

**A4. Local store.** (`local_store`)
Proposal: SQLite in the app's data folder. Strictness: `preferred`. ("Own store in each
product" stays `required` through `interface`.)
Why: it needs no server, and the product standard's own example names SQLite.

**A5. Licence per product.** (`licence`)
Proposal: no owner-wide default; `provision` and the walk ask per product, and the answer is
stored in that repo's override. Strictness: `preferred` once answered.
Why: #89 says per product, and a wrong default licence is costly to undo.

## Part B: Design decisions for the owner

**B1. Settings file location.** Proposal: `$VULCAN_HOME/settings.yaml` (default
`~/.vulcan/settings.yaml`), overridable by `VULCAN_SETTINGS`; the container mounts it read-only
at `/etc/vulcan/settings.yaml`. Why: `~/.vulcan` already holds per-user state, and a mount
outside `/work` keeps it away from checkouts.

**B2. Format.** Proposal: YAML with `schema_version`, `js-yaml` `CORE_SCHEMA`, one known path;
drop the unused `cosmiconfig` and `inquirer`. Why: the repo reads YAML everywhere, and one path
is easier to reason about than a search.

**B3. Repo override location.** Proposal: `.vulcan/settings.yaml` in the repo, read only from
the merged working branch; no CODEOWNERS entry in v1. Why: it lives with the repo, shows in PRs,
works without Pantheon; `fleet` already reports new or changed overrides.

**B4. Can a repo override a `required` layer?** Proposal: it may record a deviation with a
reason, which is reported and never applied; only the owner file accepts it
(`accepted_deviations`, by reason hash). Why: "a repo may differ" stays true while `required`
still means required.

**B5. What each strictness does.** Proposal: the table in §6.1 (`required` blocks, `preferred`
advisory, `allowed` information, `off` nothing; `not_chosen` writes and checks nothing new but
stays listed as open). Why: it maps onto the existing `advisory` flag and keeps "ours" parity.

**B6. A key missing from the owner file.** Proposal: falls through to the recorded `base` set
only; a file without `base` is refused for mutating runs. Why: a plain-based owner never
inherits Pantheon values when a release adds a layer.

**B7. No settings file at run time.** Proposal: mutating commands fail closed;
`VULCAN_SETTINGS_SET=ours|plain` is the explicit opt-in; Pantheon's dispatcher passes it before
this ships. Why: falling back silently would write Pantheon artifacts for a plain-set owner.

**B8. Server write guards.** Proposal: a local bearer token in `$VULCAN_HOME/server-token`
(mode 0600) for `PATCH`; lowering a `required` layer allowed in the UI with a confirm field;
`accepted_deviations` editable only in the CLI. Why: it narrows writers from any local page to
processes that can read the owner's home.

**B9. Rule-file audit and today's differing files.** Proposal: compare against the current
render plus a list of known earlier Vulcan outputs; a match gets an update PR; any other
differing file is `repo_owned` (ok, no PR). Why: "never overwrite" leaves no other safe reading,
and older Vulcan files still get upgrades.

**B10. Which hive defaults are "ours".** Proposal: `hiveDefaults()` as written today; Vulcan's
own `standard`/`false` becomes its repo override with a reason. Why: that is what every
provisioned repo gets today, so parity holds.

**B11. The plain set.** Proposal: values per the §4.1 Plain column (tickets, memory, meta repo,
branding `not_chosen`, keys from `env`); neutral names (`.claude/rules/ways-of-working.md`,
branch `vulcan/ways-of-working`); the name "Vulcan" and plugin-hive are allowed, Pantheon system
names are not. Why: the plain user picks their own tools in the walk, and done-when #3 names
Pantheon, Multica and Mnemosyne, not the tool itself.

**B12. Non-layer values and precedence.** Proposal: code root, meta repo, reference agent,
promotion thresholds, branch policy and gate steps go in `places` (owner file only); order is
base set, owner file, repo override, env, flags, except that a `required` choice always comes
from the owner file. Why: env vars and flags work today and must keep working.

**B13. ADR 0002 scope.** Proposal: supersede ADR 0001 Q4 for the settings screens and route only;
note Q5's stale `ci.yml`/`promote.yml` text without changing 0001. Why: #89 asks to undo the UI
freeze for settings, nothing more.

**B14. If ADR 0002 is not accepted in time.** Proposal: when the last non-UI story merges and the
ADR is still Proposed, the UI stories move to a follow-up epic and done-when #4 moves with them.
Why: the CLI half is useful alone and should not wait.

**B15. Settings screen styling.** Proposal: semantic HTML with text and borders for this epic;
a brand-token stylesheet for the whole app as a follow-up ticket. Why: `web/` has no CSS today,
and app-wide styling is outside this epic's done-when.
