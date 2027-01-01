// vulcan branches: the branches that never got a pull request (PANT-4965).
//
// `reap --remote` deletes what is merged. This lists the rest: every branch
// older than --min-days with no open pull request, with its size, its ticket
// and the share of its added lines that the main line already has. The list
// goes on one ticket per repo, and a branch named after a ticket is named on
// that ticket too, so no unfinished run is forgotten.
//
// Nothing here deletes unread work. A branch goes only after a reviewer's
// verdict whose proof Vulcan checks again itself, after a backup tag is read
// back from GitHub, and then only by a delete that GitHub refuses if the
// branch has moved since the check.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { profileArgs, workspaceIdArgs } from './multica-workspace.mjs';
import { readRepo, decideBranch, keepMatcher, deleteRefs, restoreCommand } from './reap-remote.mjs';

export const BRANCH_DEFAULTS = {
  // Days since the tip commit before a branch is listed.
  minDays: 7,
  // Days since the tip commit before a ticket-named branch is named on its ticket.
  noteDays: 1,
  // Changed files read per branch to measure the share on the main line.
  maxFiles: 60
};

export const BRANCH_TICKET_METADATA_KEY = 'vulcan_branch_review';

const DAY_MS = 24 * 60 * 60 * 1000;
const BIG = { maxBuffer: 256 * 1024 * 1024, timeout: 300000 };
const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

// Reasons decideBranch gives for a branch that is in use or meant to stay.
const NOT_LISTED = new Set([
  'default',
  'long-lived',
  'protected',
  'pages',
  'pr-open',
  'base-of-open-pr',
  'integration'
]);

/** The ticket a branch name carries (`pant-123-fix` -> `PANT-123`), or null. */
export function ticketOf(name) {
  const m = /(?:^|[/_-])([a-z][a-z0-9]{0,9})-(\d{1,6})(?=$|[/_-])/i.exec(name);
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
}

// A line too short or without a letter or digit (`}`, `);`, `---`) is on every
// main line already and says nothing about whether the work landed.
const meaningful = (line) => line.length >= 4 && /[A-Za-z0-9]/.test(line);

/** The added lines of a unified diff patch, trimmed, meaningful ones only. */
export function addedLines(patch = '') {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1).trim())
    .filter(meaningful);
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

/** The main line's copy of a file as a set of trimmed lines; empty when it has none. */
function mainLineFile(run, slug, line, file, cache) {
  if (cache.has(file)) return cache.get(file);
  const r = run(
    'gh',
    [
      'api',
      '-H',
      'Accept: application/vnd.github.raw',
      `repos/${slug}/contents/${encodePath(file)}?ref=${encodeURIComponent(line)}`
    ],
    BIG
  );
  let lines;
  if (r.code === 0) lines = new Set(r.stdout.split('\n').map((l) => l.trim()));
  else if (/404|Not Found/i.test(errText(r))) lines = new Set();
  else lines = null; // unread: the file counts as unmeasured
  cache.set(file, lines);
  return lines;
}

/**
 * Size of a branch against the main line, and the share of its added lines
 * the main line already has. `share` is null when nothing could be measured.
 */
export function measureBranch(
  run,
  slug,
  line,
  sha,
  { cache = new Map(), maxFiles = BRANCH_DEFAULTS.maxFiles } = {}
) {
  const r = run(
    'gh',
    [
      'api',
      `repos/${slug}/compare/${encodeURIComponent(line)}...${sha}`,
      '--jq',
      '{ahead: .ahead_by, behind: .behind_by, files: [.files[]? | {name: .filename, status, additions, deletions, patch}]} | @json'
    ],
    BIG
  );
  if (r.code !== 0) throw new Error(`compare ${line}...${sha.slice(0, 7)}: ${errText(r)}`);
  const c = JSON.parse(r.stdout.trim());
  const files = c.files || [];
  let added = 0;
  let found = 0;
  let unmeasured = 0;
  let read = 0;
  for (const f of files) {
    if (!f.additions) continue;
    if (f.patch === undefined || f.patch === null || read >= maxFiles) {
      unmeasured++;
      continue;
    }
    const lines = addedLines(f.patch);
    if (!lines.length) continue;
    read++;
    const main = f.status === 'added' ? new Set() : mainLineFile(run, slug, line, f.name, cache);
    if (!main) {
      unmeasured++;
      continue;
    }
    added += lines.length;
    found += lines.filter((l) => main.has(l)).length;
  }
  return {
    ahead: c.ahead,
    behind: c.behind,
    files: files.length,
    filesTruncated: files.length >= 300,
    fileNames: files.map((f) => f.name),
    additions: files.reduce((s, f) => s + (f.additions || 0), 0),
    deletions: files.reduce((s, f) => s + (f.deletions || 0), 0),
    linesChecked: added,
    linesOnMain: found,
    share: added ? found / added : null,
    unmeasured
  };
}

