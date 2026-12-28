# From ticket to `main`

This page describes the whole path a change takes, from a ticket to `main`, and marks which steps are human. Vulcan configures and audits the path. Pantheon (pantheon-v2) runs it. Each step names the code or doc that owns it, so you can check it against the code when either one changes.

## The path

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                                       | Who                                  | Owner                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------- |
| 1   | A ticket is filed and routed to the repo's build agent.                                                                                                                                                                                                                                                                                                                                                                    | human or agent                       | Multica, Auriga                                                 |
| 2   | The builder branches off the **working branch** (`<ticket>-<slug>`), commits and pushes as it goes, and runs the repo's gate steps locally.                                                                                                                                                                                                                                                                                | agent                                | the agent's rules (`.claude/rules/pantheon-ways-of-working.md`) |
| 3   | The builder opens a PR into the working branch with a `<!-- pantheon-gate -->` block and sets the ticket `in_review`.                                                                                                                                                                                                                                                                                                      | agent                                | pantheon-v2 `docs/build-lane-pr-contract.md` §8                 |
| 4   | A reviewer posts a verdict.                                                                                                                                                                                                                                                                                                                                                                                                | agent                                | pantheon-v2 `docs/build-lane-pr-contract.md` §7                 |
| 5   | The review closer merges an approved PR into the working branch, on a fresh `GATE-PASS` for the PR head and the working branch's current head. It holds the PR for a human instead when the repo has `human_merge: true` (tenant registry or `pantheon.gods.yaml`), the verdict carries a `human_merge_reason` or a `needs_founder` product rule, or the ticket or a comment asks for a human merge (`humanMergeReasons`). | agent (human only on a held repo/PR) | pantheon-v2 `core/events/review-closer.ts`                      |
| 6   | Straight after that merge, the closer opens a `promo/<date>` → `main` PR, or fast-forwards the open one and rewrites its body (tickets and PRs being promoted). One promotion PR per repo. It does this only for a repo with a **registered working branch**.                                                                                                                                                              | agent                                | pantheon-v2 `core/events/promotion-pr.ts`                       |
| 7   | **The operator merges the promotion PR into `main`.** The closer never merges a `promo/` PR: on a promotion it comments "waiting for a human merge" and stops.                                                                                                                                                                                                                                                             | **human**                            | pantheon-v2 `core/events/review-closer.ts` (`human_gated`)      |
| 8   | `vulcan maintain --pantheon-home <path>` audits steps 5 to 7 for a repo (below).                                                                                                                                                                                                                                                                                                                                           | agent or human, on demand            | `lib/promotion.mjs`                                             |

Only step 7 is always human. Step 5 is human only for a repo or PR held for a human merge. This is option A of PANT-3801 (vulcan#61), and it stays in force until the operator decides otherwise. Option B would auto-merge promotions for repos with `human_merge: false`, only on a fresh full-gate pass at the promoted commit. That needs a pantheon-v2 change, and Vulcan would then only configure and audit it.

### Where the policy comes from

The policy is read from the registry, not guessed:

- **Working branch**: the repo's `pantheon.gods.yaml` entry `working_branch` (or `host.working_branch` for pantheon-v2 itself). pantheon-v2 seeds the gods tenant's registry entry from it (`branch`, `core/tenants/project-repos.ts` `godTenantRepo()`), and `promotion-pr.ts` reads that `branch`. If there is no working branch, nothing is promoted.
- **`human_merge`**: the same entry. It governs merges into the working branch (step 5), not promotions.
- **Promotion merge**: always `human` (step 7). This is fixed in pantheon-v2's closer, not in a registry field, so `maintain` reports it as `promotion.policy.promotionMerge`.

`maintain` reads the entry from pantheon-v2's working branch on `origin` (the same read the `gate-steps` check uses). Repos registered only in a client tenant (not in `pantheon.gods.yaml`) are not covered by this audit yet. For those, `maintain` reports `promotion-coverage` (repo not in `pantheon.gods.yaml`).

### Superseded `promote.yml` PRs

Before Pantheon opened promotion PRs, a GitHub Actions `promote.yml` workflow opened `dev` → `main` PRs. GitHub Actions is not used any more, and some of those PRs were left open (vulcan #30 is one). A PR into `main` whose head is the working branch itself (or `dev` when no working branch is registered) has been replaced by the `promo/<date>` PR. `maintain` reports it as `superseded-promotion-pr` so it can be closed. Vulcan never closes it.

## What `vulcan maintain` reports

These checks run with `--pantheon-home` (or `VULCAN_PANTHEON_HOME`). Without it the report says `promotion: skipped`. Every promotion finding is `fixable: false`. The fix is a pantheon-v2 PR, a human merge, or closing a PR, and `--fix` does none of these. The last column says whether a finding fails `maintain` (exit `1`) or is `advisory` (shown, exit `0`). Advisory findings report state that waits on a human or on the closer, so a repo that is simply waiting for its promotion merge doesn't count as drifted. Configuration gaps and failed reads block.

| Check                     | Reported when                                                                                                                                  | What to do                                            | Blocks?  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------- |
| `promotion-coverage`      | the repo is not in `pantheon.gods.yaml`, or its registered working branch does not exist on GitHub                                             | `vulcan import`, or fix `working_branch`              | blocks   |
| `working-branch`          | the entry has no `working_branch`, or it is `main`                                                                                             | add `working_branch: <branch>` in a pantheon-v2 PR    | blocks   |
| `release-branch`          | `main` is missing or shares no history with the working branch                                                                                 | create `main`                                         | blocks   |
| `promotion-pr`            | the working branch is ahead of `main` with no `promo/` PR open, or more than one `promo/` PR is open                                           | the next closer merge opens it; close extras          | advisory |
| `stale-promotion-pr`      | the `promo/` PR's head is not the working branch head (a failed fast-forward), or it has been open `--promo-stale-days` (7)                    | merge it (human), or check the closer log             | advisory |
| `main-lag`                | the working branch is `--main-lag-commits` (50) or more ahead of `main`, or its oldest unpromoted commit is `--main-lag-days` (14) or more old | merge the promotion PR (human)                        | advisory |
| `superseded-promotion-pr` | an open PR into `main` from the working branch (`promote.yml`)                                                                                 | close it                                              | advisory |
| `promotion-prs`           | the open-PR read failed                                                                                                                        | re-run; a failed read is never reported as "no drift" | blocks   |

The report also shows the GitHub default branch. That is information only: the flow works whether the default is `main` or the working branch. The oldest-unpromoted-commit age comes from the first page of GitHub's compare API.

```bash
vulcan maintain mdostal/vulcan --pantheon-home ~/code
vulcan maintain mdostal/vulcan --pantheon-home ~/code --json | jq .promotion
vulcan maintain mdostal/vulcan --pantheon-home ~/code --main-lag-days 30
```
