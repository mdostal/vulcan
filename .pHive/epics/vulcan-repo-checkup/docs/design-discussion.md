# Design Discussion: vulcan-repo-checkup

**Status:** draft 1 (before grill). Source: vulcan#93, triage `t-002` (p1, high). Inputs in
this folder: `research-brief.md`. The open questions are in section 6; owner-only ones are
marked **(owner)**. Nothing is built until the owner says yes to this plan.

## 0. Prelude

**Prior decisions:** none found for this epic. The decisions it must honour come from epic
vulcan-settings: ADR 0002 (accepted) and the owner's answers of 2026-12-28
(`.pHive/epics/vulcan-settings/docs/owner-questions.md:7-27`). The two that matter most here:
the hive plugin and Mnemosyne are `required` in "ours", and every app goes through the whole
brand process first (brand, logo, motion, tokens, drawings in light and dark).

**North star** (`.pHive/project-profile.yaml:167-173`):
- Goal: end "story built in the wrong repo" bugs with deterministic, atomic provisioning.
- Audience: Pantheon developers and the meta-team.
- Scale: low frequency, high reliability; zero orphaned resources.
- Pain points: manual wiring across systems, drift, no enforcement.

This epic serves the north star by turning "what does this repo still lack?" from hand work
into one repeatable check. "Avoid multi-tenant over-engineering" still holds: the person
without Pantheon is one owner with a different set, not a tenant.