function tipDate(run, slug, sha) {
  const r = run('gh', ['api', `repos/${slug}/commits/${sha}`, '--jq', '.commit.committer.date']);
  if (r.code !== 0) throw new Error(`commit ${sha.slice(0, 7)}: ${errText(r)}`);
  const t = Date.parse(r.stdout.trim());
  if (!Number.isFinite(t)) throw new Error(`commit ${sha.slice(0, 7)}: no date`);
  return t;
}

/** The branch work is meant to land on: the working branch, else `dev`, else the default. */
export function mainLineOf(repo, names, workingBranch) {
  return [workingBranch, 'dev', repo.default].find((n) => n && names.has(n)) || repo.default;
}

/**
 * The list for fleet repos ({ slug, fleet, workingBranch }). Reads only.
 * Branches younger than minDays go to `recent`, unmeasured. A repo that can't
 * be read gets an `error`; one branch that can't be measured gets its own.
 */
export function planBranches({
  repos,
  run = defaultRun,
  now = Date.now(),
  minDays = BRANCH_DEFAULTS.minDays,
  maxFiles = BRANCH_DEFAULTS.maxFiles,
  keep = []
}) {
  const results = [];
  for (const r of repos) {
    const row = { slug: r.slug, mode: r.fleet || 'managed', branches: [], recent: [] };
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
      const names = new Set(data.branches.map((b) => b.name));
      const line = mainLineOf(data.repo, names, r.workingBranch);
      Object.assign(row, { repoId: data.repo.id, canPush: data.repo.push === true, line });
      const ctx = { ...data, names, keep: keepMatcher([...keep, r.workingBranch]), now };
      const cache = new Map();
      for (const b of data.branches) {
        const d = decideBranch(b, ctx);
        if (NOT_LISTED.has(d.reason)) continue;
        const entry = {
          name: b.name,
          sha: b.sha,
          state: d.reason,
          pr: d.pr ? { number: d.pr.number, url: d.pr.url } : null,
          ticket: ticketOf(b.name)
        };
        try {
          const at = tipDate(run, r.slug, b.sha);
          entry.lastCommit = new Date(at).toISOString();
          entry.ageDays = Math.floor((now - at) / DAY_MS);
          if (now - at < minDays * DAY_MS) {
            row.recent.push(entry);
            continue;
          }
          Object.assign(entry, measureBranch(run, r.slug, line, b.sha, { cache, maxFiles }));
          delete entry.fileNames;
        } catch (e) {
          entry.error = e.message;
        }
        row.branches.push(entry);
      }
      row.branches.sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0));
    } catch (e) {
      row.error = e.message;
      row.branches = [];
      row.recent = [];
    }
  }
  const all = results.flatMap((x) => x.branches);
  return {
    generatedAt: new Date(now).toISOString(),
    settings: { minDays, keep },
    repos: results,
    totals: {
      branches: all.length,
      onMainLine: all.filter((b) => b.ahead === 0 || b.share === 1).length,
      withTicket: all.filter((b) => b.ticket).length,
      recent: results.reduce((s, x) => s + x.recent.length, 0),
      errors: results.filter((x) => x.error).length
    }
  };
}

