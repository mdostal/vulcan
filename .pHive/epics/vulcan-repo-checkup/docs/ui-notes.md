# UI Notes: vulcan-repo-checkup

**Authors:** ui-designer and accessibility-specialist (plugin-hive `/plan`, epic `vulcan-repo-checkup`)
**Status:** planning input only. ADR 0001 Q4 freezes `web/`, `server/` and `src-tauri/`; ADR 0002
lifts that for `/settings*` only and says this epic "brings its own ADR"
(`docs/decisions/0002-vulcan-settings-ui.md`, "A second epic ... brings its own ADR"). Nothing here
is built until ADR 0003 is accepted (design-discussion Q18).
**Inputs read:** `design-discussion.md` (draft 1), `research-brief.md`, vulcan#93,
`.pHive/epics/vulcan-settings/docs/ui-notes.md`, stories vs-13, vs-17..vs-20, ADR 0002,
`web/src/App.tsx`, `web/src/screens/*`, `tools/brand-kit/{README.md,PROMPT.md,judge.mjs}`,
`origin/vulcan-settings-brand:.pHive/brand/brand-system.yaml` and
`.../logo-explorations/20261229T040800Z/panel.json`, plugin-hive skills `design`, `design-review`,
`visual-qa`.
**Tooling:** `cli-anything-frame-zero` is not installed (`which` returned nothing). Per the
persona fallback these are text specs and ASCII. Real drawings come from `/plugin-hive:design`
(section 9).

## 0. Ground rules (carried from vulcan-settings, not repeated)

- **One design system.** These screens use the app shell, tokens, fonts, motion file and shared
  parts that vs-17..vs-19 give the app. No new colour, font, radius or spacing value. Where a
  status needs a look the brand does not have yet, section 2 proposes it as an addition to
  `brand-system.yaml` through the brand process, never as a local style.
- **Render from the server.** The piece list, titles, order, statuses, why lines, offer options
  and their `about` lines all come from the server (which calls `lib/checkup.mjs`,
  `lib/checkup-pieces.mjs`, `lib/brand-panel.mjs`). The web app keeps no copy of the 13 pieces,
  the same rule settings ui-notes section 2 set for layers.
- **Same code as the CLI.** Every screen below names its CLI command. The screen and the command
  call the same lib function; tests compare their output on the same fixture.
- **Text only.** Why lines, reasons, judge arguments and brief text render as text, never HTML
  or Markdown (settings S-27, vs-13 criterion "no dangerouslySetInnerHTML").
- **Verified facts used here:** `App.tsx` has four routes and a `" | "` nav today; the brand file
  lives on `origin/vulcan-settings-brand` (not dev yet) with `light` and `dark` role blocks and
  the rules "Red is only for something that failed", "Straw and purple ... only for a repo that
  differs", "Never colour alone", "dashed means not chosen". The real panel run has 30 judges,
  30 votes, an 18-row table with six `dims`, a runoff and `moved`, and **no arguments** in
  `panel.json`. Not verified: whether `marks/<id>.png` have a transparent or white background
  (it decides how they show on dark, Q-U6).

## 1. Screens and routes

| Route | Screen | Purpose | CLI (same lib call) |
|---|---|---|---|
| `/repos` | Repo list | Every repo Vulcan knows, its standing, last check-up; add, remove, check all. | `vulcan repos`, `vulcan repos add/remove`, `vulcan checkup --all` |
| `/repos/:owner/:repo` | Check-up | One row per piece: status, why, remembered answer, offer. | `vulcan checkup <repo> [--json]` |
| (in the check-up row) | Offer | Gap: defaults / choose / not now / not needed. Present: keep / change / rebuild. | `vulcan offer <repo> <piece> ...` |
| (section of the check-up) | Tickets filed | What Vulcan filed for this repo, where, in which order, and the archive branches it made. | proposed `vulcan checkup <repo> --tickets` (Q-U4) |
| `/repos/:owner/:repo/panel/:run` | Panel | Candidates, scores, runoff, arguments, the owner's pick. | `vulcan panel <repo> [--run]`, `vulcan panel pick` |

Nav becomes `Workspaces | Repos | Settings | Repo config` (vs-19 shell). "Repos" sits before
Settings because it is the daily screen; Settings is the mould it is checked against.

The offer and tickets are **not separate routes**: the offer opens in place in its row (the
settings `[Edit]` disclosure pattern, so the list stays in view), and tickets are a section of
the check-up. ADR 0003 therefore lists three routes, as design-discussion §3.10 does. If the
owner wants a fleet-wide tickets view, that is a fourth route (Q-U4).

