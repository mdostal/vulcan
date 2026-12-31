# Security Review (plan-level audit): vulcan-settings

**Persona:** security-reviewer (plugin-hive `/plan`, epic `vulcan-settings`)
**Trigger:** grill `ESCALATION_FLAGS` `security:plan-audit` (pre-exec, major), stories
`[settings-model, repo-overrides, settings-server-routes, container-runner]`
**Inputs:** `design-discussion.md`, `research-brief.md`, `grill-record.md` (H6, H7, U3), and
`vulcan` at `c061124`. Line numbers below are from that tree.
**Mode:** plan audit. No code exists for this epic yet, so the findings are requirements the
stories must carry. They are not defects in shipped code. Pre-existing issues are listed
separately at the end and do not block this plan.

## Verdict: needs_revision

The draft has the right instincts: a loader that rejects key-like values, Portunus named only,
and a thin server. But it leaves four trust boundaries undefined:

1. A repo override sits above the owner file, so it can weaken a `required` layer (U3).
2. The override can be read from an unmerged PR branch (U3).
3. The new PATCH reuses an unauthenticated, unvalidated shallow-merge pattern (H7).
4. The container silently falls back to "ours" (H6).

The plan passes once the stories carry the requirements marked **E** (engineering default) or
**O** (owner decision) with a score of 80 or more. Scores of 80 or more are blocking for the
plan. Lower scores are hardening the stories should carry where cheap.

## What I checked in code (evidence)

- Server binding: `SERVER_HOST = '127.0.0.1'` (`server/index.mjs:441`), and the header calls
  it a "local, unauthenticated API" (`:436-440`). There is no `onRequest` hook, no Host or
  Origin check and no CORS plugin (grep for `cors|addHook|onRequest|Origin` in `server/`
  finds nothing).
- `PATCH /config` does `{ ...current, ...body }` with no schema and writes it atomically
  (`server/index.mjs:345-357`). `PATCH /projects/:owner/:repo/profile` follows the same
  pattern (`:394-410`).
- The web client calls an absolute `http://127.0.0.1:4200` from the Vite origin `:5173`
  (`web/src/api.ts:17`, `web/vite.config.ts`), and Tauri has `"csp": null`
  (`src-tauri/tauri.conf.json:31`). Not verified at runtime: with no CORS headers, a browser
  would block the cross-origin JSON PATCH. A UI story may therefore be tempted to add a
  permissive CORS (see S-9).
- Container: `ENV VULCAN_HOME=/work/.vulcan` and `VULCAN_CODE_ROOT=/work/code`
  (`Dockerfile:55-57`). The settings file would sit in the same `/work` volume as the
  checkouts. `docs/container.md:95` documents `VULCAN_HOME` as the "run log directory" only.
- Vulcan doesn't run target-repo code. Every side effect goes through `execFileSync` with
  argv arrays (`lib/exec.mjs:4,15`), and no `npm`, `bash` or `sh` call into a checkout turned
  up in `lib/`. So a checkout next to the settings file can't write to it today. S-12 keeps
  it that way.
- Override ref: `wireWaysOfWorking` clones `vulcan/pantheon-ways-of-working` (the open PR
  branch) instead of the working branch when a PR is open (`lib/ways-of-working.mjs:313-321`).
- gods.yaml per-repo fields are read from the working tree of the local pantheon-v2 checkout
  (`lib/fleet-baseline.mjs:119`, `lib/provision.mjs:1797`). They are not read from a fetched
  ref.
- An existing secret-scrubbing precedent exists in the run log: `SECRET_ENV_RE`, `redact`
  and `cleanDetail` (`lib/runlog.mjs:15-52`). An append-only JSONL precedent also exists at
  `$VULCAN_HOME/runs.jsonl` (`lib/runlog.mjs:17-20`).
- Portunus is already used as references-only, through `portunus resolve --exec`, with the
  secret passed on stdin (`lib/webhook.mjs:5-10,74-90`).

## Requirements

Key: **Score** is 0-100 for how much it matters. **Type**: **E** = engineering default (build
it this way unless the owner objects), **O** = owner decision (the plan must present it and
record the answer). **Story** names the grill's story slugs.

