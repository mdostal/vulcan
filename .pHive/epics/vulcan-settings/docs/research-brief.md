# Research Brief: vulcan-settings

Source request: vulcan#89 (owner, 12/28), triage `t-001` in `.pHive/triage/queue.yaml`.
Research read `vulcan` at `c9f8d76` (`origin/dev`). Nothing was changed. Claims below
that this brief relies on were re-checked against the code; line numbers are from that commit.

## Summary

Vulcan has no settings file. Every preference the owner wants to choose once lives in code:
`hiveDefaults()`, `DESIRED_BRANCH_POLICY`, the text of `templates/pantheon-ways-of-working.md`,
the product standard items, and a long list of names and defaults in `lib/provision.mjs`.
The commands already have the right shape for settings: pure planners, report-only by default,
and a `templatePath` parameter on the fleet baseline. Two things in today's code work against
the request. `wireWaysOfWorking` overwrites any rule file that differs from the template, and
the Multica and meta-repo steps in `provision` always run, so a "plain" setup would still
leave Pantheon traces. ADR 0001 Q4 also froze the UI the request needs.

## Key files & surfaces

- `lib/kickoff-setup.mjs:166-180` - `hiveDefaults()`: the shared `hive.config.yaml` values (methodology, pr_style, commit_granularity, review_depth `thorough`, collaborative_review `true`, default_pr_base, branch_strategy `per-story`, task_tracking `multica`, gate_mode).
- `lib/kickoff-setup.mjs` - `detectMethodology` (`:146-153`), `detectProfile` (writes `ci_cd.platform` "Pantheon merge gate, run locally"), `renderConcerns` (Portunus), `renderTeam` (`:641`, fixed agent list).
- `lib/ways-of-working.mjs:23-45` - rule file path `.claude/rules/pantheon-ways-of-working.md`, PR branch `vulcan/pantheon-ways-of-working`, `CLAUDE_MD_POINTER` (names Pantheon, Multica, Mnemosyne, Portunus), `MINIMAL_HIVE_CONFIG`.
- `lib/ways-of-working.mjs:56-108` - `patchHiveConfig` forces `task_tracking.adapter: multica` when unset.
- `lib/ways-of-working.mjs:177-216` - `auditWaysOfWorking`: rule file is `current` only if byte-equal to the template, else `drifted` or `missing`.
- `lib/ways-of-working.mjs:336-342` - `wireWaysOfWorking`: writes the template over any rule file that differs.
- `templates/pantheon-ways-of-working.md` - the rule file every repo gets. 8 sections: Hive loop, local tests, Pantheon gate, no GitHub Actions, git flow, Pantheon systems (Multica, Mnemosyne, Portunus, Consus), product standard, plugin-hive skills.
- `lib/provision.mjs:1526-1756` - `planProvision(state, opts)`: pure, returns `[{step, why}]`. `provision()` returns the plan without acting when `dry` is set.
- `lib/provision.mjs:1580-1583` - `register-multica` and `record-meta` (`Dostal-Pantheon-Hive-v1/repos.yaml`) are planned whenever missing, not gated by `--pantheon-home`.
- `lib/provision.mjs:1223-1228` - `DESIRED_BRANCH_POLICY` (no rebase, no squash, merge commits, keep branches); used by probe, apply and `maintain`.
- `lib/provision.mjs` other constants - code root `:57`, meta repo `:58`, dispatch agent name `:109`, reference agent `auriga-build` `:162`, gods.yaml path `:398`, working-branch candidates `['dev','development','develop']` `:509`.
- `lib/fleet-baseline.mjs:179-190` - `runFleetBaseline({repos, apply, templatePath})`; skips `fleet: exclude`, never PRs `fleet: audit-only`.
- `lib/maintain.mjs:83` - `checkDrift`, findings `{check, expected, actual, fixable, advisory?}`; `:409` `blockingFindings` drops advisory ones.
- `lib/local-verify.mjs`, `lib/workflows.mjs`, `lib/product-standard.mjs`, `lib/promotion.mjs`, `lib/gods-yaml.mjs`, `lib/agent-provision.mjs` - more fixed defaults (verify script, pre-push hook, `dev` ref, promotion 50 commits / 14 / 7 days, default god phase and shape, agent provider `claude`).
- `bin/vulcan.mjs` - usage text repeats the defaults.
- `server/index.mjs:334-360` - `GET`/`PATCH /config` read and shallow-merge Vulcan's own `hive.config.yaml` in the working dir. Not an owner-wide file.
- `web/src/screens/Config.tsx` (246 lines) with `web/src/api.ts` `getConfig`/`patchConfig` - edits a few `hive.config.yaml` keys.
- `docs/decisions/0001-pant-899-runtime-ui-maintain.md` - ADR 0001. Q4 freezes `web/`, `server/`, `src-tauri/`.
- `docs/product-standard.md` - the four product rules; its example names SQLite as a local store.

## Patterns & conventions