## 2. How a piece status reads (load-bearing)

Five statuses, plus two flags. Each has a **word, a mark (shape) and a why line**. Colour is
never the only signal, and the brand rules forbid red for "missing" (it is not a failure) and
straw/purple outside repo differences. So the mark carries the meaning, like the strictness bars:
the status mark is a small mould that is full, cracked, empty, struck through, or a question.

| Status | Word | Mark (decorative, `aria-hidden`) | Role (light / dark) | Never |
|---|---|---|---|---|
| there | **There** | full mould + tick | `done` text and mark, no fill | - |
| old | **Old** | half-filled mould | `ink` text, `ink` outline, half fill `line` | straw (reserved for repo differences) |
| missing | **Missing** | empty mould, solid outline | `ink` text SemiBold, `edge` solid outline | red; the word "error", "failed" |
| not_needed | **Not needed** | mould struck through | `soft` text, no outline | an empty cell; "No" |
| unknown | **Unknown** | circle with "?" , dotted outline | `soft` text, `edge` **dotted** outline, `link_pale` behind | dashed (means not chosen), the word "missing", red |
| flag: owner_picked | **Your pick** | small seal | `link` outline | - |
| flag: changed without a yes | **Changed without your yes** | warning triangle | `error` word and mark (this one is a real failure) | - |

- **Unknown vs missing** differ in four ways at once: word, mark (question vs empty mould),
  outline (dotted vs solid) and offer (only "Check again" vs make/choose). A colour-blind or
  greyscale reader still tells them apart. Unknown's why line always says why ("GitHub call
  failed: rate limit", "no standard for self-update yet", "gate steps need Pantheon").
- **Counts never merge them.** Summary text: "6 missing, 1 old, 2 unknown, 4 there", in that
  order; never "8 problems". Unknown is never in the missing count (design §3.2).
- **Proposal, brand process:** dotted vs dashed outline and the five moulds are new marks. They
  go into `brand-system.yaml` as a `piece_status` block (like the existing `strictness` block)
  through `/plugin-hive:brand-system` in the brand chain, not as CSS invented in this epic
  (Q-U1). Until then the word plus mark carries it in plain HTML.
- **Contrast** (computed from `brand-system.yaml` roles on `origin/vulcan-settings-brand`, WCAG
  formula): light `done` on `lift` 6.98, on `page` 5.88; `ink` 11.33/9.53; `soft` 6.54/5.50;
  `link` 7.23/6.09; `error` 6.78/5.71; `edge` (outlines) 4.36/3.67 (needs 3:1). Dark `done` on
  `lift` 8.69; `ink` 12.35; `soft` 7.13; `link` 8.30; `edge` 4.29. `soft` on `link_pale` (the
  unknown pill): light 5.33, dark 5.86. All pass AA (4.5:1 text, 3:1 outlines). The half fill of
  "old" is decoration; the word carries it.

## 3. Repo list (`/repos`)

**Purpose:** see where every repo stands and pick one to work on.
**Data:** from `GET /repos` (`lib/repos.mjs` + the cached `$VULCAN_HOME/checkups/*.json`; no
GitHub call per row). Per repo: slug, source (`added` / `pantheon`), count per status, look-chain
progress (brand..judgement: how many there), last check-up time and commit, open tickets count.

```
+--------------------------------------------------------------------------+
| [logo] Workspaces | Repos | Settings | Repo config                       |
+--------------------------------------------------------------------------+
| Repos                                                       [h1]         |
| Every repo Vulcan knows, checked against your settings (Ours).           |
| 12 repos. Last full check 29 Dec 10:14.     [Check all]  [+ Add repo]    |
|                                                                          |
| Show [ All | Has gaps | Has unknown | Your pick waiting ]  Sort [Name v] |
|                                                                          |
| REPO              STANDING                          CHECKED     TICKETS  |
|--------------------------------------------------------------------------|
| mdostal/vulcan    4 there  1 old  6 missing  2 unk  29 Dec      3 open   |
|                   Look: 1 of 6 there                10:14                |
| mdostal/minerva   9 there  2 not needed  2 unknown  28 Dec      -        |
|   From Pantheon                                                          |
| org/new-thing     Never checked                     -   [Check now]      |
+--------------------------------------------------------------------------+
| On the command line: vulcan repos                                        |
+--------------------------------------------------------------------------+
```

- A real `<table>` with `<caption>` at 1200; at 390 each repo is a card (`<li>` with an `<h2>`
  link), same order: name, standing, checked, tickets. The repo name is the link to the check-up.