### A. Trust boundary: owner file and repo overrides (U3)

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-1 | **A repo override can't weaken a `required` layer in what Vulcan writes.** For a `required` layer, the owner file's value is what `provision`/`baseline`/`maintain --fix` apply. A repo override on that layer becomes a *deviation*: it is reported (blocking `maintain` finding) and never changes generated output. Repo overrides change output only on `preferred`/`allowed` layers. The draft's load order (repo override above owner file, Q16) holds only for non-`required` layers. | 95 | E | settings-model, repo-overrides |
| S-2 | **Who accepts a `required` deviation.** Proposal: only the owner file can accept one, through an `accepted_deviations: [{repo, layer, reason_sha256, accepted_at}]` list. An accepted deviation turns the finding advisory, and still doesn't change what Vulcan writes unless the owner also sets that repo's value in the owner file. A reason edited in the repo changes the hash and re-opens the finding. Alternative for the owner: `required` layers can't be overridden at all. | 85 | O | repo-overrides |
| S-3 | **Overrides are read only from the merged working branch.** Read with `git fetch` and then `git show origin/<working-branch>:.vulcan/settings.yaml` (working branch from `lib/working-branch.mjs`). Never read from the local working tree, an open PR branch, `vulcan/*-ways-of-working`, or any branch Vulcan itself pushes. `wireWaysOfWorking`'s PR-branch clone (`ways-of-working.mjs:313-321`) has to read the override separately from the working branch. Every result records `{repo, ref, commit_sha}` for the override it used. | 90 | E | repo-overrides |
| S-4 | **Override scope is layers only.** The repo file may hold only `{layer, choice, reason}` entries for known layers. It can never set `places`/`defaults` (code root, meta repo, reference agent, promotion thresholds, branch policy, gate-step commands, `schema_version`, `base`, `accepted_deviations`). Otherwise a repo PR could redirect Vulcan's writes to another path or repo, or change a command it runs. Unknown keys reject the whole override file: a finding, and the override is ignored. Partial application is not allowed. | 90 | E | repo-overrides, settings-model |
| S-5 | **`choice` values are enumerated, not free strings,** wherever a layer's value flows into a file path, branch name, command or plan step. The schema gives each layer an allowed set, and a value outside it is rejected. Free text is allowed only in `why`/`reason`. | 80 | E | settings-model |
| S-6 | **Repo `reason` text never becomes agent instructions.** The rule file, `CLAUDE.md` pointer and PR bodies are generated only from owner-file values. A repo's `reason` appears only in `maintain`/`fleet` reports and the UI, as data: single line, at most 500 characters, control characters stripped, and `@` escaped in Markdown so it can't mention anyone. The owner's `why` is trusted and may render. | 75 | E | repo-overrides, rule-generator |
| S-7 | **New or changed overrides show up.** `vulcan fleet` diffs against `fleet-state.json` today. It also records each repo's override hash and reports a new or changed `.vulcan/settings.yaml` as its own finding, so an agent-merged override is visible to the owner. Optional for the owner: a CODEOWNERS entry for `.vulcan/settings.yaml` in provisioned repos. | 60 | E (CODEOWNERS: O) | repo-overrides |
| S-8 | **gods.yaml legacy per-repo fields** (`working_branch`, `fleet`, `gate_steps`, `workflow_exceptions`) stay owner-trust, because gods.yaml is a Pantheon file. Where they map onto a settings layer, S-1 applies: they can't lower a `required` layer either. Not changed in this epic beyond that rule. | 45 | E | settings-model |

