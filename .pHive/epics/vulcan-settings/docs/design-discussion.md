# Design Discussion: vulcan-settings

**Status:** draft (first pass, before grill). Source: vulcan#89, triage `t-001`.
Companion: `research-brief.md` in this folder.

## 0. Prelude

**Prior decisions:** none found (`kg_why` returned nothing), so there is no prior-decisions block.

**North star** (`.pHive/project-profile.yaml`): the goal is to end "story built in the wrong
repo" bugs with deterministic, atomic provisioning. The audience is Pantheon developers making
new gods, plugins and tools, plus the meta-team that keeps the fleet consistent. Scale is low
frequency (about one new god a month) with a high reliability bar (zero orphaned resources).
Pain points: manual wiring across systems, drift from ad-hoc repo creation, no binding from
ticket area to repo. "Avoid" says: no multi-tenant over-engineering in v1, no hardcoded
secrets. Settings bend that a little: #89 asks for a plain set "for somebody without a
Pantheon". I read that as one owner with a different set, not multi-tenant.

**Git flow:** `hive/lib/git_flow.py` returned the plugin default `base_branch: main`. I pinned
it to `base_branch: dev`, `branch_strategy: per-epic`, because this repo and the operator rule
are dev first and `main` is release-only.

**Team:** classification tags architecture, ui, security, data. Roster: researcher,
technical-writer, tpm, architect, ui-designer, security-reviewer (`has_ui: true`). Runner:
orchestrator-narrated.

## 1. What Are We Doing?

Vulcan's job is to set every repo up the owner's way. Today "the owner's way" is written into
Vulcan's code. To change one preference you change Vulcan, and nobody else can have their own.
The owner wants one settings file with one choice per layer: way of working, tickets, language,
how programs talk, interface, UI framework, local store, tests, merge gate, git, look and
motion, models and keys, memory, updates and licence. Each layer holds the choice, how strict
it is (`required`, `preferred`, `allowed`, `off`) and a line saying why.

Two sets ship: "ours", and a plain one for someone without a Pantheon. A repo may differ with
a written reason, and `maintain` lists the differences but never overwrites them. The rule file
each repo gets is written from the settings, so the text and the settings cannot disagree. A
first run walks the layers one by one with our choice filled in; skipping a layer records
"not chosen", never "no".

`provision`, `import`, `kickoff`, `baseline` and `maintain` all read the settings. The owner
can read and change them on the command line and in the UI.

Done means four things, straight from #89. One setting change changes what the next
`provision` and `baseline` write, with no code change. With "ours", a dry run over the fleet
proposes nothing today's version would not. With the plain set, a new repo has no trace of
Pantheon, Multica or Mnemosyne. The settings can be read and changed in both the UI and the CLI.

The plan starts with ADR 0002, which supersedes ADR 0001 Q4 (the UI freeze). It ships as
`proposed`. The owner accepts it. **The UI stories are gated on that acceptance**; nothing
touches `web/`, `server/` or `src-tauri/` until then.

## 2. What I Found

There is no settings file anywhere. The preferences are spread across about a dozen modules.
`hiveDefaults()` (`lib/kickoff-setup.mjs:166-180`) is the main block of `hive.config.yaml`
values. The rule file is a fixed 80-line template (`templates/pantheon-ways-of-working.md`)
whose eight sections line up with the #89 layers. `DESIRED_BRANCH_POLICY`
(`lib/provision.mjs:1223`) holds the git merge rules. The product standard items, promotion
thresholds, verify script path, reference agent, meta repo name and code root are all
constants. The CLI usage text in `bin/vulcan.mjs` repeats many of them.

The good news is that the commands already have the right shape. `planProvision`
(`lib/provision.mjs:1526-1756`) is pure and returns `[{step, why}]`, and `provision --dry`
returns that list without acting. So "propose nothing today's version would not" can be tested
as "the plan arrays are equal". `runFleetBaseline` already takes a `templatePath`
(`lib/fleet-baseline.mjs:182`), which is the cheapest place to plug in a generated rule file.
`maintain` already has a findings shape with `advisory` (`lib/maintain.mjs:83`, `:409`), which
fits "list differences, never overwrite" exactly.

There is precedent for a per-repo override with a reason: gods.yaml `workflow_exceptions`
entries are `{file, reason}` (`lib/workflows.mjs:142`), and `fleet`, `working_branch` and
`gate_steps` live there too. But gods.yaml is a Pantheon file, so it can't be the override home
under the plain set.