- Standing counts use the section 2 words and marks; zero counts are left out, not shown as "0".
- **Add repo:** opens a small inline form (not a modal): one labelled input `owner/name`,
  validated client-side with the same rule the server uses, then `POST /repos`. On success the
  row appears with "Checking..." and the check-up runs (design §3.8). Adding never provisions;
  the form says so in its hint: "Adds it to Vulcan's list and reads it. Nothing in the repo
  changes."
- **Remove:** in the check-up screen header, not on the list (fewer destructive targets on a
  dense list). Confirm dialog: "Remove org/x from Vulcan's list? Nothing in the repo changes;
  remembered answers are kept / deleted (Q-U5)." Pantheon-sourced repos have no Remove; they show
  "From Pantheon" and the line "Listed by Pantheon; remove it there."
- **Check all:** `POST` per repo in order, one at a time (rate limits, design §4). Progress is
  text: "Checking 4 of 12: mdostal/minerva" in a polite live region, plus a Stop button. Rows
  update as they finish.

| State | What shows |
|---|---|
| Loading | "Loading repos..." with `aria-busy` on the table. No skeleton shimmer. |
| Empty | h2 "No repos yet". "Add one by name, or run `vulcan import`." Primary: Add repo. |
| Never checked row | "Never checked" + [Check now]; no counts, never zeros. |
| Stale (settings changed after the check) | "Checked before your settings changed" under the time; Check again. |
| Server down | `role="alert"` "Can't reach the Vulcan server. Start it with `npm run dev:server` (no `vulcan serve` command exists today)." + Retry. |
| Add failed | inline under the input, `role="alert"`: "Not found or no access on GitHub" / "Already in the list" / name rule. Input keeps the value and gets focus. |
| Pantheon source unreachable | banner "Pantheon's repos couldn't be read; showing your own list." Never hides own repos. |

## 4. Check-up (`/repos/:owner/:repo`)

**Purpose:** see each piece of one repo, why, and answer the offers.
**Data:** `GET /repos/:o/:r/checkup` (last result): repo, ref, commit, checked_at, settings
source, and per piece `{piece, title, status, why, parts[], evidence[], owner_picked, decision,
offer}`. Tickets section reads the filed-ticket records (section 6).

```
+--------------------------------------------------------------------------+
| <- Repos                                                                 |
| mdostal/vulcan                                              [h1]         |
| Read dev at fed917f, 29 Dec 10:14. Settings: Ours.                       |
| A check-up reads only; it changes nothing in the repo.                   |
| 4 there, 1 old, 6 missing, 2 unknown.    [Check again]  [Remove...]      |
+--------------------------------------------------------------------------+
| PIECES, in the order they are made                         [h2]          |
|--------------------------------------------------------------------------|
| 1 Kickoff     [full] There      profile, north star, hive config         |
|--------------------------------------------------------------------------|
| 2 Brand       [half] Old        brand-system.yaml has no dark roles      |
|                                 [Keep] [Change...] [Rebuild...]          |
|--------------------------------------------------------------------------|
| 3 Logo        [half] Old        Candidates and panel, no pick yet        |
|                                 [See the panel ->]                       |
|--------------------------------------------------------------------------|
| 4 Motion      [empty] Missing   no .pHive/brand/motion.yaml   [Answer v] |
|   Waits for: Brand, Logo                                                 |
|--------------------------------------------------------------------------|
| 7 Judgement   [?] Unknown       Ariadne report path not known yet        |
|                                 [Check again]                            |
|--------------------------------------------------------------------------|
| 11 Licence    [empty] Missing   no LICENSE         [Answer v]            |
|--------------------------------------------------------------------------|
| 13 Self-update [?] Unknown      no standard for self-update yet          |
|--------------------------------------------------------------------------|
| 12 Download   [struck] Not needed  kind: tool (project-profile.yaml)     |
+--------------------------------------------------------------------------+
| WORK ASKED FOR (tickets)                                   [h2]          |
| ... section 6 ...                                                        |
+--------------------------------------------------------------------------+
| On the command line: vulcan checkup mdostal/vulcan                       |
+--------------------------------------------------------------------------+
```

- **Order** is registry order (ticket order), numbered, so the look chain reads top to bottom.
  The piece list is an `<ol>`; each row is an `<li>` with an `<h3>` (piece title). At 1200 the
  row is a grid (title, status, why, actions); at 390 it stacks: title, status, why, parts,
  actions full width.
- **Parts:** a row with parts (brand: light roles, dark roles, contrast, guide) gets a
  "Show parts (4)" disclosure listing each part with its own status word and mark, and each
  evidence file as a link to GitHub at the read commit.
