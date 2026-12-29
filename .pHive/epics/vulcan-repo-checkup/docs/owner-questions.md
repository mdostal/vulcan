# Owner Questions: vulcan-repo-checkup

Source: vulcan#93, triage `t-002`. Same questions as section 6 of `design-discussion.md`
(revision 2); section references (§) point there. Numbers are stable: answer by id (A0, Q1,
Q2, ...). Q numbers match the design doc, so some are skipped here (they are decided; see the
list at the end).

20 questions for the owner: A0, then 19 from the design (Q1, Q2, Q4, Q5, Q6, Q7, Q8, Q9, Q10,
Q15, Q16, Q17, Q18, Q20, Q21, Q22, Q26, Q27, Q28). Each has options, a proposal, one line why,
and the stories it holds up.

Story ids are the slices in §8: rc-01 to rc-15 and rc-10b.

## Answers of the owner (2026-12-29)

The owner's words, dictated: "I'm guessing your defaults are correct based on everything else
I've said."

- **A0: yes.** The plan is built as written, in the order of §8.
- **Every proposal below is accepted.** Two keep a later yes:
  - **Q18:** ADR 0003 stays Proposed until the owner has seen rc-10b's drawings.
  - **Q28:** the owner sees the panel drawing before rc-13 is built.
- **The repo list has three states**, on top of the five piece shapes of Q20. "Green, yellow
  and red; the red would be things that we haven't chosen one yet."
  - Green, in sync: the repo follows the owner's choices.
  - Yellow, different: it differs on purpose, or the owner said to leave it alone.
  - Red, not chosen: the owner has not chosen anything for it yet.

  Each state has a shape and a word, never colour alone. These are repo states. The Q20 rule
  "green only for There" stays for pieces. The wording was read back to the owner on 2026-12-29.
- **Switching sets, setup again, importing what a repo has, and "leave it alone, it's
  different"** are wanted now. This epic did not cover them; they are planned separately.

## 1. The plan

**A0. Do you say yes to this plan?**
- Yes: build it as written, in the order of §8.
- Yes, with changes: say which.
- No: nothing is built.

**Proposal:** yes. Start with rc-01 to rc-03 (the ADR and rules doc, the safe repo reader, the
repo list). They need no other answer and no unmerged settings work.
**Why:** nothing in this plan is built until you say yes.
**Gates:** every story, rc-01 to rc-15 and rc-10b.
Answer: yes (2026-12-29).

**Q18. Do you accept ADR 0003 (the three repo screens)?**
- Accept now.
- Accept after rc-10b's drawings.
- Do not accept: the check-up stays CLI only.

**Proposal:** accept after you have seen rc-10b's drawings.
**Why:** ADR 0002 says this epic needs its own ADR before any new screen, and the drawings show
what you are saying yes to.
**Gates:** rc-11 (new server routes; `server/` is frozen by ADR 0001 Q4 until then), rc-12,
rc-13, rc-14.
Answer: as proposed: accept after the drawings (2026-12-29). Still open until they are shown.

## 2. What counts as there

**Q4. What do docs, licence and self-update mean? The product standard covers only download.**
- As proposed: docs = `README.md` and a `docs/` folder; licence = a `LICENSE` file that matches
  the licence layer once you answer it; self-update = "unknown" until its plan (D1-D3) is decided.
- Something else for any of the three.
- Leave these pieces out of the check-up for now.

**Proposal:** as proposed, and add docs and licence to `docs/product-standard.md`.
**Why:** #93 says "as in the product standard", and the standard only has download today.
**Gates:** rc-01 (rules doc), rc-04 (the docs, licence and self_update pieces).
Answer: as proposed (2026-12-29).

**Q10. Does an old `branding/` folder count as a brand?**
- It counts as "old": offer to rebuild it into `.pHive/brand/`, with the old one archived.
- It counts as "there".
- It is ignored (the brand shows as missing).

**Proposal:** "old", with the rebuild offer.
**Why:** it is real work, but it has no dark colours.
**Gates:** rc-05.
Answer: as proposed (2026-12-29).

**Q15. Should the check-up become the one answer to "is this repo branded"?**
- Yes, in a later epic: it replaces setup-branding's status and `has_branding`. This epic only
  reads.