**Git flow (pinned):** `base_branch: dev`, `branch_strategy: per-epic`. Merge, never rebase.
Plan from `fed917f` (dev now has the brand kit from PR #94).

## 1. What Are We Doing?

The owner calls this "Vulcan's true job". Vulcan keeps a list of every repo it knows. When a
repo joins the list, Vulcan looks at it piece by piece and says where each piece stands:
there and good, there but old or incomplete, missing, not needed here, or unknown. For each
gap it offers three answers: use my defaults, choose from the options, or not now. For a piece
that is there it offers: keep, change, or rebuild. An answer of yes becomes tickets, in order,
each naming the hive skill that does the work. Where taste decides (the logo first), thirty
AI judges score, argue and vote with the kit we already have, and the owner picks inside
Vulcan. All of it works on the command line and in the UI, from the same code. All of it works
for someone with only the hive plugin and an image key.

The work is mostly wiring. The checks mostly exist. The settings exist (on a branch). The
judges exist. What is new: one check-up result, a list of pieces, a memory of answers, a
ticket writer that does not need Multica, an archive step, and three screens.

**Done when** (vulcan#93):

1. A repo with a kickoff but no brand is added, and Vulcan says exactly which pieces are missing.
2. "Use my defaults" on the missing tests files the right tickets without another question;
   "choose" shows the options.
3. A brand made by hand with the prompt is recognised as there, not offered again.
4. A rebuild keeps the old pieces on an archive branch, and a picked logo is never replaced
   without a yes.
5. The owner can look at candidates, scores and arguments, and pick, in Vulcan.
6. A check-up changes nothing in a repo.
7. Somebody without a Pantheon can use all of it: the hive plugin and an image key are enough.

## 2. What I Found

**Most checks exist.** They are read-only, take an injected `run`, and never throw. The table
below is the reuse map. "Gap" is the only new check work.

| Piece | Existing check | Gap |
|---|---|---|
| Kickoff | `probeProductStandard` (`lib/product-standard.mjs:122`) for the profile; `openQuestions` over `NORTH_STAR_KEYS` (`lib/kickoff-setup.mjs:30,507`); `auditWaysOfWorking` `hiveConfig` (`lib/ways-of-working.mjs:177`) | Feed the fetched profile into `openQuestions` (plumbing). |
| Brand | none (`provision.mjs` ~`:1853` says so) | New: `brand-system.yaml` with light and dark roles and contrast, plus `brand-guide.html`. |
| Logo | none | New: `selected.yaml` plus `logo/` files plus `USAGE.md`; accept both the skill and the kit layout. |
| Motion | none; no skill writes `motion.yaml` | New, and this epic defines the file's must-haves. |
| Tokens | none | New: `tokens.json`, the css made from it, a token check in `scripts/verify`. |
| Drawings | none | New: `.pHive/design/index.yaml` screens in light, dark and phone width. |
| Judgement | none | New: an Ariadne report newer than the last look change. |
| Tests | `detectVerifyPlan` (`lib/local-verify.mjs:129`), `probeRepoTree` (`:313`) | `detectVerifyPlan` stops at the first stack; add an all-stacks variant. Unit and browser test presence is new. |
| Checks before merge | `auditLocalVerify` (`lib/local-verify.mjs:393`); `checkDrift` gate steps (`lib/maintain.mjs:83`) | Gate steps are Pantheon only: report `unknown`, never `missing`, without it. |
| Download | `readProductStandard` `download` item, `EXEMPT_KINDS` (`lib/product-standard.mjs:37,73`) | none |
| Docs, licence | none | New presence checks. The standard says nothing (Q4). |
| Self-update | none; `docs/plans/self-update.md` is unbuilt (D1-D3 open) | Always `unknown` until a standard exists. |
| Repo list | `collectFleetRepos` (`lib/fleet-baseline.mjs:34`) - Pantheon sources | New owner-side list (Q1). |
| Remembered state | `fleet-state.json` helpers (`lib/fleet-check.mjs:293-316`) | Copy the pattern for answers. |
| Report shape | maintain findings `{check, expected, actual, fixable, advisory}`, `formatMaintainReport` | Copy for piece rows. |
| Tickets | `fileStoryTickets` (`lib/story-tickets.mjs:122`), `fileDriftTickets` (`lib/fleet-check.mjs:428`) - Multica only | Add a GitHub issues writer (Q5). |
| "Changes nothing" report | `vulcan import --verify-only` (`bin/vulcan.mjs:372,405`) | The check-up is its bigger sibling. |

**The brand kit is close to the panel screen.** `tools/brand-kit/judge.mjs` `tally`
(`:270-326`) writes `panel.json` with the judge count, vote count, a score table (mean, put
first, in top 3, put last, and six dimension means) and the runoff rounds. The real run on
`origin/vulcan-settings-brand` has all of it: 30 judges, a four-round runoff, winner `2x7d`.
What `panel.json` lacks is the arguments. Each judge's "for" and "against" (score step,
`:180-190`) and "answer" and "must fix" (vote step, `:262-270`) sit in `panel/score-<i>.json`
and `panel/vote-<i>.json`, and that run did not commit them. `panel.md` has only the answers.

**Settings give us the layers, not everything we need.** On branch
`pant-3947-settings-model-and-show` (`6bd3820`, no PR), `LAYERS` holds `{title, choices,
details}` per layer. There is no one-line text per option, which "choose" needs. The `tests`
layer picks a method (`detect-from-epics`, `tdd`, `classic`), not which tests or runners, so
"use my defaults on tests" has nothing to read. `look_and_motion` has no details (judges, image
models, dark mode). `licence` is `not_chosen` in "ours" on purpose (A5).

**Pantheon is wired into the paths we would reuse.** Ticket filing is Multica only.
setup-branding uses `dispatchAndDefer` through core-api. The repo list comes from gods.yaml and
Multica. `PROMPT.md:17-18` names Portunus and `/pantheon/...` paths. The kit's judges call
three chat models through the Vercel AI gateway and read `personas-30.md` from a skill
(`ariadne-ui-overhaul`) that is not in plugin-hive. `motion-director` is not there either. The
logo-files step has no skill at all.

**Screens are frozen without an ADR.** ADR 0001 Q4 froze the UI; ADR 0002 lifted it for
`/settings*` only and says t-002 "brings its own ADR" (`0002-vulcan-settings-ui.md:71-72`). Two
files carry 0002, so ours is **0003**.

## 3. My Proposed Approach

### 3.1 Builds on vulcan-settings, repeats none of it

I use these from vulcan-settings as they are: the layers and the "ours"/"plain" sets, the merge
and loader (`loadSettings`, `mergeSettings`), the validator, `not_chosen` behaviour (§6.1),
repo overrides read from the merged branch (§6.3), the plain-set trace list (§6.4), the
server guards (§6.6), the history file (§6.7), `atomicWriteFileSync`, and the screens
`/settings`, `/settings/setup`, `/settings/differences`. A check-up never shows a settings
editor of its own. When an offer needs a value from settings, it links to `/settings` for that
layer.

Three things settings lack. I propose them as one small story that **extends vs-02's model**
(`rc-03`), not a second model:

- `LAYERS.<id>.options.<choice>.about`: one line per option. `choices` stays as it is (built
  from `options`), so no caller breaks. The "choose" offer shows these lines.
- `tests.details`: `kinds` (`unit`, `browser_when_ui`, `integration`) and `runners` per
  language (`node: node-test`, `python: pytest`, `go: go-test`, `rust: cargo-test`). Owner fills
  the values (Q9).
- `look_and_motion.details`: `dark_mode: required`, `judges: 30`, `finalists: 5`,
  `image_models` (a list), `motion: required`.

All three are additive under `schema_version: 1`, because details are declared per layer and
new keys do not change old files. If vs-02 is still unmerged when we start, the cleanest move
is to fold `rc-03` into vs-02's branch before its PR. The epic records the dependency either
way (section 5).

### 3.2 One check-up result

New pure module `lib/checkup.mjs`. Input: `run`, `slug`, settings (from `loadSettings`), and
`now`. It resolves the working branch with `resolveWorkingBranch`, makes **one**
`probeRepoTree` call, then fetches only the few files it must read (profile, brand-system,
motion, selected, tokens, design index, latest audit, `scripts/verify`). For that I export the
private `fetchFile` from `lib/local-verify.mjs`. Every call is a `gh api` GET. The result:

```yaml
schema_version: 1
repo: owner/name
ref: dev
commit: <sha the check-up read>
checked_at: <ISO time>
settings: { source, sha256, base }      # same block as settings §6.7
pieces:
  - piece: brand
    status: there | old | missing | not_needed | unknown
    why: "brand-system.yaml has no dark roles"   # one line, always set
    parts: [{ part: dark_roles, status: missing }, ...]
    evidence: [{ path: .pHive/brand/brand-system.yaml, sha: <blob sha> }]
    owner_picked: false                 # true only for logo with selected.yaml
    decision: null | { answer, reason, at, evidence_sha }   # from memory, 3.4
    offer: { kind: gap | present, defaults: <...> | null, options: [...] }
```

`unknown` always says why ("GitHub call failed", "no standard for self-update yet", "gate
steps need Pantheon"). It is never counted as missing and never gets a "make it" offer, only
"check again". `not_needed` comes from two places: computed (a `library` or `tool` kind does
not need download; `has_ui: false` does not need drawings, judgement or browser tests) or
the owner's remembered answer. A computed one names the profile key that made it.

The check-up writes nothing to the repo. It may write one file outside the repo:
`$VULCAN_HOME/checkups/<owner>__<name>.json`, the last result, so the list screen does not
call GitHub for every row. The "changes nothing" test (section 7) checks the argv of every
call.

### 3.3 The piece list (registry)

`lib/checkup-pieces.mjs` holds one entry per piece, in ticket order: `kickoff`, `brand`,
`logo`, `motion`, `tokens`, `drawings`, `judgement`, `tests`, `checks`, `docs`, `licence`,
`download`, `self_update`. Each entry is `{id, title, after: [ids], layer, skill, check(ctx)}`.
`layer` names the settings layer its defaults come from (`look_and_motion` for the six look
pieces, `tests`, `merge_gate`, `licence`, `interface` for download, `updates`). I split #93's
last row into four pieces, because each has a different source and status.

What "there" means for the new checks, kept close to #93 and vs-17:

- **brand**: `.pHive/brand/brand-system.yaml` with a light and a dark value per colour role and
  contrast numbers (text at least 4.5:1, outlines at least 3:1), plus `brand-guide.html`. A
  file without dark roles is `old`. The old `branding/` folder counts as `old` (Q10).
- **logo**: `logo-explorations/*/selected.yaml` (the skill's layout) **or** a kit run
  (`brief.json`, `marks/*.png`, `panel.json`) plus `selected.yaml`; then `.pHive/brand/logo/`
  with light, dark and one-colour SVGs, app icon, favicon, share picture and `USAGE.md`.
  Explorations without a pick are `old` with why "no pick yet", and the offer is the panel.
- **motion**: `.pHive/brand/motion.yaml` where every entry has `trigger`, `duration`, `meaning`
  and a `reduced_motion` line. This epic writes that rule down in `docs/checkup.md`.
- **tokens**: `.pHive/brand/tokens.json`, a css file that names it as its source, and
  `scripts/verify` mentioning the token check. Without the verify line it is `old`.
- **drawings**: `.pHive/design/index.yaml` where each brief has light, dark and 390px images,
  or the built screens are declared. Drawings older than the last brand change are `old`.
- **judgement**: an Ariadne report newer than the last commit touching the look paths. "Newer"
  uses the commits API with a `path` filter, which is a read. The Ariadne report path is not
  known yet, so until Q11 is answered this reads `unknown` when only design-review output is
  present, never `missing`.
- **tests**: a runner for each language GitHub reports (`gh api repos/<r>/languages`), unit test
  files for each, browser tests when the repo has a UI, and `scripts/verify` calling each.
  Where the text of `scripts/verify` cannot tell, the part is `unknown`.
- **docs / licence**: `README.md` and `docs/`; a `LICENSE` file. When the settings `licence`
  layer is answered, a different licence is `old`; while it is `not_chosen`, only presence counts.

So done-when 3 (a hand-made brand counts) is a test on the real kit run from
`origin/vulcan-settings-brand`, copied into `test/fixtures/` without the PNGs.

### 3.4 Offers and the memory of answers

An offer is built from the piece and the merged settings. For a gap: `defaults` (the layer's
choice and details, with its one-line `about`), `options` (all choices with their lines), and
`not_now`. `not_needed` is a fourth, smaller button that needs a reason. When the layer is
`not_chosen` (licence in "ours"), there is no "use my defaults"; the offer says "no default
yet" and shows the options, as settings §6.1 requires. For a piece that is there: `keep`,
`change` (with one line on what to change), `rebuild`.

Answers go to `$VULCAN_HOME/checkup-decisions.json`, one record per repo and piece:
`{answer, reason, at, evidence_sha, actor}`. It uses `atomicWriteFileSync` and the 500-character
one-line reason rule from settings. Every write also appends a line to the settings history
file with `actor: checkup`, so there is one audit trail, not two. The rule for asking again,
proposed in Q2: `not_now` asks again after 30 days or when the piece's files change; `not_needed`
and `keep` ask again only when the piece's files change (the `evidence_sha` no longer matches).

### 3.5 Tickets: order, skills, where they go

`lib/checkup-tickets.mjs` turns accepted offers into ticket specs. It is pure, and it does the
ordering: brand, logo, motion, tokens, drawings, judgement, then tests, checks and the rest.
Each ticket is blocked by the one before it in the look chain. Each names its skill:

| Piece | Skill named on the ticket | Notes |
|---|---|---|
| kickoff | `/plugin-hive:kickoff` | |
| brand | `/plugin-hive:brand-system` | Ticket adds "light and dark, contrast measured"; the schema has no dark mode. |
| logo | `/plugin-hive:logo-exploration`, then the panel (`tools/brand-kit`), then the owner's pick in Vulcan | Kit is the fallback when the skill's image tool is missing (as `PROMPT.md` step 2). |
| logo files | none exists; names `hive/references/logo-finalization-flow.md` | Q7. |
| motion | `motion-director` (not in plugin-hive) | Q7. |
| tokens | `/plugin-hive:design-system` | Ticket adds the css and the verify check. |
| drawings | `/plugin-hive:design` | |
| judgement | `/plugin-hive:design-review`, `/plugin-hive:visual-qa`, `/plugin-hive:polish-audit`, Ariadne | Q7, Q11. |
| tests | `/plugin-hive:test` plus the runners from `tests.details` | |
| checks | none; Vulcan's own `maintain --fix` path (a PR) | Already exists. |

The ticket text reuses `PROMPT.md`'s rules (run the skill, never skip silently, never redraw a
picked logo, keep `RUN.md`). Lines that name Portunus or `/pantheon/...` come from the
`models_keys` layer and the plain-set trace list, so a plain ticket says "keys from the
environment" and names no Pantheon path. `PROMPT.md` stays as the hand path.

Where tickets go follows the settings `tickets` layer. A small sink interface,
`fileTickets(specs, {sink, run})`, has three sinks: `multica` (reuses `fileStoryTickets`),
`github-issues` (new, `gh issue create`, idempotent by a hidden marker
`<!-- vulcan-checkup: repo/piece/run-id -->` in the body), and `print` (writes the tickets as
text, for someone who wants to paste them). Q5 asks the owner which is the plain default.

"Use my defaults" on missing tests is one call: offer, defaults from `tests.details`, specs,
sink. No question in between. That is done-when 2.

### 3.6 Rebuild, archive and the picked logo

The check-up never writes. Accepting `change` or `rebuild` does write, once, before any ticket:
Vulcan creates a branch `archive/<piece>/<UTC-time>` pointing at the commit the check-up read
(`gh api -X POST repos/<r>/git/refs`). It is a pointer to a commit that already exists, so
nothing is copied and the repo does not grow. Vulcan reads the ref back and puts its name in
the ticket ("the old files are on `archive/brand/20261229T0500Z`"). If the ref cannot be made,
no ticket is filed. Kit candidates that were never committed follow `PROMPT.md:16`: they go to
`archive/logo-explorations` (the ticket says so; the build agent does it).

A logo with `selected.yaml` is `owner_picked: true`. `change` or `rebuild` on it needs a typed
yes: `--yes-replace-pick logo` on the CLI, and on the screen the same pattern as settings'
`confirm_weaken` (the request body must carry `confirm_replace_pick: "logo"`). Without it the
server answers 409. Every later look ticket carries "never redraw or improve the picked logo;
trace it exactly". If a later check-up sees `selected.yaml` changed with no recorded yes, the
logo row shows a warning. That is done-when 4.

### 3.7 The panel and the pick, over the kit's own outputs

The kit stays in `tools/brand-kit`. Vulcan does not redo any of it. New `lib/brand-panel.mjs`
only reads a run folder: `brief.json`, `panel.json`, `marks/<id>.png`, `contact-sheet.html`,
and, when present, `panel/score-*.json` and `panel/vote-*.json`. It returns
`{candidates, table, runoff, moved, arguments}`. It reads from a local run folder or, for a
committed run, from the repo through `gh api` (raw files, cached under `$VULCAN_HOME/cache`).

One kit change, small and inside the kit: `tally` also writes `arguments` into `panel.json`
(each judge's `for`, `against`, `answer`, `must_fix`). Then a committed `panel.json` is enough,
and the reader needs no `panel/` folder. It keeps the kit the owner of the data. The kit's 8
tests get one more.

A wrapper `vulcan panel run <repo>` runs the kit's own scripts with `node` (generate, prepare,
judge), passing keys only through `K` as the kit does. It adds nothing to the judging.

The pick is a write, so it is its own action: `vulcan panel pick <repo> <run> <candidate>`
(or the button). It writes `selected.yaml` (`{direction, candidate, notes}`; for a kit run
`direction` is the brief's direction name) on a branch `vulcan/logo-pick-<run>` from a
throwaway clone and opens a PR, like `wireWaysOfWorking`. It never pushes to the working
branch. That is done-when 5.

### 3.8 Repo list and adding a repo

New `lib/repos.mjs`: an owner-side list in `$VULCAN_HOME/repos.yaml` (`[{slug, added_at,
source}]`). When Pantheon is there, `collectFleetRepos` adds its repos as `source: pantheon`
(shown, not copied). `vulcan import` adds the repo to the list and runs a check-up after it
finishes. Adding never runs provision by itself.

### 3.9 CLI commands

All of them call the same lib functions as the server.

- `vulcan repos` / `vulcan repos add <owner/repo>` / `vulcan repos remove <owner/repo>`
- `vulcan checkup <owner/repo> [--json]` and `vulcan checkup --all` (read-only)
- `vulcan offer <owner/repo> <piece> --defaults | --choose <option> | --not-now | --not-needed --reason "..."`
- `vulcan offer <owner/repo> <piece> --keep | --change "..." | --rebuild [--yes-replace-pick logo]`
- `vulcan panel <owner/repo> [--run <ts>]`, `vulcan panel run <owner/repo>`, `vulcan panel pick <owner/repo> <run> <id>`

### 3.10 Screens and server routes (ADR 0003)

Three screens, in the look vulcan-settings gives the app (vs-19):

1. `/repos` - the list: each repo with a count per status and the last check-up time; "Add repo".
2. `/repos/:owner/:repo` - the check-up: one row per piece, status, why, and its offer buttons.
3. `/repos/:owner/:repo/panel/:run` - candidates as pictures, the score table, the runoff,
   the arguments per judge, and "Pick this one".

Routes reuse ADR 0002's guards as they stand: `127.0.0.1` only, the `Host`/`Origin` hook, no
CORS, JSON only, 64 KiB, the bearer token from `$VULCAN_HOME/server-token` for every write.
`:owner` and `:repo` match GitHub's name rule; `:piece` must be in the registry; `:run` must be a
UTC-time folder name; `:id` must match the kit's id form `^[0-9]+[a-z][0-9]+[a-d]$` (for example `2x7d`). No request field
picks a file path.

- `GET /repos`, `POST /repos` (add), `DELETE /repos/:owner/:repo`
- `GET /repos/:owner/:repo/checkup` (last result), `POST /repos/:owner/:repo/checkup` (run again; read-only on the repo)
- `POST /repos/:owner/:repo/pieces/:piece/answer` (`If-Match` on the decisions file's ETag; `confirm_replace_pick` where needed)
- `GET /repos/:owner/:repo/panel/:run`, `GET /repos/:owner/:repo/panel/:run/marks/:id.png`
- `POST /repos/:owner/:repo/panel/:run/pick`

Judge text and reasons render as text only, never HTML (settings S-27). Wireframes come
before the screen stories, as in vulcan-settings.

## 4. What Could Go Wrong

**High - settings not merged.** vs-02 is on `pant-3947-settings-model-and-show` with no PR.
If its API moves, offers break. Mitigation: the check-up core (statuses) does not need settings
at all, so it goes first; offers wait for vs-02 to merge. I name the exact exports we use
(`loadSettings`, `LAYERS`, `atomicWriteFileSync`, `appendHistory`, `TEXT_MAX`) in the epic.

**High - skills that do not exist.** #93 wants every ticket to name a hive skill. Motion and
Ariadne skills are not in plugin-hive, and logo files have no skill. If we name them anyway,
build agents fail. My proposal: the ticket names the missing skill and says plainly "not in
plugin-hive; ask before going on", and we file a plugin-hive ticket to add them. Q7.

**High - "an image key is enough" is not true for the judges today.** The kit's judges need
three chat models through the Vercel gateway and a personas file from a missing skill. If we
promise done-when 7 without fixing this, the panel fails for the first person without Pantheon.
Q6 and Q8 carry the proposal. I would rather say it plainly now than find it in review.

**High - a write slips into the check-up.** The archive ref, the pick and the fixes all write.
If any is reachable from `checkup`, done-when 6 breaks. Mitigation: three separate entry points,
and a test that runs a check-up over a fake `run` and fails on any non-GET `gh` call or any
`multica` call that changes something.

**Medium - false "missing".** A failed GitHub call, a private repo, a rate limit or a layout we
do not know must read `unknown`. Every check returns `unknown` on error, and a test feeds each
check a failing `run`.

**Medium - two logo layouts and old brands.** If the logo check knows only one layout, the
hand-made Vulcan brand is offered again, which is the exact thing done-when 3 forbids. Fixture
from the real kit run.

**Medium - two truths for "branded".** setup-branding and `has_branding` read meta-manifest
status. If both stay, the list and the workspace view can disagree. Q15.

**Medium - the panel arguments.** The real run did not commit `panel/`. Without the kit change
(3.7), a committed run shows scores but no arguments.

**Medium - ticket spam.** A check-up over 30 repos that files tickets for every gap would flood
the target. Tickets are only filed on an accepted offer, never by a check-up, and filing is
idempotent by marker.

**Low - archive branches pile up.** Refs are cheap but many of them are noise. Proposal: one per
rebuild, never deleted by Vulcan.

**Low - rate limits.** One tree call plus about eight file reads per repo; `--all` over a large
list may need a pause between repos.

## 5. Dependencies and Constraints

- **vulcan-settings vs-02** (branch `pant-3947-settings-model-and-show`, `6bd3820`, no PR) must
  merge before the offer stories. `rc-03` extends its `LAYERS`. vs-12's server route and token
  must exist before our routes (we reuse its hook and token). vs-19's look must exist before our
  screens look right; our screens can ship plain first.
- **ADR 0003** must be accepted by the owner before any screen story (ADR 0002 says so). Draft:
  `docs/decisions/0003-repo-checkup-screens.md`, status Proposed. It lifts ADR 0001 Q4 for
  `/repos*` only and repeats nothing from 0002 but a pointer to its guards.
- **The kit** (`tools/brand-kit`, on dev). One change inside it (arguments in `panel.json`).
- **plugin-hive skills** and their output paths (research brief). Missing skills: Q7.
- **GitHub CLI** with read access for the check-up; write access only for archive refs, pick PRs
  and GitHub issues.
- Constraints: ADR 0001 (logic in `lib/`), ADR 0002 guards, plain set has no Pantheon traces,
  keys never in files, never overwrite a repo-owned file, `dev` first, merge never rebase.
- Nothing is built until the owner says yes to this plan.

## 6. Open Questions

Each has a proposal and why. **(owner)** marks the ones only the owner can answer.

1. **(owner)** Where does the repo list live for someone without Pantheon? Proposal:
   `$VULCAN_HOME/repos.yaml`, plus Pantheon's repos shown when Pantheon is there. Why: it needs
   nothing else running, and `$VULCAN_HOME` already holds Vulcan's state.
2. **(owner)** When does "not now" ask again? Proposal: after 30 days, or sooner when the piece's
   files change. "Not needed" and "keep" ask again only when the files change. Why: it stops the
   nagging, but a real change gets a fresh look.
3. Can a repo itself say "not needed" (in `.vulcan/settings.yaml`)? Proposal: not in this epic;
   overrides stay layers only (settings S-4). Why: one place for answers is easier to trust.
4. **(owner)** The product standard says nothing about docs, licence or self-update. Proposal:
   docs = `README.md` plus `docs/`; licence = a `LICENSE` file matching the licence layer once
   answered; self-update = `unknown` until the self-update plan (D1-D3) is decided. Add the first
   two to `docs/product-standard.md`. Why: #93 says "as in the product standard", and today
   that standard has only download.
5. **(owner)** Where do tickets go without Multica? Proposal: the `tickets` layer decides; the
   plain set gets `github-issues`, with `print` always available. Why: every repo already has
   GitHub, and it needs no other service.
6. **(owner)** What does "an image key is enough" mean for the judges? Proposal: one image key
   (OpenAI for the hive skill, or one of the kit's gemini, gateway, xai) plus one chat key for
   the judges; the kit runs all thirty judges on whatever single chat model it is given, and uses
   three models only when the gateway key is there. Why: today the judges need the gateway, so
   "image key only" cannot hold; this is the smallest honest promise.
7. **(owner)** Where do `motion-director`, `ariadne-ui-overhaul` and a logo-files skill live?
   Proposal: add all three to plugin-hive (separate tickets there); until then the ticket names
   the missing skill and stops to ask. Why: #93 says tickets name hive skills, and a ticket that
   names a skill nobody has fails silently.
8. **(owner)** Where does `personas-30.md` come from? Proposal: keep a copy in
   `tools/brand-kit/personas-30.md`. Why: the kit should run with nothing outside it.
9. **(owner)** What does "my defaults" mean for tests? Proposal: unit tests for every language;
   browser tests (Playwright) when the repo has a UI; runners `node --test` or vitest for Node,
   pytest, `go test`, `cargo test`; all called from `scripts/verify`. Why: it matches what
   `detectVerifyPlan` and the product standard already assume.
10. **(owner)** Does an old `branding/` folder count as a brand? Proposal: it counts as `old`, and
   the offer is "rebuild into `.pHive/brand/`, old one archived". Why: it is real work the owner
   did, so it is not "missing", but it lacks dark roles.
11. Where is the Ariadne report, and which paths are "the look"? Proposal: Ariadne report at
   `.pHive/audits/ariadne/latest.yaml` once the skill exists; look paths are `.pHive/brand/**`,
   `.pHive/design/**`, and css files. Until then judgement reads `unknown`. Why: unknown is never
   missing.
12. Do the settings additions (3.1) go into vs-02 before its PR, or as story `rc-03` after it
   merges? Proposal: into vs-02 if it has no PR yet when we start; otherwise `rc-03`. Why: one
   model, one review.
13. Should the kit move into `lib/`? Proposal: no; it stays in `tools/brand-kit` and Vulcan calls
   its scripts. Why: "taken over, not written again"; moving it changes nothing for the owner.
14. Should the pick open a PR, or write straight to the working branch? Proposal: a PR, like
   `wireWaysOfWorking`. Why: Vulcan never pushes to a working branch.
15. **(owner)** Should the check-up become the one truth for "branded", replacing
   setup-branding's status and the workspace `has_branding`? Proposal: yes, in a follow-up
   epic; this epic only reads. Why: two truths will disagree; files are the real evidence.
16. **(owner)** #93 says tickets go to "the repo's own build agent". Without Pantheon there is
   none. Proposal: tickets are filed unassigned unless settings names an agent. Why: filing them
   is the work; who picks them up is the owner's set-up.
17. **(owner)** Archive branch name. Proposal: `archive/<piece>/<UTC-time>` pointing at the old
   commit, plus `archive/logo-explorations` for uncommitted candidates. Why: no copying, no repo
   growth, and it keeps `PROMPT.md`'s rule.
18. **(owner)** Accept ADR 0003 for the three screens. Proposal: accept after the wireframes.
   Why: ADR 0002 requires its own ADR for this epic.
19. Does a check-up also run on `vulcan fleet`? Proposal: not in this epic; `vulcan checkup --all`
   covers it. Why: keep fleet's drift job separate from this one.

## 7. Verification Strategy

The repo's one check is `scripts/verify` (build, lint, `node --test` over `test/`, and vitest
in `web/`). Every story adds tests there.

- **Each check, with fakes.** Every piece check runs against a fake `run` that returns tree and
  file fixtures: there, old, missing, not needed, and a failing call that must give `unknown`.
- **Done-when 1:** fixture "kickoff yes, brand no": the result lists exactly brand, logo,
  motion, tokens, drawings, judgement as missing, kickoff as there.
- **Done-when 2:** "use my defaults" on missing tests with a fake sink: the specs match
  `tests.details` and the sink is called once, with no prompt. "choose" returns every option
  with its `about` line.
- **Done-when 3:** the real kit run from `origin/vulcan-settings-brand` (yaml, json, html; no
  PNGs) as a fixture: logo reads "old: no pick yet", not "missing"; brand reads there or old,
  never missing.
- **Done-when 4:** rebuild with a fake `run`: the ref call comes before any ticket call; a failed
  ref files nothing; replacing a picked logo without the yes returns an error in lib, CLI and
  route (409).
- **Done-when 5:** `brand-panel` reads the real `panel.json`; a screen test (vitest) shows
  candidates, scores, runoff and arguments, and the pick posts the right body.
- **Done-when 6:** a test runs `checkup` and `checkup --all` with a recording `run` and fails on
  any `gh` call that is not a GET and any changing `multica` call.
- **Done-when 7:** a test with an empty `PANTHEON_HOME`, no Multica on the path and the plain set:
  check-up, offers, GitHub-issue specs and the panel reader all work; the plain-set no-trace test
  from settings §6.4 runs over every ticket text we generate.
- **Server:** route tests reuse vs-12's guard tests (Host, Origin, token, size, `If-Match`).

```
VERIFICATION PLAN:
  Tools: node:test, vitest (web), eslint, scripts/verify
  Platforms: Node 20 on Linux and macOS; web screens in the Vite app
  Automated: every piece check, offers, decisions memory, ticket specs and order,
             archive-before-ticket, pick guard, panel reader, read-only argv test,
             Pantheon-free run, routes and guards, three screens
  Manual: one real check-up of mdostal/vulcan and two other repos; one real panel
          view of the 20261229T040800Z run; owner looks at the screens
  Not verifying: the hive skills' own output quality (theirs to test); running real
          image or judge models in tests (cost; the kit has its own tests)
```

## 8. Scale Assessment

This is Large, one epic. It touches eight areas, adds about seven lib modules, three screens,
about ten routes and one ADR, and changes one tool (the kit) a little. It depends on another
epic's unmerged branch and on owner answers. There is no data migration: every new file is new
and lives in `$VULCAN_HOME`. Slices follow what the owner sees, not layers:

1. `rc-01` ADR 0003 and `docs/checkup.md` (the "there" rules, the motion rule).
2. `rc-02` Repo list and `vulcan repos`, `import` adds to it.
3. `rc-03` Settings additions (extends vs-02).
4. `rc-04` Check-up result plus the reused pieces (kickoff, tests, checks, download, docs,
   licence, self-update) and `vulcan checkup`; the read-only test.
5. `rc-05` The look pieces (brand, logo in both layouts, motion, tokens, drawings, judgement).
6. `rc-06` Offers and the memory of answers; `vulcan offer`.
7. `rc-07` Ticket specs, order, skill names, and the three sinks.
8. `rc-08` Archive ref and the picked-logo guard.
9. `rc-09` Panel reader, kit `arguments` change, `vulcan panel`, the pick PR.
10. `rc-10` Server routes over ADR 0002's guards.
11. `rc-11` List and check-up screens.
12. `rc-12` Panel screen.
13. `rc-13` Pantheon-free proof run and docs.

```
SCALE ASSESSMENT:
  Files affected: ~45 (about 30 code and tests, about 15 docs, ADR, fixtures, web)
  Subsystems: check-up core, piece checks, settings model (extension), decisions memory,
              ticket sinks, archive and pick writes, brand kit (small), server, web UI, docs/ADR
  Migration required: no (new files only, all in $VULCAN_HOME or new repo paths)
  Cross-team coordination: yes (owner: ADR 0003, wireframes, Q1-Q2, Q4-Q10, Q15-Q18;
                           vulcan-settings vs-02 and vs-12 must merge first;
                           plugin-hive for the missing skills)
  Unknowns: 19 open questions (13 owner-only), 4 unverified facts
  RECOMMENDATION: Needs structured outline
  RATIONALE: many areas, a cross-epic dependency on unmerged code, and owner answers
             that change the offer and ticket stories
```

SCOPE_CLASS: single-epic
