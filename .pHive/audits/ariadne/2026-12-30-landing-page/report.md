# Ariadne: the public landing page (PANT-4649)

Three measured passes, each at 1280x800 and 390x844, contrast in light and dark. Each pass was also judged by 30 personas
in six groups, from screenshots, by separate judges who did not make the page.

| | Pass 1: old page | Pass 2: new page | Pass 3 | Final page |
|---|---|---|---|---|
| Contrast failures, light / dark | 1 / 1 | 0 / 0 | 0 / 0 | 0 / 0 |
| Dead ends | 2 | 0 | 0 | 0 |
| Steps to the code / to the quickstart | 1 / 1 | not measured | 1 / 1 | 1 / 1 |
| Highest complexity, 1280 / 390 | 13.7 / 13.7 | 29.5 / 30.1 | 24.3 / 29.6 | 24.9 / 30.3 |
| Mean complexity, 1280 / 390 | 6.0 / 6.0 | 26.6 / 27.2 | 24.3 / 26.6 | 24.9 / 27.2 |
| Most controls on a screen, 1280 / 390 | 6 / 6 | 35 / 34 | 35 / 34 | 39 / 38 |
| Personas, mean / lowest | 4.49 / 3.67 | 6.27 / 5.00 | 6.83 / 5.33 | not judged |

- **One gate of the method is not met.** It asks for lower complexity than pass 1. The new page is more complex, because
  the visitor can press the settings and the dry run. It stays far under the limits (70, and 100 controls).
- **Steps:** a wrong route pattern in the crawl config hid both flows in passes 1 and 2. It was fixed, and the old page was
  measured again for this table.
- **Pass 1 to 2:** the page was rebuilt. The old one had dead footer links, a sponsor link at 3.46:1, no light theme and clipped commands.
- **Pass 2 to 3:** a real table in place of screenshots, Quickstart in the phone menu, what Vulcan reads and writes, a
  reset button, and motion that shows a setting being emptied.
- **After pass 3:** Copy on every command, what a good dry run answers, a count above the example table, "neutral" removed
  from the plain set (it uses the maker's Hive plugin), and a warning that a real run does not ask first.

## Asked for and not done

- Filters and sorting in the example table: it has four made-up rows.
- A smaller mark in the hero, or a band that ends elsewhere: taste, open for the owner.
- A team story, a diagram, a tagged release to verify: these need product work first.
- The judges saw still pictures, so they could not score motion. It was measured in the browser instead: 320 ms at most,
  and nothing travels with less motion.

## Live site, 2026-12-31

Measured on the published page and docs after the repository went public.

| | Landing page | Docs, as published first | Docs, fixed (local build) |
|---|---|---|---|
| Contrast failures per page at 1280, light / dark | 0 / 0 | 12 / 13 | 0 / 0 |
| Contrast failures per page at 390, light / dark | 0 / 0 | 1 / 1 | 0 / 0 |

- **Docs:** the theme faded the tab links, the repository name and the footer line on the steel bar. They are solid now.
  The docs also ignored the reader's dark setting, so the first "dark" figures were of the light page.
- **Motion on the landing page:** nothing moves on load, nothing loops, and the demo animates only when pressed. With less motion only colours change.
- Earlier passes covered the landing page only, which is why the docs were missed.
