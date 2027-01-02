// reap --remote: the GitHub half of cleaning up after a merge (PANT-4930).
//
// A branch may be deleted only when its tip is exactly the head commit of a
// merged pull request, which GitHub keeps under refs/pull/<n>/head, or when
// every commit on it is already in the default or working branch. Either way a
// deleted branch can be put back. Every other branch is kept with one
// reason. GitHub's own delete-on-merge setting is not used: it would also
// delete `dev` after a release PR in a repo whose default branch is `main`.
//
// Deletes are conditional: GitHub is given the commit that was checked and
// refuses when the branch has moved since.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';

const LONG_LIVED_NAMES = new Set(
  (
    'head main master trunk dev develop development integration staging stage production prod preview qa uat ' +
    'release stable next beta alpha canary nightly edge gh-pages pages live demo'
  ).split(' ')
);
const VERSION_LINE_RE =
  /^(release|releases|support|stable|maint|maintenance)[/-]v?\d+([.-](\d+|x))*$/i;

/** True for a branch name that outlives its pull requests, whatever their state. Case does not matter. */
export const isLongLived = (name) =>
  LONG_LIVED_NAMES.has(name.toLowerCase()) ||
  VERSION_LINE_RE.test(name) ||
  /^v?\d+(\.(\d+|x))+$/i.test(name);

/** A matcher for `--keep` values: exact names, or globs with `*`. */
export function keepMatcher(values = []) {
  const res = values.filter(Boolean).map(
    (v) =>
      new RegExp(
        `^${v
          .split('*')
          .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('.*')}$`
      )
  );
  return (name) => res.some((re) => re.test(name));
}

export const REMOTE_DEFAULTS = {
  // Hours a merged PR's branch is left alone, for late follow-up pushes.
  mergedHours: 24,
  // Days a branch with no merged PR must go without a push before it may go as `contained`.
  containedDays: 7,
  batch: 25
};

const ZERO = '0'.repeat(40);
const HOUR_MS = 60 * 60 * 1000;
const BIG = { maxBuffer: 256 * 1024 * 1024, timeout: 300000 };
const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

