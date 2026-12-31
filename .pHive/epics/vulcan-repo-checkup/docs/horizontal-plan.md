# Horizontal Plan: vulcan-repo-checkup

**Author:** tpm with architect (technical-writer `horizontal-plan` skill), `/plugin-hive:plan --from-triage t-002`.
**Source:** mdostal/vulcan#93, triage `t-002`, Multica PANT-3966. **Design source:**
`design-discussion.md` revision 2 (§ references point there). Security ids (RC-S-n) are from
`security-review.md`; owner question ids (A0, Q1-Q28) from `owner-questions.md`. Every owner
answer is still open; this map uses the proposal wherever a question is open. Nothing is built
until the owner says yes to the plan (A0).

This is a breadth map: what each layer needs overall. The order of work is in `vertical-plan.md`.

Three rules hold in every layer: Vulcan draws nothing; a check-up writes nothing to the target
repo; everything works without Pantheon.

## 1. Layer Inventory

| # | Layer | One line |
|---|---|---|
| L1 | Rules and ADR | ADR 0003 (Proposed) for the `/repos*` screens and routes; `docs/checkup.md` with the there-rules, state map, strictness rule, motion rule, ticket order and local files (§3.1, §3.12). |
| L2 | Safe repo reader | `lib/repo-read.mjs`: slug/ref/path checks, size and parse caps, three answers (found, absent, unknown with why), truncated tree is unknown; `fetchFile` and `fetchGitHubFile` fixed in place (§3.2). |
| L3 | Repo list | `$VULCAN_HOME/repos.yaml`, `listKnownRepos()` joining Pantheon's lists when present, `vulcan repos add/remove`, `import` appends (§3.11). |
| L4 | Check-up core | Result shape, piece registry (14 pieces in ticket order), reused checks (product-standard, fleet-baseline, maintain, kickoff-setup, ways-of-working), state map, snapshot in `checkups/`, `vulcan checkup`, read-only argv test (§3.3). |
| L5 | Look pieces | brand, logo, logo_files, motion, tokens, drawings, judgement against both brand shapes and both logo layouts (§3.4). |
| L6 | Settings additions | `CHOICE_ABOUT`, `tests` and `look_and_motion` details and their values in both shipped sets, on vs-02's model (§3.5). |
| L7 | Offers and decision memory | Offers per piece, `checkup-decisions.json`, `checkup-history.jsonl`, `vulcan offer` incl. `--all --defaults`, write guard on vs-10 (§3.6). |
| L8 | Tickets | Templates, order, skills table, scanner and trace check, three sinks (multica, github-issues, print), records, `--tickets` (§3.7). |
| L9 | Archive and pick guard | Create-only `archive/<piece>/<UTC>` refs; `owner_picked` from file or stored pick; `--yes-replace-pick logo` (§3.8). |
| L10 | Panel | `lib/brand-panel.mjs` reader, kit `arguments`, `vulcan panel run` with preflight, short env and redaction, the pick through a throwaway clone and a PR (§3.9). |
| L11 | Drawings | `/plugin-hive:design` drawings of the three screens and states under `.pHive/design/repo-checkup/`, design-review (§3.12.5). |
| L12 | Server routes | Routes of §3.12.2 on vs-12's hook, token, JSON rule and `If-Match`; marks route with fixed headers. |
| L13 | Web screens | `/repos`, `/repos/:owner/:repo`, `/repos/:owner/:repo/panel/:run`; components of ui-notes §10; Tauri CSP. |
| L14 | Judging | visual-qa, Ariadne or the Q27 fallback, axe, polish-audit on the running app. |
| L15 | Tests, proof and user docs | node:test with recording fakes, Fastify `app.inject`, vitest + Testing Library, the Pantheon-free e2e, manual evidence, `docs/checkup.md` and quickstart. |

## 2. Per-Layer Requirements

### L1. Rules and ADR (rc-01)
- ADR 0003 is written as Proposed by another agent; rc-01 links it and keeps it Proposed until
  Q18 is answered. It lifts ADR 0001 Q4 for `/repos*` only and points to ADR 0002's guards.
- `docs/checkup.md` states the five statuses (`there`, `old`, `missing`, `not_needed`,
  `unknown`), that `unknown` always has a why and never counts as missing, and the meaning of
  docs, licence and self_update (Q4).
- Security: none at 80+; the doc lists the local files and the write rules.

### L2. Safe repo reader (rc-02)
- Slug `^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$`, not `.` or `..`; refs and paths checked and
  encoded before any `gh api` call (RC-S-10).
- 256 KiB cap for YAML/JSON, 2 MiB for PNG; YAML without custom tags; over-cap is `unknown` with
  why "file too large" (RC-S-11).
- `probeRepoTree` reads `.truncated`; a truncated tree turns "not found" into `unknown`
  (RC-S-13). Repo-controlled names never build local paths without confinement (RC-S-12, tree part).
- Reuses `lib/local-verify.mjs` `fetchFile` (329-337) and `probeRepoTree` (313-327) and
  `lib/ways-of-working.mjs` `fetchGitHubFile` (144-159), fixed in place, not copied.

### L3. Repo list (rc-03)
- `repos.yaml` mode 0600, written with vs-02's `atomicWriteFileSync`; every entry checked on add
  and on load (RC-S-10).