- **Not needed** names its source: the profile key ("kind: tool") or the owner's reason with
  date. **Remembered answers** show as a line under the why: "Not now, 29 Dec. Asks again 28 Jan,
  or sooner if these files change." with [Answer again].
- **Waits for:** a piece after a gap in the look chain says what it waits on (design §3.5 blocks
  each look ticket on the one before). Its offer still works; the ticket is filed blocked.
- **Owner-picked logo:** "Your pick: 2x7d" seal on the row; Change/Rebuild go through the
  confirm dialog (section 5.3).
- **Check again:** `POST .../checkup`; the button shows "Checking..." and is disabled; the
  status region announces "Check-up done: 1 change" and the changed rows show "changed since
  last check" text for this view.

| State | What shows |
|---|---|
| Loading | "Loading the check-up..." `aria-busy`. |
| Never checked | h2 "Not checked yet" + primary Check now; no piece rows (no fake statuses). |
| Check-up running | Existing rows stay readable with "Checking..." in the header; no row disappears. |
| Whole check failed (no `gh`, no auth) | `role="alert"`: what failed and the fix ("`gh auth login`"). Last good result stays, marked "from 28 Dec". |
| One piece's call failed | that row is **Unknown** with the why; the rest stand. Never Missing. |
| Repo not in list (deep link) | "mdostal/x is not in Vulcan's list." + Add and check. |
| Settings missing / invalid | banner from the settings screens' copy (settings ui-notes §7) + link to `/settings`; statuses still show, offers that need a default say "no settings yet". |
| Logo changed without a yes | row flag (section 2) + why "selected.yaml changed at <sha> with no recorded yes". |

## 5. The offer (in the check-up row)

`[Answer v]` (gap) or the three buttons (present) expand a panel inside the row
(`aria-expanded`, `aria-controls`); one row open at a time; Esc closes and returns focus to the
button. The offer text and options come from the server's `offer` object.

### 5.1 Gap: missing or old-with-no-files

```
| 8 Tests   [empty] Missing  no browser tests; node runner not in verify |
| +--------------------------------------------------------------------+ |
| | What should Vulcan ask for?                       (fieldset legend)| |
| |  (o) Use my defaults                                               | |
| |      Unit tests per language, Playwright when it has a UI, all run  | |
| |      from scripts/verify. From Settings > Tests (Ours).  [See ->]  | |
| |  ( ) Choose                                                        | |
| |      ( ) node-test   Node's built-in runner; nothing to install.   | |
| |      ( ) vitest      Faster watch mode; one dev dependency.        | |
| |  ( ) Not now      Asks again in 30 days or when files change.      | |
| |  ( ) Not needed   Reason [______________________________] (1 line) | |
| |                                                                    | |
| | This files 2 tickets in GitHub issues on mdostal/vulcan, using     | |
| | /plugin-hive:test.                                                 | |
| |                                     [Cancel]  [File 2 tickets]     | |
| +--------------------------------------------------------------------+ |
```

- One radio group (native `<fieldset>`/`<legend>`; arrows move, Space picks). "Choose" reveals a
  nested radio group, each option with its one-line `about` (the StrictnessField pattern from
  vs-13: word, then meaning). "Not needed" reveals a required one-line reason (`EditableField`,
  500 chars, `aria-describedby` hint "Kept and shown on this row").
- The **primary button names the consequence** and updates with the choice: "File 2 tickets",
  "Save: not now", "Save: not needed". The preview line above it says where tickets go (from
  the `tickets` layer: Multica / GitHub issues / print) and which skill each names. Defaults
  means no second question (done-when 2): one click on the primary files.
- **No default yet** (layer `not_chosen`, e.g. licence in Ours): the "Use my defaults" radio is
  replaced by the settings `NotChosenPill` and "No default yet. Choose one here, or set it in
  Settings > Licence." Never a disabled "defaults" radio, never the word "No".
- **Missing skill** (motion-director, logo files, Ariadne, design Q7): the preview says
  "This ticket names motion-director, which is not in plugin-hive. The agent will stop and
  ask." in `soft` text with an info mark, not an error.
- **Print sink:** after filing, the ticket text appears in a read-only `<textarea>` with
  [Copy all] (copy result announced).

### 5.2 Present: there or old with files

`[Keep]` saves at once (no panel), then shows "Kept, 29 Dec. Asks again when these files change."
with [Answer again]. `[Change...]` opens a panel with one required line "What should be
different?" and the archive note. `[Rebuild...]` opens a panel with the archive note only.