Two findings work against the request. First, `wireWaysOfWorking`
(`lib/ways-of-working.mjs:336-342`) writes the template over any rule file that differs. The
audit next to it (`:177-216`) calls anything not byte-equal "drifted". `baseline --apply` and
`nurse` go through this path. That is the opposite of "never overwrite a repo's own choice".
Second, `register-multica` and `record-meta` are planned whenever missing
(`lib/provision.mjs:1580-1583`). They are not gated by `--pantheon-home`. Add `setup-branding`
(Consus), `plan-product-ui` (a Multica ticket), the forced `task_tracking.adapter: multica`
(`patchHiveConfig`), the rule file's own name, and `CLAUDE_MD_POINTER`. A plain-set repo would
carry Pantheon traces in several places.

Hive defaults are stated three times (`hiveDefaults`, `MINIMAL_HIVE_CONFIG`, `patchHiveConfig`),
and they don't all agree with Vulcan's own `hive.config.yaml` (`review_depth: standard`,
`collaborative_review: false` against `thorough` / `true`). plugin-hive's shipped baseline has
`metrics.enabled: false`; Vulcan writes `true`.

Storage: per-user state already lives in `$VULCAN_HOME` or `~/.vulcan`. `cosmiconfig` and
`inquirer` are dependencies but nothing imports them. The server's `/config` routes edit
Vulcan's own `hive.config.yaml` in the working directory (`server/index.mjs:334-360`), and
`web/src/screens/Config.tsx` edits a handful of its keys. Neither knows about an owner-wide file.

## 3. My Proposed Approach

I'd build this in five steps, in this order.

**Step 0: ADR 0002.** Write `docs/decisions/0002-...md` in ADR 0001's format, status
`proposed`, superseding Q4 only. It says the UI is open again for the settings screen and for
what the product standard asks. It changes nothing else in ADR 0001. The "frozen" wording in
about ten doc places gets updated only after the owner accepts. This story doesn't block the
CLI work; it blocks the UI work.

**Step 1: the settings model in `lib/settings.mjs`.** One module owns loading, merging,
checking and saving. Each layer is `{choice, strictness, why}`, with strictness one of
`required | preferred | allowed | off`, or the layer is marked `not_chosen`. The two shipped
sets live in the repo as files (say `settings/ours.yaml`, `settings/plain.yaml`). The owner's
file starts as a copy of one of them. Load order: shipped set, then owner file, then a repo's
override, then env vars and flags (Q16). The "to ask" layers ship as `not_chosen` in both sets
until the owner answers Q1-Q5. Secrets never go in: the models-and-keys layer names Portunus as
the place keys come from, and the loader rejects anything that looks like a key value.

**Step 2: parity first, then wire the commands.** Before any command reads the settings, I'd
add golden tests that pin today's output: today's rule file, today's `hiveDefaults()` rows,
today's `planProvision` arrays for the fixture states, today's baseline report over
`test/fixtures/pantheon.gods.yaml`. Then each hard-coded value moves behind the settings, one
module at a time, and the golden tests must stay green with "ours". `hiveDefaults`,
`MINIMAL_HIVE_CONFIG` and `patchHiveConfig` collapse to one source. `planProvision` gets the
settings in `opts`: the tickets layer gates `register-multica` and `plan-product-ui`, the memory
layer gates `register-mnemosyne-scope`, the look-and-motion layer gates `setup-branding`, and
the meta repo is a setting that can be empty.

**Step 3: the rule file is generated.** A `renderRules(settings)` function writes the rule file
section by section from the layers. With "ours" it must produce today's template byte for byte;
the template file becomes the golden, not the source. With the plain set it writes a neutral
file with no Pantheon names, under a neutral name (Q10). `CLAUDE_MD_POINTER` and the PR body
come from the same function so they can't drift from it.

**Step 4: never overwrite.** `wireWaysOfWorking` writes the rule file only when it is missing,
or when it equals a known earlier Vulcan output (so plain upgrades still flow). A file that
differs in any other way is the repo's own choice: it is reported, not replaced (Q12). Repo
overrides live in a small file in the repo (Q8). `maintain` gets a `settings` check that lists
each difference between the repo and the settings. A difference on a `required` layer with no
written reason is a real finding. Everything else is `advisory`. `--fix` never touches a layer
the repo has overridden.

