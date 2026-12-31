# Structured Outline: vulcan-repo-checkup

**Author:** tpm with architect (`/plugin-hive:plan --from-triage t-002`, classic methodology).
**Source:** mdostal/vulcan#93, triage `t-002`, Multica PANT-3966. **Inputs:**
`design-discussion.md` rev 2, `security-review.md`, `owner-questions.md`, `ui-notes.md`,
`horizontal-plan.md`, `vertical-plan.md`, ADR `docs/decisions/0003-repo-checkup-screens.md`
(Proposed). **Status:** planned, waiting for the owner's yes (A0). Nothing is built before that.

## 1. Executive Summary

Vulcan gets a repo check-up. For any repo the owner names, Vulcan reads it (never writes to it)
and shows 14 pieces in ticket order: kickoff, brand, logo, logo_files, motion, tokens, drawings,
judgement, tests, checks, docs, licence, download, self_update. Each piece is `there`, `old`,
`missing`, `not_needed` or `unknown`; `unknown` always says why and is never counted as missing.
For a piece that is not there, Vulcan offers to set it up the owner's way (from vulcan-settings),
remembers the answer, and turns an accepted offer into tickets for skills and agents to build.
Vulcan draws nothing. Before a change it keeps the old work on a create-only archive ref, and it
never replaces a logo the owner picked without an explicit yes. The logo panel is readable and
runnable from Vulcan, and the pick lands through a PR. Everything works without Pantheon.

The work is 16 stories: a complete CLI path (rc-01..rc-10), then drawings, routes, screens,
judging and a Pantheon-free proof (rc-10b..rc-15).

## 2. Detailed Approach

- **Reuse, never re-implement.** The check-up calls the checks Vulcan already has:
  product-standard (`lib/product-standard.mjs`), fleet-baseline, maintain's drift check,
  kickoff-setup, ways-of-working, and vulcan-settings' model, write path, fail-closed guard,
  server hook and screens. `fetchFile` and `fetchGitHubFile` are fixed in place by rc-02.
  `tools/brand-kit` is taken over with only two changes: `arguments` in `panel.json` and the
  reworded key message in `generate.mjs`.
- **One reader, three answers.** `lib/repo-read.mjs` answers found, absent or unknown-with-why;
  inputs are checked before any call; caps and a truncated tree turn into unknown.
- **Registry-driven.** Pieces are a registry in ticket order; CLI, routes and screens render
  what it returns.
- **Local files only in `$VULCAN_HOME`:** `checkups/`, `repos.yaml`, `checkup-decisions.json`,
  `checkup-history.jsonl`, `cache/`. All mode 0600 where they hold answers, all written
  atomically through vs-02's helper.
- **Tickets are template text.** Repo text never reaches a ticket; values are ids, enums, shas,
  Vulcan-made refs and checked paths; a scanner and the plain trace check fail closed.
- **CLI first, screens second.** The screens wait on ADR 0003 (Q18), the drawings (rc-10b) and
  vulcan-settings' screens (vs-13, vs-19).

## 3. Verification Plan

| Done-when (ticket) | Story | Check |
|---|---|---|
| 1. Check-up lists 14 pieces with status and why | rc-04, rc-05 | `node --test test/checkup.test.mjs test/checkup-look.test.mjs` |
| 2. Offer to set up my way, tickets filed | rc-07, rc-08 | `node --test test/checkup-offers.test.mjs test/checkup-tickets.test.mjs` |
| 3. Look pieces right in both brand shapes | rc-05 | brand-branch and `dev` fixtures |
| 4. Old work kept, pick never replaced | rc-09 | `node --test test/checkup-archive.test.mjs` |
| 5. Panel read and pick | rc-10, rc-13 | `test/brand-panel.test.mjs`, `test/panel-cli.test.mjs`, `PanelScreen.test.tsx` |
| 6. Check-up writes nothing to the repo | rc-04 | recording-run argv test fails on any write verb |
| 7. Works without Pantheon | rc-15 | `node --test test/checkup-plain.e2e.test.mjs` plus manual evidence |
| Screens look right | rc-14 | visual-qa, Ariadne or Q27 fallback, axe, polish-audit records |