### B. Secret handling (no secret ever in settings)

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-10 | **There is no field for a secret.** The models-and-keys layer holds only a source and reference names, for example `{source: portunus\|env\|none, refs: [<name>]}`. Each name matches `^[A-Za-z0-9_.\-/]{1,128}$`. Under the plain set the source is `env` or `not_chosen`, never Portunus (see V2). | 90 | E | settings-model |
| S-11 | **One validator, all four entry points.** A single `validateSettings(doc, {kind: owner\|override\|patch})` in `lib/settings.mjs` runs schema validation and the secret scan. The loader, CLI `set`, CLI `init`, server `PATCH` and the override reader all call it. A fixture table test drives the same bad inputs through all four entry points and expects the same rejection. | 95 | E | settings-model, settings-server-routes, cli |
| S-13 | **Scanner rules.** On every string leaf: (a) known credential shapes: `ghp_`, `gho_`, `ghs_`, `github_pat_`, `sk-`, `sk-ant-`, `xox[abpr]-`, `AKIA[0-9A-Z]{16}`, `AIza`, `-----BEGIN .*PRIVATE KEY-----`, three-part JWT `eyJ…\.…\.…`, and URLs with userinfo (`://user:pass@`); (b) key names matching `token\|secret\|password\|passwd\|api[_-]?key\|private[_-]?key\|credential`, which are rejected unless the schema declares that key as a `*_ref`; (c) an entropy check (24 or more characters, no whitespace, base64/hex alphabet, above about 4.0 bits per character) on `choice` and `refs` only. Prose (`why`/`reason`) gets only (a), to keep false positives low. | 85 | E | settings-model |
| S-14 | **A rejection never echoes the value.** An error names the JSON path and the rule only (`layers.models.refs[0]: looks like a GitHub token`). That applies to CLI stderr, HTTP 422 bodies, `settings-history.jsonl`, `runs.jsonl` and thrown error messages. Nothing is written on a rejection. When the bad value came in through argv, the CLI says it may be in shell history and should be rotated. | 85 | E | settings-model, cli, settings-server-routes |
| S-15 | **The loader fails closed on a secret.** An owner file or override that contains a credential-shaped value is refused when read, with an error naming the path. It is not silently stripped. For an override, the repo gets a blocking finding and the override is ignored. | 80 | E | settings-model |
| S-16 | Owner file permissions: write with mode `0600`. The loader warns, and refuses under `--strict`, when the file or its directory is group- or world-writable. That's integrity, not secrecy. | 40 | E | settings-model |

### C. Server PATCH surface (H7)

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-20 | **The server stays bound to `127.0.0.1`** (already true, `server/index.mjs:441`). A test asserts the settings routes inherit it, and no env or flag can bind `0.0.0.0` without a separate owner decision. | 80 | E | settings-server-routes |
| S-21 | **Host and Origin checks on every request** (protects against DNS rebinding and CSRF from a browser). An `onRequest` hook rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`. It also rejects, for state-changing methods, any request with an `Origin` outside an explicit allowlist: the Tauri origin and `http://127.0.0.1:5173` / `http://localhost:5173` in dev. A missing `Origin` (CLI, curl) is allowed. Today `/config` and `/workspaces` have the same exposure, so the hook should cover the whole app. | 85 | E | settings-server-routes |
| S-9 | **If CORS is added** to make the UI work cross-origin, it uses the same explicit allowlist as S-21: never `*`, never reflecting the request's Origin, never `credentials: true`. A Vite dev proxy (same origin) is the simpler option and avoids CORS. | 80 | E | settings-ui, settings-server-routes |
| S-22 | **A local caller token for writes.** Proposal: the server generates a random token on start and writes it to `$VULCAN_HOME/server-token` (mode `0600`). The Tauri shell or dashboard reads it, and `PATCH /settings` requires `Authorization: Bearer <token>`. That moves the trust boundary from "any local process or web page" to "processes that can read the owner's home". Alternative: rely on S-21 only, and accept that any local process can write, as it can for `/config` today. | 70 | O | settings-server-routes |
| S-23 | **Schema-validated, closed PATCH.** Only `Content-Type: application/json` is accepted (415 otherwise), with a `bodyLimit` of 64 KiB. The body is applied as a merge onto one layer (`PATCH /settings/layers/:layer`) or as a JSON Merge Patch on the document, and then **the whole merged result** goes through S-11. Unknown keys at any depth give 422 (`additionalProperties: false`). `schema_version`, `base` and `accepted_deviations` can't be changed through PATCH (the last is CLI-only, see S-25). `__proto__`/`constructor`/`prototype` keys are rejected. The `{...current, ...body}` pattern from `/config` must not be reused. | 95 | E | settings-server-routes |
| S-24 | **The file path never comes from the request.** The server resolves the settings path once at start (`VULCAN_SETTINGS` or `$VULCAN_HOME/settings.yaml`). No route parameter, query or body field selects a file. `:layer` is checked against the schema's layer list before any lookup. | 85 | E | settings-server-routes |
| S-25 | **Lowering a `required` layer** (`required` to anything lower, or a change to `choice` on a `required` layer) needs an explicit confirmation field (`confirm_weaken: "<layer>"`) on PATCH, or an interactive confirmation or `--yes` on the CLI, and is flagged in the audit log (S-41). This guards against mistakes, not an attacker. Owner call: whether weakening `required` and editing `accepted_deviations` should be CLI-only, with the UI read-only for those. | 75 | O | settings-server-routes, cli |
| S-26 | **No lost updates.** `GET` returns `ETag: sha256(file)`, and `PATCH` requires `If-Match` (412 on mismatch). The CLI `set` re-reads the file and writes atomically with the existing `atomicWriteFileSync` pattern (`server/index.mjs:47-55`), which moves into `lib/settings.mjs`. | 55 | E | settings-server-routes, cli |
| S-27 | **The UI renders `why`/`reason` as text,** never through `dangerouslySetInnerHTML` or an unsanitised Markdown renderer. When the screen ships, also set a Tauri CSP (`csp` is `null` today). | 60 | E | settings-ui |

