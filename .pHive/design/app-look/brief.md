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
- **The rack.** Sixteen moulds, one for each layer, filled as strictly as the layer is held: solid iron, half iron, outline, plain, dashed. It is the menu of the layers on `/settings`, the picture of a set in the setup, and the result in the review. It always shows what is saved, not what is being typed.
- **A row is a mould.** Name, choice with its why, strictness, button, always in the same columns. Not chosen has the same size, dashed and empty.

## Every screen

- Landmarks: skip link, `header`, `nav` "Main", `main`. One `h1`. `aria-current="page"` on the menu item, with a line under it.
- Bar: `maker/favicon/app-icon.svg` at 32 px. Below 760 px the name beside it goes, and the image keeps its alt text "Vulcan".
- At most one ember button. Where every field has its own Save, the field changed last has the ember one. Map and differences have none: nothing on them is the one thing to do.
- A disabled button always has the reason beside it, or a field that has not changed.
- Everything you press is at least 44 px. Text is 16; hints and badges 14; dates and the words in the rack 13.
- Widths: columns from 960 up, cards below it, phone below 760.

## 1 Settings

- **Layout:** head with file, set and counts; the rack; a line with how many repos differ; the layers; the icon of the app.
- **Row:** `li` with `h3`. Edit or Choose has `aria-expanded` and `aria-controls` and names its layer for a screen reader. The form opens inside the row.
- **Form:** choice (a select when the server sends options, otherwise text), why, details where a layer has them (Git), strictness as four radio buttons in a `fieldset`. Save layer, Cancel, Mark as not chosen, and a line that says what is saved now.
- **One layer at a time:** opening another closes this one, unless it has a change. A changed layer stays open and loses its ember button to the one touched last.
- **Lowering Required** asks first, in a native `<dialog>`. Focus starts on Keep Required; Escape keeps it. The PATCH then carries `confirm_weaken`.
- **Icon:** a radio group with pictures. The current one has a filled radio, an outline and "In use now". Save icon changes the bar and the tab at once. It is not ember: it is not what the screen is for.
- **Phone:** the rack folds into "16 layers at a glance".

## 2 Setup

- **Set:** two radio cards, each with its rack. The picture is `aria-hidden`; counts and the comparison table say the same in words. The table is drawn open; ship it closed. The button names the set.
- **Step:** "Step 7 of 16" is text; the 16 marks are `aria-hidden`. The step list is an `ol` with `aria-current="step"`; steps you have been to are links. Focus goes to the `h2` on every step. "Keep and continue" becomes "Save choice and continue" after a change. Enter does the same as that button. Skip records Not chosen and says so. Fleet facts are a note, never a value.
- **Not chosen in the set:** empty fields, and "We haven't chosen this yet. Choose now, or skip to leave it not chosen." in place of "Our choice is filled in".
- **Review:** the rack as it will be, then each layer with Kept, Changed or Skipped. One save, one file.

## 3 Differences

- A real `table`. Below 960 px the rows are cards; the `role` attributes are needed, because `display: block` takes the table away from some screen readers.
- Blocking first, then Advisory, then Information. Blocking also has a pale row and the words "No reason written".
- `?layer=<id>` sets the filter. The number of rows shown is announced.
- Nothing here writes to a repo or to the settings. Check again only reads. Accepting is a command, shown as text.
- Reasons are plain text, in quotation marks.

## 4 to 7, the screens that exist

Same fields, actions, words and `data-testid`s. The words the tests look for are kept: `(studio)`, `4/4 complete`, `true` and `false`, `Done`, `Missing`, `Pending decision`, `OK`, `Failed`.

- **Workspaces:** list and form side by side. The whole row is the link. Four marks repeat "3/4 complete" and are `aria-hidden`.
- **One workspace:** fields on the left; checklist, projects and sync on the right. The order in the DOM changes: checklist now comes before projects.
- **Checklist:** Missing is no longer red. Red is only for something that failed.
- **Map:** React Flow stays. Three things are needed to get this picture:
  - Place the nodes in rows that fit the width, instead of one long row.
  - Keep the zoom at 1 (`fitViewOptions` with `minZoom: 1` and `maxZoom: 1`). With `fitView` alone, six nodes on a phone shrink the text far below 13 px.
  - Colours of nodes and dots come from tokens, in place of the library's own.
- **Status panel:** a tick is good, an open ring is not there yet. For "Has Pantheon link conflict", `false` is the good answer. "11 of 15 in place" is new and counted from the same data.
- **Repo config:** the title follows the menu, "Repo config". One line links to Settings.

## 8 States

Loading, no file, no server, file not valid, read-only, 412, 422, lowering a Required layer, saved, leaving the setup, no differences, never checked, checking, no workspaces, list not loaded, no config, one field not saved, syncing, no repo picked.

- `role="alert"` for errors, `role="status"` for loading and saved.
- **412:** the draft stays until Load current settings is pressed. Do not reload by itself.
- **422:** the message is by the field and above the buttons. It names path and rule, never the refused value.
- A dashed box only means "not chosen". "No settings yet" has one; "No workspaces yet" does not.

## Motion

From `motion.yaml`: press and hover 120 ms, a mould fills or drains 200 ms, the bars of a strictness one after the other 60 ms apart, a dialog rises 8 px. Screens never slide. Only the three waiting bars loop. With `prefers-reduced-motion` nothing travels and the bars stand still.

Not in `app.js`: focus moving on a new step, the closing movement of the dialog, the guard on leaving the setup.

## For the developer

- Import `web/src/tokens.css` and use its names. `app.css` has no colour of its own.
- `fonts/` holds the Latin files of the three fonts with their licences. Ship them with the app; nothing loads from outside.
- Layers, labels, options, meanings and counts come from the server. The list in `parts.js` is example data.
- Backdrop of a dialog: `--v-page` at 80%. There is no token for it.

## Left out on purpose

- **"Change set" and "Run first-run walk" on `/settings`** (ui-notes 3.1 and 5). No route can do them: `POST /settings/init` refuses when a file exists, and `PATCH` cannot write `base`.
- **A confirm on skipping a step that has a value** (ui-notes 6). It only matters when the setup can be run again.