- Yes, in this epic.
- No: keep both.

**Proposal:** yes, in a later epic.
**Why:** two answers will disagree, and the files are the evidence.
**Gates:** no story in this epic; it decides a follow-up epic.
Answer: as proposed (2026-12-29).

## 3. Offers and defaults

**Q2. When does Vulcan ask again after you said "not now"?**
- After 30 days, or when the files change. "Not needed" and "keep" ask again only when the files
  change.
- Never; you ask for it.
- At every check-up.

**Proposal:** the first option.
**Why:** it stops the nagging and still catches real change.
**Gates:** rc-07.
Answer: as proposed (2026-12-29).

**Q9. What are "my defaults" for tests?**
- As proposed: unit tests yes, browser tests when the repo has a UI, integration tests no;
  runners node-test, pytest, go-test, cargo-test; all run by `scripts/verify`.
- Different runners (for example vitest for Node).
- Integration tests on too.

**Proposal:** as proposed.
**Why:** it matches what Vulcan already detects (`detectVerifyPlan`) and the product standard.
**Gates:** rc-06 (the values in both shipped sets); done-when 2 in rc-07 and rc-08.
Answer: as proposed (2026-12-29).

**Q21. Do you want one "Use my defaults for every gap" button?**
- Yes, with a preview of every ticket in order before anything is filed.
- No: one gap at a time.

**Proposal:** yes, with the preview. The command line has it as
`vulcan offer <repo> --all --defaults`.
**Why:** a new repo has about six look gaps with the same answer.
**Gates:** rc-12 (the button). The command is in rc-07 either way.
Answer: as proposed (2026-12-29).

## 4. Tickets and skills

**Q5. Where do tickets go without Multica?**
- The `tickets` settings layer decides. The plain set uses GitHub issues. Text output ("print")
  is the fallback when the layer is not chosen, or is Linear or Jira (no writer for those yet).
- Always GitHub issues.
- Always text output; you file them.

**Proposal:** the first option.
**Why:** every repo already has GitHub.
**Gates:** rc-08, rc-15.
Answer: as proposed (2026-12-29).

**Q7. Where do the missing skills live (`motion-director`, `ariadne-ui-overhaul`, a logo-files
skill)?**
- Add all three to plugin-hive (tickets there). Until then, tickets name them and say "stop and
  ask the owner".
- Keep them where they are; tickets point there.
- Leave those pieces out of the tickets.

**Proposal:** add them to plugin-hive; until then, name them and stop to ask.
**Why:** a ticket naming a skill nobody has fails without anyone noticing.
**Gates:** rc-08 (ticket text); also affects rc-14 (the Ariadne step, see Q27).
Answer: as proposed (2026-12-29).

**Q16. Who is "the repo's own build agent" without Pantheon?**
- Nobody by default: tickets are filed unassigned unless settings name an agent.
- Always assign to you.
- Ask each time.

**Proposal:** unassigned unless settings name an agent.
**Why:** filing is Vulcan's job; who picks the work up is your set-up.
**Gates:** rc-08.
Answer: as proposed (2026-12-29).

**Q17. What is an archive branch called?**
- `archive/<piece>/<UTC time>`, pointing at the old commit. Logo candidates keep
  `archive/logo-explorations`, as `tools/brand-kit/PROMPT.md` says.
- One branch per repo with copies of the old files.
- Something else.

**Proposal:** the first option.
**Why:** nothing is copied, the repo does not grow, and the kit's rule is kept.
**Gates:** rc-09.
Answer: as proposed (2026-12-29).

## 5. Panel and pick

**Q8. Where does the judges' persona file (`personas-30.md`) come from?**
- A copy in `tools/brand-kit/personas-30.md`.
- Keep reading it from `ariadne-ui-overhaul`.

**Proposal:** a copy in the kit.
**Why:** the kit should run with nothing outside it.
**Gates:** rc-10.
Answer: as proposed (2026-12-29).

**Q22. On screen, how do you say yes to replacing a picked logo?**
- A dialog, with "Keep my pick" focused.
- Type a word to confirm.

