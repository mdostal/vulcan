# Vertical Plan: vulcan-repo-standing

Source: `design-discussion.md` (D1 to D12), `horizontal-plan.md`. Slices are the stories.

## Slicing Strategy

Stop the harm first (`main` repos), then two halves that do not wait for each other: the repo half
(guard, choice, state, keep) and the settings half (setup again, switch, screens). Each slice works from
the command line before a screen shows it. Brand and drawings start at once, since screens wait for them.

## Vertical Slice Plan

| Slice | Goal | Layers | Not included | Verified by | Needs |
|---|---|---|---|---|---|
| rs-01 | No `dev` without a yes; registered `main` counts | writers, CLI | protection, workflows | recording run: no push of `dev`; new-repo goldens equal | none |
| rs-02 | `main` repos keep their setup | writers, promotion, CLI | a flag per setting | closed list of advisory findings | rs-01 |
| rs-03 | Nothing writes to a left-alone repo | guard, writers, container, two routes | the choose command | writer table; run-time check in the fakes | rc-03 |
| rs-04 | The owner chooses follow or leave alone | owner file, CLI | keep | leave alone, then every writer refuses | rs-03 |
| rs-05 | See the state of every repo | check, store, rule, CLI | marks, colours | table test per row of D3 | rs-01, rs-04 |
| rs-06 | Keep what it has | reader, settings merge, CLI | licence, interface, store | preview, names, snapshot, merge order | rs-05, rc-02 |
| rs-07 | Setup again loses nothing | settings file, CLI | undo, screen | parsed file equal after Enter through all | none |
| rs-08 | Switch and undo | settings, CLI | moving changed layers | byte-equal after undo | rs-07 |
| rs-09 | Marks and colours for states | brand, tokens | components | token check; grey sheet at 16 px | none |
| rs-10 | Settings drawings, ADR 0002 line | design, docs | `/repos` | design review | none |
| rs-11 | The same on the settings screens | server, web | `/repos` | route table, vitest, visual-qa, axe | rs-07, rs-08, rs-10 |
| rs-12 | States and choices on `/repos` | server, web | panel screen | route table, vitest, visual-qa, axe | rs-05, rs-06, rs-09, rc-12, Q18 |

Commits: one branch per story, small commits that name the ticket, scripts/verify before each pull
request to `dev`.

**Suggested waves**

1. rs-01, rs-07, rs-09, rs-10, and rc-02 then rc-03 of the check-up epic. rs-01 goes first to `dev`.
2. rs-02, rs-08, rs-03. rs-02 and rs-03 both touch `lib/maintain.mjs`: merge rs-02 first. vs-11 can run.
3. rs-04, rs-11, rc-10b, vs-16.
4. rs-05, rc-07 and on. 5. rs-06. 6. rs-12, after rc-12 and the owner's yes to ADR 0003.

## Overlay Diagram

```mermaid
graph TD
  accTitle: Order of the slices
  accDescr: rs-01 leads to rs-02 and rs-05. rc-03 leads to rs-03, rs-04, rs-05 and rs-06. rs-07 leads to rs-08 and rs-11. rs-12 comes last and also needs rs-09 and rc-12.
  rs01[rs-01 main stays main] --> rs02[rs-02 keep their setup]
  rs01 --> vs11[vs-11 parity] --> vs16[vs-16 Ours changes]
  rs01 --> rs05
  rc02[rc-02 reader] --> rc03[rc-03 repo list] --> rs03[rs-03 guard] --> rs04[rs-04 choose] --> rs05[rs-05 state] --> rs06[rs-06 keep]
  rs03 --> rc07[rc-07 offers]
  rs07[rs-07 setup again] --> rs08[rs-08 switch] --> rs11[rs-11 settings screens]
  rs10[rs-10 drawings] --> rs11
  rs09[rs-09 brand] --> rc10b[rc-10b drawings] --> rc12[rc-12 repo list] --> rs12[rs-12 states on the list]
  rs06 --> rs12
  rs09 --> rs12
```

## Deferred Items

- `keep` for licence, interface and store: after rc-04, whose detectors it can use.
- Closing Vulcan's open pull requests or removing a webhook on leave alone: named, not done.
- A follow choice for `development` or `develop`: Vulcan can only make `dev`.
- More than one undo step. The other backups stay on disk.
- The dispatcher mount in Pantheon: a ticket filed by rs-03.

## Risk by Slice

| Slice | Risk | What holds it |
|---|---|---|
| rs-01 | a new repo ends up without `dev` | new-repo goldens byte-equal; message names `--seed-dev` |
| rs-03 | a writer nobody tests | run-time check in the fakes; review looks for untested writers |
| rs-03 | container runs miss a choice until the mount exists | recorded in each run; the choose command says so |
| rs-05 | many repos grey or red at first | counts and why lines; expected and honest |
| rs-06 | repo content weakens the owner's rules | names per layer, closed values, fixed commit |
| rs-08 | the wrong layers move | equality with shipped sets only; preview; undo |
| rs-11 | `first_save` breaks when the screen unmounts | `Walk` stays mounted; motion test |
| rs-12 | waits long for rc-12 | rs-04 to rs-06 are usable on the command line meanwhile |

## Moldability Notes

rs-02 can wait if rs-01 is urgent. rs-06 can move behind rs-12 if the list matters more; the control then
offers two choices and rs-12 loses that dependency. If ADR 0003 is refused, rs-12 falls away and the rest
stands. If vs-16 lands before rs-08, `settings/earlier/` already has its first file.

## Split after this plan (2026-12-29)

- **rs-03b** takes the container mount and the two server routes out of rs-03. rs-04 waits for both.
- **rs-11b** takes the first_save moment out of rs-11. It needs only rs-10.
