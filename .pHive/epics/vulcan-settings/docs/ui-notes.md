# UI Notes: vulcan-settings

**Author:** ui-designer (plugin-hive `/plan`, epic `vulcan-settings`)
**Status:** planning input only. ADR 0001 Q4 (`docs/decisions/0001-pant-899-runtime-ui-maintain.md`,
"### Q4. UI: frozen") freezes `web/`, `server/` and `src-tauri/` to bug fixes. Nothing here may be
built until ADR 0002 is `accepted`. Every UI story below is gated on that.
**Inputs read:** `design-discussion.md`, `grill-record.md`, `research-brief.md`, vulcan#89,
`web/src/App.tsx`, `web/src/screens/*.tsx`, `web/src/api.ts`, `web/index.html`,
`branding/` and `.pHive/brand/brand-system.yaml`, `docs/product-standard.md`,
plugin-hive `hive/references/wireframe-protocol.md`.
**Tooling:** `cli-anything-frame-zero` is not installed here (`which` returned nothing). Per the
persona's fallback, wireframes are text specs and ASCII. No `.f0`/PNG exists yet; the wireframe
protocol's approval touchpoints still have to run on real renditions (see SCALE_CALL).

## 1. What exists today (verified)

- **Routes** (`web/src/App.tsx`): `/` WorkspaceList, `/workspaces/:id` WorkspaceDetail,
  `/workspaces/:id/map` ProjectMap, `/config` Config. Nav is a plain `<nav>` with two `<Link>`s
  separated by `" | "`.
- **Config screen** (`web/src/screens/Config.tsx`) edits *one repo's* `hive.config.yaml` (the
  server's working dir), not an owner-wide file. Pattern: `undefined` = loading, `null` = file
  missing ("Not configured yet"), `loadError` shown with `role="alert"`.
- **Field components:** `EditableTextField` and `EditableCheckboxField` (Config.tsx:46-136), and
  an `EditableField` copy in WorkspaceDetail.tsx:138. Each field has its own draft, a Save button
  disabled until dirty, a "Saving..." label, an inline `role="alert"` error, and keeps the edit
  buffer on failure. One top-level key per PATCH (minimal payload).
- **Status list:** `ChecklistItem` in `ul.checklist` (WorkspaceDetail.tsx:410) shows per-item
  status (`done | missing | pending-decision`).
- **Select:** `SyncSection`'s labelled `<select>` (WorkspaceDetail.tsx:210-225).
- **api.ts:** one `fetch` wrapper; `getConfig()` returns `null` on 404.
- **Styling:** there is **no CSS at all** in `web/` (no stylesheet import in `main.tsx` or
  `index.html`; only bare classNames). The brand tokens in `.pHive/brand/brand-system.yaml`
  (Forge Ember `#C1440E`, Temper Steel `#3E6690`, Anvil Charcoal `#3A3532`, Ash Parchment
  `#FAF7F2`, Space Grotesk / IBM Plex Sans, 4px spacing base, radius 2/6/12) are not wired
  into the app.

## 2. Screens and routes

| Route | Screen | Purpose |
|---|---|---|
| `/settings` | Settings | Owner-wide settings: every layer with choice, strictness, why, and repo differences. Edit one layer at a time. |
| `/settings/setup` | First-run walk | Pick a shipped set, then one layer per step, then review and save. |
| `/settings/differences` | Repo differences | Every repo that differs from the settings, with its reason. Read-only. |
| `/config` | Config (unchanged) | Keep as is. Relabel the nav link to "Repo config" so it isn't confused with Settings. |

Nav becomes `Workspaces | Settings | Repo config`. Settings sits before Repo config because it is
the owner-wide source. Optional, low cost: one line at the top of Config saying "Owner-wide
defaults live in Settings", linking to `/settings`.

**Render from the server, don't hard-code layers.** The screen gets the layer list, labels,
allowed strictness values and any known choice options from `GET /settings` (from
`lib/settings.mjs`). The web app must not keep its own copy of the 15 layers, or it will drift
from the CLI the way `hiveDefaults` / `MINIMAL_HIVE_CONFIG` / `patchHiveConfig` drifted.

## 3. Settings screen (`/settings`)

### 3.1 Layout