/** One JSON value per line, as `gh api --jq '… | @json'` prints it. Throws on anything else. */
function jsonLines(r, what) {
  if (r.code !== 0) throw new Error(`${what}: ${errText(r) || 'gh failed'}`);
  return r.stdout
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

const PR_JQ =
  '.[] | {number, state, merged: (.merged_at != null), mergedAt: .merged_at, closedAt: .closed_at, ' +
  'url: .html_url, head: .head.ref, sha: .head.sha, headRepo: .head.repo.full_name, base: .base.ref} | @json';

/** Every PR of a repo in `state`, all pages. A failed page throws, so a partial list is never used. */
export function listPulls(run, slug, state = 'all') {
  return jsonLines(
    run(
      'gh',
      ['api', '--paginate', `repos/${slug}/pulls?state=${state}&per_page=100`, '--jq', PR_JQ],
      BIG
    ),
    `pull requests of ${slug}`
  );
}

/**
 * Open PRs that use a branch of `repo` from outside it: a fork's branch can be
 * the head of a PR in the repo it was forked from.
 */
function listUpstreamOpen(run, repo) {
  return [...new Set([repo.parent, repo.source].filter(Boolean))].flatMap((up) =>
    listPulls(run, up, 'open')
      .filter((p) => p.headRepo?.toLowerCase() === repo.slug.toLowerCase())
      .map((p) => ({ ...p, base: null }))
  );
}

export function readRepo(run, slug) {
  const [repo] = jsonLines(
    run('gh', [
      'api',
      `repos/${slug}`,
      '--jq',
      '{id: .node_id, slug: .full_name, default: .default_branch, archived, push: .permissions.push, pages: .has_pages, parent: .parent.full_name, source: .source.full_name} | @json'
    ]),
    `repo ${slug}`
  );
  if (!repo?.id || !repo.default) throw new Error(`repo ${slug}: unexpected answer from GitHub`);
  const branches = jsonLines(
    run(
      'gh',
      [
        'api',
        '--paginate',
        `repos/${slug}/branches?per_page=100`,
        '--jq',
        '.[] | {name, sha: .commit.sha, protected} | @json'
      ],
      BIG
    ),
    `branches of ${slug}`
  );
  let pagesBranch = null;
  if (repo.pages) {
    const [p] = jsonLines(
      run('gh', ['api', `repos/${slug}/pages`, '--jq', '{branch: .source.branch} | @json']),
      `Pages of ${slug}`
    );
    pagesBranch = p?.branch ?? null;
  }
  const pulls = [...listPulls(run, slug), ...listUpstreamOpen(run, repo)];
  return { repo, branches, pagesBranch, pulls };
}

/**
 * Decide one branch. Returns { action, reason, detail, pr }. Reasons to keep:
 * default, long-lived, protected, pages, pr-open, base-of-open-pr, integration, no-pr,
 * closed-unmerged, moved-since-merge, reused, base-gone, merged-recently.
 */
export function decideBranch(
  branch,
  { repo, pagesBranch, pulls, names, keep, now, mergedHours = REMOTE_DEFAULTS.mergedHours }
) {
  const kept = (reason, detail, pr = null) => ({ action: 'keep', reason, detail, pr });
  const { name, sha } = branch;
  if (name === repo.default) return kept('default', 'default branch');
  if (isLongLived(name) || keep(name)) return kept('long-lived', 'kept by name');
  if (branch.protected) return kept('protected', 'protected on GitHub');
  if (name === pagesBranch) return kept('pages', 'GitHub Pages is served from it');

  // An open PR keeps its branch even when GitHub no longer names the head repo.
  const open = pulls.filter((p) => p.state === 'open');
  const openHead = open.find((p) => p.head === name);
  if (openHead) return kept('pr-open', openHead.url, openHead);
  const openBase = open.find((p) => p.base === name);
  if (openBase) return kept('base-of-open-pr', openBase.url, openBase);

  const into = pulls.filter((p) => p.merged && p.base === name).length;
  if (into > 1) return kept('integration', `${into} pull requests were merged into it`);

  const own = pulls.filter(
    (p) => p.head === name && p.headRepo?.toLowerCase() === repo.slug.toLowerCase()
  );
  if (!own.length) return kept('no-pr', 'no pull request from this branch');
  const merged = own.filter((p) => p.merged);
  if (!merged.length) return kept('closed-unmerged', own[0].url, own[0]);
  const exact = merged.find((p) => p.sha === sha);
  if (!exact) {
    return kept('moved-since-merge', `has commits that ${merged[0].url} did not merge`, merged[0]);
  }
  if (merged.some((p) => p.sha !== sha)) {
    return kept('reused', `${merged.length} merged pull requests from this branch`, exact);
  }
  // Merged into a feature branch that vanished without a merge of its own: the
  // work may have reached nothing.
  const baseMerged = pulls.some(
    (p) =>
      p.merged &&
      p.head === exact.base &&
      p.headRepo?.toLowerCase() === repo.slug.toLowerCase() &&
      Date.parse(p.mergedAt) >= Date.parse(exact.mergedAt)
  );
  if (!names.has(exact.base) && !baseMerged) {
    return kept(
      'base-gone',
      `merged into ${exact.base}, which is gone and was not merged after it`,
      exact
    );
  }
  if (!(now - Date.parse(exact.mergedAt) >= mergedHours * HOUR_MS)) {
    return kept('merged-recently', `merged ${exact.mergedAt}`, exact);
  }
  return { action: 'remove', reason: 'merged', detail: exact.url, pr: exact };
}

/**
 * The plan for a list of fleet repos ({ slug, fleet, workingBranch }). Reads
 * only. A repo that can't be read in full gets an `error` and no branches.
 */
export function planRemoteReap({
  repos,
  run = defaultRun,
  now = Date.now(),
  mergedHours = REMOTE_DEFAULTS.mergedHours,
  keep = []
}) {
  const results = [];
  for (const r of repos) {
    const row = { slug: r.slug, mode: r.fleet || 'managed', branches: [] };
    results.push(row);
    if (row.mode === 'exclude') {
      row.skipped = 'excluded in the registry';
      continue;
    }
    try {
      const data = readRepo(run, r.slug);
      if (data.repo.archived) {
        row.skipped = 'archived on GitHub';
        continue;
      }
      row.repoId = data.repo.id;
      row.canPush = data.repo.push === true;
      row.upstream = { slug: data.repo.slug, parent: data.repo.parent, source: data.repo.source };
      const ctx = {
        ...data,
        names: new Set(data.branches.map((b) => b.name)),
        keep: keepMatcher([...keep, r.workingBranch]),
        now,
        mergedHours
      };
      const decided = data.branches.map((b) => [b, decideBranch(b, ctx)]);
      const lines = [data.repo.default, r.workingBranch, 'dev'].filter((n) => ctx.names.has(n));
      const contained = findContained(run, r.slug, [...new Set(lines)], decided, now);
      row.branches = decided.map(([b, was]) => {
        const into = contained.get(b.name);
        const d = into
          ? {
              action: 'remove',
              reason: 'contained',
              detail: `every commit is in ${into}`,
              pr: was.pr
            }
          : was;
        return {
          name: b.name,
          sha: b.sha,
          ...d,
          pr: d.pr ? { number: d.pr.number, url: d.pr.url } : null
        };
      });
    } catch (e) {
      row.error = e.message;
      row.branches = [];
    }
  }
  return {
    generatedAt: new Date(now).toISOString(),
    settings: { mergedHours, keep },
    repos: results,
    totals: remoteTotals(results)
  };
}

/**
 * Of the branches kept only for want of a merged PR, those whose every commit
 * is already in one of `lines` and that nobody pushed for containedDays. The
 * push date comes from GitHub's activity list: a branch cut today from an old
 * commit is new. Without a date it stays. Returns Map(branch -> line).
 */
function findContained(run, slug, lines, decided, now) {
  const ask = decided.filter(([, d]) =>
    ['no-pr', 'closed-unmerged', 'moved-since-merge', 'base-gone'].includes(d.reason)
  );
  const found = new Map();
  const [owner, name] = slug.split('/');
  for (const line of lines) {
    const left = ask.filter(([b]) => !found.has(b.name));
    for (let i = 0; i < left.length; i += 40) {
      const part = left.slice(i, i + 40);
      const vars = part.map((_, n) => `$b${n}: String!`).join(', ');
      const fields = part.map(
        (_, n) => `c${n}: compare(headRef: $b${n}) { aheadBy headTarget { oid } }`
      );
      const query = `query($o: String!, $n: String!, $l: String!, ${vars}) { repository(owner: $o, name: $n) { ref(qualifiedName: $l) { ${fields.join(' ')} } } }`;
      const variables = { o: owner, n: name, l: `refs/heads/${line}` };
      part.forEach(([b], n) => (variables[`b${n}`] = `refs/heads/${b.name}`));
      const r = run('gh', ['api', 'graphql', '--input', '-'], {
        input: JSON.stringify({ query, variables })
      });
      let ref = null;
      try {
        ref = JSON.parse(r.stdout).data?.repository?.ref;
      } catch {
        // No answer: these branches stay kept.
      }
      part.forEach(([b], n) => {
        const c = ref?.[`c${n}`];
        if (c?.aheadBy !== 0 || c.headTarget?.oid !== b.sha) return;
        if (pushedBefore(run, slug, b.name, now - REMOTE_DEFAULTS.containedDays * 24 * HOUR_MS)) {
          found.set(b.name, line);
        }
      });
    }
  }
  return found;
}

function pushedBefore(run, slug, branch, cutoff) {
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  const r = run('gh', [
    'api',
    `repos/${slug}/activity?ref=${ref}&per_page=1`,
    '--jq',
    '.[0].timestamp'
  ]);
  return r.code === 0 && Date.parse(r.stdout.trim()) <= cutoff;
}

function remoteTotals(repos) {
  const reasons = {};
  let remove = 0;
  let branches = 0;
  for (const r of repos) {
    for (const b of r.branches) {
      branches++;
      if (b.action === 'remove') remove++;
      else reasons[b.reason] = (reasons[b.reason] || 0) + 1;
    }
  }
  return { branches, remove, kept: reasons, errors: repos.filter((r) => r.error).length };
}

const MUTATION =
  'mutation($input: UpdateRefsInput!) { updateRefs(input: $input) { clientMutationId } }';

/** Delete branches in one all-or-nothing call; GitHub refuses if any has moved off its `sha`. */
export function deleteRefs(run, repoId, branches) {
  const body = {
    query: MUTATION,
    variables: {
      input: {
        repositoryId: repoId,
        refUpdates: branches.map((b) => ({
          name: `refs/heads/${b.name}`,
          beforeOid: b.sha,
          afterOid: ZERO
        }))
      }
    }
  };
  const r = run('gh', ['api', 'graphql', '--input', '-'], { input: JSON.stringify(body) });
  if (r.code !== 0) return { ok: false, error: errText(r) };
  try {
    const doc = JSON.parse(r.stdout);
    if (doc.errors?.length) return { ok: false, error: doc.errors[0].message };
    return { ok: Boolean(doc.data?.updateRefs), error: 'GitHub did not confirm the delete' };
  } catch {
    return { ok: false, error: 'GitHub answered with something that is not JSON' };
  }
}

/** The command that puts a deleted branch back. */
export const restoreCommand = (slug, b) =>
  `gh api repos/${slug}/git/refs -f ref=refs/heads/${b.name} -f sha=${b.sha}`;

/**
 * Carry out a remote plan on `managed` repos. Before each repo the open PRs are
 * read again, and every branch is written to `logPath` before it is deleted.
 * Sets `result` ('deleted' | 'kept' | 'failed') on each planned branch.
 */
export function applyRemoteReap(
  plan,
  { run = defaultRun, logPath, batch = REMOTE_DEFAULTS.batch } = {}
) {
  if (!logPath) throw new Error('applyRemoteReap needs a log path');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = (row) =>
    fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
  const done = { deleted: 0, kept: 0, failed: 0 };
  const settle = (slug, b, result, why) => {
    b.result = result;
    if (why) b.why = why;
    done[result]++;
    log({ slug, branch: b.name, sha: b.sha, pr: b.pr?.number, result, ...(why ? { why } : {}) });
  };

  for (const r of plan.repos) {
    const todo = r.branches.filter((b) => b.action === 'remove');
    if (!todo.length) continue;
    if (r.mode !== 'managed' || !r.canPush) {
      const why = r.canPush ? `repo is ${r.mode}` : 'no push access';
      for (const b of todo) settle(r.slug, b, 'kept', why);
      continue;
    }
    let busy;
    try {
      const open = [...listPulls(run, r.slug, 'open'), ...listUpstreamOpen(run, r.upstream)];
      busy = new Set(open.flatMap((p) => [p.head, p.base]));
    } catch (e) {
      for (const b of todo) settle(r.slug, b, 'failed', e.message);
      continue;
    }
    const go = [];
    for (const b of todo) {
      if (busy.has(b.name)) settle(r.slug, b, 'kept', 'a pull request opened since the check');
      else go.push(b);
    }
    for (let i = 0; i < go.length; i += batch) {
      const part = go.slice(i, i + batch);
      for (const b of part) {
        log({
          slug: r.slug,
          branch: b.name,
          sha: b.sha,
          pr: b.pr?.number,
          result: 'deleting',
          restore: restoreCommand(r.slug, b)
        });
      }
      if (deleteRefs(run, r.repoId, part).ok) {
        for (const b of part) settle(r.slug, b, 'deleted');
        continue;
      }
      // One moved or vanished branch fails its whole batch: go one at a time.
      for (const b of part) {
        const one = deleteRefs(run, r.repoId, [b]);
        settle(r.slug, b, one.ok ? 'deleted' : 'failed', one.ok ? undefined : one.error);
      }
    }
  }
  plan.applied = { ...done, log: logPath };
  return plan;
}

/** The remote plan, or what was done, as text. */
export function formatRemoteReap(plan) {
  const t = plan.totals;
  const lines = [
    plan.applied
      ? `vulcan reap --remote --apply — ${plan.generatedAt}`
      : `vulcan reap --remote (report only, nothing deleted) — ${plan.generatedAt}`,
    ''
  ];
  for (const r of plan.repos) {
    if (r.skipped || r.error) {
      lines.push(`${r.slug}: ${r.error ? `ERROR ${r.error}` : r.skipped}`);
      continue;
    }
    const n = (f) => r.branches.filter(f).length;
    const kept = {};
    for (const b of r.branches) if (b.action === 'keep') kept[b.reason] = (kept[b.reason] || 0) + 1;
    const why = Object.entries(kept).map(([k, v]) => `${k} ${v}`);
    const act = plan.applied
      ? `deleted ${n((b) => b.result === 'deleted')} of ${n((b) => b.action === 'remove')}`
      : `${n((b) => b.action === 'remove')} to delete`;
    lines.push(
      `${r.slug}${r.mode === 'managed' ? '' : ` (${r.mode})`}: ${r.branches.length} branches, ${act}; kept: ${why.join(', ') || 'none'}`
    );
    for (const b of r.branches) {
      const what = b.result || (b.action === 'remove' ? 'delete' : 'keep');
      lines.push(`  ${what} ${b.name} (${b.reason}): ${b.why || b.detail}`);
    }
  }
  lines.push(
    '',
    `${t.branches} branches, ${t.remove} merged or contained and deletable, ${t.errors} repos unread`
  );
  if (plan.applied) {
    const a = plan.applied;
    lines.push(`deleted ${a.deleted}, kept ${a.kept}, failed ${a.failed}`, `restore log: ${a.log}`);
  }
  return lines.join('\n');
}