const pct = (b) =>
  b.ahead === 0
    ? '100% (no commits of its own)'
    : b.share === null
      ? 'n/a'
      : `${Math.round(b.share * 100)}%`;

function branchRow(b) {
  if (b.error)
    return `| \`${b.name}\` | ${b.ticket || ''} | ${b.lastCommit?.slice(0, 10) || '?'} | error: ${b.error} | | | | ${b.state} |`;
  return (
    `| \`${b.name}\` | ${b.ticket || ''} | ${b.lastCommit.slice(0, 10)} | ${b.ahead} | ` +
    `${b.files}${b.filesTruncated ? '+' : ''} | +${b.additions} −${b.deletions} | ${pct(b)}` +
    `${b.unmeasured ? ` (${b.unmeasured} files unread)` : ''} | ${b.state}${b.pr ? ` ${b.pr.url}` : ''} |`
  );
}

export function branchTicketTitle(row) {
  return `Unmerged branches: ${row.slug} has branches with no pull request`;
}

export function branchTicketDescription(row, generatedAt) {
  const lines = [
    `target_repo: ${row.slug}`,
    `base_branch: ${row.line}`,
    '',
    `## Branches with no open pull request, ${row.branches.length} (${generatedAt.slice(0, 10)})`,
    ''
  ];
  if (!row.branches.length) lines.push('None left. This ticket can be closed.');
  else {
    lines.push(
      `"On ${row.line}" is the share of the branch's added lines that ${row.line} already has.`,
      '',
      '| Branch | Ticket | Last commit | Commits ahead | Files | Lines | On main line | State |',
      '|---|---|---|---|---|---|---|---|',
      ...row.branches.map(branchRow)
    );
  }
  lines.push(
    '',
    '## How each branch is settled',
    '',
    'Read the branch. Then either open a pull request for it, or write a verdict. Nobody deletes unread work.',
    '',
    'A verdict to delete names the branch, the commit you read, who you are, and a proof:',
    '',
    '```yaml',
    `- repo: ${row.slug}`,
    '  branch: <name>',
    '  sha: <the full commit you read>',
    '  verdict: delete',
    '  reviewer: <your name>',
    '  proof:',
    '    kind: contained        # every commit is already on the main line',
    '    # kind: lines-on-main  # every added line is already on the main line',
    '    # kind: merged-pr      # a merged pull request carried the same files',
    '    # pr: 123',
    '```',
    '',
    `Then \`vulcan branches --repos ${row.slug} --apply --verdicts <file>\` checks each proof again, tags the commit as ` +
      '`archive/<branch>` on GitHub and reads the tag back, and deletes the branch only if it has not moved. ' +
      'A proof that does not check out keeps the branch.',
    '',
    'Filed by `vulcan branches --file-tickets`. Each daily run replaces the list above.'
  );
  return lines.join('\n');
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(String(text || '').trim() || 'null') };
  } catch {
    return { ok: false };
  }
}

const isClosedTicket = (i) =>
  ['done', 'cancelled'].includes(i?.status) ||
  ['done', 'closed', 'cancelled'].includes(i?.status_category);

function findBranchTicket(run, slug, { workspaceId, profile }) {
  const r = run('multica', [
    'issue',
    'list',
    ...workspaceIdArgs(workspaceId),
    '--metadata',
    `${BRANCH_TICKET_METADATA_KEY}=${slug}`,
    '--limit',
    '20',
    '--output',
    'json',
    '--fields',
    'id,identifier,status,status_category,metadata',
    ...profileArgs(profile)
  ]);
  if (r.code !== 0) return { ok: false, error: `multica issue list failed: ${errText(r)}` };
  const parsed = parseJson(r.stdout);
  if (!parsed.ok) return { ok: false, error: 'multica issue list returned invalid JSON' };
  const rows = Array.isArray(parsed.value) ? parsed.value : parsed.value?.issues || [];
  const hit = rows.find(
    (i) => i && i.metadata?.[BRANCH_TICKET_METADATA_KEY] === slug && !isClosedTicket(i)
  );
  return { ok: true, issue: hit || null };
}

