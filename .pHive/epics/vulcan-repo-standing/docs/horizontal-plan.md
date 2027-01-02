# Horizontal Plan: vulcan-repo-standing

Source: `design-discussion.md` (revision 2). It maps what each layer needs; the order is in
`vertical-plan.md`.

## Layer Inventory

| Layer | Today | Needs |
|---|---|---|
| Repo writers (`lib/provision`, `maintain`, `ways-of-working`, `workflows`, `kickoff`, `workspace-sync`, `fleet-*`) | each writes on its own; `main` repos get `dev` | the `main` rule, one guard |
| Owner files (`$VULCAN_HOME`) | `settings.yaml`, history, token | `repos.yaml` rows, `repo-states/`, `settings-backups/`, a lock |
| Settings model (`lib/settings*.mjs`) | base, owner, override, env, flags | `kept` input, lossless setup, switch, undo |
| State rule | none; "no difference" reads as following | one pure function and a stored check |
| Command line (`bin/vulcan.mjs`) | `settings init`, `import` | `repos choose`, `repos check`, `settings switch`, `undo`, `init --again` |
| Server (`server/`) | settings routes with token and `If-Match`; two routes without a token | routes for switch, undo, setup, state, choice |
| Web (`web/src`) | settings screens and walk; no repo list (rc-12 builds it) | Your set, setup again, `first_save`, state and choice on `/repos` |
| Brand and drawings (`.pHive/brand`, `.pHive/design`) | red only for failures; no repo marks | two blocks, tokens, marks, drawings |
| Container (`Dockerfile`, `docs/container.md`) | settings mount, fail-closed | second mount for `repos.yaml` |

## Per-Layer Requirements

**Repo writers.** `dev` only with `--seed-dev` or a stored yes. A registered `main` counts. Existence is
yes, no or unknown. Protection, merge buttons and workflow removal wait for `--allow` on `main` repos.
Every writer asks `mayWrite(repo, action)` at its start and before each write.

**Owner files.** 0600, atomic, under `withFileLock()`, never in the code root, read-only in the
container. One closed history line per change, with no values. Damaged `repos.yaml` stops all writes; a
damaged `kept` part stops writes to one repo.

**Settings model.** `kept` sits between owner and override and never sets strictness. Weakened required
layers and moved places are named in the yes. Backups are byte copies, ten at most. Earlier shipped sets
stay under `settings/earlier/`.

**State rule.** Four words, one why line, first fitting row of design D3 wins. In sync needs every read.
The digest covers only what the check compares.

**Command line.** Works alone and without Pantheon. The same `lib/` functions as the server. `--yes`
never covers something weaker; `--confirm <names>` does.

**Server.** vs-12's hooks, 64 KiB closed bodies, `If-Match` without `*`, names and preview hash on every
save. The profile PATCH and workspace sync go behind the token.

**Web.** No rule in the browser: words, reasons and counts come from `lib/`. Nothing preselected. Focus
stays put on failure.

**Brand and drawings.** Existing colour values only. Nine marks readable in grey at 16 px. Drawings and
design review before any component.

**Container.** `VULCAN_REPOS` set in the image. Only "missing" passes, for a time, recorded, with a ticket.

## Cross-Layer Dependencies

- Guard needs `repos.yaml` (rc-03). The choose command needs the guard, so a choice is obeyed from day one.
- State rule needs the `main` rule (reason "Works on main") and the choice.
- `keep` needs the state rule, the safe reader (rc-02) and the settings merge.
- Switch needs setup again's backup, lock and names. Their routes need both; their screens need drawings.
- States on `/repos` need rc-12's screen, the brand marks, `keep` and ADR 0003 (Q18).
- vs-11's proof needs the `main` rule. vs-16 must leave a copy of the old Ours for the switch.
- Outside this repo: Pantheon's dispatcher must mount `repos.yaml`.

## Layer Map Diagram

```mermaid
graph TD
  accTitle: Layers of repo standing and what each needs
  accDescr: Owner files feed the guard, the state rule and the settings model. Writers ask the guard. Command line and server call the same lib functions. Web uses the server and the brand marks.
  F[Owner files] --> G[Write guard]
  F --> S[State rule]
  M[Settings model] --> S
  F --> M
  G --> W[Repo writers]
  B[main rule] --> W
  B --> S
  C[Command line] --> G
  C --> S
  C --> M
  V[Server routes] --> S
  V --> M
  R[Brand and drawings] --> U[Web screens]
  U --> V
  K[Container mount] --> F
```

## Scope Summary

Medium to large: about 55 files with tests, nine layers, no migration. The widest change is the guard
(ten writers, one call each). The riskiest is `keep`, because repo content becomes an owner value. Not in
scope: licence, interface and store detectors for `keep`, closing old pull requests, removing webhooks,
other browsers, and the dispatcher change itself.
