# Traceability: vulcan#93 to stories

**Author:** technical-writer, PANT-3966. AC numbers are 1-based positions in each story's
`acceptance_criteria` list (`stories/<id>.yaml`). Owner questions are in
`docs/owner-questions.md`. RC-S ids are in `docs/security-review.md`. Every file:line in this file
was checked with grep on branch `pant-3966-plan-repo-intake` at 4190794.

```
TRACEABILITY: Mapped: 14 of 14 (7 requirements, 7 done-when); 8 fully, 6 partly
              PANT-3966 criteria: 4 of 5 met in the plan; 1 absent (no PR yet)
              Security findings scored 80 or more: 14 of 14 mapped to an AC
GAPS: none unmapped; 6 partly covered, 16 flags (see section 6)
```

## 1. Requirements (vulcan#93)

| # | Requirement | Stories and criteria | Owner gate | Flag |
|---|---|---|---|---|
| R1 | A repo list. Adding a repo (`import` or a button) starts a check-up | rc-03 AC1 (`repos add` writes repos.yaml 0600, no provisioning), AC4 (`listKnownRepos` union, exclude rows marked), AC8 (a successful import appends once; a failed one changes nothing); rc-11 AC9 (POST /repos ignores sink/target); rc-12 AC15 (nav) | Q1 (rc-03) | **partly**, F1 |
| R2 | Piece-by-piece check-up (kickoff, brand, logo, motion, tokens, drawings, judgement, tests, checks before merge, docs/licence/download/self-update). Five statuses; unknown is never shown as missing | rc-01 AC2 (14 pieces in ticket order), AC3 (five statuses; "unknown always has a why and is never counted as missing"); rc-04 AC1, AC3, AC7 (every unknown has a why and is never added to missing), AC8 (gate steps), AC9 (licence), AC16 (a 15th piece appears); rc-05 AC1-AC10 (look pieces); rc-02 AC4-AC7 (403, rate limit, timeout, truncated tree, symlink and too-large file are unknown, "never missing"); rc-11 AC11; rc-12 AC1-AC2 | Q4 (rc-01, rc-04: docs, licence, self-update); Q10 (rc-05: `branding/`) | **partly**, F7 |
| R3 | An offer per gap: use my defaults, choose (one line per option), or not now. "Not now" and "not needed" are remembered | rc-06 AC1 (`CHOICE_ABOUT` line, 1-120 chars), AC5 (`tests.details`); rc-07 AC1 (defaults, options each with their line, not_now, not_needed), AC2 (not_chosen gives options only), AC9 (not_now asked again after 31 days; not_needed only when the evidence changes), AC10 (decisions survive remove and re-add), AC13 (`--all --defaults --dry`); rc-12 AC3 | Q2 (rc-07); Q9 (rc-06); Q21 (rc-12: the all-gaps button) | **partly**, F8 |
| R4 | Keep, change or rebuild, with an archive branch. Nothing the owner picked is replaced without a yes | rc-07 AC3 (present piece offers "keep, change and rebuild only"); rc-09 AC1 (first write is one POST git/refs `archive/brand/<UTC>`), AC3 (ref fails, no ticket), AC4 (no PATCH/DELETE, no --force), AC7 (logo rebuild without `--yes-replace-pick logo` throws, zero writes), AC8 (stored pick still guards), AC9-AC10; rc-11 AC7 (409 without `confirm_replace_pick`); rc-12 AC4 ("Keep my pick" focused) | Q17 (rc-09); Q22 (rc-12) | F11 |
| R5 | Tickets in the order brand, logo, motion, tokens, drawings, judgement, each naming a hive skill. Vulcan draws nothing | rc-08 AC7 (order "kickoff, brand, logo, logo_files, motion, tokens, drawings, judgement, tests, ..."; each look ticket blocked by the one before), AC8 (motion, logo_files and the Ariadne step name a skill plus "not in plugin-hive; stop and ask the owner"), AC9 ("never redraw or improve the picked logo; trace it exactly"); rc-10b AC4 (diff touches only `.pHive/design/repo-checkup/`) | Q5, Q7, Q16 (rc-08) | **partly**, F4, F12 |
| R6 | Panel: 30 judges score alone, argue the top 5, then vote. The owner sees candidates, scores, the vote and the arguments in Vulcan and picks there | rc-10 AC1 (reader returns the run with panel.json; a run without one is "scored only, not judged"), AC6 (tally writes `arguments[id] = {for, against, answer, must_fix}`), AC12 (pick id checked), AC16 (pick is a PR to the working branch); rc-13 AC1-AC2 (pick select starts empty; POST body exactly `{id, direction, notes}`), AC4 (argument text rendered as text), AC7 (scored-only shows no runoff or arguments); rc-15 AC4 (`vulcan panel` prints candidates and scores) | Q6, Q8 (rc-10); Q18, Q26, Q28 (rc-13) | **partly**, F2, F3 |
| R7 | The UI and the CLI use the same code | rc-09 AC7 (the lib throws, so every caller refuses); rc-11 AC7 (the route returns 409 for the same guard); rc-11 notes ("Routes are thin ... no logic lives only in the route") | Q18 (rc-11) | **partly**, F6 |