### D. Container mount and missing-file behaviour (H6)

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-30 | **Fail closed when the settings are missing.** If no owner settings file resolves (`VULCAN_SETTINGS` unset or missing, and no `$VULCAN_HOME/settings.yaml`), mutating commands (`provision`, `import`, `kickoff`, `baseline --apply`, `maintain --fix`, `nurse`) refuse **before the first write** and exit non-zero, with an error naming the paths tried. Report-only commands and `--dry` may continue on the shipped set and label it `settings_source: "shipped:ours (no owner file)"`. This replaces the draft's "fall back to ours and say so afterwards" (Q6), which writes Pantheon artifacts for a plain-set owner before telling them. | 90 | E | container-runner, settings-model |
| S-31 | **An explicit fallback is opt-in.** `VULCAN_SETTINGS_SET=ours\|plain` (or `--settings-set`) names a shipped set to use when no owner file exists. It is the only way a mutating run proceeds without one, and the result records it. Rollout: Pantheon's dispatcher must pass `VULCAN_SETTINGS_SET=ours` or mount the file **before** S-30 lands. Otherwise today's container provisioning breaks on release. | 85 | O (rollout order: E) | container-runner |
| S-32 | **A dedicated read-only mount outside `/work`.** The Dockerfile sets `VULCAN_SETTINGS=/etc/vulcan/settings.yaml`, documented as `-v ~/.vulcan/settings.yaml:/etc/vulcan/settings.yaml:ro` in `docs/container.md`. Overrides come from git (S-3), never from a mount. | 80 | E | container-runner |
| S-33 | **No settings writes inside the container.** `settings set` and `settings init` refuse when `VULCAN_CONTAINER=1` (set in the Dockerfile) or when the target file is read-only, with a clear message. The `:ro` mount enforces this too. | 70 | E | container-runner, cli |
| S-34 | **The settings path can't resolve inside the code root.** After `realpath`, the loader refuses a settings path under `VULCAN_CODE_ROOT`, so a cloned repo's file can never be mistaken for the owner file. | 65 | E | settings-model |
| S-12 | **Invariant: Vulcan never runs target-repo code.** Today's `execFileSync`-only design (`lib/exec.mjs`) is what keeps checkouts in `/work/code` from touching settings in the same volume. Any later story that runs repo scripts must first move settings out of reach. Recorded as a constraint, not new work. | 50 | E | container-runner |
| S-35 | **No base set by accident.** The owner file records `base: ours\|plain`, and missing keys fall through to that set only. A plain-based owner can never inherit "ours" Pantheon values when a release adds a layer (grill P1). A file without `base` is refused for mutating runs. | 80 | E (fall-through rule: O, per P1) | settings-model |

### E. Audit trail

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-40 | **Every run records its settings provenance.** The JSON result of `provision`/`import`/`kickoff`/`baseline`/`maintain`/`fleet` and each `runs.jsonl` record carry `settings: {source: <path>\|shipped:<set>, sha256, base, schema_version, overrides: [{repo, ref, commit_sha, sha256}]}`. Any change can then be traced to the exact file that drove it. | 85 | E | settings-model, container-runner |
| S-41 | **An append-only settings history.** `$VULCAN_HOME/settings-history.jsonl` gets one line per accepted write from CLI `set`, `init` or server `PATCH`: `{ts, actor: cli\|init\|server, layer, field, before, after, weakened_required: bool, file_sha_before, file_sha_after}`. Values have already passed S-13, so no secret can reach the log. A rejected write logs `{ts, actor, path, rule}` with no value. | 80 | E | settings-model, settings-server-routes, cli |
| S-42 | `vulcan settings show` displays each layer's provenance (shipped, owner or override@sha) and the last history entry, so the owner can see who changed what. | 50 | E | cli |
| S-43 | Who made a server write. Without S-22 the server can only log `actor: server` and the remote address, always `127.0.0.1`. With S-22 it can log `actor: server(token)`. That's a reason to prefer S-22. | 35 | depends on S-22 | settings-server-routes |

