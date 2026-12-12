# Pantheon Ways of Working

> Managed by Vulcan (`vulcan nurse` / `vulcan provision --kickoff`). Applies to every Pantheon repo and mirrors the top-level operator rules stored in Mnemosyne (`scope: top`).

## 1. Local testing before every PR (non-negotiable)

- **Run the full local test, lint, typecheck, and build suite BEFORE opening or updating any PR.** Never push untested code and wait for GitHub Actions to tell you whether it passes — that is lazy, bad engineering practice, and wastes CI minutes and money.
- In your PR description / ticket handoff, cite the exact local verification commands you ran and their pass/fail results. Absent evidence never counts as a pass.

## 2. Local merge integration gate (run by Pantheon agents, not GitHub Actions)

- Before any PR merges into the working branch (`dev` / `development`), Pantheon agents run the full local integration test gate hitting all parts of the app (via Pantheon's gate lane / local gate).
- Merge only after local tests and the local integration gate pass.

## 3. GitHub Actions is optional final backup/insurance ONLY — never a blocker

- Repos may carry `.github/workflows/ci.yml` and `promote.yml` as a **final backup and insurance check**, never as the developer's test bed or the primary test gate.
- **NEVER stop, block, refuse to work, refuse to review, refuse to merge, or escalate because GitHub Actions is disabled, unbilled, skipped, or did not run.** Treat missing/unrun GHA as a non-issue as long as your local tests and Pantheon's local merge gate pass.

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
