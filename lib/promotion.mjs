// Promotion audit (PANT-3801): the second half of the ticket -> main path.
//
// Pantheon promotes a repo's working branch to `main` through one
// `promo/<date>` -> `main` PR that the review closer opens or fast-forwards
// after each merge into the working branch (pantheon-v2
// core/events/promotion-pr.ts). It does that only for a repo whose tenant
// registry entry has a working branch, and the gods tenant's registry entries
// are seeded from pantheon.gods.yaml (`working_branch` -> `branch`,
// core/tenants/project-repos.ts godTenantRepo()). So this module reads the
// policy from the repo's pantheon.gods.yaml entry, never from a guess, and
// checks the live GitHub state against it.
//
// Merging a promotion PR is a human step (option A, the default until the
// operator decides otherwise): promotion-pr.ts and review-closer.ts both hold
// promo/ PRs for the operator, whatever `human_merge` says. `human_merge`
// governs merges into the working branch only. Everything here is report-only:
// closing a PR or merging main is never done by Vulcan.

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);
const is404 = (r) => /\b404\b|not found/i.test(errText(r));

/** `main` is release-only; promotion PRs target it (promotion-pr.ts RELEASE_BRANCH). */
export const RELEASE_BRANCH = 'main';
/** Head-branch prefix of a Pantheon promotion PR (promotion-pr.ts PROMOTION_PREFIX). */
export const PROMOTION_PREFIX = 'promo/';

/** Report thresholds; each can be overridden per run. */
/**
 * Promotion checks that report state, not misconfiguration: the remedy is a
 * human merge, closing a PR, or the closer's next merge. Reported as advisory
 * (shown, never failing `maintain`). Configuration gaps and failed reads block.
 */
export const ADVISORY_CHECKS = Object.freeze(
  new Set(['main-lag', 'stale-promotion-pr', 'promotion-pr', 'superseded-promotion-pr'])
);
const READ_FAILURES = new Set(['probe failed', 'unparsable']);

export const DEFAULT_THRESHOLDS = Object.freeze({
  /** `main` lags when the working branch is this many commits ahead... */
  lagCommits: 50,
  /** ...or its oldest unpromoted commit is this many days old. */
  lagDays: 14,
  /** A promotion PR open this many days is stale (it waits on a human merge). */
  staleDays: 7
});

/** How promotion PRs get merged. Fixed by pantheon-v2's closer, not a registry field. */
export const PROMOTION_MERGE = Object.freeze({
  mode: 'human',
  reason:
    "pantheon-v2's review closer never merges a promo/ PR; the operator does (PANT-3801 option A)"
});

/**
 * The promotion policy for `slug`, read from its pantheon.gods.yaml entry
 * (`godsCheck` is checkGodsYamlRegistered()'s result). A god entry, the
 * host entry and a pantheon.client-repos.yaml entry (whose working branch is
 * `branch`, PANT-3793) all count. Returns
 * { source, registered, entryKind, workingBranch, humanMerge, promotionMerge }.
 */
export function promotionPolicy(godsCheck) {
  const entry = godsCheck.entry ?? godsCheck.hostEntry ?? godsCheck.clientEntry;
  const kind = godsCheck.entry
    ? 'god'
    : godsCheck.hostEntry
      ? 'host'
      : godsCheck.clientEntry
        ? 'client'
        : null;
  const branchField = kind === 'client' ? 'branch' : 'working_branch';
  const file = kind === 'client' ? 'pantheon.client-repos.yaml' : 'pantheon.gods.yaml';
  const raw = entry?.[branchField];
  const wb = typeof raw === 'string' ? raw.trim() : '';
  return {
    source: `pantheon-v2 ${godsCheck.baseBranch ?? '?'}:${file}`,
    registered: Boolean(entry),
    entryKind: kind,
    workingBranch: wb || null,
    humanMerge: entry ? entry.human_merge === true : null,
    promotionMerge: PROMOTION_MERGE
  };
}

/** The entry field that holds the working branch. */
const branchField = (policy) => (policy.entryKind === 'client' ? 'branch' : 'working_branch');

const daysBetween = (iso, now) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : Math.floor((now.getTime() - t) / 86_400_000);
};