`scripts/verify` passes after every story. Every security finding scored 80 or more in
`security-review.md` is an acceptance criterion in at least one story; the validator checks this.

## 3b. Cross-Cutting Concerns

- **Documentation.** `docs/checkup.md` (rc-01), `docs/commands/repos.md`, `checkup.md`,
  `offer.md`, `panel.md`, `docs/settings.md`, quickstart (rc-15).
- **Rollback safety.** Archive refs are create-only; the pick goes through a PR; no
  force, delete or `+` refspec anywhere.
- **Idempotency.** Ticket markers prevent duplicate tickets (RC-S-42); a second check-up of the
  same sha produces the same result; 409 while a check-up runs (RC-S-43).
- **API contract validation.** Routes on vs-12's hook, JSON rule and `If-Match`; route-table test.
- **Secret safety.** No key in routes, files or screens (RC-S-60); short env (RC-S-62);
  `cleanDetail` on panel output (RC-S-61); ticket scanner (RC-S-03).

## 4. File Change Manifest

| Story | Files |
|---|---|
| rc-01 | `docs/checkup.md`, `docs/product-standard.md`, `docs/index.md` (ADR 0003 written by another agent) |
| rc-02 | `lib/repo-read.mjs`, `lib/local-verify.mjs`, `lib/ways-of-working.mjs`, `lib/product-standard.mjs`, `test/repo-read.test.mjs` |
| rc-03 | `lib/repos.mjs`, `bin/vulcan.mjs`, `test/repos.test.mjs`, `docs/commands/repos.md` |
| rc-04 | `lib/checkup.mjs`, `lib/checkup-pieces.mjs`, `bin/vulcan.mjs`, tests, fixtures, `docs/commands/checkup.md` |
| rc-05 | `lib/checkup-look.mjs`, fixtures (brand-branch, d09), `test/checkup-look.test.mjs` |
| rc-06 | `lib/settings.mjs`, `settings/ours.yaml`, `settings/plain.yaml`, `docs/settings.md` |
| rc-07 | `lib/checkup-offers.mjs`, `lib/checkup-decisions.mjs`, `lib/checkup-history.mjs`, `docs/commands/offer.md` |
| rc-08 | `lib/checkup-tickets.mjs`, injection fixture, `test/checkup-tickets.test.mjs` |
| rc-09 | `lib/checkup-archive.mjs`, `test/checkup-archive.test.mjs` |
| rc-10 | `lib/brand-panel.mjs`, `tools/brand-kit/judge.mjs`, `tools/brand-kit/generate.mjs`, `personas-30.md` (only if Q8 says so), `test/brand-kit.test.mjs`, `test/brand-panel.test.mjs`, `test/panel-cli.test.mjs`, `docs/commands/panel.md` |
| rc-10b | `.pHive/design/repo-checkup/` |
| rc-11 | `server/index.mjs`, `server/checkup-routes.mjs`, `test/server/checkup-routes.test.mjs` |
| rc-12 | `web/src/App.tsx`, `web/src/api.ts`, `RepoList`, `RepoCheckup` screens and tests, components `PieceStatus`, `StatusCounts`, `RepoRow`, `AddRepoForm`, `PieceRow`, `OfferPanel`, `ChoiceList`, `TicketList`, `src-tauri/tauri.conf.json`, `test/tauri-config.test.mjs` |
| rc-13 | `PanelScreen` and test, `CandidateCard`, `ScoreTable`, `RunoffTable`, `ArgumentList`, `PickDialog` |
| rc-14 | `web/src/` fixes, `.pHive/epics/vulcan-repo-checkup/evidence/` |
| rc-15 | `test/checkup-plain.e2e.test.mjs`, `docs/quickstart.md`, evidence |

## 5. Risk Registry