/**
 * One open ticket per repo with listed branches. An open ticket gets the new
 * list as its description, also when the list has gone empty; no ticket is
 * filed for a repo with nothing listed.
 */
export function fileBranchTickets(
  run,
  plan,
  { workspaceId, profile, projectId, status = 'backlog' } = {}
) {
  const out = { ok: true, created: [], updated: [], errors: [] };
  for (const row of plan.repos) {
    if (row.skipped || row.error) continue;
    const found = findBranchTicket(run, row.slug, { workspaceId, profile });
    if (!found.ok) {
      out.errors.push({ slug: row.slug, error: found.error });
      continue;
    }
    const body = branchTicketDescription(row, plan.generatedAt);
    if (found.issue) {
      const u = run(
        'multica',
        [
          'issue',
          'update',
          found.issue.id,
          '--description-stdin',
          '--output',
          'json',
          ...profileArgs(profile)
        ],
        { input: body }
      );
      if (u.code !== 0)
        out.errors.push({
          slug: row.slug,
          error: `update ${found.issue.identifier}: ${errText(u)}`
        });
      else
        out.updated.push({
          slug: row.slug,
          id: found.issue.id,
          identifier: found.issue.identifier
        });
      continue;
    }
    if (!row.branches.length) continue;
    const c = run(
      'multica',
      [
        'issue',
        'create',
        ...workspaceIdArgs(workspaceId),
        '--title',
        branchTicketTitle(row),
        '--description-stdin',
        '--status',
        status,
        ...(projectId ? ['--project', projectId] : []),
        '--output',
        'json',
        ...profileArgs(profile)
      ],
      { input: body }
    );
    const parsed = c.code === 0 ? parseJson(c.stdout) : { ok: false };
    const issue = parsed.ok ? parsed.value?.issue || parsed.value : null;
    if (!issue?.id) {
      out.errors.push({
        slug: row.slug,
        error: `multica issue create failed: ${errText(c) || 'no issue id'}`
      });
      continue;
    }
    const ref = { slug: row.slug, id: issue.id, identifier: issue.identifier };
    out.created.push(ref);
    const m = run('multica', [
      'issue',
      'metadata',
      'set',
      issue.id,
      ...workspaceIdArgs(workspaceId),
      '--key',
      BRANCH_TICKET_METADATA_KEY,
      '--value',
      row.slug,
      '--type',
      'string',
      ...profileArgs(profile)
    ]);
    if (m.code !== 0) {
      // Untagged, the next run can't find it and would file a second one: stop.
      out.errors.push({
        slug: row.slug,
        error: `filed ${issue.identifier || issue.id} but could not tag it (${BRANCH_TICKET_METADATA_KEY}): ${errText(m)}; tag it before re-running`
      });
      break;
    }
  }
  out.ok = out.errors.length === 0;
  return out;
}

/**
 * Name each ticket-named branch with no open pull request on its own ticket,
 * once: a run that ended without a pull request (a provider error, a
 * checkpoint) must not leave its work where nobody looks. A ticket this
 * Multica login can't find is reported as unknown, not as an error.
 */