```
| Rebuild Brand?                                                     |
| Vulcan first keeps the current files on a new branch               |
| archive/brand/<time>, then files 1 ticket (/plugin-hive:brand-     |
| system). If that branch can't be made, nothing is filed.           |
|                                       [Cancel]  [Keep old, rebuild] |
```

- Result line after success: "Old files kept on archive/brand/20261229T0500Z [view on GitHub].
  1 ticket filed [#123]." in the polite live region and in the row.
- Archive failed: inline `role="alert"`: "Couldn't make the archive branch (GitHub said: ...).
  No ticket was filed." Panel stays open with the choice kept.

### 5.3 Owner-picked piece (the logo): confirm

Change or Rebuild on a row with `owner_picked: true` opens a native `<dialog>` (`showModal()`),
the vs-13 `ConfirmDialog`, before the panel's request is sent:

```
+------------------------------------------------------------+
| Replace your picked logo?                       [h2]       |
|                                                            |
| You picked 2x7d on 29 Dec. [image of 2x7d, 64 px]          |
| Rebuilding archives it on archive/logo/<time> and starts a |
| new exploration. Every later look ticket still says "never |
| redraw a picked logo" until you pick again.                |
|                                                            |
|                     [Keep my pick]   [Replace my pick]     |
+------------------------------------------------------------+
```

- **Keep my pick** has default focus (destructive dialog rule, settings ui-notes §8). Esc =
  Keep. Focus returns to the button that opened it.
- Only "Replace my pick" adds `confirm_replace_pick: "logo"` to the body. A 409 from the server
  (no confirm) shows "Vulcan needs your yes to replace a picked logo" and reopens the dialog;
  it is never silently retried.

### 5.4 Write errors (all offers)

412 (decisions file changed elsewhere, `If-Match`): "Answers changed outside this screen.
Reload to see them." + Reload; the draft stays visible. 422: the server's field and rule inline.
Token missing/401: "This screen can't write: the server token is missing. Restart the server." Writes are hidden (not disabled) when the server says read-only.

## 6. Tickets filed (section of the check-up)

**Purpose:** see what Vulcan has asked for on this repo, in order, and where.
**Data needed (gap in the design):** design §3.5 files tickets but does not say where the record
of filed tickets lives. Proposal for architect: each decision record in
`checkup-decisions.json` gains `tickets: [{piece, sink, ref, url, blocked_by, filed_at}]` and
`archive_ref`. The section reads that, not the sink (no Multica/GitHub call to render).

```
| WORK ASKED FOR                                             [h2]  |
| Filed to GitHub issues on mdostal/vulcan.                         |
| 1 Brand       #123  /plugin-hive:brand-system   filed 29 Dec      |
|               Old files: archive/brand/20261229T0500Z             |
| 2 Logo        #124  /plugin-hive:logo-exploration  waits for #123 |
| 4 Motion      #125  motion-director (not in plugin-hive)  waits   |
| (Print sink)  3 tickets printed 29 Dec   [Show text]              |
```

- An `<ol>` in ticket order; each item: piece, ticket link (opens GitHub/Multica in a new tab
  with "(opens in a new tab)" in its accessible name), skill, "waits for", archive branch.
- Status of a ticket (open/closed) is **not** shown in v1: it needs a sink read per ticket.
  Proposal: show "filed", link out, and let the next check-up show the piece's file status,
  which is the real evidence (Q-U4).
- Empty: "Nothing asked for yet. Answer an offer above." Filing failed mid-way (ticket 2 of 3):
  `role="alert"` naming which were filed and which not; [File the rest] re-uses the idempotent
  marker, so retrying never doubles.

## 7. The panel (`/repos/:owner/:repo/panel/:run`)

**Purpose:** let the owner look at the logo candidates and what thirty AI judges said, and pick.
The panel advises; the owner decides. **Data:** `GET .../panel/:run` from `lib/brand-panel.mjs`
over the kit's own outputs: `brief.json` (name, directions), `panel.json` (`judges`, `votes`,
`table[] {id, mean, first, top3, worst, dims{idea, distinct, small, craft, feel, own}}`,
`runoff {winner|tied, rounds[]}`, `moved`, and, after the kit change in design §3.7,
`arguments`), images from `GET .../marks/:id.png`.

