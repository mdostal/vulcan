## Work Report: Polish Audit — 2026-12-30T2145

Subject: the public landing page (`docs/index.html`, `docs/styles.css`, `docs/page.js`).
Prior ui-audit verdict: passed (that audit covers the app, not this page). The page's own visual QA said fidelity-needs-revision; its fixes are applied.
How checked: by reading the code and `.pHive/brand/motion.yaml`. Contrast times are calculated from the colour values and easing curves. Nothing was recorded in a browser, so the fixes need a frame check. Line numbers may shift, because the page was being edited during the audit.

A stranger has about a minute here. They press a setting, pick a choice, switch the dry run, and copy a command. Items on that path rank first.

## Findings

Faults in motion that already exists
- `docs/styles.css:81,87-88,148` — A and 1. **Confirmed.** Emptying never shows. The fill colour becomes transparent in the first frame, so an invisible layer drains. Going from Real run back to Dry run is worse: the old background stays (`:146`), then vanishes in one cut. Fix: hold the old fill colour on the moving layer until the drain ends, and let the box behind it go empty at once. Base/leave. [effort: low] [impact: high]
- `docs/styles.css:79,146,148`, `docs/page.js:144-147` — B, and the colour half of 2. **Confirmed, with different times.** The fill changes at once but the text fades. [effort: low] [impact: high]
  - Settings: text is below 4.5:1 for about 45 to 85 ms between Preferred and Required. That is shorter than the 150-200 ms reported.
  - Dry-run steps: each step also waits its turn, up to 120 ms, so Real run to Run it again leaves the last step hard to read for about 200 ms. Real run to Dry run leaves dark text on the old dark fill for about 150 ms (light theme).
  - Fix: when one fill replaces another, change fill and text in the same frame. For a step filling from empty, switch the text once, as the fill passes it.
- `docs/styles.css:269-270` — C and 4. **Confirmed.** With less motion on, the box fades but the fill layer covers it at once. The text then fades over the new fill and is hard to read for about 65 to 100 ms. `.mould[data-state='open']` (`:87`) also outranks the reduced rule. Fix: fade the fill layer's opacity for 120 ms, switch the text at once, and cover the open state too. [effort: low] [impact: medium]
- `docs/page.js:141-151` — 3. **Partly agree.** [effort: medium] [impact: high]
  - Real run after Dry run already fills in order, 24 ms apart. The last step ends at 320 ms, the brand limit. Do not stretch it.
  - Dry run should drain. The first fix gives this. Drain all steps together, with no waiting.
  - Run it again should not fill or stagger. Its message is that nothing is made twice, so refilling would say the opposite. Swap colour and word at once, from either starting state.
  - Going back to Real run from Run it again should also swap at once.
- `docs/styles.css:97` — the rest of 2. Only the third bar differs between Preferred and Required, so its 120 ms delay reads as lag. Remove the delay. [effort: low] [impact: low]

Feedback on what the visitor presses
- `docs/page.js:158-167`, `docs/styles.css:190` — 6. "Copied" already appears, but on wide screens the button grows. A second press is also cut short by the first press's timer. Fix the width, clear the old timer, add the tick. Keep the word. [effort: low] [impact: high]
- `docs/page.js:162-165` — 7. On failure the button says "Selected", which does not say that copying failed. Say "Not copied. Press Ctrl+C or Cmd+C." beside the command, and keep it until the next press. On touch, say to hold the selected text and choose Copy. Rare, but it can strand someone at the most useful step. [effort: low] [impact: medium]
- `docs/styles.css:98,106,157` — 8. Buttons, settings and the theme button sink. The choices, strictness and run switches do not, though they are what the demo asks people to press. Add the 1 px sink to those, and leave it out for less motion. Leave "See more" lines and text links alone: they are not buttons. [effort: low] [impact: medium]
- `docs/styles.css:56,90,157` — 9. The theme button has no hover change, and a setting's outline changes with no fade. Use the 120 ms hover on both. A colour change on the "See more" lines is optional. [effort: low] [impact: low]

Not worth it now
- `docs/page.js:146-147` — 5. **Do not delay the word.** The brand says the word and shape are there before movement starts. The wait is at most 120 ms, so few would notice. [effort: medium] [impact: low]
- `docs/page.js:45-51,68` — 10. "Start again" already appears when anything differs. In the brand, "Changed" means not saved yet, and this page says nothing is saved. The mark would also crowd small boxes. [effort: medium] [impact: low]
- `docs/page.js:67-72`, `docs/styles.css:220` — 11. The strip shows once, on smaller screens. No movement in the brand file covers it, and the text is useful the moment it appears. [effort: low] [impact: low]
- `docs/page.js:53-64,111-119` — 12. Not in the brand file. The lines are also rebuilt when only strictness changes, so unchanged text would fade in as if new. [effort: low] [impact: low]

The list rejected on brand grounds stays rejected. I would reopen none of it.

## Changes Made

None. This is a discovery pass.

## Remaining Issues

- Brand owner: items 11 and 12 need a new entry in `motion.yaml` before anyone builds them. My advice is not to ask for one.
- Brand owner: the 24 ms step order is not named in `motion.yaml`. It stays inside the 320 ms limit, but should be written down or removed.
- Page owner: item 10 needs a decision only if visitors miss "Start again".
- After the fixes, capture frames in light, dark and less motion for: Preferred to Required and back, a setting to Not chosen, and all six changes between the three runs. Text must be readable in every frame where one fill replaces another.

## Summary

The page has enough motion; the motion it has is partly broken. Fix the drain, the text and fill timing, and the less-motion fade together, because they share the same few rules. The run switch follows from that: Real run fills, Dry run drains, Run it again only changes. Then finish the copy button and give every switch the same press. Skip the added touches (5, 10, 11, 12): a one-minute visitor would not miss them, and two of them work against the brand's own rules.

## Priority Matrix
| Opportunity | File | Effort | Impact | Recommendation |
|-------------|------|--------|--------|----------------|
| A, 1: show the drain when a setting or step empties | `docs/styles.css:81,87-88,148` | low | high | Do immediately |
| B, 2: change fill and text together when one fill replaces another | `docs/styles.css:79,146,148` | low | high | Do immediately |
| 3: Real run fills in order, Dry run drains together, Run it again swaps at once with no fill | `docs/page.js:141-151` | medium | high | Do immediately, with A and B |
| 6: copy success: tick, fixed width, clear the old timer | `docs/page.js:158-167`, `docs/styles.css:190` | low | high | Do immediately |
| C, 4: make the less-motion fade visible and readable | `docs/styles.css:268-273` | low | medium | Do immediately, with A and B |
| 7: copy failure: say it failed and what to press | `docs/page.js:162-165` | low | medium | Do next |
| 8: 1 px press on choices, strictness and run switches | `docs/styles.css:98,106` | low | medium | Do next |
| 2: no delay on the third bar | `docs/styles.css:97` | low | low | Do with B, one line |
| 9: hover on the theme button and setting outline | `docs/styles.css:56,90` | low | low | Do with 8 |
| 11: fade in the small-screen strip | `docs/page.js:67-72`, `docs/styles.css:220` | low | low | Defer; no brand entry |
| 10: "Changed" mark on a setting | `docs/page.js:45-51,68` | medium | low | Defer; "Start again" covers it |
| 5: delay the word and outline per step | `docs/page.js:146-147` | medium | low | Skip; the word must come first |
| 12: fade in new rule lines | `docs/page.js:53-64,111-119` | low | low | Skip; not in the brand file |