| Risk | Level | Mitigation | Story |
|---|---|---|---|
| vulcan-settings not merged | High | Stories wait on named vs ids; rc-01..rc-03 start without it | rc-04, 06, 07, 08, 10b, 11, 12 |
| Skills the tickets name are missing | High | Fixed "stop and ask" line until Q7 is answered | rc-08, rc-14 |
| The image-key promise (panel spends money) | High | Preflight before spend, CLI only, no key in routes (Q6) | rc-10 |
| A write slips into the check-up | High | Recording-run argv test fails on any write verb | rc-04 |
| Injected repo text reaches a ticket or screen | High | Template-only tickets, scanner, React text only, CSP | rc-08, 12, 13 |
| False "missing" | Medium | Unknown-with-why, truncated tree is unknown | rc-02, 04 |
| Two brand shapes | Medium | Fixtures from both branches | rc-05 |
| Two truths for "branded" | Medium | Q15 (gates no story; noted in rc-01) | rc-01 |
| Ticket spam | Medium | Markers, one chain per request | rc-08 |
| vs-10's gate lives outside this epic | Medium | rc-07 depends on vs-10 | rc-07 |
| Archive refs pile up | Low | Named `archive/<piece>/<UTC>`, documented | rc-09 |
| GitHub rate limits | Low | Unknown with why "rate limited" | rc-02 |

## 6. Dependency Map

```mermaid
---
accTitle: Story dependency map for vulcan-repo-checkup
accDescr: rc-01, rc-02 and rc-03 start first. The CLI path runs through rc-04 to rc-10. Drawings rc-10b feed the screens rc-12 and rc-13, which follow the routes rc-11. Judging rc-14 and the proof rc-15 come last. vs ids are vulcan-settings stories this epic waits on.
---
flowchart TD
  rc01[rc-01 rules and ADR]
  rc02[rc-02 safe reader] --> rc03[rc-03 repo list]
  rc02 --> rc04[rc-04 checkup core]
  rc03 --> rc04
  vs02([vs-02]) --> rc04
  vs02 --> rc06[rc-06 settings additions]
  rc04 --> rc05[rc-05 look pieces]
  rc04 --> rc07[rc-07 offers and decisions]
  rc06 --> rc07
  vs10([vs-10]) --> rc07
  rc07 --> rc08[rc-08 tickets]
  vs09([vs-09]) --> rc08
  rc05 --> rc09[rc-09 archive and pick guard]
  rc07 --> rc09
  rc09 --> rc10[rc-10 panel]
  rc01 --> rc10b[rc-10b drawings]
  vs19([vs-19]) --> rc10b
  rc08 --> rc11[rc-11 server routes]
  rc09 --> rc11
  rc10 --> rc11
  vs12([vs-12]) --> rc11
  rc11 --> rc12[rc-12 list and checkup screens]
  rc10b --> rc12
  vs13([vs-13]) --> rc12
  rc12 --> rc13[rc-13 panel screen]
  rc12 --> rc14[rc-14 screens judged]
  rc13 --> rc14
  rc08 --> rc15[rc-15 pantheon-free proof]
  rc10 --> rc15
  rc14 --> rc15
```

## 7. Elicitation (non-interactive)

The owner was not present. Every open choice is written as an owner question with a proposal in
`owner-questions.md`, and each story lists the questions it waits on in `gated_on`. Stories use
the proposal so the plan reads end to end; an answer that differs changes the named story only.

## 8. Decision Points

- **A0.** The owner says yes to this plan. Gates every story.
- **Q18.** ADR 0003 accepted; gates the routes and screens (rc-11..rc-14).
- **Q1, Q2, Q4, Q5, Q6, Q7, Q8, Q9, Q10, Q16, Q17, Q20, Q21, Q22, Q26, Q27, Q28.** Per-story gates; see
  `epic.yaml` `owner_gates`.
- **Q15.** Two truths for "branded"; gates no story.
- **Cross-epic asks.** vs-09 must export `PLAIN_TRACE_WORDS` (rc-08 falls back to moving the list
  into an exported constant). RC-S-41 says the registry has 13 pieces; the ticket and the stories
  use 14. The security review should be updated to 14.