```
+--------------------------------------------------------------------------+
| Workspaces | Settings | Repo config                                      |
+--------------------------------------------------------------------------+
| Settings                                                     [h1]        |
| Owner-wide. Every provision, import, kickoff, baseline and maintain     |
| reads these.                                                             |
|                                                                          |
| File: ~/.vulcan/settings.yaml        Based on: Ours     [Change set...] |
| 15 layers: 9 chosen, 4 not chosen, 2 off      [Run first-run walk]       |
| 3 repos differ (1 with no reason)            [See repo differences ->]   |
+--------------------------------------------------------------------------+
| LAYER              CHOICE                  STRICTNESS   REPOS DIFFER     |
|--------------------------------------------------------------------------|
| Way of working     hive plugin, skills     Required     none       [Edit]|
|                    by name                                               |
|   Why: Every repo runs the same Hive loop, so any agent can pick it up. |
|--------------------------------------------------------------------------|
| Main language      Node.js                 Preferred    1 repo ->  [Edit]|
|   Why: One toolchain across the fleet; Python allowed (see next layer). |
|--------------------------------------------------------------------------|
| When Python is     [ Not chosen ]          -            -        [Choose]|
| right              Skipped in the walk. Vulcan writes and checks nothing |
|                    for this layer until you choose.                      |
|--------------------------------------------------------------------------|
| Memory             Mnemosyne               Off          -          [Edit]|
|   Why: (no reason written)                                               |
|--------------------------------------------------------------------------|
| ...                                                                      |
+--------------------------------------------------------------------------+
```

- One row per layer, in #89's table order. A real `<table>` (with `<caption>` and `<th scope>`)
  works at this width. On narrow widths each row becomes a stacked card with the same order:
  name, choice, strictness, why, repos.
- The **why** line always sits directly under its layer, in body text, prefixed "Why:". A
  missing why reads "(no reason written)" in muted text. It is not an error on its own.
- The summary line (counts) helps the owner see at a glance how much is still open. Counts come
  from the server, not from the client.

### 3.2 Editing one layer

[Edit] expands the row in place (disclosure, `aria-expanded`). No modal, so the list context
stays visible. One layer is edited and saved at a time. The PATCH body carries that one layer,
following Config's minimal-payload rule.

```
| Main language                                                            |
| +----------------------------------------------------------------------+ |
| | Choice     [ Node.js                              v ]                | |
| |                                                                      | |
| | Strictness (fieldset)                                                | |
| |  ( ) Required   Repos must use this; a difference with no reason     | |
| |                 blocks maintain.                                     | |
| |  (o) Preferred  Repos should use this; differences are advisory.     | |
| |  ( ) Allowed    One acceptable option; shown for information only.   | |
| |  ( ) Off        Vulcan writes and checks nothing for this layer.     | |
| |                                                                      | |
| | Why  [ One toolchain across the fleet; Python allowed.            ]  | |
| |      Shown in every repo's rule file. One line.                      | |
| |                                                                      | |
| |  [Save layer]  [Cancel]   [Mark as not chosen]                       | |
| |  Saved. Next provision and baseline use this.   (aria-live)          | |
| +----------------------------------------------------------------------+ |
```

- **Choice input:** a `<select>` when the server gives known options, a text input otherwise.
  Never prefill from what repos use. If the server sends "seen in the fleet" information
  (design-discussion §4), show it as a separate read-only note ("Seen in 4 repos: React"),
  never as the value.
- **Strictness:** a radio group in a `<fieldset>` with a `<legend>`. Each option carries a
  one-line meaning (from Q13 once decided; the server should send it so CLI and UI agree).
  The word is always shown; colour is never the only signal.
- **Why:** a single-line text input (or a 2-row textarea), plain text. It is written into the rule
  file, so the UI should show a hint that it is public in every repo.
- **Mark as not chosen** is a separate button, not a fifth strictness radio. `not_chosen` is
  "no answer yet", which is different from `off` ("answered: don't manage this").
- **Save** is disabled until something changes (existing pattern). On failure the draft is kept
  and the server's message is shown inline with `role="alert"`. That covers schema errors and the
  key-like-value rejection (grill H7).
- **Lowering a `required` layer** (to preferred/allowed/off/not chosen) opens a confirm dialog
  before the PATCH (grill H7):

