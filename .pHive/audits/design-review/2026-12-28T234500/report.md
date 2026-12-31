# Work Report: Design Review

Artifacts: `.pHive/design/app-look/` (11 pages, light and dark, 1200 and 390 wide), against `.pHive/brand/`, `ui-notes.md` and stories vs-13, 14, 15, 18, 19 and 21. Target: design. Steps: accessibility, motion, design.

File names without a folder are in `.pHive/design/app-look/`. Fix `build.mjs`, `parts.js`, `app.css` and `app.js`, never the HTML.

## Findings

39 findings: 2 blocking, 19 significant, 18 cosmetic.

Findings 1 and 2 came in as significant. They are blocking here because the synthesis rules count an accessibility violation as blocking, and vs-13 and vs-14 ask for WCAG 2.1 AA.

### Blocking

1. `app.css:219,412` (2-setup, compare table) — At 320 px the columns overlap (WCAG 1.4.10). [severity: blocking] [domain: accessibility]
2. `app.js:163`, `build.mjs:193-196` (5-workspace, 7-config) — Saving a field gives no confirmation, on screen or to a screen reader (WCAG 4.1.3). [severity: blocking] [domain: accessibility]

### Significant

3. `app.js:22,118,161` (every Save) — Focus is lost after a save, because the pressed button becomes disabled. The same happens after confirming the dialog. [severity: significant] [domain: accessibility]
4. `build.mjs:194,196` (5-workspace, 7-config) — Seven buttons are all named "Save". [severity: significant] [domain: accessibility]
5. `app.css:262-266` (3-differences, Show filter) — The selected filter cannot be seen in forced colours. [severity: significant] [domain: accessibility]
6. `app.css:146`, `app.js:41-47` (1-settings, Choose) — The mould fills when Choose is pressed, before there is an answer. "Not chosen" then looks chosen. [severity: significant] [domain: motion]
7. `app.css:93`, `app.js:55` (1-settings, strictness) — The bars never play one after the other, because `innerHTML` replaces them. [severity: significant] [domain: motion]
8. `app.js:28,79-84`, `app.css:104` (1-settings, save) — Changed to Saved is not the 320 ms swap in one place that `motion.yaml` describes. [severity: significant] [domain: motion]
9. `app.js:163` (5-workspace, 7-config) — Saving a field makes the page jump 28 px. [severity: significant] [domain: motion]
10. `app.js:44` (1-settings, Edit) — Opening a row while another is open throws the pressed button off screen. [severity: significant] [domain: motion]
11. `1-settings:head and differences line` — The first screen counts, but does not name. It does not say which repo blocks, which layer that is, or which two layers are open. The rack shows no differences. [severity: significant] [domain: design]
12. `1-settings:rack and list` — Name and strictness are shown twice, on a page 2881 px high. The rack earns its place only if it also shows what the list cannot show at a glance. [severity: significant] [domain: design]
13. `1-settings:phone` — The page is 4823 px high, the overview is folded away, and the open layers sit far down between cards that look alike. [severity: significant] [domain: design]
14. `1-settings, 2b-setup-step, 3-differences:Blocking, Advisory, Information` — The words are not explained, and nothing says what is blocked. "A repo that differs without a reason blocks" contradicts the accepted rule B4: a Required layer blocks until the owner accepts the reason. [severity: significant] [domain: design]
15. `3-differences:example/notes`, `brand-system.yaml:differences` — Advisory is used without a reason, but its icon (a page with lines) and its brand text both say a reason was given. [severity: significant] [domain: design]
16. `3-differences:You accept it` — The command names `example/shop`, which has no reason yet, so by the text above it there is nothing to accept. [severity: significant] [domain: design]
17. `7-config:head` — "This one repo" is never named. The owner of many repos can edit the wrong one. [severity: significant] [domain: design]
18. `6-map:canvas and panel` — Six boxes that look alike in a mostly empty field say nothing until one is pressed, and what is missing is scattered through 15 rows. [severity: significant] [domain: design]
19. `5-workspace, 7-config:cards` — These are generic forms in Vulcan's colours. Rows of grey Save buttons outweigh the content, and labels such as "Logo ref" and "Expected scale" have no help. On the phone the checklist comes after every field. [severity: significant] [domain: design]
20. `2-setup, 2b-setup-step:actions` — There are 16 steps and no way straight to the review. [severity: significant] [domain: design]
21. `8-states:The server does not answer` — `npm run dev:server` is no help to someone who downloaded the app. [severity: significant] [domain: design]