export function noteOwnTickets(run, plan, { profile, noteDays = BRANCH_DEFAULTS.noteDays } = {}) {
  const out = { ok: true, noted: [], already: [], unknown: [], errors: [] };
  for (const row of plan.repos) {
    const due = [...row.branches, ...row.recent].filter(
      (b) => b.ticket && (b.ageDays ?? 0) >= noteDays
    );
    for (const b of due) {
      const ref = { slug: row.slug, branch: b.name, ticket: b.ticket };
      const g = run('multica', [
        'issue',
        'get',
        b.ticket,
        '--output',
        'json',
        ...profileArgs(profile)
      ]);
      const issue = g.code === 0 ? parseJson(g.stdout).value : null;
      if (!issue?.id) {
        out.unknown.push(ref);
        continue;
      }
      const l = run(
        'multica',
        ['issue', 'comment', 'list', issue.id, '--output', 'json', ...profileArgs(profile)],
        BIG
      );
      const parsed = l.code === 0 ? parseJson(l.stdout) : { ok: false };
      if (!parsed.ok) {
        out.errors.push({
          ...ref,
          error: `comments of ${b.ticket}: ${errText(l) || 'invalid JSON'}`
        });
        continue;
      }
      const comments = Array.isArray(parsed.value) ? parsed.value : parsed.value?.comments || [];
      const texts = [issue.description || '', ...comments.map((x) => x?.content || x?.body || '')];
      if (texts.some((t) => t.includes(b.name))) {
        out.already.push(ref);
        continue;
      }
      const body =
        `Branch \`${b.name}\` in ${row.slug} has no pull request (last commit ${b.lastCommit?.slice(0, 10) || 'unknown'}` +
        `${b.ahead !== undefined ? `, ${b.ahead} commits ahead of ${row.line}` : ''}). ` +
        "Open a pull request for it or settle it on the repo's branch review ticket.\n\n" +
        'Posted by `vulcan branches --note-tickets`.';
      const c = run(
        'multica',
        [
          'issue',
          'comment',
          'add',
          issue.id,
          '--content-stdin',
          '--output',
          'json',
          ...profileArgs(profile)
        ],
        { input: body }
      );
      if (c.code !== 0) out.errors.push({ ...ref, error: `comment on ${b.ticket}: ${errText(c)}` });
      else out.noted.push(ref);
    }
  }
  out.ok = out.errors.length === 0;
  return out;
}

