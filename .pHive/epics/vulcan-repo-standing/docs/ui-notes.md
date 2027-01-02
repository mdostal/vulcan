# UI Notes: vulcan-repo-standing
**Authors:** ui-designer, with the accessibility-specialist's lens. **Status:** planning input. Nothing is drawn or built.
**Read with:** `design-discussion.md` (D1-D11), the check-up `ui-notes.md` (§2-§4, §8), `app-look/brief.md`. Shared rules (landmarks, 44 px targets, 13 px text, focus ring, one ember button per screen, repo text only as text) are in those files. Marked **[gap]**: the design does not cover it yet. The list, with the answers, is in section 9. Slice ids are the final ones.

## 1. The four repo states
Pieces are **moulds** (rectangles), strictness is **bars**, a failure is a **cross**, a layer that blocks is an **octagon**. A repo state is none of these. It is a **round or pointed mark, 20 px, first in the row, always with its word**.

| State | Mark | Light and dark colour | Never |
|---|---|---|---|
| **In sync** | solid disc, tick cut out | `done`: #24603C / #93D3A6 | a mould with a tick (that is piece There) |
| **Different** | diamond, `advisory_pale` fill, 2 px `advisory` outline | `advisory`: #6B4A00 / #EBC46A | a page or an octagon |
| **Not chosen** | open ring, 3 px, long dashes, empty | `error` value: #AB1730 / #FF9FA6 | a cross, a "!", a filled red shape |
| **Not checked** | clock: thin solid ring, two hands | `soft`: #5F5852 / #B5B2AC, ring `edge` | "?" in a dotted ring (that is piece Unknown) |

- **Tokens:** no new colour values. Add four roles in a `repo_standing` block: `repo_in_sync`, `repo_different`, `repo_not_chosen`, `repo_not_checked`. They point at the values above, so one state can change later without touching `done` or `error`.
- **Contrast** (from the brand file, page / lift): In sync 5.87 / 6.98 light, 10.18 / 8.69 dark. Different 6.34 / 7.54, 10.63 / 9.07. Not chosen 5.70 / 6.78, 9.05 / 7.72. Not checked 5.50 / 6.54, 8.35 / 7.12. All pass 4.5.
- **Greyscale:** the four colours turn into almost the same grey (80-89 of 255 in light, 178-201 in dark). Colour tells nothing there. The marks must differ by outline **and** fill: solid round, pale pointed, empty dashed, thin with hands. Judge them at 16 and 20 px without the words. If the ring and the clock look alike, the clock changes. The yellow word is brown in light, because yellow text cannot be read there. The yellow is the fill of the diamond.

**Red "Not chosen" must not read as "failed".** The owner chose red. The two reds are the same hue, so form does the work:

| | Not chosen (a question) | Failed (an error) |
|---|---|---|
| Mark | empty dashed ring | cross |
| Ground | none, the row stays `lift` | `error_pale` note |
| Screen reader | plain text in the row | `role="alert"` |
| Words | "Not chosen. Differs: tests, licence." | "Failed", "could not be read" |

- Only the ring and the words "Not chosen" are red. The why line is `ink`, the count is `ink`. A read that failed is **Not checked**, grey, with its why. It is never red.
- **Different and Blocking.** The brand says straw is a difference with a reason, purple one without. A yellow repo can hold a blocking layer. The state stays yellow; the why line says it first: "1 layer blocks: tests." No purple mark on the row. So the brand exception must also cover the straw rule, not only the three rules D4 names. **[gap 1]**
- A *layer* that is not chosen keeps `NotChosenPill`: dashed box, grey. Red is only for a repo.

## 2. The repo list (`/repos`, built in rc-12; states and choices in rs-12)
```
Repos                                                        [Check all]  [+ Add repo]
12 repos: 3 in sync, 4 different, 4 not chosen. 1 not checked.
4 repos wait for your choice. Until you choose, Vulcan treats them as before.
Show ( All 12 | Not chosen 4 | Different 4 | In sync 3 | Not checked 1 )    Sort [Name v]
----------------------------------------------------------------------------------------
REPO              STATE           WHY                             PIECES        CHECKED
example/shop      (ring)          Differs: tests, licence         6 there       29 Dec
                  Not chosen                                      2 missing     [Choose]
example/orders    (diamond)       Works on main                   9 there       29 Dec
                  Different       Your choice: Follow my settings               [Change]
```
- **Columns:** repo, state, why, pieces (the check-up counts), checked, action. State comes before pieces. The why line is one line, two at most; the full list is on the check-up screen. **Your choice** is its own line, apart from the state: "Your choice: Leave it alone". A repo in sync or different with no choice says "Your choice: none yet". A Not chosen repo has no such line.
- **Counts:** grey is a sentence of its own, never added to the three. Zero counts are left out. One text node.
- **Filter:** state is a radio group with counts in the labels. The check-up filters (Has gaps, Has unknown, Your pick waiting) move to a second control, "Pieces". The number shown is announced: "4 repos shown". The filter is in the URL. **Sort:** Name by default, so rows do not jump after a choice. "Needs a choice first" is the second option.
- After a choice the row **stays in view** even when the filter no longer matches, until the filter changes.