### F. Parsing hygiene

| ID | Requirement | Score | Type | Story |
|---|---|---|---|---|
| S-50 | Parse with `js-yaml` v4 `load` using `JSON_SCHEMA` or `CORE_SCHEMA`, never a schema with custom tags. Reject a document over 64 KiB, and reject YAML anchors and aliases in override files: `JSON.stringify` of nested aliases grows exponentially. | 50 | E | settings-model, repo-overrides |
| S-51 | Validate after parsing and before merging. The merge never runs on unvalidated input, so prototype keys and unknown keys never reach the merged object. | 60 | E | settings-model |

## Acceptance checks the stories should add (security)

- A repo override on a `required` layer leaves `renderRules`, the hive config and the plan
  unchanged, and produces one blocking finding (S-1).
- An override that exists only on an open PR branch is ignored. One on the merged working
  branch is used, and its `commit_sha` is in the result (S-3).
- An override setting `places.meta_repo` or `places.code_root` is rejected whole (S-4).
- One fixture table of credential shapes drives loader, CLI `set`, `init` and `PATCH`. All four
  reject with a path and rule, none echoes the value, and nothing is written (S-11, S-13, S-14).
- `app.inject`: `PATCH /settings` with `Host: evil.example`, with a foreign `Origin`, as
  `text/plain`, with an unknown key, with `__proto__`, or with a stale `If-Match` gets
  400/403/415/422/412 respectively, and the file is unchanged (S-21, S-23, S-26).
- A container run (`VULCAN_CONTAINER=1`) with no settings file and no `VULCAN_SETTINGS_SET`:
  `provision` exits non-zero before any `gh` or `git` call on the fake PATH. `--dry` succeeds
  and labels the source (S-30, S-31).
- Every accepted write appends exactly one history line. A rejected write appends one line with
  no value (S-41).

## Owner decisions to put in front of the owner

1. **S-2**: Can a `required` layer be overridden by a repo at all, and if so, does only the
   owner file accept it (by reason hash)?
2. **S-22**: Is there a local bearer token for server writes, or is S-21 alone enough?
3. **S-25**: Is weakening `required` and accepting deviations CLI-only, or allowed in the UI
   with confirmation?
4. **S-31**: Is the explicit `VULCAN_SETTINGS_SET` fallback acceptable, and will Pantheon's
   dispatcher be updated before fail-closed lands?
5. **S-35 / P1**: Do missing keys fall through to the recorded `base`, or mean empty
   (plugin-hive style)?
6. **S-7**: CODEOWNERS on `.vulcan/settings.yaml` in provisioned repos?

## Pre-existing issues (informational, out of scope, not blocking this plan)

- `PATCH /config` and `PATCH /projects/:owner/:repo/profile` have no schema check
  (`server/index.mjs:345-357`, `:394-410`). The S-21 hook would cover them too.
- `projectProfilePath` joins the decoded `:repo` param straight onto the code root
  (`server/index.mjs:378-380`, `lib/provision.mjs:1402-1404`). A `..`-shaped param could
  resolve outside the code root. Not verified by a running request. The route only edits an
  existing `.pHive/project-profile.yaml`, which limits the impact. Worth its own small ticket.
- `src-tauri/tauri.conf.json:31` sets `"csp": null`.

## Summary

Owner-wide settings govern every repo, so they need the trust posture of a policy file.
Required layers are set by the owner, and repos can only report deviations from them. Overrides
are read only from merged history and only for layers. One validator with a secret scanner
runs on every write and read path. The local PATCH is closed, schema-checked and checked for
Host and Origin. The container refuses to mutate without an explicit settings source. Every
write and run is traceable to a file hash. Engineering defaults scored 80 or more (S-1, S-3,
S-4, S-5, S-9, S-10, S-11, S-13, S-14, S-15, S-20, S-21, S-23, S-24, S-30, S-32, S-35, S-40,
S-41) should be acceptance criteria on the named stories. The six owner decisions above go into
the plan's open questions next to Q6, Q8, Q13 and Q16.