### Cosmetic

22. `app.css:39-41,228-229,301` — The menu underline and the progress marks disappear in forced colours. [severity: cosmetic] [domain: accessibility]
23. `app.js:95-103` — "Mark as not chosen" says nothing when it is done. [severity: cosmetic] [domain: accessibility]
24. `build.mjs:61` — A mould in the rack moves the view, but not the focus. [severity: cosmetic] [domain: accessibility]
25. `build.mjs:97` — The dialog is not linked to its description. [severity: cosmetic] [domain: accessibility]
26. `app.css:378`, `build.mjs:70-74` — On cards, Edit is seen beside the heading but comes later in the DOM. [severity: cosmetic] [domain: accessibility]
27. `build.mjs` lists, `app.css` `list-style: none` — Safari can drop the list meaning. [severity: cosmetic] [domain: accessibility]
28. `app.css` press and hover — The press sink is instant and only on `.btn`. Hover, the icon cards, the changed outline and the field error lack their 120 ms. [severity: cosmetic] [domain: motion]
29. `app.js:64-73`, `app.css` dialog — The dialog closes at once, and its backdrop appears at once. [severity: cosmetic] [domain: motion]
30. `app.css` reduced motion — Fill and drain lack the 120 ms fade that `motion.yaml` gives them. [severity: cosmetic] [domain: motion]
31. `8-states` — `notice` and `repo_differs` from `motion.yaml` are not drawn. [severity: cosmetic] [domain: motion]
32. `motion.yaml:repo_differs` — It allows a pale row for Advisory; the drawing has one only for Blocking. [severity: cosmetic] [domain: motion]
33. `8-states:Lowering a Required layer` — The dialog says repos will no longer block and names `example/site`, which was already accepted and does not block. [severity: cosmetic] [domain: design]
34. `4-workspaces, 5-workspace, 6-map:example data` — Example studio is 4/4 in the list, but has two Done inside. It has four projects, but six on the map. [severity: cosmetic] [domain: design]
35. `2b-setup-step:Good to know` — "That is not a choice" is cryptic. [severity: cosmetic] [domain: design]
36. `1-settings, 2-setup:choices` — "Product standard", "Method read from the plan" and "Self-update standard" do not say what they do. [severity: cosmetic] [domain: design]
37. `2c-setup-review:list` — The changed and skipped layers are lost among twelve kept ones, mostly on the phone. [severity: cosmetic] [domain: design]
38. `1-settings, 2c-setup-review:rack, dark` — The Off mould nearly disappears into the page. [severity: cosmetic] [domain: design]
39. `8-states:network error, internal error` — Raw messages are shown as the explanation. [severity: cosmetic] [domain: design]

## Recommended Changes

The numbers are those of the findings.

**Saving (2, 3, 4, 8, 9, 19):** make this one pattern.
- Reserve one status line under each field. Changed, Saved and an error swap there, so nothing jumps. Give Saved `role="status"` and draw it in `8-states`.
- Keep the pressed button focusable with `aria-disabled`, or move focus to the row's Edit. Do the same after the dialog.
- Add the field name to Save as visually hidden text. Do not use `aria-label`: the tests find fields by label, and it could match twice.
- Show Save only on a changed field and keep its space. It must stay in place while it has focus. The current tests edit first and look for `/save/i`, so they allow this.

**Rows and moulds (6, 7, 10):**
- Fill the mould when a strictness is picked, and drain it on Cancel. The rack keeps showing only what is saved.
- Keep the bar shapes and toggle `.on`. Show the badge in the head of the open row.
- Correct the scroll in the same frame, so the pressed button stays where it was.

**First screen (11, 12, 13):**
- Lead with "example/shop blocks: Merge gate, no reason written", linked, then the other counts. Name and link the open layers, "When Python is right" and "Licence".
- Keep the rack and the list. Put the shape for Blocking or Advisory on the mould, with hidden words.
- Cut rows from 84 to about 64 px (about 320 px less in all). Put the difference link in the free space of the choice line.
- On the phone, show the small rack from the set picker with the named open and blocking layers under it. Put choice and strictness on one line, and cut the why to one line until the row is opened.