/**
 * Check `slug`'s promotion path against `policy`. Returns
 * { findings, state } where `state` is what was read (default branch,
 * ahead/behind counts, open PRs into main), for the report. Every finding is
 * `fixable: false`: the remedy is a registry PR, a human merge or closing a PR.
 * Operational state that waits on a human or on the closer's next merge
 * (ADVISORY_CHECKS) is `advisory: true` and does not fail `maintain`; a
 * missing registration or a failed read does. `resolvedBranch` (the working
 * branch lib/working-branch.mjs found on the remote) names the remedy when the
 * registry has no working_branch.
 */
export function checkPromotion(
  run,
  slug,
  policy,
  { now = new Date(), thresholds = {}, resolvedBranch = null } = {}
) {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const findings = [];
  const state = { thresholds: t };
  const add = (f) => {
    const advisory = ADVISORY_CHECKS.has(f.check) && !READ_FAILURES.has(f.actual);
    findings.push({ fixable: false, ...(advisory ? { advisory: true } : {}), ...f });
  };

  // GitHub's default branch, read for the report. Not drift by itself: the
  // flow works with either `main` or the working branch as default.
  const def = run('gh', ['api', `repos/${slug}`, '--jq', '.default_branch']);
  state.defaultBranch = def.code === 0 ? def.stdout.trim() || null : null;

  if (!policy.registered) {
    add({
      check: 'promotion-coverage',
      expected: 'registered working branch',
      actual: 'repo not in pantheon.gods.yaml',
      detail:
        'Pantheon never opens a promo/ PR for a repo no registry lists; ' +
        'run `vulcan import --pantheon-home <path>` to register it'
    });
  } else if (!policy.workingBranch) {
    add({
      check: 'working-branch',
      expected: 'registered',
      actual: 'missing',
      detail:
        `the ${policy.entryKind} entry has no ${branchField(policy)}, so Pantheon never ` +
        `opens a promo/ PR for it: add \`${branchField(policy)}: ${resolvedBranch || '<branch>'}\` ` +
        'in a pantheon-v2 PR'
    });
  } else if (policy.workingBranch === RELEASE_BRANCH) {
    add({
      check: 'working-branch',
      expected: `not ${RELEASE_BRANCH}`,
      actual: RELEASE_BRANCH,
      detail: `${RELEASE_BRANCH} is release-only; work must land on a working branch and be promoted`
    });
  }

  // Open PRs into main: Pantheon's promo/ PR, and leftover promote.yml PRs.
  const pulls = run('gh', [
    'api',
    `repos/${slug}/pulls?state=open&base=${RELEASE_BRANCH}&per_page=100`,
    '--jq',
    '[.[] | {number, head: .head.ref, sha: .head.sha, created_at, url: .html_url, title}]'
  ]);
  let openPrs = [];
  if (pulls.code !== 0) {
    add({
      check: 'promotion-prs',
      expected: 'readable',
      actual: 'probe failed',
      detail: errText(pulls)
    });
  } else {
    try {
      openPrs = JSON.parse(pulls.stdout || '[]');
    } catch {
      add({ check: 'promotion-prs', expected: 'readable', actual: 'unparsable', detail: '' });
    }
  }
  state.openPrsIntoMain = openPrs.map((p) => ({ number: p.number, head: p.head, url: p.url }));
  const promoPrs = openPrs.filter((p) => p.head?.startsWith(PROMOTION_PREFIX));

  // promote.yml's dev -> main PRs are replaced by the promo/<date> PR. A PR
  // from the working branch itself (or, with none registered, from `dev`, the
  // branch promote.yml used) is superseded.
  const legacyHeads = new Set([policy.workingBranch || 'dev']);
  const superseded = openPrs.filter((p) => legacyHeads.has(p.head));
  if (superseded.length) {
    add({
      check: 'superseded-promotion-pr',
      expected: 'none',
      actual: superseded.map((p) => ({
        number: p.number,
        head: p.head,
        url: p.url,
        openDays: daysBetween(p.created_at, now)
      })),
      detail:
        `close: a ${[...legacyHeads][0]} -> ${RELEASE_BRANCH} PR (promote.yml) is superseded by ` +
        `Pantheon's ${PROMOTION_PREFIX}<date> PR`
    });
  }

  if (promoPrs.length > 1) {
    add({
      check: 'promotion-pr',
      expected: 'at most one open',
      actual: promoPrs.map((p) => p.number),
      detail: `close all but the newest; Pantheon keeps one ${PROMOTION_PREFIX} PR per repo`
    });
  }

  // The rest needs a working branch to compare against main.
  const wb = policy.workingBranch;
  if (!wb || wb === RELEASE_BRANCH) return { findings, state };

  const head = run('gh', ['api', `repos/${slug}/branches/${wb}`, '--jq', '.commit.sha']);
  if (head.code !== 0) {
    add(
      is404(head)
        ? {
            check: 'promotion-coverage',
            expected: `branch ${wb} exists`,
            actual: 'missing on GitHub',
            detail: `the registered working_branch ${wb} does not exist, so promotion fails reading it`
          }
        : {
            check: 'promotion-coverage',
            expected: 'readable',
            actual: 'probe failed',
            detail: errText(head)
          }
    );
    return { findings, state };
  }
  const headSha = head.stdout.trim();
  state.workingBranch = wb;
  state.workingBranchHead = headSha;

  const cmp = run('gh', [
    'api',
    `repos/${slug}/compare/${RELEASE_BRANCH}...${wb}`,
    '--jq',
    '{ahead_by, behind_by, oldest: (.commits[0].commit.committer.date // null)}'
  ]);
  if (cmp.code !== 0) {
    add(
      is404(cmp)
        ? {
            check: 'release-branch',
            expected: `${RELEASE_BRANCH} exists`,
            actual: 'missing or unrelated',
            detail: `promotion PRs target ${RELEASE_BRANCH}; it must exist and share history with ${wb}`
          }
        : { check: 'main-lag', expected: 'readable', actual: 'probe failed', detail: errText(cmp) }
    );
    return { findings, state };
  }
  let lag;
  try {
    lag = JSON.parse(cmp.stdout);
  } catch {
    add({ check: 'main-lag', expected: 'readable', actual: 'unparsable', detail: '' });
    return { findings, state };
  }
  const ahead = Number(lag.ahead_by) || 0;
  const oldestDays = ahead && lag.oldest ? daysBetween(lag.oldest, now) : 0;
  state.aheadBy = ahead;
  state.behindBy = Number(lag.behind_by) || 0;
  state.oldestUnpromotedDays = oldestDays;

  if (ahead >= t.lagCommits || (oldestDays ?? 0) >= t.lagDays) {
    add({
      check: 'main-lag',
      expected: `< ${t.lagCommits} commits and < ${t.lagDays} days behind ${wb}`,
      actual: { aheadBy: ahead, oldestUnpromotedDays: oldestDays },
      detail: promoPrs.length
        ? `merge promotion PR #${promoPrs[0].number} (a human step)`
        : `no ${PROMOTION_PREFIX} PR is open; see promotion-pr`
    });
  }

  if (ahead > 0 && promoPrs.length === 0) {
    add({
      check: 'promotion-pr',
      expected: `an open ${PROMOTION_PREFIX}<date> -> ${RELEASE_BRANCH} PR`,
      actual: 'none open',
      detail:
        `${wb} is ${ahead} commit(s) ahead of ${RELEASE_BRANCH}. Pantheon opens the PR after the ` +
        `review closer's next merge into ${wb}; merges made outside the closer are not promoted until then`
    });
  }

  for (const p of promoPrs) {
    const reasons = [];
    if (p.sha && p.sha !== headSha)
      reasons.push(`head ${p.sha.slice(0, 7)} is not ${wb} head ${headSha.slice(0, 7)}`);
    const age = daysBetween(p.created_at, now);
    if (age !== null && age >= t.staleDays) reasons.push(`open ${age} days`);
    if (reasons.length) {
      add({
        check: 'stale-promotion-pr',
        expected: `current with ${wb} and open < ${t.staleDays} days`,
        actual: { number: p.number, url: p.url, reasons },
        detail:
          'merge it (a human step) or, if its head is behind, check the closer log for a failed ' +
          `${PROMOTION_PREFIX} fast-forward`
      });
    }
  }
  return { findings, state };
}