- `listKnownRepos()` joins the file with Pantheon's lists when they exist and works with none (Q1).
- `vulcan import` appends to the list (`bin/vulcan.mjs:365-418`).

### L4. Check-up core (rc-04)
- One result per repo: commit sha read, per-piece status with why and evidence paths, settings
  provenance. Registry in ticket order; the screen renders whatever the registry returns.
- Reuse, not re-implementation: `readProductStandard`/`probeProductStandard`
  (`lib/product-standard.mjs:73`, `:122-126`), `lib/fleet-baseline.mjs`, `checkDrift`
  (`lib/maintain.mjs:83`), kickoff-setup keys, ways-of-working branch resolution.
- Repo-computed `not_needed` is visible and narrow (RC-S-04); one check-up per repo at a time
  (RC-S-43).
- A test runs the check-up with a recording `run` and fails on any write verb (invariant 2).
- One `runs.jsonl` line per check-up (metric).

### L5. Look pieces (rc-05)
- Seven pieces read `brand-system.yaml`, logo files and the panel folder in both shapes, using
  pinned fixtures from the brand branch and `dev`. Old `branding/` folder per Q10.
- Repo text never leaves the reader except as status, sha and checked paths (RC-S-01 groundwork, RC-S-11).

### L6. Settings additions (rc-06)
- New keys only through vs-02's closed schema and validator; values in both shipped sets; the
  `tests` default per Q9.

### L7. Offers and decision memory (rc-07)
- `checkup-decisions.json` lives only at `$VULCAN_HOME`, mode 0600, atomic, and a bad file means
  "ask again" (RC-S-30, Q2). `not_needed` on tests or checks needs a reason and shows as its
  own count (RC-S-31).
- `checkup-history.jsonl` is the check-up's own log (vs-02's `appendHistory` only takes
  cli/init/server actors); one line per write (RC-S-24).
- Write guard: with no owner file and no `VULCAN_SETTINGS_SET`, refuse before any gh, git or
  multica call (RC-S-23, on vs-10).

### L8. Tickets (rc-08)
- Text only from Vulcan's templates; repo values limited to ids, enums, shas, Vulcan-made refs
  and checked paths (RC-S-01). Judge text never in tickets (RC-S-02).
- Scanner (`credentialRule`, `looksHighEntropy`), plain trace words, `@` escaping, 16 KiB cap;
  fails closed without naming the value (RC-S-03).
- Sink and target only from settings; one piece chain per request (RC-S-41); github-issues
  marker search `--author @me` (RC-S-42). multica sink reuses `fileStoryTickets`
  (`lib/story-tickets.mjs:122`).
- Cross-epic: vs-09 must export `PLAIN_TRACE_WORDS`.

### L9. Archive and pick guard (rc-09)
- `POST repos/<r>/git/refs` only; 422 gets a suffix; no PATCH, DELETE, force or `+` refspec
  (RC-S-20). A failed ref files nothing.
- `owner_picked` is the repo file OR the stored pick (RC-S-22).

### L10. Panel (rc-10)
- Reader lstat's every file, refuses symlinks, never reads `contact-sheet.html`, confines the
  cache (RC-S-12); brief text capped (RC-S-11); judge text display-only (RC-S-02).
- Kit change: `tally` writes `arguments`; `generate.mjs:10` names both key sources (RC-S-63).
- `vulcan panel run`: CLI only; preflight before spend (Q6, Q8); short env (RC-S-62);
  `cleanDetail(text, [K])` on all output (RC-S-61); no key in routes or files (RC-S-60).
- Pick: throwaway hardened clone (RC-S-14), new branch or fast-forward only, PR (RC-S-21).

### L11. Drawings (rc-10b)
- Made by `/plugin-hive:design`, never by Vulcan code; light and dark, 1200 and 390;
  `index.yaml`; status marks per Q20; design-review; Ariadne or Q27 fallback.

### L12. Server routes (rc-11)
- Behind vs-12's hook, token and JSON rule; no own auth or CORS (RC-S-40). Params by pattern
  first (RC-S-10). Marks route: PNG signature, 2 MiB, fixed headers (RC-S-50), symlinks refused
  (RC-S-12). Pick 409 without the yes even if the file is gone (RC-S-22). No request field picks
  sink, target or key (RC-S-41, RC-S-60). 409 while a check-up runs (RC-S-43).

### L13. Web screens (rc-12, rc-13)
- Unknown never reads as Missing; counts never add unknown to missing; not_chosen shows no
  defaults; replace only through the dialog; registry-driven rows; repo and judge text as React
  text only (RC-S-50, RC-S-02); Tauri CSP set (RC-S-51); pick select starts empty; no key on
  screen (RC-S-60).

### L14. Judging (rc-14)
- visual-qa against rc-10b, Ariadne or Q27 fallback in light and dark, axe on every screen and
  state, polish-audit; Playwright capped at 2 workers with `--disable-gpu`.

### L15. Tests, proof and user docs (rc-15 and every story)
- `scripts/verify` passes after every story. The Pantheon-free e2e runs with an empty
  `PANTHEON_HOME`, no multica on PATH and `VULCAN_SETTINGS_SET=plain` (done-when 7).