- **Pure planner, injected runner.** `planProvision` returns a list; `provision()` executes it. Settings can feed the planner without touching the executor.
- **Report first.** `baseline` and `maintain` only report unless `--apply` / `--fix`. Findings carry `advisory` for "report, never enforce".
- **Create-only scaffolds and value-keeping merges.** `scaffoldKickoff` never overwrites; YAML patches insert missing keys and keep every existing value. The rule file is the one exception.
- **Per-repo overrides with a reason already exist**, in gods.yaml entries: `working_branch`, `fleet`, `gate_steps`, `workflow_exceptions` (each `{file, reason}`, `lib/workflows.mjs:142`). gods.yaml is a Pantheon file, though.
- **Per-user storage** is `$VULCAN_HOME` or `~/.vulcan` (`fleet-state.json`, `runs.jsonl`). Many `VULCAN_*` env vars override paths and names.
- **First-run walk precedent:** `lib/kickoff.mjs` asks north-star questions with readline and treats unanswered values as unanswered (`isUnanswered`, `:48`).
- **plugin-hive config contract:** a shipped neutral baseline plus a consumer override; unset keys fall through; a missing key for some layers means "empty", not the shipped value (`hive/references/config-precedence.md`, `skill-prelude.md:48-55`). There is no per-owner config in plugin-hive.
- **Server is thin.** `server/index.mjs` header: no business logic in the server, so settings logic goes in `lib/`.
- **Doc style for decisions:** ADR 0001 format (Status / Date / Decided by / Recorded by, Context, Decisions as `### Qn`, Consequences, "write a new ADR that supersedes this one").

## Constraints

- Node >= 20, ESM, `js-yaml`. `cosmiconfig` and `inquirer` are in `package.json` but not imported anywhere.
- ADR 0001 Q4: no new UI features in `web/`, `server/`, `src-tauri/` until a new ADR supersedes it. The "frozen" wording is repeated in `CONTRIBUTING.md:18-19`, `docs/contributing.md:67-74`, `VISION.md:31,44,59`, `README.md:132,151,172`, `docs/index.md:18`, `docs/architecture.md:118`, and the ADR nav in `mkdocs.yml`.
- No GitHub Actions; merge never rebase; `dev` first, `main` release-only.
- Secrets never in files. Portunus is referenced by name only.
- "To ask" layers in #89 (when Python is right; how programs talk; UI framework and desktop shell; local store confirmation; licence per product) stay open. Repo usage is evidence, not an answer.
- Tests pin today's output: `test/ways-of-working.test.mjs` asserts template substrings (`:65-80`); `test/provision.test.mjs` asserts `planProvision` step-name arrays; `test/kickoff-setup.test.mjs` compares parsed files.

## Risks

- **High - overwrite.** `wireWaysOfWorking` replaces a differing rule file (`lib/ways-of-working.mjs:336-342`); `baseline --apply` and `nurse` go through it. This breaks "never overwrite a repo's own choice".
- **High - plain set leaks.** `register-multica`, `record-meta`, `setup-branding` (Consus dispatch), `plan-product-ui` (Multica ticket), `task_tracking.adapter: multica`, the rule file name and text, `CLAUDE_MD_POINTER`, `detectProfile` and `renderConcerns` all name Pantheon systems.
- **High - parity.** "Ours" must reproduce today's rule file byte for byte, or every repo audits as `drifted`. No golden-file directory exists yet.
- **Medium - three copies of hive defaults** (`hiveDefaults`, `MINIMAL_HIVE_CONFIG`, `patchHiveConfig`; `renderTeam` repeats two values). They can drift from the settings.
- **Medium - disagreeing defaults.** Vulcan's own `hive.config.yaml` has `review_depth: standard`, `collaborative_review: false`; `hiveDefaults()` writes `thorough` / `true`. plugin-hive's shipped baseline has `metrics.enabled: false`; Vulcan writes `true`.
- **Medium - filling "to ask" from repos.** `detectProfile` can see languages and frameworks; using it to prefill would break the request.
- **Medium - stale text.** ADR 0001 Q5 talks about `ci.yml`/`promote.yml` workflows, which contradicts the no-Actions rule.
- **Low - doc churn.** Unfreezing the UI touches about ten doc locations.
- **Unverified:** the real `pantheon.gods.yaml` lives in pantheon-v2 and was not read; only `test/fixtures/pantheon.gods.yaml` was.

## Open questions

These need the owner. The design discussion carries a proposed answer and a reason for each.

- **Q1.** When is Python the right choice? (#89: to ask)
- **Q2.** How do programs talk to each other: MCP, HTTP, events, adapters? (#89: to ask; adapters for links between products is known)
- **Q3.** UI framework and desktop shell. (#89: to ask)
- **Q4.** Local store: confirm "own store in each product", and whether SQLite is the choice. (#89: to confirm)
- **Q5.** Licence, per product. (#89: to ask)
- **Q6.** Where does the owner's settings file live, including for the container runner?
- **Q7.** What format is it, and is it versioned?
- **Q8.** How does a repo write down that it differs, and where?
- **Q9.** How does the generated rule file fit today's byte-for-byte audit?
- **Q10.** What do the rule file, its PR branch and the `CLAUDE.md` pointer get called under the plain set?
- **Q11.** Which hive defaults are "ours": `hiveDefaults()` or Vulcan's own `hive.config.yaml`?
- **Q12.** What happens to a repo whose rule file differs today?
- **Q13.** What does each strictness (`required`, `preferred`, `allowed`, `off`, and "not chosen") do in each command?
- **Q14.** What does ADR 0002 supersede: Q4 only, or Q4 plus the stale Q5 text?
- **Q15.** What does the plain set put in place of Multica, the meta repo and Consus?
- **Q16.** Which non-layer values (code root, meta repo, reference agent, promotion thresholds, branch policy) go in the settings, and do env vars and flags still win?