### The choose control
`[Choose]` or `[Change]` opens a panel inside the row, like `OfferPanel`. One row open at a time. Esc or Cancel closes it.

```
| What should Vulcan do with example/shop?                                  (legend)  |
| ( ) Follow my settings   Vulcan brings it to your settings, with pull requests.     |
|                          It makes no dev branch without a separate yes.             |
| ( ) Keep what it has     Vulcan reads its choices, shows them, then works with them.|
| ( ) Leave it alone       Vulcan only reads it. No pull requests, tickets or changes.|
|                                                          [Save choice]  [Cancel]    |
```
- Nothing is preselected on Not chosen, and nothing is recommended. On Change, today's choice is picked.
- The button names the act: "Save choice", or "See what it has" for Keep. Without a pick it is `aria-disabled` and says "Pick one first".
- **Works without a check.** Follow and Leave can be chosen on a grey row. Keep reads the repo first.
- **Leave it alone** shows what is still open before saving: "Vulcan has 2 open pull requests here. They stay open." and "A webhook set up earlier keeps running. How to stop it". If that read fails: "Open pull requests could not be read."
- **From Leave to Follow or Keep** says: "Vulcan can write to this repo again." **From Keep to Follow** says: "The choices kept on 29 Dec are dropped."
- **Marked in Pantheon's registry:** "Pantheon also says: only look at this repo. That stays, whatever you choose here." Its state is Different, "Left alone in Pantheon" (under Plain: "Left alone in your repo registry").

### The preview of "Keep what it has"
Same panel, second step. Focus goes to its heading. Nothing is saved yet.
- Heading: "What example/shop has". Under it: "Read at `a1b2c3d` on main, 29 Dec 10:14."
- **Three groups, in this order:** 1 *Weaker than your Required* (the words "Your setting: Required" beside each); 2 *Different from your settings*; 3 *Same as your settings*, folded, with a count.
- Under them: "Not readable from files, so these follow your settings: keys, memory, updates."
- Each line: layer, what the repo has, what you have. A table at 1200, cards at 390.
- Buttons: "Keep these choices", "Back". If group 1 is not empty the button is "Keep these, 2 weaker".
- The repo moved between preview and save: read again, say so, ask again. Never save what was not shown.
- Later, on the row: "Changed since you kept it" with [See what changed], which opens the same preview.

## 3. Switch sets (`/settings`)
- **Where:** a section "Your set" after the app icon and before Layers. The band's "Based on Ours" links to it. It holds the set, `[Switch to Plain]` and `[Go through setup again]`. Neither is ember until the preview is open.
- **Preview opens in place**, below the button; focus goes to its heading. It is too long for a dialog. Order:
  1. **Gets weaker** (2): layer, "Required to Allowed". First, and never folded.
  2. **Moves to Plain** (9): layer, old choice, new choice.
  3. **Stays, because you changed it** (3): your own answer is kept. No option to move these; setup again or `init --set plain --force` does that.
  4. **Places that move** (3): name, old path, new path. "The next checkout goes to the new place."
  5. **Stays:** your own places, accepted differences, the app icon.
- **Confirm:** the ember button "Switch to Plain". If group 1 is not empty, `ConfirmDialog` names each weaker layer. Focus starts on "Stay on Ours"; Escape stays. Nothing weaker: no dialog, the preview was the question.
- **Saved:** the rack and rows change where they are (200 ms), the status says it, focus goes to the section heading.
- **Undo** stays in this section, not in a notice that goes away: "Switched from Ours to Plain, 29 Dec 10:14. [Undo the switch]". One press when nothing gets weaker. If the old file is weaker on a Required layer, the same dialog as the switch names each one (RS-S-30). Undo also covers setup again.
- **Undo not possible:** no dead button. "You changed settings after the switch, so undo would lose that. The old file is at `<path>`." The server must send whether undo is possible, from what and since when. **[gap 3]**

