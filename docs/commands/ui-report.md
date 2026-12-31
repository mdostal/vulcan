# vulcan ui-report

The merge check for UI work: a big UI change needs a fresh Ariadne report with contrast and motion over all pages.

## Synopsis

```
vulcan ui-report check [--base <ref>] [--json]
```

Run it in the checkout of the PR's branch. It compares the commits since `--base` (default `origin/dev`) and reads only the local repo. Uncommitted files don't count.

| Exit | Meaning                                                    |
| ---- | ---------------------------------------------------------- |
| 0    | No big UI change, or a fresh report covers it              |
| 1    | A big UI change without a fresh report                     |
| 2    | Could not compare, for example because `--base` is unknown |

## What is a big UI change

- **New screen:** a new page file (`.html`, or a component under `pages`, `routes`, `screens` or `views`).
- **Tokens:** any changed custom property (`--name:`) or token file.
- **Type:** a changed `font-family` or `@font-face`.
- **Motion:** a changed animation, transition or keyframe.
- **New layout:** 10 or more changed style lines over the whole PR.

Everything else is exempt: text, comments, moved or re-indented lines, and small fixes. Tests, fixtures, built code, `.pHive` and `docs/ariadne` are not read.

The check reads the diff, not the screen. It doesn't see a layout changed only by new markup, or styles set from plain script files. The reviewer asks for a report there.

## What counts as a fresh report

A `results.json` from `ariadne pages` in a folder under `ariadne/`, for example `docs/ariadne/2026-12-31-pages/`, which:

- has contrast and motion figures, with no open finding;
- covers light and dark at 390 and 1280 px;
- covers all pages in its page list, and gives a reason for each page left out;
- is newer than the change: no big change to the PR's UI files came after it.

A report measured on a clean checkout counts from the commit it names. One measured with uncommitted changes counts from the commit that added it.

The check can't know that a new screen is missing from the page list. Add it to `docs/ariadne/pages.json` first; the reviewer looks at the list.

## As a gate step

The rule file tells the builder and the reviewer to run it. To have the merge gate run it as well, add it to the `gate_steps` of the repo's `pantheon.gods.yaml` entry, next to `verify`:

```yaml
gate_steps:
  - step: ui-report
    command: vulcan ui-report check --base origin/dev
```

Don't put it in a pre-push hook: work in progress is pushed before the report exists.

Repos without a report in 90 days are found by [fleet](fleet.md#ariadne-reports-every-90-days).
