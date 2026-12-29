# Visual QA: built screens against the vs-18 drawings (PANT-3965, vs-20)

**Verdict: fidelity-acceptable.**

- Every difference below is either fixed on this branch or has a written reason.
- What is drawn but not built yet is filed as tickets PANT-4053 to PANT-4057.

## Method

- **Drawings:** `.pHive/design/app-look/{1..8}-*.png` and `.html`, from vs-18 (PANT-3960), listed in `.pHive/design/index.yaml`.
- **Built:** `built/*.png` in this folder, 44 captures in light, dark and phone (390 px).
  - Taken by `tools/screens/capture.mjs` against the real server on example data (`tools/screens/sandbox.mjs`).
  - The first-run set (no settings file) uses a second sandbox started with `--no-owner-file`.
  - Recaptured after the last UI commit on this branch.
- **Comparison:** each screen was compared by eye, side by side. The drawn text was also searched for in `web/src` to confirm what is and is not built.

## Fixed on this branch

| # | Screen | Difference | Commit |
|---|---|---|---|
| F1 | Settings, Differences | Paths showed the full home directory. They now show `~/…` (`shown_path`). | d41dd98 |
| F2 | Differences | Blocking rows now come first, as drawn. | d41dd98 |
| F3 | Workspace | Empty vision fields have placeholders. | d41dd98 |
| F4 | Map | Hint line as drawn. | d41dd98 |
| F5 | Settings | The base set is named ("Ours"), and row sources are in plain words ("From the shipped set Ours"). | 299dde5 |
| F6 | Setup | "Compare the two sets" and "Review all N now" added, as drawn. | 6324cf7 |
| F7 | Setup walk | The step reads "Our choice", with "Review all N now". | 3392da7 |
| F8 | Setup review (2c) | Full width. Changed and not-chosen rows come first; the kept rows are folded under "N kept from Ours". The heading reads "Based on Ours: N kept, N changed, N not chosen." The save bar reads "Saves one file, `~/…`". | 8a53da1, 2647b59 |
| F9 | Settings, no file (8) | Plain sentence "There is no file at `~/…`, so these are the shipped settings, Ours" (no raw `shipped:` source). File fact reads "None yet". | 2647b59 |
| F10 | Settings, phone | The Why line wraps instead of being cut off with an ellipsis. Found by Ariadne (`../../ariadne/2026-12-29/report.md`). | efcbbae |
| F11 | All forms, phone | Fields are 16 px on touch. Found by Ariadne. | ac875f1 |
| F12 | Setup review (2c) | The save bar now reads Save, then Back, as drawn and as in the setup step and the confirm dialog (primary first). | this branch, see the PR |

## Differences kept, with the reason

| # | Screen | Difference | Reason |
|---|---|---|---|
| R1 | Workspaces | Some workspace field labels are plainer than in the drawing. | vs-22 (PANT-4014) set the wording for the older screens after the drawings; its words win. |
| R2 | Map | The React Flow attribution link is shown. | React Flow (MIT) shows it by default and asks projects without a Pro subscription to keep it. Its tap target is now 24 px. |
| R3 | All | Repo names, counts and dates differ from the drawing. | The captures use the sandbox example data, not the drawing's made-up data. |
| R4 | Workspace | The workspace is named "sbx". | The name of the sandbox directory. |
| R5 | Settings | A not-chosen row says "Not chosen" twice (mark word and pill). | The same as the drawing. |
| R6 | Settings, no file | The layer list is still shown under the no-file note. | The server falls back to the shipped Ours set when there is no file, so those are the settings in force. Showing them is product behaviour. |
| R7 | States (8) | Error and empty-state sentences are worded through the app's `plainError` helper, not copied verbatim. | The meaning matches the drawing; the wording is vs-22's. |

## Drawn but not built: filed

| Ticket | What |
|---|---|
| PANT-4053 | Plain labels for choices and a description line per layer. The schema has bare id arrays (`lib/settings.mjs:63`). |
| PANT-4054 | Settings summary: 16-cell rack, Blocking and Not chosen panels, "N other repos differ", per-row badges, and the review's rack. This also covers Ariadne's heavy-screen note on `/settings`. |
| PANT-4055 | Differences: "15 repos checked: …" summary, "Waits for your yes.", "Accepted by you on …", repo-owned rule-file row, "Last checked today at …" format. |
| PANT-4056 | Walk: the "Seen in N repos" fleet hint. |
| PANT-4057 | States from 8-states: "Use Ours as is" / "Use Plain as is", "Not checked yet" with "Check the repos", a "Checking N repos" bar, "Saved now: …", a check-finished notice, and the weaken confirm body naming the affected repos. |