```
+--------------------------------------------------------------------------+
| <- mdostal/vulcan                                                        |
| Logo panel, run 29 Dec 04:08 (20261229T040800Z)            [h1]          |
| 30 AI judges scored alone; 30 argued and voted. They stand in for        |
| people and are not people. You decide.                                   |
| Panel's choice: 2x7d (11 judges changed their first choice).             |
+--------------------------------------------------------------------------+
| THE FIVE BEST                                               [h2]         |
| [2x7d img]   [5o7b img]   [2g4b img]   [1x0b img]   [1x4b img]           |
|  on light / on dark / at 16 px, per candidate                            |
|  2x7d  7.81  first 14  top3 19     ...                                   |
|  ( ) pick   ( ) pick   ...                                               |
+--------------------------------------------------------------------------+
| WHAT THEY SAID about 2x7d                                   [h2]         |
| For (12)  "Reads at 16 px..."  - judge 4, a small-shop owner              |
| Against (5) "Close to a stock anvil..." - judge 17                       |
| Must fix (3) ...                                [Show all 30 answers]    |
| Candidate [ 2x7d v ]                                                     |
+--------------------------------------------------------------------------+
| THE VOTE                                                    [h2]         |
| Round 1: 2x7d 14, 5o7b 6, 2g4b 4, ...   (table, one row per round)      |
| Round 4: 2x7d 19, 5o7b 11  -> 2x7d                                       |
+--------------------------------------------------------------------------+
| ALL SCORES (18 candidates)                       [Show / hide]  [h2]     |
| table: id | img | score | first | top 3 | last | idea distinct small ... |
+--------------------------------------------------------------------------+
| Your pick: [ 2x7d v ] (defaults to none)        [Pick this one...]       |
| On the command line: vulcan panel pick mdostal/vulcan 20261229T040800Z <id>|
+--------------------------------------------------------------------------+
```

- **Top five large, each on light, on dark and at 16 px** (PROMPT.md STOP 2). One colour is not
  available before logo files exist (kit marks are PNG); the screen says so instead of faking it.
- **Image names:** each `<img>` has `alt="Candidate 2x7d, direction <brief direction name>"`;
  the direction's own text from `brief.json` is shown under it as visible text, so a screen
  reader user gets the idea in words. Small previews in tables are `alt=""` next to the id text
  (no double reading).
- **Tables, not charts.** Scores and runoff are real `<table>`s with `<caption>` and
  `<th scope>`; numbers to two decimals; sortable columns use `<button>` in the header with
  `aria-sort`. If a bar is added for the score it is `aria-hidden`, the number carries it.
  At 390 the all-scores table scrolls horizontally inside a labelled region (`tabindex=0`,
  `role="region"`, `aria-label="All scores, scrolls sideways"`); the five best become a
  vertical list.
- **Arguments** per candidate: For / Against / Must fix as three lists, judge name and persona
  line as text. A candidate `<select>` switches which candidate's arguments show; the change is
  announced ("Showing what judges said about 5o7b"). "Show all 30 answers" is a disclosure.
- **The pick never defaults to the panel's winner.** The pick select starts empty
  ("Choose a candidate"); the panel's choice is shown as information only (#93: the panel
  advises). "Pick this one..." opens a dialog: "Pick 5o7b? Vulcan opens a pull request on
  mdostal/vulcan that writes selected.yaml. Nothing is pushed to dev." [Cancel] [Open the pull
  request]. Result: PR link in the live region and at the top.
- **Already picked:** header shows "Your pick: 2x7d (PR #130)"; picking another goes through the
  section 5.3 replace dialog.

| State | What shows |
|---|---|
| Loading | "Loading the panel..." `aria-busy`; images lazy with fixed size boxes (no layout jump). |
| No run | "No logo panel for this repo yet." + the offer for Logo (back to the check-up) and the CLI `vulcan panel run`. |
| Run without votes (scored only) | Scores and five best show; Vote section says "Judges have not voted yet." Pick still allowed. |
| Tie | "A tie between 2x7d and 5o7b." No panel choice line. |
| No arguments (old `panel.json`, e.g. the real 20261229T040800Z run) | "This run did not keep the judges' arguments. Answers only." Show `panel.md` answers if read; never an empty list that looks like "no one argued". |
| Image missing | box with the id and "picture not found", alt says the same. |
| Pick failed | `role="alert"` with GitHub's message; nothing written; select keeps the choice. |
| Fewer than 30 judges answered | "27 of 30 judges answered" in the header (kit rule: all must answer), in `soft` text with info mark. |

## 8. Shared behaviour: widths, keyboard, focus, motion, screen readers

- **Light and dark:** every screen in both, roles only from `brand-system.yaml` `light`/`dark`
  (follows `prefers-color-scheme` plus the vs-19 switch). Logo candidates show on both grounds,
  because a mark that vanishes on dark is a finding.
