# Polish audit: vs-20 (PANT-3965)

- **Date:** 2026-12-29
- **Prior audit:** `.pHive/audits/ui-audit/latest.yaml` → visual-qa `2026-12-29T1100` (verdict passed: F1–F12 fixed, R1–R7 kept with reasons) and Ariadne `2026-12-29`.
- **Scope:** every built screen in `web/src` (settings, differences, setup walk and review, config, workspace, map).
- **Brand rules:** `.pHive/brand/motion.yaml`: settle, never bounce. No parallax or slides, nothing over 320 ms, reduced motion respected.
- **Method:** the animations-specialist pass read the CSS (`app.css`, `motion.css`, `tokens.css`) and components and listed 12 opportunities. The ui-designer synthesis below ranks them and records what was done. A browser probe measured motion before and after (`motion-after.json`).

## Measured motion (after this branch)

| Setting | Longest transition | Longest animation | Infinite animations | Running at rest |
|---|---|---|---|---|
| no-preference | 160 ms | 200 ms | none | 0 |
| reduce | 120 ms | 0 ms | none | 0 |

The probe covered 8 routes in light and dark at 1440×900. Both rows are within the 320 ms brand cap, and reduce stays at the 120 ms token.

## Priority matrix

| | Low effort | Medium effort |
|---|---|---|
| **High impact** | P5 form fade, P10 picked node, P11 save-button fade | P1 Saved mark, P2 checking bar, P9 waiting delay |
| **Low impact** | P3 progress cells, P4 steps, P6 fold arrow, P7 checkbox/radio, P8 sync fade | P12 finished notice |

## Points and status

| # | Opportunity | Status |
|---|---|---|
| P1 | "Saved" mark on the layer row after a save (the `.saved` style exists but is unused). | Ticket: folded into PANT-4057 (motion note added there). The state itself is not built yet. |
| P2 | Checking progress on Differences while repos are checked. | Ticket: folded into PANT-4057. |
| P3 | Progress cells (`.prog li`) jump between states. | Done, 3b28344: background, border and opacity ease with the quick token. |
| P4 | Walk steps (`.steps li > *`) jump to the "here" background. | Done, 3b28344. |
| P5 | An opened layer form appears abruptly. | Done, 3b28344: `in` fade (opacity only). |
| P6 | The fold arrow flips without turning. | Done, 3b28344: transform transition, off under reduce. |
| P7 | Checkbox and radio fills snap. | Done, 3b28344: background and border colour ease. Border width is not animated. |
| P8 | The sync result appears abruptly. | Done, 3b28344: `in` fade, off under reduce. |
| P9 | The Waiting dots flash on fast loads. | Ticket: PANT-4058 (200 ms hold, live text kept from the start). |
| P10 | The picked map node's 3px border moves its text by 1px. | Done, 3b28344: a 2px border plus a 1px inset shadow. Probe shows the text stays at the same position (`p10-picked-node-*.png`). |
| P11 | The field save button pops in and out. | Done, 3b28344: opacity fade; visibility switches only after the fade, so the hidden button still cannot be tabbed to. |
| P12 | The check-finished `.notice` is styled but never rendered. | Ticket: folded into PANT-4057. |

**Summary:** 12 points: 8 done here, 4 filed (P1, P2, P12 on PANT-4057; P9 on PANT-4058).
