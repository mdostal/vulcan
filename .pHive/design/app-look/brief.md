# App look: brief

Drawings of Vulcan's seven screens, for `vs-18-drawings`. Build from the HTML; the PNGs are the same pages at 1200 and 390 wide, in light and dark.

| File | Route |
| --- | --- |
| `1-settings.html` | `/settings` |
| `2-setup.html`, `2b-setup-step.html`, `2c-setup-review.html` | `/settings/setup`: pick a set, one step, review |
| `3-differences.html` | `/settings/differences` |
| `4-workspaces.html` | `/` |
| `5-workspace.html` | `/workspaces/:id` |
| `6-map.html` | `/workspaces/:id/map` |
| `7-config.html` | `/config` |
| `8-states.html` | a sheet of states, not a screen |

`build.mjs` writes the HTML (`node .pHive/design/app-look/build.mjs`). `parts.js` holds icons, badges and example data, `app.css` the look, `app.js` the behaviour. Never edit the HTML. All data is invented.

## The idea

- **One steel field.** The bar and the head of every screen are one field of `--v-bar`. The first parts of the page lie half over its edge. Steel is the large colour; ember is one button.
- **The rack.** Sixteen moulds, one for each layer, filled as strictly as the layer is held: solid iron, half iron, outline, plain, dashed. It is the menu of the layers on `/settings`, the picture of a set in the setup, and the result in the review. It always shows what is saved, not what is being typed. A small octagon or page on a mould says that a repo differs there; hidden words say the same.
- **A row is a mould.** It follows the answer being given: it fills when a strictness is picked, not when Choose is pressed, and drains on Cancel. Name, choice with its why, strictness, button, always in the same columns. Not chosen has the same size, dashed and empty.

## Every screen

- Landmarks: skip link, `header`, `nav` "Main", `main`. One `h1`. `aria-current="page"` on the menu item, with a line under it.
- Bar: `maker/favicon/app-icon.svg` at 32 px. Below 760 px the name beside it goes, and the image keeps its alt text "Vulcan".
- At most one ember button. Where every field has its own Save, the field changed last has the ember one. Map and differences have none: nothing on them is the one thing to do.
- Everything you press is at least 44 px. Text is 16; hints and badges 14; dates and the words in the rack 13.
- Every `ul` and `ol` has `role="list"`: Safari drops the meaning of a list without bullets.
- Widths: columns from 960 up, cards below it, phone below 760. The compare table changes at 480, so it holds at 320.
- Forced colours: selection uses `Highlight` and `HighlightText`; the line under the menu item is a border on `::after`.

## Saving, one pattern

- **One place for Changed, Saved and an error.** It is always there, so nothing jumps. Changed goes, then the tick with Saved comes: 320 ms in all. Saved stays until the next change. The word is put into a `role="status"`.
- **Save is never `disabled`.** It gets `aria-disabled="true"` and does nothing, so focus stays on it after a save and after the dialog.
- **Single fields:** Save shows only on a changed field, keeps its space, and stays while it has focus. Its name has the field in hidden text ("Save Goal"), not in an `aria-label`: tests find fields by label.

## Blocking, one sentence

A Required layer **blocks until the repo follows it, or gives a reason and you accept it** (B4). What it stops: `vulcan maintain` ends with exit code 1 and the fleet check reports the repo. Vulcan never takes over the repo's choice. On screen: "While a repo blocks, Vulcan's check of that repo fails. Your setting stays as it is." Both sentences are in `parts.js` (`BLOCKS`, `STOPS`).

- **Advisory:** a Preferred layer, or a Required one you accepted. The icon is a page: with lines when there is a reason, empty when there is none.
- **Only Blocking has a pale row.** `motion.yaml` also allows one for Advisory; one kind of tinted row is easier to find.

## 1 Settings

- **Layout:** head with file, set and counts; the rack; what needs you; the layers; the icon of the app.
- **What needs you:** each repo that blocks, with its layer and why, linked to `?layer=<id>`; the layers that are not chosen, linked to their row; then the number of other differences. Each part goes when it is empty.
- **Row:** `li` with `h3`, then Edit, Choose or Close straight after it in the DOM; `aria-expanded`, `aria-controls`, and the layer's name in hidden text. 64 px high. A mould in the rack moves the view and the focus to its row (`tabindex="-1"`).
- **Form:** choice (a select when the server sends options, otherwise text) with one line that says what the choice means, why, details where a layer has them (Git), strictness as four radio buttons in a `fieldset`. The badge in the head follows the radio buttons.
- **One layer at a time:** opening another closes this one, unless it has a change. When a row above closes, scroll by the same amount before the next frame: the pressed button stays where it was.
- **Lowering Required** asks first, in a native `<dialog>` with `aria-describedby`. Focus starts on Keep Required; Escape keeps it. The text names the repo that differs and says whether it blocks now or was accepted. The PATCH then carries `confirm_weaken`.
- **Mark as not chosen** is announced in the one status of the page (`#say`); focus goes to Choose.
- **Icon:** a radio group with pictures. The current one has a filled radio, an outline and "In use now". Save icon changes the bar and the tab at once. It is not ember: it is not what the screen is for.
- **Phone:** the rack is a small picture (`aria-hidden`) with the same marks; the names are in the lines under it. Choice and strictness share a line, the why is cut to one line until the row is open.

## 2 Setup