- **Widths:** drawn and tested at 1200 and 390 (vs-18). No horizontal page scroll at 390 except
  inside the labelled all-scores region. Targets at least 44x44 px for row actions and dialog
  buttons (vs-18 criterion), text at least 13 px.
- **Landmarks and headings:** shell `<header>`/`<nav>`/`<main>`; skip link "Skip to content"
  first in tab order (vs-19 shell). One `<h1>` per screen; `<h2>` per section; `<h3>` per piece.
- **Keyboard:** Tab in reading order. Row actions are `<button>`s; links only for navigation
  (repo name, panel, GitHub). Radios native (arrows). Enter in the offer panel submits its
  primary button; the reason input never submits an empty reason. No single-key shortcuts
  (2.1.4). The panel's candidate cards are not clickable as a whole; the pick is the select plus
  button, so no hidden click targets.
- **Focus:** route change moves focus to the `<h1>` (`tabIndex=-1`). Opening an offer moves
  focus to its legend's first radio; closing (Cancel/Esc/success) returns it to the opening
  button. After Check again, focus stays on the button. After Add repo, focus goes to the new
  row's link. Dialogs: native `<dialog>`, trapped, Esc cancels, safe button focused, focus
  returns. Focus ring is the brand `focus` role, 3 px, 2 px offset (`focus_on_bar` on the bar).
- **Live regions:** one polite status per screen for "Checking...", "Saved", "2 tickets filed",
  "Showing what judges said about X"; errors `role="alert"`. Progress of Check all is text in
  the polite region, at most one update per finished repo (not per tick).
- **Reduced motion:** these screens need no motion. If `motion.yaml` (vs-17) defines a row
  expand or status change movement, it is used as written and its `reduced_motion` line applies:
  nothing travels, at most an instant change. No spinner that rotates; "Checking..." text
  instead. No auto-playing image carousel on the panel.
- **Screen-reader names (examples, final wording from the drawings):**
  - status: the word is real text; the mark is `aria-hidden`. Row reads "Brand. Old.
    brand-system.yaml has no dark roles."
  - actions carry the piece: "Rebuild Brand", "Answer Motion", "Check Judgement again",
    "Show parts of Brand, 4" (visible text "Rebuild" + visually hidden " Brand").
  - counts: "4 there, 1 old, 6 missing, 2 unknown" as one text node, not separate numbers.
  - panel: "Pick this one: 5o7b"; table captions "All 18 candidates, by score".
  - external links: "#123 on GitHub (opens in a new tab)".
- **Contrast:** section 2 numbers. Any new role added under Q-U1 is measured by the vs-17
  `scripts/verify` token check before use.

## 9. Gates before build (as ADR 0002 gated vs-12..15)

These screens are not built until all of these hold:

1. **ADR 0003 accepted** by the owner, listing `/repos`, `/repos/:owner/:repo`,
   `/repos/:owner/:repo/panel/:run`, the routes in design §3.10, and the components in section 10.
2. **The app look exists:** vs-17 (brand, logo, motion, tokens) and vs-19 (stylesheet, shell)
   merged. Our screens may ship plain-HTML first (design §5) only if the owner says so (Q-U7).
3. **Drawn with `/plugin-hive:design`** (proposed story **rc-10b**, like vs-18): all three
   screens plus the offer panel open (gap, present, no default yet, missing skill), the replace
   dialog, the tickets section and every state table row above, in light and dark, 1200 and
   390, under `.pHive/design/repo-checkup/` with `index.yaml`. Then `/plugin-hive:design-review`.
4. **Judged by Ariadne** in light and dark: no text below AA, no target below 44 px, no text below
   13 px (vs-18 criterion). Ariadne (`ariadne-ui-overhaul`) is not in plugin-hive (design Q7),
   so this gate cannot run today; see Q-U8.
5. The owner is sent the drawings on the ticket; building does not wait for a separate approval
   (ADR 0002 gate 2 wording), unless the owner says otherwise for the panel (Q-U9).

After build, a **judged-and-polished story (rc-14, like vs-20):** `/plugin-hive:visual-qa`
against rc-10b, Ariadne on the running app in light and dark, axe on every screen and state,
`/plugin-hive:polish-audit`.

Not gated: the CLI commands, `lib/` modules and server routes (ADR 0002 left model and CLI
stories ungated too).

## 10. Reuse and additions

**Reuse (from vulcan-settings, as built):** the vs-19 shell, tokens, fonts, motion.css;
`EditableField` (change line, not-needed reason); `ConfirmDialog` (replace pick, remove repo,
pick); `NotChosenPill` (no default yet); the StrictnessField layout (radio + one-line meaning)
for the choose list; the `ChecklistItem` row model; the `api.ts` wrapper and null-on-404; the
loading / missing / error tri-state; `If-Match` and 412/422 handling from vs-13; vitest +
Testing Library + user-event.