**Differences (14, 15, 16, 32, 33):**
- Use one sentence everywhere: "Blocks until the repo follows it, or gives a reason and you accept it."
- Beside the counts, say in one line what is blocked. Take the exact effect from design-discussion 6.1 (B5).
- Keep Advisory for a Preferred layer without a reason, but use an empty page as its icon. Correct the text in `brand-system.yaml` and `motion.yaml`, and keep the pale row for Blocking only.
- Add an example row for a Required layer with a reason that waits for acceptance, and show the command for that row. For `example/shop`, show how to write the reason.
- In the Lower dialog, say that `example/site` is already accepted.

**Setup (1, 20, 35, 36, 37):**
- Below 480 px, put the layer name on its own row in the compare table.
- Offer "Review all 16 now" on the set picker and on each step. It opens the review and saves nothing.
- Say "This is only what Vulcan found. It changes nothing."
- Add a short description per choice, sent by the server.
- In the review, put changed and skipped first, and fold the kept layers on the phone.

**Older screens, layout and help only (17, 18, 19):**
- Draw the repo's name and path in the head of Repo config.
- Size the map's canvas to its rows, and list what is missing first in the panel.
- Put the checklist first on the phone. Link Missing items to their field, and add one line of help to unclear fields.

**States and the rest:**
- 21: "Close Vulcan and open it again" in the desktop app; the command only in development.
- 39: say what failed and what to do. Any words the existing tests look for wait for the follow-up story.
- 5, 22: use `Highlight` and `HighlightText`, and draw the menu line with `::after`.
- 23: one page-level status. 24: focus the row. 25: `aria-describedby`. 26: Edit straight after the `h3`. 27: `role="list"`.
- 28, 29, 30: use the times in `motion.yaml`. 31: draw both states.
- 34: make the example data agree.
- 38: give the Off mould a lighter fill in dark, without an outline, and measure its text again.

## Keep

- The rack: iron density for strictness, and the dashed empty mould. It is Vulcan's own and works in grey.
- The steel field with the first parts over its edge, and one ember button on a screen.
- The why beside every choice, and "Not chosen" that never reads as "no".
- Ours and Plain side by side, each with its rack: the difference is clear at once.
- The purple Blocking row, and the words beside every colour.
- The editor inside the row with "Saved now", and drafts that stay after an error.
- Dark as a real counterpart: the strictest layers are still the strongest shapes.
- 0 contrast failures in Ariadne's crawl (1440 and 390, light and dark).

## Changes Made

None by the review itself. Fixed in the drawings afterwards, the same day: 1 to 31 and 33 to 38. 32 was settled in `motion.yaml`: only a blocking row is pale. 17, 18, 19 and 39 are drawn as far as the older screens' tests allow; the rest is story vs-22.

Measured after the fixes, not a second review: axe 0 violations on 40 renders, lowest contrast from pixels 4.64 to 1, text at least 13 px, targets at least 44 px, no sideways scroll at 320 or 390. Ariadne ran on the drawings before the fixes: 0 contrast failures on 11 pages, light and dark, 1440 and 390. Its motion judge did not run.

## Remaining Issues

**Follow-up story, "plain words on the older screens".** vs-19 keeps the behaviour of these screens and their tests unchanged, so this is not for this round:
- `true` and `false` on the map become "In place" and "Missing"; "Has Pantheon link conflict: false" becomes "No link conflict".
- Plainer names for "Adapter Sync", "Logo ref", "Expected scale", "In meta" and "Has gods.yaml entry".
- "11 of 15 in place" on every node of the map. The app now reads a repo's status only when it is pressed, so this changes behaviour.

**To decide or arrange:**
- 17 needs the repo's name and path from the server; `GET /config` returns only the contents of the file. Decide whether that small addition belongs in vs-19 or vs-13.
- vulcan#93 (find what is missing, offer defaults) has no place in the drawings yet. The line that names the open layers (11) is a natural start.

**Not checked yet:**
- axe could not decide on some texts over the animated fill, on settings and the review. Measure them from pixels after the fixes.
- Ariadne's motion judge did not run: the tool is not installed. Motion was judged only in step 2.

## Summary

The settings, setup and differences screens look like Vulcan and nobody else, and the approach is sound: nothing needs to be drawn anew. Two accessibility failures must be fixed before building. The most useful design change is a first screen that names what blocks and what is open. After that come one calm pattern for saving, one true sentence about blocking, and motion that never shows an answer before there is one. The older screens share the colours, but not yet the idea; layout and help improve now, and their words follow in a separate story.

## Verdict

needs_revision