```
+------------------------------------------------------------+
| Lower "Merge gate" from Required?                          |
|                                                            |
| Today 0 repos differ. After this, a repo that differs is   |
| no longer a blocking maintain finding.                     |
| Next provision and baseline will write the rule file with  |
| this layer as Preferred.                                   |
|                                                            |
|                          [Cancel]  [Lower to Preferred]    |
+------------------------------------------------------------+
```

  The dialog only helps against mistakes. The real guard has to be server-side, because the
  local API is unauthenticated. That belongs to security-reviewer and architect; the UI's job
  is to send what the server needs (for example a `confirm_downgrade: true` field).
- **Sub-keys:** if grill V1 decides that a layer groups several keys (for example, the hive
  defaults under "way of working"), the expanded form gets a "Details" group of labelled fields
  under the choice. The layout leaves room for this, but the shape waits on V1.

### 3.3 How each state reads (wording is load-bearing)

| State | Choice cell | Strictness cell | Style |
|---|---|---|---|
| chosen | the choice | Required / Preferred / Allowed | normal text; Required in SemiBold |
| off | the choice (if any), or "-" | **Off** | normal text |
| not_chosen | **Not chosen** (pill), plus "Skipped. Vulcan writes and checks nothing until you choose." | "-" | dashed outline, muted, never red |