## 2. Done-when items (vulcan#93)

| # | Done-when | Stories and criteria | Evidence | Flag |
|---|---|---|---|---|
| D1 | A repo with a kickoff but no brand: Vulcan names exactly the missing pieces | rc-04 AC1 (kickoff there, look pieces not there, 14 in order); rc-05 AC4 (no brand: brand, logo, logo_files, motion, tokens, drawings, judgement missing; kickoff there) | Fixture test over the fake reader | none |
| D2 | "Use my defaults" on missing tests files tickets without a question; "choose" shows the options | rc-07 AC1 (offer holds defaults from `tests.details` and the options with their lines); rc-08 AC6 (`offer tests --defaults`: specs match `tests.details`, "the sink is called once and no question is asked") | Recording sink in the rc-08 test | none |
| D3 | A brand made by hand with the prompt is recognised as there | rc-05 AC1 (fixture from `origin/vulcan-settings-brand@93e8b49` gives "brand is there", logo old "no pick yet") | Fixture copied from that commit | none |
| D4 | A rebuild archives the old pieces; a picked logo is never replaced without a yes | rc-09 AC1, AC3 (archive ref first; no ticket if it fails), AC7, AC8 (no yes, zero writes; deleted `selected.yaml` still refused); rc-11 AC7; rc-12 AC4 | Recording fake of gh calls | F11 |
| D5 | The owner sees candidates, scores and arguments, and picks, in Vulcan | rc-10 AC1, AC6; rc-13 AC1, AC2, AC4, AC7; rc-15 AC4 (CLI: candidates and scores) | vitest+jsdom for the screen; rc-15 evidence on run 20261229T040800Z | **partly**, F2 |
| D6 | A check-up changes nothing in the repo | rc-04 AC12 (recording run fails on any non-GET gh call, any git push, any mutating multica call), AC14 (only `$VULCAN_HOME/checkups/<owner>__<name>.json`); rc-15 AC6 (target repo files unchanged before and after) | Recording fake; before/after tree compare | none |
| D7 | Works without Pantheon; the hive plugin plus an image key are enough | rc-15 AC1 (empty `PANTHEON_HOME`, no multica, plain: exits 0), AC2 (github-issues sink, trace check passes), AC3, AC4, AC7; rc-10 AC8 (K unset gives "can't run yet"; plain names no Portunus) | rc-15 run on mdostal/vulcan plus two repos | **partly**, F5 |

## 3. PANT-3966 acceptance criteria