**Add:** `PieceStatus` (word + mark), `StatusCounts`, `RepoRow`, `AddRepoForm`, `PieceRow`,
`OfferPanel`, `ChoiceList`, `TicketList`, `CandidateCard`, `ScoreTable`, `RunoffTable`,
`ArgumentList`, `PickDialog` (a `ConfirmDialog` use, not a new dialog). No second button,
badge or dialog family.

**Screen tests worth naming in rc-11/rc-12:** unknown never renders the word Missing or the
missing mark; counts never add unknown to missing; a not_chosen layer shows no "Use my defaults";
replace without the dialog sends no `confirm_replace_pick`; the pick select starts empty; judge
text with `<script>` renders as text; a 17-piece server response renders 17 rows (no hard-coded
list).

## 11. UX open questions for the owner

Each with a proposal.

- **Q-U1 Status look.** The brand forbids red for missing and straw/purple outside differences.
  Proposal: the five moulds of section 2 (full, half, empty, struck, question; dotted outline
  for unknown) added to `brand-system.yaml` as a `piece_status` block through the brand process,
  green only for "There". Why: no new colours, and it reads in greyscale like strictness.
- **Q-U2 "Make all the gaps" button.** Proposal: yes, one "Use my defaults for every gap" button
  on the check-up that opens a preview listing every ticket in order before filing; CLI
  `vulcan offer <repo> --all --defaults`. Why: a new repo has six look gaps; six clicks of the
  same answer is friction. Needs the CLI flag added to design §3.9.
- **Q-U3 Typed yes for a picked logo.** The CLI needs `--yes-replace-pick logo`. Proposal: the
  screen uses the dialog of section 5.3 with "Keep my pick" focused, not a typed word. Why: same
  guard on the server (409), and typing is a barrier for some users with no safety gain here.
- **Q-U4 Tickets view.** Proposal: a section on each check-up (section 6), stored in the decision
  records, showing "filed" with a link, not live ticket status; no fleet-wide tickets route in
  this epic. CLI `vulcan checkup <repo> --tickets`. Why: live status needs a sink call per ticket
  and the next check-up already shows the real result.
- **Q-U5 Removing a repo.** Proposal: remembered answers and filed-ticket records are kept (so
  re-adding does not ask again), and the dialog says so. Why: the answers were real decisions.
- **Q-U6 Logos on dark.** If `marks/*.png` have a white background, they cannot be judged "on
  dark". Proposal: show them as they are on dark with the line "drawn on white; the dark version
  comes with the logo files", and ask the kit to keep transparent marks. Why: no faking.
- **Q-U7 Plain first?** Design §5 says our screens "can ship plain first". Proposal: no; wait for
  vs-19, because the owner asked that every screen go through the whole brand process first
  (owner answers 2026-12-28). Why: plain screens would be redrawn anyway.
- **Q-U8 Ariadne gate without Ariadne.** Proposal: until `ariadne-ui-overhaul` is in plugin-hive,
  the gate is `/plugin-hive:design-review` + `/plugin-hive:visual-qa` + axe in light and dark,
  and the ticket says Ariadne was not run (never a silent skip). Why: ADR 0002's gate names
  Ariadne; a gate nobody can run blocks forever.
- **Q-U9 Owner look at the panel drawing.** The panel is where the owner picks. Proposal: the
  panel drawing waits for the owner's yes before rc-12 starts (unlike ADR 0002, where building
  went on). Why: it is the owner's own decision surface; getting it wrong wastes his pick.
- **Q-U10 Show the CLI line on each screen.** Proposal: yes, a footer "On the command line: ..."
  per screen. Why: done-when 7 (someone without Pantheon) and "same code" become visible, and it
  costs one line.

## SCALE_CALL

```
SCALE_CALL: pre-exec
REASON: three new screens, an in-row offer with four answer kinds, a replace-pick dialog and a
        panel with images, tables and arguments. Load-bearing rules: unknown is never missing,
        no default when not_chosen, the pick never defaults to the panel winner, a picked logo
        needs a yes. Frame0 is not available; only text specs exist. Add story rc-10b
        (/plugin-hive:design + design-review + Ariadne or Q-U8 fallback) before rc-11/rc-12,
        and rc-14 (visual-qa, Ariadne, axe, polish-audit) after, mirroring vs-18 and vs-20.
```
