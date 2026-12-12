# Pantheon Ways of Working

> Managed by Vulcan (`vulcan nurse` / `vulcan provision --kickoff`). Applies to every Pantheon repo and mirrors the top-level operator rules stored in Mnemosyne (`scope: top`).

## 1. Local testing before every PR (non-negotiable)

- **Run the full local test, lint, typecheck, and build suite BEFORE opening or updating any PR.** Never push untested code and wait for GitHub Actions to tell you whether it passes — that is lazy, bad engineering practice, and wastes CI minutes and money.
- In your PR description / ticket handoff, cite the exact local verification commands you ran and their pass/fail results. Absent evidence never counts as a pass.

## 2. Pantheon merge gate (run by Pantheon agents, not GitHub Actions)

- The repo's merge gate is its **Pantheon gate steps**: the tenant registry's `gate_steps` (seeded from the repo's `pantheon.gods.yaml` entry, registered by Vulcan; by default `verify` → `scripts/verify`). The build lane runs them and reports them in the PR body's `<!-- pantheon-gate -->` block.
- The review closer merges into the working branch (`dev` / `development`) only on a fresh GATE-PASS for the PR's head commit.

## 3. GitHub Actions is not used

- Do **not** add `.github/workflows` (no `ci.yml`, no `promote.yml`). Tests run locally and the merge gate runs through Pantheon. `vulcan maintain` reports an existing `.github/workflows` directory as drift to remove.
- **NEVER stop, block, refuse to work, refuse to review, refuse to merge, or escalate because a GitHub Actions run is missing.** There is none to wait for; your local tests and the Pantheon gate are the evidence.

## 4. Git flow & PR hygiene

- Branch from the repo's working branch (`dev` unless the repo's own docs say `development` or `develop`) as `<ticket-id>-<short-slug>`, push immediately, commit and push as you go.
- Update with `git merge origin/<working-branch>` — **never rebase, never force-push**.
- Target PRs to the working branch (`dev`). Releases promote `dev` → `main` via a release PR after full integration testing.
- Use real git identities and ticket-referenced commit messages; never placeholder authors (`x@x`, `t@t`).

## 5. Pantheon systems & autonomous execution

- **Task tracking (Multica):** `hive.config.yaml` uses `task_tracking.adapter: multica`. Track work, status transitions, and handoff comments on the Multica ticket.
- **Memory (Mnemosyne):** Recall `top` and this repo's Mnemosyne scope before making architectural assumptions; record durable decisions and corrections so lessons persist.
- **Secrets (Portunus):** Never commit or print secrets, tokens, or personal credentials. Resolve runtime secrets through Pantheon's `core-api` `/api/secrets/inject` facade.
- **When to escalate (Consus) vs. decide:** Only escalate genuine human decisions (live money/billing switches, brand/product direction, irreversible external actions). Do **not** stop to ask basic process, git-flow, CI, or tooling questions answered here.