**Proposal:** the dialog. The command line keeps `--yes-replace-pick logo`.
**Why:** the server guard is the same either way, and typing adds effort, not safety.
**Gates:** rc-12.
Answer: as proposed (2026-12-29).

**Q28. Do you want to say yes to the panel drawing before the panel screen is built?**
- Yes: rc-13 waits for your yes.
- No: you are shown the drawing; building goes on (as with settings).

**Proposal:** yes.
**Why:** it is the screen where you pick; getting it wrong wastes your pick.
**Gates:** rc-13.
Answer: yes: rc-13 waits for the owner's yes to the drawing (2026-12-29).

## 6. Without Pantheon

**Q1. Where does the repo list live without Pantheon?**
- `$VULCAN_HOME/repos.yaml`, joined with Pantheon's lists when they are there.
- Only Pantheon's lists (no list without Pantheon).
- A file in each repo.

**Proposal:** `$VULCAN_HOME/repos.yaml`, joined by `listKnownRepos()`.
**Why:** it needs nothing else running.
**Gates:** rc-03.
Answer: as proposed (2026-12-29).

**Q6. What does "an image key is enough" mean for the judges?**
- One image key plus one chat key. The thirty judges run on one chat model; three models only
  with the gateway key.
- Image key only: no judges without the gateway.
- Keep the gateway as a must.

**Proposal:** one image key plus one chat key.
**Why:** today the judges need the gateway, so "image key only" cannot be true.
**Gates:** rc-10, rc-15.
Answer: as proposed (2026-12-29).

## 7. Screens

**Q20. How does a piece's status look?**
- Five shapes (full, half, empty, struck, a question mark with a dotted outline), added to
  `brand-system.yaml` as a `piece_status` block through the brand process. Green only for
  "There".
- Colours per status.
- Words only.

**Proposal:** the five shapes.
**Why:** no new colours, and it reads in greyscale.
**Gates:** rc-10b, rc-12.
Answer: as proposed for pieces (2026-12-29). The repo list adds green, yellow and red; see the answers at the top.

**Q26. Can these screens ship plain (no brand styling) first?**
- No: wait for the app's look (vs-19).
- Yes: plain now, styled later.

**Proposal:** no; wait for vs-19.
**Why:** you asked that every screen go through the brand process first (2026-12-28).
**Gates:** rc-12, rc-13.
Answer: as proposed (2026-12-29).

**Q27. What is the judging gate while Ariadne is not in plugin-hive?**
- design-review, visual-qa and axe in light and dark; the ticket says Ariadne was not run.
- Wait for Ariadne.
- No judging gate.

**Proposal:** the first option.
**Why:** a gate nobody can run blocks forever, and ADR 0002 names Ariadne.
**Gates:** rc-10b, rc-14.
Answer: as proposed (2026-12-29).

## Decided in the design (not for the owner)

These are settled in the design doc. Say so if you disagree.

- **Q3.** A repo cannot say "not needed" for itself. Decided: no (the security review depends on it).
- **Q11.** Ariadne report path: `.pHive/audits/ariadne/latest.yaml` once the skill exists; look
  paths `.pHive/brand/**`, `.pHive/design/**` and css files. Until then judgement is "unknown".
- **Q12.** Settings additions go in after vs-02 (PR #96) merges, not into it.
- **Q13.** The brand kit stays in `tools/brand-kit`; it does not move into `lib/`.
- **Q14.** The logo pick goes through a PR, never a direct push.
- **Q19.** No check-up inside `vulcan fleet`; `vulcan checkup --all` covers it.
- **Q23.** Tickets show as a section on each check-up, from Vulcan's own records, "filed" with a
  link, no live status; `vulcan checkup <repo> --tickets`.
- **Q24.** Removing a repo keeps its answers and ticket records; the dialog says so.
- **Q25.** Logos drawn on white are shown on dark as they are, with a line saying so; the kit is
  asked to keep marks transparent.
- **Q29.** Each screen has a footer with the same command for the command line.
- **Q30.** For the vulcan-settings planner, not the owner: vs-08 (`vulcan settings differences`)
  should use `listKnownRepos()`, so there is one repo list. Proposal: yes.