- **Review all 16 now** is on the first page and on every step. It opens the review and saves nothing. Layers nobody has looked at say "From Ours" there, not "Kept".
- **Set:** two radio cards, each with its rack. The picture is `aria-hidden`; counts and the comparison table say the same in words. The table is drawn open; ship it closed. The button names the set.
- **Step:** "Step 7 of 16" is text; the 16 marks are `aria-hidden`. The step list is an `ol` with `aria-current="step"`; steps you have been to are links. Focus goes to the `h2` on every step. "Keep and continue" becomes "Save choice and continue" after a change. Enter does the same as that button. Skip records Not chosen and says so. Fleet facts are a note, never a value.
- **Not chosen in the set:** empty fields, and "We haven't chosen this yet. Choose now, or skip to leave it not chosen." in place of "Our choice is filled in".
- **Review:** the rack as it will be, then the changed and skipped layers, then the kept ones, folded on a phone. One save, one file.

## 3 Differences

- A real `table`. Below 960 px the rows are cards; the `role` attributes are needed, because `display: block` takes the table away from some screen readers.
- What the three words mean is above the table. Blocking comes first, then Advisory, then Information.
- Two repos block for different reasons: `example/shop` gives no reason, `example/orders` gives one and waits. Under the table: how a repo writes its reason, and the command that accepts the one that waits. Fill in the first repo of each kind; leave a half out when there is none.
- `?layer=<id>` sets the filter. The number of rows shown is announced.
- Nothing here writes to a repo or to the settings. Check again only reads. Accepting is a command, shown as text.
- Reasons are plain text, in quotation marks.

## 4 to 7, the screens that exist

Same fields, actions, words and `data-testid`s. The words the tests look for are kept: `(studio)`, `4/4 complete`, `true` and `false`, `Done`, `Missing`, `Pending decision`, `OK`, `Failed`.

- **Workspaces:** list and form side by side. The whole row is the link. Four marks repeat "3/4 complete" and are `aria-hidden`.
- **One workspace:** the checklist comes first, also on a phone. An item that is not done links to the empty field. Then the fields, with projects and sync beside them. Each field that needs it has one line of help.
- **Checklist:** Missing is no longer red. Red is only for something that failed.
- **Map:** React Flow stays. Four things are needed to get this picture:
  - The canvas is as high as its rows, with the panel under it.
  - Place the nodes in rows that fit the width, instead of one long row.
  - Keep the zoom at 1 (`fitViewOptions` with `minZoom: 1` and `maxZoom: 1`). With `fitView` alone, the nodes shrink on a phone and their text falls below 13 px.
  - Colours of nodes and dots come from tokens, in place of the library's own.
- **Status panel:** what is not in place yet comes first. For "Has Pantheon link conflict", `false` is the good answer. "12 of 15 in place" is new and counted from the same data.
- **Repo config:** the head names the repo and its file. One line links to Settings.

## 8 States

Loading, no file, no server, file not valid, read-only, 412, 422, lowering a Required layer, a layer saved, a notice, leaving the setup, no differences, never checked, a repo that differs is found, checking, no workspaces, list not loaded, no config, one field saved, one field not saved, syncing, no repo picked.

- `role="alert"` for errors, `role="status"` for loading and saved.
- **No answer from the server:** the desktop app says "Close Vulcan and open it again". The command is shown only in development.
- **"internal error" and "network error"** stay because tests look for them; a line after them says what to do.
- **412:** the draft stays until Load current settings is pressed. Do not reload by itself.
- **422:** the message is by the field and above the buttons. It names path and rule, never the refused value.
- A dashed box only means "not chosen". "No settings yet" has one; "No workspaces yet" does not.

## Motion

From `motion.yaml`, all in `app.css`: press and hover 120 ms; a mould fills or drains 200 ms; the bars of a strictness change one after the other, 60 ms apart; Changed becomes Saved in 320 ms; a dialog rises in 200 ms and leaves in 120 ms; a notice slides in 16 px; the pale row of a repo that blocks fades in 200 ms. Screens never slide. Only the three waiting bars loop. With `prefers-reduced-motion` nothing travels, the mould fades 120 ms and the bars stand still.

- **Do not replace the badge, the marks or the bars when the state changes.** Keep the same elements and change their class, or nothing plays. In React: a stable `key`, no conditional element.
- The dialog closes with `transition-behavior: allow-discrete` and `@starting-style`. Where a browser lacks them it opens and closes at once, which is fine.

Not in `app.js`: focus moving on a new step, the 8 seconds of the notice, the guard on leaving the setup.

## Decided by the owner on 2026-12-29

**A moment after the first setup is saved.** Once, and only the first time: the rack of the review stays in place, the moulds that were chosen fill one row after the other, then the words "Your settings are saved" and a button "Go to settings". The owner allowed one second for it, past the 320 ms limit: `first_save` in `motion.yaml`. With reduced motion it stays still. It is not drawn or built yet. Until then, the save opens `/settings`.

## For the developer

- Import `web/src/tokens.css` and use its names. `app.css` has no colour of its own.
- `fonts/` holds the Latin files of the three fonts with their licences. Ship them with the app; nothing loads from outside.
- **Needed from the server:** the name and path of the repo for `/config` (`GET /config` returns only what is in the file; which story does this is open), and one short line per choice that says what it means.
- Layers, labels, options, meanings and counts come from the server. The list in `parts.js` is example data.
- Backdrop of a dialog: `--v-page` at 80%. There is no token for it.

## Left out on purpose

- **Plainer words on the older screens** (`true` and `false`, "Adapter Sync", "Logo ref", "In meta"): tests look for them, so they go to a later story.
- **"Change set" and "Run first-run walk" on `/settings`** (ui-notes 3.1 and 5). No route can do them: `POST /settings/init` refuses when a file exists, and `PATCH` cannot write `base`.
- **A confirm on skipping a step that has a value** (ui-notes 6). It only matters when the setup can be run again.
