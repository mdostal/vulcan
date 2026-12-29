# Ariadne crawl of the built app, light and dark (PANT-3965, vs-20)

- **Tool:** Ariadne `main` at 7266cc7 (`mdostal/ariadne`), Playwright Chromium headless shell 1248.
- **App:** Vulcan web on the sandbox data (`tools/screens/sandbox.mjs`) at `http://127.0.0.1:5183`.
- **Config:** `vulcan-local.json`, kept here.
  - Contrast themes: light and dark.
  - `prefers-reduced-motion: reduce`.
  - 60-state budget, depth 4.
- **Evidence:** `summary.json` holds every contrast state per theme and every finding, with its id and evidence.

## Runs

| Viewport | Snapshot | States | Contrast failures, light | Contrast failures, dark |
|---|---|---|---|---|
| desktop 1440x900 | `vulcan-local-owner-sandbox-desktop-20261229T110007Z` | 16 | 0 | 0 |
| mobile 390x844 | `vulcan-local-owner-sandbox-mobile-20261229T111619Z` | 16 | 0 | 0 |

The contrast pass checks the 8 states per viewport that have an entry URL:

- `/`
- `/settings`
- `/config`
- the two workspaces
- `/settings/differences`
- the two maps

Ariadne never replays clicks, so it skips the 8 click-reached states. Those are the edit and setup views of the same pages. The visual-qa screenshots cover them in both themes (`../../visual-qa/2026-12-29T1100/built/`).

## Findings and what happened to them

### Fixed in this branch

| Ariadne check | First run | Fix | After |
|---|---|---|---|
| text-size (mobile) ×5 | The `ID`, `Multica workspace` and `Pantheon home` fields were 15 px; touch needs 16 px. | `.field` is 16 px under `(pointer: coarse), (max-width: 760px)` (`web/src/app.css`). | Gone. The probe reads `16px,16px,16px` on `/` at 390 px. |
| clipped-text (mobile) ×62 | On `/settings`, the Why line was cut off with an ellipsis, and touch cannot read a title. | The line wraps (`overflow-wrap: anywhere`) instead of being cut off. | Gone in `...mobile-20261229T111619Z`. |
| target-size ×1 | The React Flow attribution link was 65x17 px. | The link is now `inline-block` with a `min-height` of 24px. | Probe box 65x24 px. Ariadne was not re-crawled after this one-line change. |

### Judged, no change

- **contrast-review** (judge-confirms): 9 on desktop, 7 on mobile, on `/settings`, `/settings/differences` and the map.
  - axe could not settle these, because the text sits over another element: the layer card's `::before` mould and the React Flow node.
  - The judgement:
    - The text colours are tokens. Computed WCAG ratios for 18 text-on-surface token pairs (ink, soft, link, changed, not-chosen and the status inks on their surfaces; from `web/src/tokens.css`):
      - Light: lowest is 5.12 (white on action). Ink on page is 9.53; soft on lift is 6.54.
      - Dark: lowest is 4.64 (white on action). Ink on page is 14.48; soft on lift is 7.13.
    - Each of the 18 pairs is at least 4.5:1.
    - The dark crops of `/settings` and `/settings/differences` read cleanly.
  - Result: **no contrast finding open.**
- **heavy-screen** ×2 on `/settings` (14 fields, threshold 12). Settings has one row per layer, with an Edit button on each. That is the product: one page holds all 16 layers. Grouping and the summary rack are filed as a follow-up ticket (see the PR).

## Motion

Ariadne at 7266cc7 has no motion pass. `src/motion/contract.ts` defines the file format, but `src/cli.ts` has no `motion` command, and `origin/main` is the only branch. So motion was measured with `motion-probe.mjs` (output in `motion.json`).

The probe loads 8 routes in light and dark, under `reduce` and under `no-preference`. It reads the computed transition and animation durations of every element, and `document.getAnimations()`.

| Setting | Longest transition | Longest animation | Infinite animations | Running after load |
|---|---|---|---|---|
| reduce (light and dark) | 120 ms | none | none | 0 |
| no-preference (light and dark) | 160 ms (`.chg`) | 200 ms (`pale`, on differences) | none | 0 |

Under reduced motion, nothing moves except the 120 ms colour fades. Those fades come from `tokens.css`, which sets the durations to 120 ms and the rise to 0 (`tokens.css:203`, `motion.css`). The waiting dots animate only under `no-preference`.

Result: **no motion finding open.**
