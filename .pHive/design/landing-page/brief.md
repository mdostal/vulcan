# Landing page brief: docs/index.html (PANT-4649)

Static page for GitHub Pages. Readers: a developer or small team with several GitHub repos, often worked on by
coding agents. Colours, type, spacing, radius: brand-system.yaml roles only. Motion: motion.yaml names only.
Theme follows `prefers-color-scheme` (no toggle). Fonts self-hosted in docs/assets (copy from .pHive/design/app-look/fonts).
No third-party requests. Text column max 1136 at 1280 (72 margin); 16 margin at 390. Frame0 not available: ASCII only.

Order: bar, hero+rack+bench, dry run, a repo may differ, quickstart, not ready yet, footer.

## 1. Bar and hero
1280x800 (bar 56, field `bar`; rack straddles the field/`page` edge between its two rows; bench starts above the fold)
```
|[logo on ash tile] Vulcan                              Dry run  Quickstart  GitHub |  bar
|  Say once how your repos are made.                      (h1 48, left, max 2 lines)|
|  Vulcan sets up GitHub repos the same way every time, writes the rules your       |
|  coding agents read, and shows which repos differ. See every step before it runs. |
|  The plain set, 16 layers: 7 chosen, 9 not chosen. Press one.        (aria-live)  |
|  [Way ##][Tickt::][Lang ::][Pyth ::][Talk ::][Intf ##][UI fw::][Store::]          |
|--[Tests//][Gate //][Git  //][Look ::][Keys //][Memry::][Updt //][Licn ::]---------| steel/ash edge
| +- bench (lift, radius 12) ----------------------------------------------------+  |
| | Tickets            Choice: (o)Not chosen ( )GitHub Issues ( )Multica ...     |  |
| | Where work is...   How strict: (disabled until a choice)                     |  |
| | hive.config.yaml / plan / rule file: lines      [Try a dry run] <- ember     |  |
| +------------------------------------------------------------------------------+  |
```
390x844
```
|[logo] Vulcan        GitHub |
| Say once how your repos    |  h1 32
| are made.                  |
| sub (16), count line       |
| [Way of work ][Tickets ::] |  2 columns, gap 8, each >=72 high
| [Language :: ][Python  ::] |
| ...8 rows, edge of steel at row 2/3...
| bench: name, radios stacked (44 high), lines, [Try a dry run] full width |
|[sticky strip: "Tickets filled. 1 line added. Show" ] |  only while rack on screen and bench is not
```
Hero quickstart link in the bar is plain white text. The ONE ember button is `Try a dry run` (href #quickstart),
in the bench on `lift`: ember never sits on steel. No other ember fill anywhere; copy buttons are outline.
Rack columns: 8 at >=1100, 4 at 640-1099, 2 below 640. No horizontal scroll at 320.

## 2. The rack
Components: mould, bench, output lines, count line. A mould shows: layer name (Space Grotesk 20 at 1280, 16 at 390),
choice word, strictness bars + word. Filled and empty have identical box size and radius 6; only fill/outline differ.
Size the box for the longest name ("Interface (product standard)", "UI framework and desktop shell") so nothing reflows.
Looks exactly per brand `strictness` and `not_chosen`: Required solid iron; Preferred `preferred` fill + outline;
Allowed outline only; Off text only (keep the box, a solid `line` outline so it stays findable); Not chosen dashed
`not_chosen_edge` on `page`. Moulds on the steel field are always opaque.

### Start state (settings/plain.yaml; generate from the file, do not retype)
| Layer | Starts | Choice on first press (empty only) |
|---|---|---|
| Way of working | Preferred: Hive plugin | |
| Tickets | Not chosen | GitHub Issues |
| Main language | Not chosen | Node.js |
| When Python is right | Not chosen | first listed choice |
| How programs talk | Not chosen | first listed |
| Interface (product standard) | Required: Product standard | |
| UI framework and desktop shell | Not chosen | first listed |
| Local store | Not chosen | SQLite |
| Tests | Preferred: Method read from the plan | |
| Merge gate | Preferred: local verify script | |
| Git flow | Preferred: Into dev first, then main | |
| Look and motion | Not chosen | Brand first |
| Models and keys | Preferred: source env | |
| Memory | Not chosen | Notes in the repo |
| Updates | Preferred: Self-update standard | |
| Licence | Not chosen | MIT |
Labels come from lib/settings.mjs LAYERS. "first press" fills at Preferred.

### Interaction
- Rack is `role="toolbar" aria-label="Settings layers"` of 16 native `<button type="button">`, `aria-pressed` = the
  layer open in the bench (exactly one), `aria-controls="bench"`. Accessible name: "Tickets, Not chosen" /
  "Merge gate, verify on your computer, Preferred". Bars are aria-hidden.
- Roving tabindex: one Tab stop. Left/Right move by one (wrap), Up/Down by the CURRENT column count, Home/End first
  and last. Arrows move focus only. Enter/Space/click activate.
- Activate a filled mould: open it in the bench, change nothing. Activate an empty mould: open it AND fill it
  (fill_mould). Pressing again never cycles or empties.
- Page loads with Tickets open and still empty; bench says "Vulcan writes and checks nothing here until you choose."
  and a `Choose` outline button (same action as pressing the mould).
- Bench: two native fieldsets. Choice radios (every LAYERS choice + "Not chosen"); strictness radios Required,
  Preferred, Allowed, Off (disabled with the text "Choose first" when empty; never dashed). Choosing "Not chosen"
  runs empty_mould. Models and keys offers sources instead of choices. A text button `Start again` restores plain.
- Focus never jumps on activation. After filling, Tab from the rack goes to the bench.
- Nothing is saved: no storage, no network. Under the bench: "This page changes nothing on your machine."
- Marked as changed (differs from plain): `changed` outline + pencil + word "Changed" inside the mould's reserved row.

### Output lines (the point of the rack)
Three blocks, mono 14: `Plan (vulcan provision --dry)`, `Rule file`, `hive.config.yaml`. Show only the lines the
open layer owns, with "+ added" / "- removed" words and marks (not colour alone); unchanged lines show plain.
Generate a JSON table at build time from the real code (planProvision, the rule-file renderer, hiveRecords) for every
layer x choice x strictness, inline it, and test that it matches. Never hand-write lines. Expected, to verify:
- Tickets: GitHub Issues adds `adapter: github-issues`; Multica also adds plan step `register-multica`.
- Look and motion: "Brand first, checked by Ariadne" adds plan step `setup-branding`.
- Merge gate, Git flow, Interface, Way of working, Keys, Memory: rule-file sentences change.
- The renderer may still print an Allowed layer while other writers skip it: show what the code does.
Layer with no line: "No line in the plan or rule file changes for this choice." Add "A repo that chooses differently
is listed as a difference" only where lib confirms it.
Below the lines, always, for a chosen layer: "If a repo chooses differently:" Required -> Blocking badge (until you
accept it); Preferred or Allowed -> Advisory badge; Off / Not chosen -> no badge, one sentence from the code's behaviour.
Status: one polite live region: "Tickets filled: GitHub Issues, Preferred. 1 line added." Count line updates, not live.

### No JavaScript
HTML ships the rack as a `<ul>` of 16 non-interactive items in their start states (no buttons, no "Press one",
no pointer cursor). Bench is replaced by one static example (Merge gate: its rule lines and the Preferred/Required
difference) plus the `Try a dry run` button and a link to docs/settings.md on GitHub. JS upgrades in place with no
size change (reserve bench height).

## 3. What a run would do
```
1280: | h2 What a run would do      | 1  create-github-repo     repo missing on GitHub          |
      | 2-3 sentences (4 cols)      | 2  seed-default-branch    ...   (ordered list, 8 cols)    |
      | "Nothing is changed by --dry"| ... 6 setup-vision                                       |
390:  h2, sentences, then list: step name (mono) over its reason; raw output in <details>, wraps.
```
Plain ruled list on `page`, no cards. Command shown: `node bin/vulcan.mjs provision your-name/my-repo --dry`.
Steps and reasons are pasted verbatim from a real run with the plain set (builder captures it; this brief did not
run it): create-github-repo, seed-default-branch, seed-dev-branch, clone-local, configure-branch-policy,
setup-vision. Each gets one plain-words gloss beside it (e.g. setup-vision: "adds an empty project profile").
Full raw output in a `<details>`. Redact nothing but local paths; say "path shortened" if so.

## 4. A repo may differ
```
1280: | h2 A repo may differ. It says why, you see it.                                |
      | Blocking: <one sentence>          Advisory: <one sentence>   (two text cols)  |
      | [screenshot 3-differences, cropped to header..Git flow row, full width]       |
390:  h2, Blocking text, Advisory text, two HTML rows (repo / layer / has / yours / reason), link "Full screen image"
```
Blocking: differs from a Required layer; Vulcan's check of that repo fails until it follows or you accept it.
Advisory: a Preferred layer, or a difference you accepted; only advice. Example rows: example/shop (Blocking),
example/tools (Advisory). Caption: "Example data." `<picture>` with a dark capture from the real app (make one;
do not use mockups). Meaningful alt plus the two HTML rows visible to screen readers at every width.

## 5. Quickstart
Numbered, left aligned, one code block per line with an outline `Copy` button (JS only; text selectable without).
`git clone https://github.com/mdostal/vulcan.git && cd vulcan` / `npm ci --omit=dev` /
`node bin/vulcan.mjs settings init --set plain --yes` / `node bin/vulcan.mjs provision your-name/my-repo --dry`
Under it: Node 20 or later, git, and the GitHub CLI signed in. Say where the settings file goes: ~/.vulcan/settings.yaml.
Verify all four on a clean clone before shipping. 390: code wraps; no sideways scroll.

## 6. What is not ready
Plain `<ul>`, only items README/docs state: Linear and Jira are stubs (the rack lets you name them, so say it);
container one-shot runner in progress; `maintain` does not yet check skills, MCPs, tracker registration or the meta
manifest; no teardown. Re-check each against dev at build time.

## 7. Footer
One row on `lift`: MIT licence, GitHub, Settings docs, Commands, "Part of Pantheon" (the only mention). Stacked at 390.

## Motion (motion.yaml names; nothing else moves)
| Event | Name |
|---|---|
| mould, button, radio pressed / pointed at | press, hover |
| keyboard focus | focus |
| empty mould filled / emptied | fill_mould / empty_mould |
| strictness radio changes | strictness_change (that mould only) |
| Changed mark appears | changed_mark |
Bench text swaps at once (page_change rule). No scroll effects, no hero entrance, no first_save, no smooth scroll
under reduced motion. Reduced: per each entry's `reduced` line.

## Accessibility checklist
- [ ] One h1; landmarks header/nav/main/footer; skip link to main; h2 per section.
- [ ] Every text/ground pair from the brand `contrast` table; check both themes, including moulds over both fields.
- [ ] Focus: 3px `focus`, 2px offset; `focus_on_bar` on steel (rack top row and bar), `focus` on ash rows.
- [ ] Targets >=44x44 incl. radios, copy, nav. Text never below 13.
- [ ] Toolbar keys work at 8, 4 and 2 columns; no trap; sticky strip never covers the focused element.
- [ ] State always word + shape; works in greyscale and forced-colors (keep real borders, dashed vs solid).
- [ ] Live region speaks once per change. Reduced motion, 200% zoom, 320 width, JS off all checked.

## Five biggest risks
1. The demo lies: most layers have no line in the plan, and strictness does not act the same in every writer.
   Mitigation: generated table plus test; say "no line changes" plainly.
2. 390: rack is about 640px tall and the bench falls off screen, so pressing seems to do nothing. The sticky
   strip is required, not optional; CTA also sits below the first screen there (accepted).
3. Press-to-fill surprises someone who only wanted to read. Mitigation: filled layers never change on press,
   "Changed" mark, `Start again`, nothing saved.
4. Jargon leaks through real text: "Hive plugin", Multica, Ariadne, "gods" in output and choice labels. Keep
   headings and prose plain; show real names only inside choices and code, with a one-line gloss.
5. Stale or unverified evidence: dry output, quickstart and screenshot drift from the code. Capture and test at
   build; no screenshot or line that was not produced by the app.