| # | Criterion | Evidence | Status |
|---|---|---|---|
| P1 | Builds on vulcan-settings and repeats none of it | design-discussion.md §3.1 lists what is used as is (layers, ours/plain, `loadSettings`/`provenance`, validator, `not_chosen` §6.1, never-overwrite §6.2, trace list §6.4, vs-10 fail-closed writes, vs-12 server guards, `atomicWriteFileSync`, `vulcanHome`, `credentialRule`/`looksHighEntropy`, /settings screens). Each change has one owner: rc-06 (`CHOICE_ABOUT`, tests and look_and_motion details). epic.yaml waits: rc-04 and rc-06 on vs-02, rc-07 on vs-10, rc-08 on vs-09, rc-10b on vs-19, rc-11 on vs-12, rc-12 on vs-13 (all six vs stories exist in `.pHive/epics/vulcan-settings/stories/`) | met in the plan; F10 |
| P2 | Reuses the checks in product-standard.mjs, fleet-baseline.mjs, maintain.mjs, kickoff-setup.mjs and ways-of-working.mjs | Table 3.1 | met, except maintain.mjs (F13) |
| P3 | Takes over `tools/brand-kit` without rewriting it, naming the one change | rc-10 title "the one brand-kit change": `judge.mjs` `tally()` (:271) writes `arguments` into panel.json (:283); rc-10 AC6 (the kit's test passes with one new test). Q13 (decided): the kit stays in `tools/brand-kit` | **partly**: rc-10 also rewords `generate.mjs:10` (F9) |
| P4 | One PR to dev with the epic, stories, and owner questions that each carry a proposal | owner-questions.md: 20 questions (A0, Q1, Q2, Q4-Q10, Q15-Q18, Q20-Q22, Q26-Q28), 20 `**Proposal:**` lines. `gh pr list --head pant-3966-plan-repo-intake --state all` returned `[]` | **absent**: no PR yet (F16) |
| P5 | No story is built until the owner says yes | epic.yaml `blocked_on_owner: true`; `owner_gates` names owner-plan-approval and Q1-Q28 against stories (Q15 gates none); every story's `gated_on` includes `owner-plan-approval`; ADR `docs/decisions/0003-repo-checkup-screens.md` is Proposed (waits on Q18 and A0); owner-questions.md "Answers of the owner: None yet." | met |

### 3.1 Reused functions

| File | Function | Line | Used by |
|---|---|---|---|
| `lib/product-standard.mjs` | `PRODUCT_STANDARD_ITEMS` | :25 | rc-01 (reference for the download and ui pieces) |
| `lib/product-standard.mjs` | `EXEMPT_KINDS` | :37 | rc-01 AC3, rc-04 AC4 (library/tool exemption) |
| `lib/product-standard.mjs` | `readProductStandard` | :73 | rc-04 |
| `lib/product-standard.mjs` | `probeProductStandard` | :122 | rc-02 AC10 (unchanged without a reader), rc-04 |
| `lib/fleet-baseline.mjs` | `collectFleetRepos` | :34 | rc-03 AC4 (source of `listKnownRepos`) |
| `lib/maintain.mjs` | none | (`checkDrift` :83) | none. Design §2 and §3.4.2: the gate steps live inside `checkDrift` and are not exported; the checks ticket names `vulcan maintain --fix` instead |
| `lib/kickoff-setup.mjs` | `NORTH_STAR_KEYS` | :30 | rc-04 (kickoff piece) |
| `lib/kickoff-setup.mjs` | `openQuestions` | :507 | rc-04 (the story cites 506-510) |
| `lib/ways-of-working.mjs` | `resolveWorkingBranch` | :134 | rc-02 AC9 (one sha per snapshot) |
| `lib/ways-of-working.mjs` | `fetchGitHubFile` (private) | :144 | rc-02 AC3 (encodes in place; existing tests unchanged) |
| `lib/local-verify.mjs` | `detectVerifyPlan` | :129 | rc-04 (all-stacks variant, description only, F7) |
| `lib/local-verify.mjs` | `probeRepoTree` | :313 | rc-02 AC5 |
| `lib/local-verify.mjs` | `fetchFile` (private) | :329 | rc-02 AC3 |
| `lib/local-verify.mjs` | `auditLocalVerify` | :393 | rc-02 AC10, rc-04 AC8 |
| `lib/fleet-check.mjs` | `collectClientRepos` | :75 | rc-03 AC4 |
| `lib/story-tickets.mjs` | `fileStoryTickets` | :122 | rc-08 AC11 (multica sink) |
| `tools/brand-kit/judge.mjs` | `tally` | :271 | rc-10 AC6 |

## 4. Security findings scored 80 or more

`security-review.md` was written against the draft-1 slice ids. The table maps each finding to the
revision-2 stories by topic.

| Id | Score | Topic | Stories (criteria) |
|---|---|---|---|
| RC-S-01 | 90 | Ticket text only from templates | rc-08 (AC1, AC2) |
| RC-S-02 | 80 | Judge output stays out of tickets | rc-08 (AC2); rc-10 (AC7); rc-12 (AC7); rc-13 (AC4) |
| RC-S-03 | 80 | Scanner and trace check before filing | rc-08 (AC3, AC4); rc-15 (AC3) |
| RC-S-10 | 80 | Slug, ref, path checked and encoded | rc-02 (AC1, AC2, AC3); rc-10 (AC4); rc-11 (AC3) |
| RC-S-11 | 80 | Size and parse limits | rc-02 (AC7, AC8); rc-05 (AC11); rc-10 (AC5) |
| RC-S-12 | 85 | No paths from repo names; no symlinks | rc-02 (AC6); rc-10 (AC2, AC3, AC4); rc-11 (AC6) |
| RC-S-20 | 85 | Archive refs create-only | rc-09 (AC1, AC2, AC4) |
| RC-S-21 | 80 | Pick never force-pushes | rc-10 (AC15) |
| RC-S-22 | 80 | Picked-logo guard also stored locally | rc-09 (AC8); rc-11 (AC7) |
| RC-S-23 | 80 | Writes fail closed without settings | rc-07 (AC12); rc-08 (AC16); rc-09 (AC11); rc-10 (AC17); rc-11 (AC10); rc-15 (AC5) |
| RC-S-40 | 90 | Routes behind the vs-12 guards | rc-11 (AC1); rc-01 (AC1) |
| RC-S-50 | 85 | Only PNG and text reach the UI | rc-11 (AC5); rc-12 (AC6); rc-13 (AC4, AC5) |
| RC-S-60 | 85 | No key crosses the server | rc-10 (AC11); rc-11 (AC2); rc-13 (AC6) |
| RC-S-61 | 80 | Redaction covers K | rc-10 (AC10) |

Lower findings that also have an AC (not blocking): RC-S-04 rc-04 AC4; RC-S-13 rc-02 AC5;
RC-S-14 rc-10 AC13; RC-S-24 rc-07 AC11; RC-S-30 rc-07 AC6; RC-S-31 rc-07 AC4, rc-12 AC12;
RC-S-41 rc-08 AC14, rc-11 AC2, AC9; RC-S-42 rc-08 AC12; RC-S-43 rc-04 AC15, rc-11 AC4;
RC-S-51 rc-12 AC8; RC-S-62 rc-10 AC9; RC-S-63 rc-10 AC8, rc-15 AC3.

## 5. Gaps

Every requirement and done-when item has at least one story. These are covered only in part:

1. Adding a repo does not provably start a check-up (R1).
2. The panel screen has no criterion that shows scores, the vote and the arguments (R6, D5).
3. "Image key only" does not hold: the judges also need a chat key (D7, Q6).
4. Hive skills are asserted on three tickets only (R5, Q7).
5. "UI and CLI share code" is shown by one guard, not by a general criterion (R7).
6. No PR exists yet (P4).

## 6. Flags

| Id | Flag | Owner question |
|---|---|---|
| F1 | rc-03's description says `repos add` "then run a check-up when rc-04 is present", but no AC checks that `repos add`, `import` or POST /repos (rc-11) starts one. rc-03 AC1 and AC8 test only the append | Q1 |
| F2 | rc-13's description has ScoreTable, RunoffTable and ArgumentList, but no AC checks that scores, the runoff/vote or the arguments render from a panel response. rc-11 has no AC on the content of the panel GET. rc-15 AC4 covers candidates and scores in the CLI only | Q18, Q26, Q28 |
| F3 | The 30-judge process (score alone, argue the five best, vote) is the existing kit: `personas()` requires 30 (judge.mjs:32), `.slice(0, 5)` (:206), argue prompt (:247). No Vulcan AC checks that `vulcan panel run` produces a panel.json; rc-10 AC8-AC10 cover the preflight, child env and redaction only. Q6 may change the number of models | Q6, Q8 |
| F4 | rc-08 AC8 asserts a skill name only for motion, logo_files and the Ariadne step. Checks, docs and licence have no hive skill by design (§3.7.2) | Q7 |
| F5 | vulcan#93 says an image key is enough. The Q6 proposal is one image key plus one chat key, so D7 holds only if the owner accepts it | Q6 |
| F6 | R7 rests on rc-09 AC7 plus rc-11 AC7 and a note in rc-11; there is no AC that every route calls the lib | Q18 |
| F7 | The tests piece (runner per language, all-stacks `detectVerifyPlan`), the docs piece and the kickoff `hive.config` parse are in rc-04's description only. No AC checks them. `HIVE_CONFIG_PATH` (kickoff-setup.mjs:22) is cited by no story | Q4 |
| F8 | The "Use my defaults for every gap" button has no rc-12 AC. The CLI side is rc-07 AC13 | Q21 |
| F9 | rc-10's title says "the one brand-kit change", but it makes two edits: `tally()` writes `arguments` (judge.mjs:271, :283), and the message at `generate.mjs:10` (`'K is empty: get the key through Portunus'`) is reworded. A persona copy is added only if Q8 says so | Q8 |
| F10 | Two asks of vulcan-settings are not in its stories: vs-09 does not export `PLAIN_TRACE_WORDS` (grep: 0 matches; rc-08 moves the list itself if needed), and vs-08 does not use `listKnownRepos` (grep: 0 matches; Q30 is decided in the design) | none |
| F11 | "Nothing the owner picked is replaced without a yes" is built for the logo only. Other pieces are protected by the archive ref (rc-09 AC1), not by a yes | Q17 |
| F12 | "Vulcan draws nothing" is checked by rc-10b AC4 and the rc-08 tickets. rc-01 states it in its description, not in an AC. `vulcan panel run` (rc-10) spawns the kit, which calls an image model; whether that counts as drawing is a reading of the request | Q6 |
| F13 | maintain.mjs: no function is reused. Design §2 and §3.4.2 give the reason (gate steps inside `checkDrift` :83, not exported) | none |
| F14 | security-review.md uses draft-1 slice ids. Section 4 maps them to revision-2 stories by topic | none |
| F15 | design-discussion.md and security-review.md cite `fetchGitHubFile` at ways-of-working.mjs:143; it is at :144 (:143 is blank) | none |
| F16 | No PR for `pant-3966-plan-repo-intake` yet (`gh pr list` returned `[]`); P4 is absent until it is opened against dev | none |

## 7. Closed after this matrix was first written

The orchestrator added these acceptance criteria to close the partial rows above. The rows keep their first reading so the history stays visible.

| Gap | Closed by |
|---|---|
| R1: adding a repo starts a check-up | rc-03, last criterion (`repos add` / `import` run `runCheckup()` once rc-04 is merged) |
| R6 / D5: scores, vote and arguments shown in Vulcan | rc-13, two new criteria (all four visible; missing arguments said out loud); rc-10, new criterion (`panel run` writes scores, runoff, vote, arguments) |
| R5: every ticket names a hive skill, in order | rc-08, last criterion (order brand → logo → motion → tokens → drawings → judgement; one skill per ticket; missing skill says "stop and ask" until Q7) |
| R7: UI and CLI share code | rc-11, last criterion (each route calls the same exported lib function as its CLI command) |
| Q21 button had no screen criterion | rc-12, last criterion (present only if Q21 is yes; same call as `vulcan offer --all --defaults`) |
| Tests and docs pieces and the hive.config parse were description-only | rc-04, last criterion |
| rc-10 title said "the one brand-kit change" | Retitled "the brand-kit arguments change". The rewording at `generate.mjs:10` is a message change, noted in the story |
| `fetchGitHubFile` cited at `:143` | Corrected to `:144` in the design and the security review |

Still partial, on purpose: D7 ("an image key is enough") depends on the owner's answer to Q6. The judges also need a chat model, so the honest promise is "an image key and a chat key".
Still open for the settings planner (not the owner): vs-09 exporting `PLAIN_TRACE_WORDS` and vs-08 using `listKnownRepos()` (Q30).