## 4. Setup again (`/settings/setup`)
- **Entry:** `[Go through setup again]` in "Your set". Opening the route with a file present shows the start page of setup again, in place of today's note "You already have a settings file".
- **Start page:** "Your answers are filled in." Buttons "Start" and "Review all 16 now". No set cards: switching is section 3, and two ways to change a set in one flow would confuse.
- **Walk:** the same steps, prefilled from the file, not from the set. "Kept" and "Changed" compare with today's answer. A second line says where it comes from: "Same as Ours" or "Your own choice". An open layer stays open on Enter.
- **Review shows:** 1 *Changed*, old and new side by side; 2 *No longer chosen*; 3 *Kept*, folded; 4 *Also kept*: "3 places, 2 accepted differences, the maker icon". Lowering a Required layer is listed first and asks, as on `/settings`. **[gap 4]**
- **Nothing changed:** "You changed nothing." Save is `aria-disabled`; the ember button is "Back to Settings". **Save:** normal 320 ms, then `/settings` with the status "Your settings are saved" and Undo. No first_save.
- **Leaving** asks: "Leave setup? Your new answers are not saved. Your settings stay as they are."
- **412 at the end** must not lose 16 answers: the walk stays, the file is read again, the review marks layers that changed in both places and asks for those only.
- **File not valid:** setup again cannot start here. Say which line is wrong and show the command. No force button.

## 5. The first_save moment
Plays only when the first settings file is written from the review. "Use Ours as is" has no review, so it gets the normal save. Setup again and switch never play it. The server's answer starts it, never the click: a failed save shows no moment.

| ms | What happens |
|---|---|
| 0 | Save succeeded. The leave guard is off. The review rows and save bar go; the rack does not move. Chosen moulds go to outline |
| 0-650 | Moulds fill from the bottom, 200 ms each, `settle`. All cells of a row together. Row starts are spread evenly from 0 to 450 (2 or 4 rows, depending on the width; more if layers are added) |
| 650-900 | The heading "Your settings are saved" and its line fade in |
| 800-1000 | The button "Go to settings" fades in. End. Nothing leaves the page by itself |

- Layers not chosen stay dashed. Names and strictness words are there from 0 to the end.
- **Text while filling:** Required has light text on iron. Until the fill is behind it, that text would vanish on the empty mould. Text colour has to follow the fill edge (two clipped copies, one `aria-hidden`). Check a frame at 100 ms in both themes.
- **Focus:** Save disappears, so focus moves at 0 ms to the `h1` (`tabindex="-1"`), whose text is now "Your settings are saved". It is read once: "Your settings are saved. 14 layers chosen, 2 not chosen." No extra live region, or it is read twice.
- The button is in the page from 0 ms, next in Tab order. Any key, click or focus on it ends the movement at once and still does its own work. A repeated Enter from the Save press is ignored (`event.repeat`), so nobody skips the page by holding Enter.
- **Reduced motion:** filled rack, words and button at 0 ms. No fade. Same focus, same words. `Walk` must stay mounted after the save. Today `save()` in `SettingsSetup.tsx` unmounts it and opens `/settings`.

## 6. States, 390 px and keyboard
| State | `/repos` | Your set, setup again |
|---|---|---|
| Empty | "No repos yet." and Add repo | No file yet: no "Your set"; the first setup note shows |
| Mostly red | the sentence with "wait for your choice", calm rows, no banner, no alert, no badge in the menu | - |
| All grey (after a switch, or a settings change the check compares) | "All 12 repos need a check." Check all is ember. Why: "Your settings changed after the last check" | link to Repos |
| Checking | text "Checking 4 of 12"; the old state stays with "Checking…" | - |
| Choice file not valid | `role="alert"`: "Vulcan cannot read your repo choices, so it writes to no repo." Path and line. List shows, choose is hidden | - |
| Server error | "Not saved." and why, in the panel; the pick stays | the same, in the preview or review |
| 412 | "Your repo choices changed outside this screen, so Vulcan read them again." Pick stays, save again | Preview is made again; the yes is asked again |
| 422 / 401 | the rule by the field / the token field from `Walk` | the same |
| Read-only | no Choose or Change; "Read-only" note and the command | no Switch, Undo or setup; the note |

- **390 px:** a card per repo: name, mark with word, why, your choice, pieces, checked, button full width. Filters wrap in two columns and never scroll sideways. Panel radios stack, text under each. Preview rows are cards: "You: … / Repo: …". Long repo names and paths break anywhere. The rack in first_save is the small one, hidden from screen readers.
- **Keyboard:** Tab in reading order; arrows inside radio groups; Space picks; Enter saves the panel. Picking a radio never saves. Opening a panel puts focus on the picked or first radio; closing gives it back to the button; after saving it goes to the same button, now "Change". No single-key shortcuts.
- **Screen reader:** marks are `aria-hidden`. A row reads "example/shop. Not chosen. Differs: tests, licence." Buttons carry the repo: "Choose for example/shop". Colour names are never spoken or written.
- **Motion:** a changed state uses 200 ms, colour and opacity only. Panels follow `motion.yaml`; no new movement.