**Step 5: CLI, first-run walk, then UI.** `vulcan settings show | get <layer> | set <layer> ...
| init [--set ours|plain]`. `init` walks the layers with readline, as `lib/kickoff.mjs` already
does, our choice filled in, Enter to keep, `s` to skip (recorded `not_chosen`). Once ADR 0002
is accepted: `GET`/`PATCH /settings` in `server/` as a thin wrapper over `lib/settings.mjs`,
and a Settings screen in `web/` next to Config. The screen shows every layer with choice,
strictness, why, and which repos differ.

## 4. What Could Go Wrong

**High: byte-parity of the generated rule file.** If "ours" output differs by one character,
every repo audits as drifted and, worse, today's `baseline --apply` would open a PR on every
repo. The golden test has to land before the generator replaces the template, and the generator
has to be tested against the exact file.

**High: plain-set leaks I haven't found yet.** The research counted "Pantheon" in 22 lib files
and "Multica" in 12-18. I'd add a test that runs a full plain-set provision with fake `gh` and
`multica`, then searches every written file and every planned step for Pantheon, Multica,
Mnemosyne, Portunus and Consus. The search catches what reading misses.

**High: changing overwrite behaviour changes fleet results.** Today `baseline --apply` opens a
PR on a drifted repo. After step 4 it won't for repos whose file is their own. That proposes
*less* than today, which still meets "nothing today's version would not", but it is a
behaviour change the owner should see in the PR body.

**Medium: three hive-default copies and the Vulcan disagreement.** If I pick the wrong source
for "ours" the parity test passes against the wrong thing. My pick is `hiveDefaults()`, because
that's what goes to every repo today (Q11).

**Medium: the container runner.** ADR 0001 Q2 makes Vulcan a one-shot container. It has no
`~/.vulcan` unless one is mounted. If the settings file is missing there, the runner must fall
back to the shipped "ours" set and say so in the result, not silently use something else (Q6).

**Medium: filling "to ask" from repos.** `detectProfile` sees languages and frameworks. It's
tempting to prefill the walk with it. That breaks the request. It may show "seen in the fleet"
as information next to the question, never as the default.

**Medium: UI gated on an ADR that may sit.** If ADR 0002 isn't accepted soon, the CLI half ships
and the epic can't close, because "readable and changeable in the UI" is a done-when item.

**Low: test churn.** `test/ways-of-working.test.mjs` asserts template substrings and
`test/provision.test.mjs` (6359 lines) asserts step arrays. With "ours" as the default both
should pass unchanged. If they need edits, that's a parity smell, not a test to fix.

**Low: doc churn** from the ADR, in about ten places.

## 5. Dependencies and Constraints

The owner has to accept ADR 0002 before any UI story starts, and answer Q1-Q5 before those
layers stop being `not_chosen`. Neither blocks the settings model, parity tests or CLI.

Inside the code, step 2's golden tests must land before any refactor that moves a default.
Step 3 (rule generator) depends on step 1. Step 4 depends on step 3, because "known earlier
Vulcan output" needs the generator. The UI depends on the server routes, which depend on
`lib/settings.mjs`.

Hard rules: Node >= 20 ESM and `js-yaml`, already present. No new runtime service. No GitHub
Actions; verification is `scripts/verify` locally. Merge, never rebase. Secrets stay in Portunus,
named only. The server stays thin. Existing gods.yaml per-repo fields (`working_branch`, `fleet`,
`gate_steps`, `workflow_exceptions`) keep working with "ours"; I wouldn't migrate them in this
epic.

Not verified: the real `pantheon.gods.yaml` in pantheon-v2. The fleet dry-run evidence needs it,
or `multica repo list`, at verification time.

## 6. Open Questions

Every answer below is **a proposal for the owner**, not a decision. Q1-Q5 are the "to ask"
layers from #89; until answered they ship as `not_chosen`.

**Q1. When is Python right?** *Proposal:* Node.js stays `preferred`; Python is `allowed` when
the work depends on a library that only exists, or is much better, in Python (ML, data, PDF or
image work), or when the repo is already Python. *Why:* it turns "Node preferred, Python
allowed" into a test anyone can apply, and it never forces a rewrite of an existing repo.

**Q2. How do programs talk to each other?** *Proposal:* links between products go through
adapters (already known, `required`). Inside that, HTTP on localhost is `preferred` for
product to product, MCP is `preferred` for tools an agent calls, and events are `allowed`.
*Why:* each product must run alone (product standard rule 2), and plain HTTP works with nothing
else running; MCP is the form agents already use.