/** Verdicts from a YAML or JSON file: a list, or `{ verdicts: [...] }`. */
export function readVerdicts(file) {
  const doc = yaml.load(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(doc) ? doc : doc?.verdicts;
  if (!Array.isArray(list)) throw new Error(`${file}: expected a list of verdicts`);
  return list;
}

const FULL_SHA = /^[0-9a-f]{40}$/;

/** Check a verdict's proof against GitHub now. Returns null when it holds, else why not. */
function checkProof(run, slug, line, v, data) {
  const kind = v.proof?.kind;
  if (kind === 'contained' || kind === 'lines-on-main') {
    const m = measureBranch(run, slug, line, v.sha, {
      maxFiles: kind === 'contained' ? 0 : Infinity
    });
    if (m.ahead === 0) return null;
    if (m.filesTruncated) return 'more changed files than GitHub lists (300)';
    if (kind === 'contained') return `${m.ahead} commits are not on ${line}`;
    if (m.unmeasured) return `${m.unmeasured} changed files could not be read`;
    if (m.share !== 1) {
      return `${m.linesChecked - m.linesOnMain} of ${m.linesChecked} added lines are not on ${line}`;
    }
    return null;
  }
  if (kind === 'merged-pr') {
    const n = Number(v.proof.pr);
    const p = data.pulls.find(
      (x) => x.number === n && x.headRepo?.toLowerCase() === slug.toLowerCase()
    );
    if (!p) return `pull request ${v.proof.pr} is not in ${slug}`;
    if (!p.merged) return `pull request ${n} is not merged`;
    const lines = new Set([line, data.repo.default]);
    if (!lines.has(p.base)) return `pull request ${n} was merged into ${p.base}, not the main line`;
    const m = measureBranch(run, slug, line, v.sha, { maxFiles: 0 });
    if (m.filesTruncated) return 'more changed files than GitHub lists (300)';
    const mine = m.fileNames;
    const r = run(
      'gh',
      ['api', '--paginate', `repos/${slug}/pulls/${n}/files?per_page=100`, '--jq', '.[].filename'],
      BIG
    );
    if (r.code !== 0) return `files of pull request ${n}: ${errText(r)}`;
    const theirs = new Set(r.stdout.split('\n').filter(Boolean));
    const missing = mine.filter((f) => !theirs.has(f));
    if (missing.length) return `pull request ${n} did not change ${missing.slice(0, 3).join(', ')}`;
    return null;
  }
  return 'no proof: kind must be contained, lines-on-main or merged-pr';
}

/** Tag the commit as archive/<branch> (or archive/<branch>-<sha7> when taken) and read it back. */
function backup(run, slug, b) {
  const tryTag = (tag) => {
    const read = () =>
      run('gh', ['api', `repos/${slug}/git/ref/tags/${encodePath(tag)}`, '--jq', '.object.sha']);
    const before = read();
    if (before.code === 0 && before.stdout.trim() === b.sha) return { ok: true, tag };
    if (before.code === 0) return { ok: false, taken: true };
    const c = run('gh', [
      'api',
      '-X',
      'POST',
      `repos/${slug}/git/refs`,
      '-f',
      `ref=refs/tags/${tag}`,
      '-f',
      `sha=${b.sha}`
    ]);
    if (c.code !== 0) return { ok: false, error: `tag ${tag}: ${errText(c)}` };
    const after = read();
    if (after.code !== 0 || after.stdout.trim() !== b.sha)
      return { ok: false, error: `tag ${tag} did not read back` };
    return { ok: true, tag };
  };
  const first = tryTag(`archive/${b.name}`);
  if (!first.taken) return first;
  const second = tryTag(`archive/${b.name}-${b.sha.slice(0, 7)}`);
  return second.taken
    ? { ok: false, error: 'both archive tag names are taken by other commits' }
    : second;
}

/**
 * Carry out reviewers' verdicts. `repos` is the fleet list, so audit-only and
 * excluded repos are never changed. Each branch is settled as 'deleted',
 * 'kept' (with why) or 'failed'; every step is appended to `logPath`, the
 * delete line with the command that restores the branch.
 */
export function applyVerdicts({ verdicts, repos, run = defaultRun, logPath, now = Date.now() }) {
  if (!logPath) throw new Error('applyVerdicts needs a log path');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const log = (row) =>
    fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`);
  const results = [];
  const settle = (v, result, why, extra = {}) => {
    const row = {
      repo: v.repo,
      branch: v.branch,
      sha: v.sha,
      result,
      ...(why ? { why } : {}),
      ...extra
    };
    results.push(row);
    log(row);
  };
  const bySlug = new Map(repos.map((r) => [r.slug.toLowerCase(), r]));
  const groups = new Map();
  for (const v of verdicts) {
    if (v?.verdict !== 'delete') {
      settle(v || {}, 'kept', `verdict is ${v?.verdict ?? 'missing'}, not delete`);
      continue;
    }
    const key = String(v.repo || '').toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  }
  for (const [key, list] of groups) {
    const fleet = bySlug.get(key);
    if (!fleet || (fleet.fleet || 'managed') !== 'managed') {
      for (const v of list)
        settle(v, 'kept', fleet ? `repo is ${fleet.fleet}` : 'repo is not in the fleet list');
      continue;
    }
    let data;
    try {
      data = readRepo(run, fleet.slug);
    } catch (e) {
      for (const v of list) settle(v, 'failed', e.message);
      continue;
    }
    if (data.repo.archived || data.repo.push !== true) {
      for (const v of list)
        settle(v, 'kept', data.repo.archived ? 'archived on GitHub' : 'no push access');
      continue;
    }
    const names = new Set(data.branches.map((b) => b.name));
    const line = mainLineOf(data.repo, names, fleet.workingBranch);
    const ctx = { ...data, names, keep: keepMatcher([fleet.workingBranch]), now };
    const gone = new Set();
    for (const v of list) {
      const b = data.branches.find((x) => x.name === v.branch && !gone.has(x.name));
      if (!String(v.reviewer || '').trim()) {
        settle(v, 'kept', 'no reviewer named');
        continue;
      }
      if (!FULL_SHA.test(String(v.sha || ''))) {
        settle(v, 'kept', 'sha must be the full 40-character commit');
        continue;
      }
      if (!b) {
        settle(v, 'kept', 'no such branch on GitHub');
        continue;
      }
      if (b.sha !== v.sha) {
        settle(v, 'kept', `moved since the review: now ${b.sha.slice(0, 7)}`);
        continue;
      }
      const d = decideBranch(b, ctx);
      if (NOT_LISTED.has(d.reason)) {
        settle(v, 'kept', `${d.reason}: ${d.detail}`);
        continue;
      }
      let why;
      try {
        why = checkProof(run, fleet.slug, line, v, data);
      } catch (e) {
        settle(v, 'failed', `proof: ${e.message}`);
        continue;
      }
      if (why) {
        settle(v, 'kept', `proof does not check out: ${why}`);
        continue;
      }
      const bk = backup(run, fleet.slug, b);
      if (!bk.ok) {
        settle(v, 'failed', `backup: ${bk.error}`);
        continue;
      }
      log({
        repo: fleet.slug,
        branch: b.name,
        sha: b.sha,
        result: 'deleting',
        backup: bk.tag,
        restore: restoreCommand(fleet.slug, b)
      });
      const del = deleteRefs(run, data.repo.id, [b]);
      if (!del.ok) {
        settle(v, 'failed', del.error, { backup: bk.tag });
        continue;
      }
      gone.add(b.name);
      settle(v, 'deleted', null, { backup: bk.tag, proof: v.proof.kind, reviewer: v.reviewer });
    }
  }
  const count = (k) => results.filter((x) => x.result === k).length;
  return {
    results,
    deleted: count('deleted'),
    kept: count('kept'),
    failed: count('failed'),
    log: logPath
  };
}

/** The list, tickets, notes and verdicts as text. */
export function formatBranches(plan) {
  const t = plan.totals;
  const lines = [
    `vulcan branches (older than ${plan.settings.minDays} days, no open pull request) — ${plan.generatedAt}`,
    ''
  ];
  for (const r of plan.repos) {
    if (r.skipped || r.error) {
      lines.push(`${r.slug}: ${r.error ? `ERROR ${r.error}` : r.skipped}`);
      continue;
    }
    lines.push(
      `${r.slug}${r.mode === 'managed' ? '' : ` (${r.mode})`}: ${r.branches.length} branches against ${r.line}, ${r.recent.length} newer`
    );
    for (const b of r.branches) {
      if (b.error) {
        lines.push(`  ${b.name}: ERROR ${b.error}`);
        continue;
      }
      lines.push(
        `  ${b.name}${b.ticket ? ` [${b.ticket}]` : ''}: ${b.ageDays}d, ${b.ahead} ahead, ${b.files} files ` +
          `+${b.additions}/-${b.deletions}, on ${r.line}: ${pct(b)} (${b.state})`
      );
    }
  }
  lines.push(
    '',
    `${t.branches} branches, ${t.onMainLine} already on the main line, ${t.withTicket} named after a ticket, ${t.errors} repos unread`
  );
  if (plan.tickets) {
    const k = plan.tickets;
    lines.push(
      `tickets: ${k.created.length} filed, ${k.updated.length} updated${k.errors.length ? `, ${k.errors.length} failed` : ''}`
    );
    for (const x of k.created) lines.push(`  + ${x.identifier || x.id} ${x.slug}`);
    for (const x of k.updated) lines.push(`  ~ ${x.identifier || x.id} ${x.slug}`);
    for (const x of k.errors) lines.push(`  ! ${x.slug}: ${x.error}`);
  }
  if (plan.notes) {
    const k = plan.notes;
    lines.push(
      `own tickets: ${k.noted.length} noted, ${k.already.length} already named, ${k.unknown.length} not found${k.errors.length ? `, ${k.errors.length} failed` : ''}`
    );
    for (const x of k.errors) lines.push(`  ! ${x.ticket} ${x.branch}: ${x.error}`);
  }
  if (plan.applied) {
    const a = plan.applied;
    lines.push(`verdicts: deleted ${a.deleted}, kept ${a.kept}, failed ${a.failed}; log: ${a.log}`);
    for (const x of a.results) {
      lines.push(
        `  ${x.result} ${x.repo} ${x.branch}${x.backup ? ` (backup tag ${x.backup})` : ''}${x.why ? `: ${x.why}` : ''}`
      );
    }
  }
  return lines.join('\n');
}
