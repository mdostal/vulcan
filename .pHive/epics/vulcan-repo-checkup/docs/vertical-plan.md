# Vertical Plan: vulcan-repo-checkup

**Author:** tpm with architect (technical-writer `vertical-plan` skill). **Input:**
`horizontal-plan.md` (layers L1-L15), `design-discussion.md` rev 2, `security-review.md`,
`owner-questions.md`, `ui-notes.md`. Owner elicitation was skipped (owner absent); open choices
are cited as owner question ids. Every slice is gated on the owner's yes to this plan (A0).

## 1. Slicing Strategy

We slice by **what the owner can observe**, never by layer. Each slice ends in something the
owner can run on the command line (or, for the UI, open on a screen) and compare. The CLI path
comes first and is complete on its own: by rc-10 the owner can list repos, run a check-up, accept
offers, file tickets, make archive refs, read the panel and pick a logo without any screen. The
UI slices come after and stay separate, because they wait for ADR 0003 (Q18), the drawings and
vulcan-settings' screens.

rc-01, rc-02 and rc-03 need no unmerged vulcan-settings work and can start as soon as the owner
says yes. Slices that wait on vulcan-settings: rc-04 and rc-06 (vs-02), rc-07 (vs-10), rc-08
(vs-09 with the `PLAIN_TRACE_WORDS` export), rc-10b (vs-19), rc-11 (vs-12), rc-12 (vs-13). The
epic uses `per-epic` branching off `dev`.

## 2. Vertical Slice Plan

### rc-01. The rules a check-up follows are written down

- **Goal.** `docs/checkup.md` says what each status means and which files a check-up reads and
  writes; ADR 0003 is linked as Proposed.
- **Layers.** L1.
- **Not included.** No code.
- **Verified by.** Doc review against design §3.1-§3.3; `scripts/verify` (link check).
- **Commit.** `docs(PANT-3966): checkup rules and ADR 0003 link`.
- **Depends on.** Nothing. **Owner questions.** Q4 (gates), Q15, Q18.

### rc-02. Reading a repo never lies and never escapes

- **Goal.** Every file read answers found, absent or unknown-with-why; a bad slug or path is
  refused before any call; a truncated tree is unknown.
- **Layers.** L2, L15.
- **Not included.** No pieces, no CLI.
- **Verified by.** `node --test test/repo-read.test.mjs` with slug, cap and truncated fixtures
  (RC-S-10, RC-S-11, RC-S-13); existing local-verify and ways-of-working tests still green.
- **Commit.** `feat(PANT-3966): safe repo reader`.
- **Depends on.** Nothing. **Owner questions.** None.

### rc-03. The owner keeps a repo list without Pantheon

- **Goal.** `vulcan repos add owner/x`, `vulcan repos`, `vulcan repos remove owner/x` work with
  only `$VULCAN_HOME/repos.yaml`.
- **Layers.** L3.
- **Verified by.** `test/repos.test.mjs`; `vulcan import` appends.
- **Commit.** `feat(PANT-3966): repo list`.
- **Depends on.** rc-02. **Owner questions.** Q1.

### rc-04. `vulcan checkup owner/x` shows the 14 pieces

- **Goal.** One command prints every piece with status, why and evidence, stores a snapshot, and
  writes nothing to the repo.
- **Layers.** L4, L15.
- **Not included.** Look pieces read unknown until rc-05.
- **Verified by.** `test/checkup.test.mjs` and the read-only argv test; done-when 1 and 6.
- **Commit.** `feat(PANT-3966): checkup core`.
- **Depends on.** rc-02, rc-03, vs-02. **Owner questions.** Q4.

### rc-05. The look pieces are read right in both brand shapes

- **Goal.** brand, logo, logo_files, motion, tokens, drawings and judgement read correctly on
  the brand-branch and `dev` fixtures.
- **Layers.** L5.
- **Verified by.** `test/checkup-look.test.mjs`; done-when 3.
- **Commit.** `feat(PANT-3966): look pieces`.
- **Depends on.** rc-04. **Owner questions.** Q10.

### rc-06. Settings know what the check-up offers

- **Goal.** `vulcan settings show` lists the new choices and the tests and look details.
- **Layers.** L6.
- **Verified by.** `test/settings.test.mjs` cases for the new keys in both sets.
- **Commit.** `feat(PANT-3966): settings additions for checkup`.
- **Depends on.** vs-02. **Owner questions.** Q9, Q12.

### rc-07. The owner answers offers and Vulcan remembers

- **Goal.** `vulcan offer owner/x <piece>` accepts, declines, says not needed, or uses defaults;
  answers persist and ask again per Q2; writes refuse without settings.
- **Layers.** L7.
- **Verified by.** `test/checkup-offers.test.mjs`, `test/checkup-decisions.test.mjs` (RC-S-23,
  RC-S-24, RC-S-30, RC-S-31).
- **Commit.** `feat(PANT-3966): offers and decisions`.
- **Depends on.** rc-04, rc-06, vs-10. **Owner questions.** Q2.