**Q3. UI framework and desktop shell.** *Proposal:* one web stack `preferred` (React with Vite)
and one desktop shell `preferred` (Tauri), both `preferred`, not `required`. *Why:* "ends as a
download" needs a desktop shell, and one default stack lets brand tokens and Ariadne checks be
shared. This proposal is not based on what repos happen to use; the owner may pick otherwise.

**Q4. Local store.** *Proposal:* "own store in each product" is `required`; SQLite in the app's
data folder is `preferred`. *Why:* rule 2 needs a store with no server, and the product
standard's own example already names SQLite (`docs/product-standard.md:20`). Needs your
confirmation.

**Q5. Licence per product.** *Proposal:* no owner-wide default. The layer is per product:
`provision` and the first-run walk ask, and until answered it's `not_chosen` and `maintain`
reports it as advisory. *Why:* #89 says per product, and a wrong licence default is costly.

**Q6. Where does the settings file live?** *Proposal:* `$VULCAN_HOME/settings.yaml` (default
`~/.vulcan/settings.yaml`), overridable with `VULCAN_SETTINGS`. The container gets it mounted;
if missing, it uses shipped "ours" and says so. *Why:* `~/.vulcan` is where Vulcan already keeps
per-user state, and the env var matches the other `VULCAN_*` overrides.

**Q7. Format.** *Proposal:* YAML with a `schema_version`, read with `js-yaml`; no cosmiconfig
search, and drop the unused `cosmiconfig`/`inquirer` deps. *Why:* one known path is easier to
reason about than a search, and the repo already reads YAML everywhere.

**Q8. How does a repo write that it differs?** *Proposal:* a small file in the repo,
`.vulcan/settings.yaml`, each entry `{layer, choice, reason}`; a missing reason is a finding.
gods.yaml fields keep working under "ours". *Why:* it lives with the repo, shows up in PRs, and
works without Pantheon; gods.yaml doesn't exist under the plain set.

**Q9. Generated rule file versus today's byte-for-byte audit.** *Proposal:* the audit compares
against `renderRules(settings)`, and with "ours" that output must equal today's template byte
for byte (golden test). *Why:* no repo changes state on the day this ships, which is what
"proposes nothing new" needs.

**Q10. Names under the plain set.** *Proposal:* rule file `.claude/rules/ways-of-working.md`,
PR branch `vulcan/ways-of-working`, a neutral `CLAUDE.md` pointer. "Ours" keeps today's names.
*Why:* the current file name itself contains "pantheon".

**Q11. Which hive defaults are "ours"?** *Proposal:* `hiveDefaults()` as written today
(`review_depth: thorough`, `collaborative_review: true`, `metrics.enabled: true`). Vulcan's own
repo records its `standard` / `false` as a repo override with a reason. *Why:* that's what every
provisioned repo gets today, so parity holds.

**Q12. A repo whose rule file differs today.** *Proposal:* missing means write it. Equal to an
earlier Vulcan output means offer an update PR. Anything else is the repo's choice: report it,
no PR, until the owner records an override or asks for the update. *Why:* "never overwrite"
leaves no other safe reading.

**Q13. What each strictness does.** *Proposal:* `required` difference without a reason is a
blocking `maintain` finding; `preferred` is advisory; `allowed` is information only; `off` means
Vulcan writes and checks nothing for that layer; `not_chosen` means the same as `off` plus a
reminder in `settings show`. *Why:* it maps onto the existing `advisory` flag.

**Q14. Scope of ADR 0002.** *Proposal:* supersede Q4 only; add one line noting that Q5's
`ci.yml`/`promote.yml` wording is stale under the no-Actions rule. *Why:* the request asks to
undo the UI freeze, nothing more.

**Q15. What replaces Multica, the meta repo and Consus under the plain set?** *Proposal:*
nothing by default. Tickets, meta repo and branding dispatch are `not_chosen`; the steps are left
out of the plan; `hive.config.yaml` leaves `task_tracking.adapter` unset. *Why:* the plain user
picks their own tracker in the first-run walk; we shouldn't pick it for them.

**Q16. Non-layer values and precedence.** *Proposal:* code root, meta repo, reference agent,
promotion thresholds, branch policy and gate steps go in a `places`/`defaults` block of the same
file. Flags beat env vars, env vars beat a repo override, a repo override beats the owner file,
and the owner file beats the shipped set. *Why:* env vars and flags work today and must keep
working.

## 7. Verification Strategy