## 7. Words on screen
| Where | Exact words |
|---|---|
| States | In sync / Different / Not chosen / Not checked |
| Legend, once under the list | In sync: follows your choices. Different: differs, or you said to leave it alone. Not chosen: you have not said what to do yet. Not checked: Vulcan has no fresh reading. |
| Why lines | In sync: Checked at `a1b2c3d`, 29 Dec 10:14. Different: You said to leave it alone / Works on main / Update waiting / Keeps its own: tests, checks / Changed since you kept it. Not chosen: Differs: tests, licence / No Vulcan rule file. Not checked: Never checked / GitHub could not be read / Merge gate not read / Your settings changed after the last check |
| Saved | Saved. Your choice for example/shop: Leave it alone. (the same for the other two) |
| Switch | Your set / Switch to Plain / No repo changes now. Repos need a new check after this. / Gets weaker / Stays, because you changed it / Places that move / dialog: Switch to Plain? These get weaker: Tests, Licence. [Switch to Plain] [Stay on Ours] |
| After | Switched to Plain. No repo was changed. / Undo the switch / Undone. Your settings are Ours again. |
| Setup again | Go through setup again / Your answers are filled in. Keep, change or skip each one. / You changed nothing. |
| First save | Your settings are saved / 14 layers chosen, 2 not chosen. No repo changes until the next run. / Go to settings |

Never on screen: green, yellow, red, abnormal, import (for Keep), snapshot, override, sync error. "Leave it alone" never becomes "Ignored" or "Excluded". "Keep this piece" is the check-up's word; "Keep what it has" is for a whole repo.

## 8. What has to be drawn
**rc-10b** (`.pHive/design/repo-checkup/`; light and dark, 1200 and 390; after rs-09):
1. `/repos` mixed: all four states, your choice, a blocking layer, a registry-marked repo. 2. The same, mostly red. 3. All grey after a switch. 4. Choose panel: nothing picked; Leave with open pull requests; Change. 5. Keep preview: with weaker layers; nothing differs; changed since.
6. Sheet of states: empty, loading, checking, choice file not valid, 412, server error, read-only.
7. Mark sheet: four repo marks beside five piece marks, bars, cross, octagon and `NotChosenPill`, at 16 and 20 px, colour and greyscale. 8. The state in the header of the check-up screen, with the same choose control.

**rs-09** (brand): the four marks as SVG, the four roles, the exceptions, the guide page. The mark sheet is its proof.

**rs-10** (own folder, e.g. `.pHive/design/settings-again/`; light and dark, 1200 and 390):
1. "Your set": normal, undo possible, undo not possible, read-only. 2. Switch preview: with weaker layers, nothing weaker. 3. Switch dialog. 4. Setup again: start, one step, review with changes, review with nothing changed, 412 review.
5. first_save as frames at 0, 100, 400, 700 and 1000 ms, plus reduced motion.

| Reused | Changed | New |
|---|---|---|
| `LayerRack`, `StrictnessBadge`, `NotChosenPill`, `StrictnessField`, `ChoiceText`, `SetPicker` (3+ sets), notes, token field; rc-12's `RepoRow`, `StatusCounts` | `ConfirmDialog`: its body is a `<p>`, a list of layers needs a block. `Walk`: start values apart from the set, old and new in the review, own words. `SettingsSetup`: file present, leave text, first_save | `RepoState` (mark and word), `RepoChoice` (panel), `LayerCompare` (keep preview, switch preview and review share it), `YourSet` (switch and undo) |

## 9. Gaps, and where each one went
1. **Brand exception:** also covers the straw and purple rule (rs-09).
2. **Registry-marked repo with no choice:** Different, "Left alone in Pantheon" (rs-05).
3. **Undo:** `GET /settings` says if undo is possible, from which set and when, for a switch and for setup again (rs-08, rs-11).
4. **Setup again can weaken Required layers:** same yes by name as a switch (rs-07, rs-11).
5. **Setup again and switch on the server:** new routes with `If-Match`; `POST /settings/init` stays as it is (rs-11).
6. **first_save:** drawn in rs-10, built in rs-11.
7. **No way back to "Not chosen"** once a choice is saved. Accepted; the panel does not promise it.
8. **Settings saves and grey:** a repo goes grey only if a value the check compares has changed (rs-05).
