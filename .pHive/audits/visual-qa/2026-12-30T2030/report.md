## Work Report: Visual QA — landing page (PANT-4649)

Brief: .pHive/design/landing-page/brief.md. No wireframe PNG (Frame0 absent). Live page plus 1280/390 light and dark
shots; Playwright at 320, 768, 200% text, keyboard, JS off, reduced motion, forced colours, every demo state.

Verdict: **fidelity-needs-revision**

## Findings
Blocking
- `docs/index.html:59,72,108` vs brief:3-4 — The page says Vulcan writes the rules agents read and shows
  `.claude/rules/ways-of-working.md`, but no command on the page writes it. Quickstart and "When the plan looks right"
  run plain `provision`; only `vulcan nurse` or `provision --kickoff` write it (lib/provision.mjs:1809,
  bin/vulcan.mjs:696). The six dry-run steps have no such step either. Name the command that writes the file. [blocking]
- `docs/styles.css` `.mould` (fixed height 124/112, overflow hidden) vs brief a11y "200% zoom" — at 200% text all six
  settings cut off their choice and strictness (278px of content in 120px). Use min-height. [blocking]

Significant
- `docs/styles.css` `.bar .wrap` — at 320 the "Docs" link overlaps the "Vulcan" wordmark; at 390 with 200% text the
  page scrolls sideways (491px), pushed by the theme button. Let the bar wrap. [significant]
- `docs/styles.css` `.mould` — at 320, three settings overflow by 11px (Merge gate, Models and keys, Way of working). [significant]
- `docs/page.js:92-98,118-123` — "How strict" never changes the rule text (checked with renderRules for all six:
  Required and Preferred are identical). Only the bottom sentence and the mould fill change, so "never rebase" sits
  above "It is only advice". Say beside the control that the text stays the same and only the repo check changes. [significant]
- `tools/landing-page/build.mjs` DEMO (brief:Start state) — pressing Tickets fills Multica and Memory fills Mnemosyne,
  the maker's tools, on a demo of the neutral "plain" set; the brief had GitHub Issues first. [significant]
- `docs/index.html:84-104` vs brief:Interaction — no "Start again" and no "Changed" mark; one press silently fills an
  empty setting and nothing shows it differs from plain. [significant]
- `docs/index.html:76-81` vs brief:No JavaScript — with JS off the six moulds are still buttons with a pointer and
  hover that do nothing. [significant]
- `docs/index.html:201` vs brief:4 — between 701 and about 900px the 1160px table shrinks to 702px (text near 8px);
  no full-size link and no HTML rows. At phone width only 3 of 6 rows show. [significant]
- `docs/index.html:61,213` — "Try a dry run" goes to install commands, while nav "Dry run" goes to a different section
  with a Dry run switch; nav "Quickstart" lands on a heading "Try a dry run". Use one name per place. [significant]

Cosmetic
- `docs/index.html:201,204` — the screenshot shows raw strings ("refused: overrides[0].choice [choice-not-allowed]",
  "Pantheon gate") that a newcomer cannot read, and a third Blocking kind the text above does not cover. [cosmetic]
- `docs/styles.css` `.bench` — Merge gate + Required makes the bench 13px taller (669 to 682); content below jumps. [cosmetic]
- `tools/landing-page/build.mjs` SHOW_FIRST — Tickets lines read Execute, task tracking, Plan, Ship: out of order. [cosmetic]
- `docs/styles.css` — type is in px tokens, so a larger browser default font size has no effect. [cosmetic]
- `docs/index.html:64,255` — inline links are 18-20px high (brief asks 44 for targets). [cosmetic]

## Copy
- `index.html:123` "Real output ... with only that setting changed" — it is an excerpt: at most four added lines,
  reordered, headings removed. Say "Some of the lines this setting adds". [significant]
- `index.html:73` "as the shipped plain set has them" — "shipped" and "set" are unexplained. Try "as the starter
  settings named plain have them". No shown setting is Required, so that look appears only after a press. [cosmetic]
- `index.html:253` "Six settings are only written down" — reads as if written into the repo, and collides with "Six of
  the 16 settings" above. Try "Six settings are recorded but not acted on". [cosmetic]
- `index.html:105` "See the text", `page.js` "No line about this." — unclear. Try "See the rule file lines",
  "Nothing about this is written to the file". [cosmetic]
- `index.html:150` "Set the merge button / merge commits only" — try "Allow only merge commits". [cosmetic]
- `index.html:79` "Hive plugin, skills by name" — jargon on first view. [cosmetic]
- `page.js` RUNS.again "there is nothing to do" — a second run still plans `fetch-local`
  (lib/provision.mjs:1610). Say "nothing to make; it only fetches your copy". [cosmetic]

Checked and true: seven of 16 chosen in plain; dry run works with no `gh` and gives exactly these six steps after
`settings init --set plain`; build.mjs --check passes; local links return 200; Linear and Jira are stubs.

## Changes Made
(none; QA pass)

## Remaining Issues
- Holds up: light and dark, 320 and 768 have no sideways scroll, keyboard order and focus rings, forced colours,
  reduced motion, all demo states, no console errors.
- Brief still describes 16 moulds, a toolbar and three output blocks; update it to the accepted deviations.

## Summary
Look and structure are close to the brief and the brand. It needs revision before shipping: the headline promise is
not reachable from the page's own steps, and the settings demo breaks under enlarged text.