### rc-08. Accepted offers become safe tickets

- **Goal.** An accepted piece files a ticket chain to the sink settings name, with template text
  only, scanned, idempotent; `vulcan checkup owner/x --tickets` lists them.
- **Layers.** L8.
- **Verified by.** `test/checkup-tickets.test.mjs` with the injection fixture (RC-S-01, RC-S-02,
  RC-S-03, RC-S-23, RC-S-41, RC-S-42); done-when 2.
- **Commit.** `feat(PANT-3966): checkup tickets`.
- **Depends on.** rc-07, vs-09. **Owner questions.** Q5, Q7, Q9, Q16.

### rc-09. Rebuilding keeps the old work and the owner's pick

- **Goal.** A change or rebuild first makes a create-only archive ref; a picked logo is never
  replaced without an explicit yes.
- **Layers.** L9.
- **Verified by.** `test/checkup-archive.test.mjs` (RC-S-20, RC-S-22, RC-S-23); done-when 4.
- **Commit.** `feat(PANT-3966): archive refs and pick guard`.
- **Depends on.** rc-05, rc-07. **Owner questions.** Q17.

### rc-10. The owner reads the panel and picks a logo from the terminal

- **Goal.** `vulcan panel owner/x` shows candidates, scores, runoff and arguments; `vulcan panel
  run` runs the kit safely; `vulcan panel pick` opens a PR with `selected.yaml`.
- **Layers.** L10.
- **Verified by.** `test/brand-panel.test.mjs`, `test/panel-cli.test.mjs`, one new
  `test/brand-kit.test.mjs` case (RC-S-02, RC-S-11, RC-S-12, RC-S-14, RC-S-21, RC-S-60..63);
  done-when 5 (lib part).
- **Commit.** `feat(PANT-3966): panel reader, run and pick`.
- **Depends on.** rc-09. **Owner questions.** Q6, Q8.

### rc-10b. The screens are drawn and reviewed

- **Goal.** Drawings of the three screens and their states exist in light and dark at 1200 and 390.
- **Layers.** L11.
- **Verified by.** `index.yaml` check; design-review record with no open 80+ finding.
- **Commit.** `design(PANT-3966): repo checkup drawings`.
- **Depends on.** rc-01, vs-19. **Owner questions.** Q20, Q26, Q27, Q28.

### rc-11. The app can ask for everything the CLI does

- **Goal.** Routes for repos, check-ups, answers, panel, marks and pick, behind vs-12's guards.
- **Layers.** L12.
- **Verified by.** `test/server/checkup-routes.test.mjs` route-table test (RC-S-10, RC-S-12,
  RC-S-22, RC-S-23, RC-S-40, RC-S-41, RC-S-43, RC-S-50, RC-S-60).
- **Commit.** `feat(PANT-3966): checkup server routes`.
- **Depends on.** rc-08, rc-09, rc-10, vs-12. **Owner questions.** Q18.

### rc-12. The owner sees the repo list and a check-up on screen

- **Goal.** `/repos` and `/repos/:owner/:repo` with offers in the row and the tickets section;
  Tauri CSP set.
- **Layers.** L13.
- **Verified by.** `npm --prefix web test` screen tests of ui-notes §10; tauri-config CSP test
  (RC-S-02, RC-S-31, RC-S-50, RC-S-51).
- **Commit.** `feat(PANT-3966): repo list and checkup screens`.
- **Depends on.** rc-11, rc-10b, vs-13. **Owner questions.** Q18, Q20, Q21, Q22, Q26.

### rc-13. The owner picks a logo on screen

- **Goal.** The panel screen with candidates, scores, runoff, arguments and the pick dialog.
- **Layers.** L13.
- **Verified by.** `web/src/screens/PanelScreen.test.tsx` (RC-S-02, RC-S-50, RC-S-60); done-when 5.
- **Commit.** `feat(PANT-3966): panel screen`.
- **Depends on.** rc-12. **Owner questions.** Q18, Q26, Q28.

### rc-14. The screens are judged

- **Goal.** visual-qa, Ariadne or fallback, axe and polish-audit pass on the running app.
- **Layers.** L14.
- **Verified by.** Records in `.pHive/epics/vulcan-repo-checkup/evidence/`.
- **Commit.** `fix(PANT-3966): screen polish from judging`.
- **Depends on.** rc-12, rc-13. **Owner questions.** Q7, Q18, Q27.

### rc-15. It all works without Pantheon

- **Goal.** With no Pantheon, no multica and the plain set, check-up, offers, GitHub-issue
  tickets and the panel reader work and leave no trace; the user docs are done.
- **Layers.** L15.
- **Verified by.** `test/checkup-plain.e2e.test.mjs`; manual evidence on mdostal/vulcan, two
  more repos and panel run 20261229T040800Z; done-when 7.
- **Commit.** `test(PANT-3966): pantheon-free proof and user docs`.
- **Depends on.** rc-08, rc-10, rc-14. **Owner questions.** Q5, Q6.