Rules for `not_chosen` (from #89: "never as no"):

- Never render it as "No", "None", "Off", "Disabled", an empty cell, an unchecked box or a
  red/error colour. The action button reads **Choose**, not Edit.
- Its tooltip/description says what it does (pending Q13 and grill U1), not that something is
  wrong.
- The summary count says "4 not chosen", not "4 missing".

### 3.4 Strictness badge

Text label first; any icon is decorative (`aria-hidden`). Proposal, using brand tokens:

| Strictness | Label | Visual |
|---|---|---|
| required | Required | SemiBold, Forge Ember border |
| preferred | Preferred | Temper Steel border |
| allowed | Allowed | Anvil Charcoal outline |
| off | Off | muted text, no border |
| not_chosen | Not chosen | dashed outline, muted |

## 4. Repo differences

Two places show differences:

1. **Per layer, in the Settings table:** "1 repo ->" links to `/settings/differences?layer=<id>`.
   "none" when there are none. "-" for off / not chosen layers, which have nothing to differ from.
2. **`/settings/differences`:** the full list, filterable by layer and by status.

```
+--------------------------------------------------------------------------+
| Repo differences                                         [h1]            |
| Read from each repo's .vulcan/settings.yaml on its working branch.       |
| Last checked 2026-12-29 10:14 (fleet report)            [Check again]    |
|                                                                          |
| Layer [ All layers v ]   Show [ All | Reason missing | Required only ]  |
|                                                                          |
| REPO                  LAYER           THEIRS        OURS (STRICTNESS)    |
|--------------------------------------------------------------------------|
| mdostal/vulcan        Way of working  review:       review: thorough     |
|                       (details)       standard      (Required)           |
|   Reason: "Vulcan reviews its own small PRs; standard depth is enough."  |
|   Status: advisory (reason given)                                        |
|--------------------------------------------------------------------------|
| mdostal/minerva       Main language   Python        Node.js (Preferred)  |
|   Reason: "Planner depends on Python-only ML libraries."                 |
|   Status: advisory                                                       |
|--------------------------------------------------------------------------|
| org/some-repo         Merge gate      own CI        scripts/verify       |
|                                                     (Required)           |
|   Reason: (none written)                                                 |
|   Status: BLOCKING - required layer differs with no reason               |
+--------------------------------------------------------------------------+
```

- **Read-only.** The UI never writes a repo override. The override lives in the repo and changes
  by PR (grill U3, design Q8). Each row may link to the file on GitHub. There is no "Accept" or
  "Overwrite" button; `maintain` never overwrites, and the UI doesn't either.
- **Status** wording follows Q13 once decided: *blocking* (required, no reason), *advisory*
  (preferred, or reason given), *information* (allowed). It is a text label, styled like
  `ChecklistItem`.
- Repos whose rule file is their own (grill U2, design Q12) get a row with layer "Rule file",
  status "repo's own file, not replaced".
- **Data source:** this needs a fleet probe, which is slow and needs `gh`. Prefer reading the last
  `vulcan fleet` report (`fleet-state.json`) and showing its timestamp. "Check again" starts a
  fresh read and shows progress. The server shape belongs to architect.

## 5. Picking one of the two shipped sets

Shown in the walk's step 0 and from Settings > [Change set...].

```
+--------------------------------------------------------------------------+
| Start from a set                                         [h2]            |
|                                                                          |
| (o) Ours                              ( ) Plain                          |
|     The Pantheon way: hive plugin,        For someone without a Pantheon.|
|     Multica tickets, Mnemosyne memory,    No Pantheon, Multica or        |
|     scripts/verify + Pantheon gate.       Mnemosyne. Tickets, memory and |
|     11 layers chosen, 4 not chosen.       meta repo are not chosen; you  |
|                                           pick them.                     |
|                                           6 layers chosen, 9 not chosen. |
|                                                                          |
| [Compare the two sets]  (disclosure: layer-by-layer table, two columns)  |
|                                                                          |
|                                                       [Continue]         |
+--------------------------------------------------------------------------+
```

- A radio group with two large labelled options (whole card clickable, one real
  `<input type="radio">` per card). Not two buttons, so the choice is explicit before Continue.
- Card text and counts come from the server's shipped-set files, not UI copy.
- **Changing the set later** (from Settings) opens a preview: "These N layers will change:
  layer, from, to". It names any layer the owner edited by hand, and asks before replacing them.
  The file records `base: ours|plain` (grill P1). Whether hand edits are kept or reset on a set
  change is an open question for architect; the preview must show whichever is decided.

## 6. First-run walk (`/settings/setup`)

**When it appears:** when `GET /settings` reports no owner file, `/settings` shows an empty state
(section 7) whose main action is "Set up settings". It can be re-run at any time from Settings
("Run first-run walk"). Re-running prefills with the current values, not the shipped set.

**Shape:** step 0 = pick a set, steps 1-15 = one layer each, last step = review and save. The UI
order must match the CLI `settings init` order. The steps come from the server.

```
+--------------------------------------------------------------------------+
| Set up settings                                                          |
| Step 4 of 15: Main language                   [=====-----------]         |
|                                                                          |
| Main language                                            [h2, focus]     |
| Which language new repos start in.                                       |
|                                                                          |
| Our choice is filled in. Keep it, change it, or skip.                    |
|                                                                          |
| Choice      [ Node.js                         v ]                        |
| Strictness  (o) Required ( ) Preferred ( ) Allowed ( ) Off               |
|             ^ prefilled from Ours: Preferred                             |
| Why         [ One toolchain across the fleet; Python allowed.  ]         |
|                                                                          |
| [<- Back]        [Skip this layer]        [Keep and continue ->]         |
|                  Records "Not chosen".                                   |
|                                                                          |
| Steps: 1 Way of working  2 Tickets  3 ...  4 Main language (current) ... |
+--------------------------------------------------------------------------+
```

- **Prefill:** the chosen set's value for choice, strictness and why. The primary button says
  "Keep and continue" when nothing changed, and "Save choice and continue" once something has.
- **"To ask" layers** (Q1-Q5 while open) ship as `not_chosen`. Their step shows empty fields and
  the line "We haven't chosen this yet. Choose now, or skip to leave it not chosen." No proposal
  from the design discussion and no fleet detection is prefilled. Fleet information may appear
  as a read-only note.
- **Skip** is a real `<button>`, equal in size to Back, and labelled with its consequence
  ("Records 'Not chosen'"). Skipping a layer that already has a value asks once: "Skip clears
  your choice for this layer and records Not chosen. Skip / Keep it".
- **Back** keeps whatever was entered on later steps.
- **Step list:** an `<ol>` of step names, with `aria-current="step"` on the current one. Each
  step shows a mark: kept, changed, not chosen, not reached yet. Steps already visited can be
  jumped to.
- **Review step:**

```
| Review                                                   [h2]            |
| Based on: Ours. 10 kept, 1 changed, 4 not chosen.                        |
|                                                                          |
| Way of working   hive plugin, skills by name   Required    kept          |
| Tickets          Multica                       Preferred   changed  [Edit]|
| When Python...   Not chosen                    -           skipped  [Edit]|
| ...                                                                      |
|                                                                          |
| Saves to ~/.vulcan/settings.yaml.                                        |
| [<- Back]                                     [Save settings]            |
```

- **When to write:** one write at the review step (atomic, all or nothing), so a half-walk never
  leaves a half file. Leaving the walk with unsaved answers asks for confirmation (in-app link
  clicks and `beforeunload`). Open question for architect: whether to keep a draft between
  sessions. With 16 steps, I recommend no draft in v1.
- **Writes and validation:** the save goes through the same server validation as Settings edits
  (secret check, schema). A validation error sends the owner back to the failing step with the
  message shown there.

## 7. Empty, loading and error states

Use the same three-way pattern as Config (`undefined` / `null` / error), plus the states the
grill raises.

| Situation | What the owner sees |
|---|---|
| Loading | "Loading settings..." (text, `aria-busy` on the section). No skeleton animation. |
| No owner file | Heading "No settings yet". Text: "Vulcan has no settings file at `<path>`." Actions: **Set up settings** (walk, primary) / **Use Ours as is** / **Use Plain as is**. No layer table and no implied defaults. |
| Running on the shipped set because the file is missing (if architect keeps a fallback, grill H6) | Persistent banner, not dismissable: "No settings file found. This run used the shipped Ours set." Never silent. If fail-closed is chosen instead, the banner says writes are refused until a file exists. |
| File unreadable or invalid | `role="alert"`: "Settings file at `<path>` can't be read: `<server message, line>`." No edit form (we can't PATCH what we can't parse). Offer "Show file path" and point to the CLI (`vulcan settings show`). |
| Read-only (file mounted read-only, container) | Banner "Settings are read-only here (`<reason from server>`)." Edit/Choose buttons are hidden, not just disabled, and values stay readable. |
| Server unreachable | `role="alert"`: "Can't reach the Vulcan server. Start it with `<cmd>`." plus a Retry button. |
| Save failed | Inline error under that layer, draft kept (existing pattern). |
| File changed elsewhere since load (CLI `settings set` while the screen is open) | The server returns a conflict (needs a revision or ETag in GET/PATCH; architect). The message reads "Settings changed outside this screen. Reload to see the current values." with a **Reload** button. Your draft stays visible until you reload. |
| Repo differences loading / failed / stale | Its own section state, separate from the settings table. The table works even if the fleet read fails. Shows "Last checked `<time>`" or "Never checked. Run Check again or `vulcan fleet`." |
| No repo differences | "Every repo follows the settings." |

## 8. Keyboard and accessibility (WCAG 2.1 AA)

- **Structure:** one `<h1>` per screen. Settings rows sit in a `<table>` with `<caption>` and
  `<th scope="col">`, or in stacked cards on narrow screens, each a `<section aria-labelledby>`.
  The walk has an `<h2>` per step.
- **Keyboard:** everything reachable by Tab in visual order. Edit/Choose are buttons with
  `aria-expanded` / `aria-controls`. Radios move with arrow keys (native). In the walk, Enter in
  a field submits "Keep and continue" (the form's submit button). Skip and Back are buttons, never
  links or keyboard-only chords. No single-key shortcuts (WCAG 2.1.4).
- **Focus:** on every walk step change, focus moves to the step `<h2>` (`tabIndex=-1`). After a
  row Save, focus stays on the Save button and the status is announced. Dialogs (downgrade
  confirm, set change, skip-clears-value, leave-walk) use native `<dialog>` with `showModal()`:
  focus is trapped, Esc cancels, and focus returns to the button that opened it. Cancel is the
  default focus on destructive dialogs.
- **Live regions:** a single `aria-live="polite"` status for "Saved" and "Saving...". Errors use
  `role="alert"` (existing pattern).
- **Progress:** "Step 4 of 15" as text, plus the `<ol>` with `aria-current="step"`. A visual bar
  is `aria-hidden` (the text carries the meaning).
- **Not colour alone:** strictness, not-chosen and difference status always carry a word.
- **Contrast** (computed against Ash Parchment `#FAF7F2`): Forge Ember 4.79:1, Temper Steel
  5.60:1, Anvil Charcoal 11.33:1. White on Forge Ember is 5.12:1. All pass AA for body text.
  The muted grey for not-chosen and "(no reason written)" must still reach 4.5:1; choose it
  against this background before building.
- **Targets:** buttons at least 24x24 CSS px (2.5.8 AA in WCAG 2.2; aim for 44 on the walk's
  three main buttons).
- **Motion:** none needed. The row expand and step change are instant; honour
  `prefers-reduced-motion` if any transition is added later.
- **Labels:** every input has a `<label htmlFor>` (existing pattern). The why hint is linked
  with `aria-describedby`.

## 9. What to reuse, what to add

**Reuse**

- The per-field draft/Save/error pattern from `EditableTextField` / `EditableCheckboxField`
  (Config.tsx) and `EditableField` (WorkspaceDetail.tsx). Recommend extracting **one** shared
  `web/src/components/EditableField.tsx` in the first UI story rather than adding a fourth copy.
  Moving Config and WorkspaceDetail onto it is optional and can be a follow-up.
- Loading/missing/error tri-state and `role="alert"` errors from Config.tsx.
- `api.ts` fetch wrapper and the null-on-404 idiom, for `getSettings()` / `patchSettingsLayer()` /
  `getSettingsDifferences()`.
- `ChecklistItem` / `ul.checklist` as the model for difference-status rows.
- The labelled `<select>` from `SyncSection`.
- React Router routes and nav `<Link>`s in App.tsx.
- Tests: vitest + Testing Library + user-event, as in `Config.test.tsx`.

**Add (new)**

- `StrictnessField` (fieldset of radios with meanings), `StrictnessBadge`, `NotChosenPill`.
- `LayerRow` (read view + inline edit), `SetPicker` (two-card radio), `Walk` (stepper with
  review), `ConfirmDialog` (native `<dialog>`).

**Tokens.** `web/` has no stylesheet today, so every existing screen is unstyled. Two options
for the owner:
(a) keep Settings unstyled like its neighbours, using semantic HTML only;
(b) add a small `web/src/tokens.css` generated from `.pHive/brand/brand-system.yaml` (colours,
the two fonts, 4px spacing scale, radius) and use it for Settings first.
#89's "look and motion: brand, logo, tokens and motion before screens" leans to (b). But that
is a styling story for the whole app, not part of this epic's done-when. **Recommendation:**
(a) for this epic, with the badge and pill relying on text and borders, plus a follow-up ticket
for (b). Not decided; owner's call.

## 10. Dependencies on other decisions

The UI can't be finished until these are settled. Each changes copy or layout, not the overall
structure.

- **ADR 0002 accepted:** gates every UI story (ADR 0001 Q4).
- **Q13 / grill U1:** what each strictness and `not_chosen` do. This sets the one-line meanings
  in the strictness field and on the Not chosen pill.
- **Grill V1:** whether a layer is one choice or a group of keys. Decides whether rows need a
  "Details" sub-form.
- **Grill U3 / Q8:** whether a repo can override a `required` layer. Changes the status column
  wording on Repo differences.
- **Grill H6:** fallback versus fail-closed when the file is missing. Picks which banner copy
  ships.
- **Grill H7:** the server-side guard for lowering `required` and the secret check. The UI
  confirm dialog depends on it and cannot replace it.
- **Grill P1:** `base: ours|plain` recorded in the file, plus the set-change behaviour.
- **Server contract (architect):** `GET /settings` returns layers with metadata, options, counts,
  base, path, writable flag and revision. `PATCH /settings/layers/:id` carries a revision and
  returns a conflict on mismatch. Also a differences endpoint (or a read of `fleet-state.json`).
  The first-run save is one atomic write.

## 11. Suggested UI stories (all behind ADR 0002)

1. **Settings read view:** route, nav, table, states, Not chosen and strictness display.
2. **Edit a layer:** inline edit, strictness field, why, downgrade confirm, conflict handling.
3. **Shipped-set picker and the no-file empty state.**
4. **First-run walk:** steps, skip as not chosen, review, one atomic save.
5. **Repo differences:** per-layer counts and the `/settings/differences` list.

Stories 1-2 meet done-when #4 ("readable and changeable in the UI"). Stories 3-5 meet the walk
and differences parts of #89, and can be cut separately if ADR 0002 acceptance comes late.

## SCALE_CALL

```
SCALE_CALL: pre-exec
REASON: Settings adds one new screen, a 16-step walk and a differences list. They carry
        load-bearing interaction rules: Not chosen is never "no", a downgrade needs a confirm,
        repo differences are read-only. Frame0 isn't available, so only text wireframes exist.
        plugin-hive's wireframe protocol needs owner approval of rendered wireframes and a
        brief before stories carry a `wireframes:` section. ADR 0002 already holds the UI
        stories, so this approval doesn't need to block planning. Run /hive:design on the UI
        stories after ADR 0002 is accepted and before any UI story starts executing.
```