The four done-when items each get a named check. Parity is tested with golden files and
deep-equal plan arrays. Plain-set cleanliness is tested by a text search over a full fake
provision. "One setting changes the output" is a test that flips one layer and asserts the next
plan and rule file change. The UI and CLI each get read and write tests.

```
VERIFICATION PLAN:
  Tools: node --test (test/*.test.mjs, test/server/*.test.mjs), fake gh/multica on PATH
         (baseline-cli.test.mjs pattern), Fastify app.inject, vitest + jsdom for web/,
         npm run lint, scripts/verify as the one local gate.
  Platforms: Node >= 20 on Linux; web screen in jsdom; Tauri shell config test only.
  Automated:
    - Golden: renderRules(ours) === templates/pantheon-ways-of-working.md, byte equal.
    - Parity: planProvision(state, ours) deepEqual today's arrays for every fixture state;
      hiveDefaults rows unchanged; baseline report over fixture gods.yaml unchanged.
    - One-setting change: flip e.g. git.review_depth or tickets.off, assert the next plan,
      hive.config.yaml and rule file change, with no code change.
    - Plain set: full fake provision + kickoff; no file, step or PR body matches
      /pantheon|multica|mnemosyne|portunus|consus/i.
    - Never overwrite: wireWaysOfWorking leaves a differing rule file untouched and reports it;
      maintain lists it with the repo's reason.
    - Secrets: loader rejects key-like values in the settings file.
    - CLI: settings show/get/set/init (scripted stdin for the walk, skip -> not_chosen).
    - Server GET/PATCH /settings via app.inject; Settings screen read + edit in vitest.
  Manual: one read-only `vulcan baseline` (report mode) over the real fleet with "ours",
          diffed against today's release on the same repos, attached as evidence.
          Owner's acceptance of ADR 0002.
  Not verifying: Tauri desktop packaging (unchanged by this epic); live GitHub writes;
          the answers to Q1-Q5 (owner's call, not testable).
```

## 8. Scale Assessment

I think this is **Large**, and I'd argue against calling it Medium. The size isn't in any one
hard algorithm. It's in how many places carry a preference today, and in the fact that each of
them must keep producing exactly today's output while being moved.

The touch list is wide. New: `lib/settings.mjs`, a rule renderer, two shipped sets, a settings
CLI command, golden fixtures, ADR 0002, server routes, a web screen and its API calls. Changed:
`lib/kickoff-setup.mjs`, `lib/ways-of-working.mjs`, `lib/provision.mjs` (planner gating and
constants), `lib/fleet-baseline.mjs`, `lib/maintain.mjs`, `lib/local-verify.mjs`,
`lib/product-standard.mjs`, `lib/promotion.mjs`, `lib/gods-yaml.mjs`, `lib/agent-provision.mjs`,
`bin/vulcan.mjs`, plus about ten docs for the unfreeze. That is eight subsystems: settings model,
provisioning planner, rule generation, audit and maintain, CLI, server, web UI, and docs/ADR.

It also changes a behaviour the fleet relies on (rule file overwrite), carries five owner
questions that can't be answered from code, and has an owner gate (ADR 0002) in the middle.
Medium would fit if it were "add a file and read it in two places". It isn't.

It still feels like one epic, not several. Every piece serves one outcome, and the done-when
items only make sense together. The parts slice by what the owner can see: "ours" with parity,
plain set clean, repo overrides never overwritten, CLI and first-run walk, UI. The UI slice is a
separate stage behind ADR 0002. If that acceptance sits for long, the UI stage could become a
follow-up epic, as `vulcan-workspace-adapters` once split off its dashboard, but I wouldn't
split up front.

```
SCALE ASSESSMENT:
  Files affected: ~40 (about 25 code/test, about 15 docs/ADR/shipped sets)
  Subsystems: settings model, provision planner, rule generation, baseline/maintain audit,
              CLI, server, web UI, docs/ADR
  Migration required: yes (rule file overwrite behaviour; Vulcan's own hive.config becomes
                      an override; constants move behind settings with byte parity)
  Cross-team coordination: yes (owner accepts ADR 0002 and answers Q1-Q5)
  Unknowns: 16 (Q1-Q16)

  RECOMMENDATION: Needs structured outline
  RATIONALE: wide surface across eight subsystems, a parity requirement on every moved
             default, an owner gate in the middle, and a fleet-visible behaviour change.
             The outline should fix story order (ADR -> parity goldens -> settings model ->
             generator -> never-overwrite -> CLI -> UI behind ADR) before stories are cut.
```

SCOPE_CLASS: single-epic
