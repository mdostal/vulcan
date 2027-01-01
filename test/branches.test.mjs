import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ticketOf,
  addedLines,
  planBranches,
  fileBranchTickets,
  noteOwnTickets,
  applyVerdicts,
  readVerdicts,
  formatBranches,
  branchTicketDescription,
  BRANCH_TICKET_METADATA_KEY
} from '../lib/branches.mjs';

const SLUG = 'acme/widget';
const NOW = Date.parse('2027-01-20T12:00:00Z');
const sha = (c) => c.repeat(40);
const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
const lines = (rows) => ok(rows.map((r) => JSON.stringify(r)).join('\n'));
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();

/**
 * A fake GitHub. `branches`: name -> { sha, days, compare }, where compare is
 * { ahead, files: [{ name, status, additions, patch }] }. `files`: path on the
 * main line -> content. Tags and deletes change its own state.
 */
function github({ branches, pulls = [], files = {}, repo = {}, prFiles = {} }) {
  const gh = { branches: new Map(Object.entries(branches)), tags: new Map(), calls: [], pulls };
  const bySha = () => new Map([...gh.branches.values()].map((b) => [b.sha, b]));
  gh.run = (cmd, args, opts = {}) => {
    gh.calls.push(args);
    const url = args.find((a) => a.startsWith('repos/') || a === 'graphql');
    if (url === `repos/${SLUG}`) {
      return lines([
        { id: 'R_1', slug: SLUG, default: 'main', archived: false, push: true, ...repo }
      ]);
    }
    if (url.includes('/branches?')) {
      return lines([...gh.branches].map(([name, b]) => ({ name, sha: b.sha, protected: false })));
    }
    if (url.includes('/pulls?')) {
      const open = url.includes('state=open');
      return lines(gh.pulls.filter((p) => !open || p.state === 'open'));
    }
    const pf = /\/pulls\/(\d+)\/files/.exec(url);
    if (pf) return ok((prFiles[pf[1]] || []).join('\n'));
    const cm = /\/commits\/([0-9a-f]{40})$/.exec(url);
    if (cm) return ok(`${daysAgo(bySha().get(cm[1]).days)}\n`);
    const cp = /\/compare\/([^.]+)\.\.\.([0-9a-f]{40})$/.exec(url);
    if (cp) {
      const c = bySha().get(cp[2]).compare;
      return ok(JSON.stringify({ ahead: c.ahead, behind: 0, files: c.files }));
    }
    const ct = /\/contents\/(.+)\?ref=/.exec(url);
    if (ct) {
      const f = files[decodeURIComponent(ct[1])];
      return f === undefined ? { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' } : ok(f);
    }
    const tg = /\/git\/ref\/tags\/(.+)$/.exec(url);
    if (tg) {
      const t = gh.tags.get(decodeURIComponent(tg[1]));
      return t ? ok(`${t}\n`) : { code: 1, stdout: '', stderr: 'HTTP 404' };
    }
    if (url === `repos/${SLUG}/git/refs`) {
      const ref = args.find((a) => a.startsWith('ref=')).slice(4);
      gh.tags.set(ref.replace('refs/tags/', ''), args.find((a) => a.startsWith('sha=')).slice(4));
      return ok('{}');
    }
    if (url === 'graphql') {
      const ups = JSON.parse(opts.input).variables.input.refUpdates;
      for (const u of ups) {
        const name = u.name.slice(11);
        if (gh.branches.get(name)?.sha !== u.beforeOid)
          return { code: 1, stdout: '', stderr: 'moved' };
      }
      for (const u of ups) gh.branches.delete(u.name.slice(11));
      return ok('{"data":{"updateRefs":{"clientMutationId":null}}}');
    }
    throw new Error(`unexpected call: ${args.join(' ')}`);
  };
  return gh;
}

const patch = (...added) => added.map((l) => `+${l}`).join('\n');
const FLEET = [{ slug: SLUG, fleet: 'managed', workingBranch: 'dev' }];

function standard() {
  return github({
    branches: {
      main: { sha: sha('1'), days: 1, compare: { ahead: 0, files: [] } },
      dev: { sha: sha('2'), days: 1, compare: { ahead: 0, files: [] } },
      'pant-12-old-work': {
        sha: sha('a'),
        days: 30,
        compare: {
          ahead: 2,
          files: [
            {
              name: 'src/a.js',
              status: 'modified',
              additions: 3,
              deletions: 1,
              patch: patch('const one = 1;', 'const two = 2;', '}')
            },
            {
              name: 'src/new.js',
              status: 'added',
              additions: 1,
              deletions: 0,
              patch: patch('export const fresh = true;')
            }
          ]
        }
      },
      'landed-elsewhere': {
        sha: sha('b'),
        days: 20,
        compare: {
          ahead: 1,
          files: [
            {
              name: 'src/a.js',
              status: 'modified',
              additions: 1,
              deletions: 0,
              patch: patch('const one = 1;')
            }
          ]
        }
      },
      'in-review': { sha: sha('c'), days: 40, compare: { ahead: 1, files: [] } },
      'fresh-start': { sha: sha('d'), days: 2, compare: { ahead: 1, files: [] } }
    },
    pulls: [
      {
        number: 7,
        state: 'open',
        merged: false,
        url: 'u7',
        head: 'in-review',
        sha: sha('c'),
        headRepo: SLUG,
        base: 'dev'
      }
    ],
    files: { 'src/a.js': 'const one = 1;\nfunction x() {\n}\n' }
  });
}

test('ticketOf reads the ticket from a branch name, and nothing from a hash', () => {
  assert.equal(ticketOf('pant-4965-branch-review'), 'PANT-4965');
  assert.equal(ticketOf('feat/FFE-330'), 'FFE-330');
  assert.equal(ticketOf('agent/build/66cc59d391ae'), null);
  assert.equal(ticketOf('feat/c2a54262-3a17-4107-b221-518b2500e3ca'), null);
  assert.equal(ticketOf('main'), null);
});

test('addedLines keeps meaningful added lines only', () => {
  assert.deepEqual(addedLines('+++ b/x\n+  const a = 1;\n+}\n-gone\n context\n+'), [
    'const a = 1;'
  ]);
});

test('planBranches lists old branches with no open PR, with size, ticket and share on the main line', () => {
  const gh = standard();
  const plan = planBranches({ repos: FLEET, run: gh.run, now: NOW });
  const row = plan.repos[0];
  assert.equal(row.line, 'dev');
  assert.deepEqual(
    row.branches.map((b) => b.name),
    ['pant-12-old-work', 'landed-elsewhere']
  );
  const old = row.branches[0];
  assert.equal(old.ticket, 'PANT-12');
  assert.equal(old.ageDays, 30);
  assert.equal(old.ahead, 2);
  assert.equal(old.additions, 4);
  // `}` is not counted; one of the three counted lines is on dev already.
  assert.equal(old.linesChecked, 3);
  assert.equal(old.linesOnMain, 1);
  assert.equal(row.branches[1].share, 1);
  assert.deepEqual(
    row.recent.map((b) => b.name),
    ['fresh-start']
  );
  assert.equal(plan.totals.onMainLine, 1);
  assert.match(formatBranches(plan), /pant-12-old-work \[PANT-12\]: 30d, 2 ahead/);
});

test('an excluded repo is not read; an unreadable one is an error', () => {
  const gh = standard();
  const bad = {
    ...gh,
    run: (c, a, o) =>
      a.some((x) => x.includes('/branches?'))
        ? { code: 1, stdout: '', stderr: 'HTTP 502' }
        : gh.run(c, a, o)
  };
  const plan = planBranches({
    repos: [{ slug: 'acme/other', fleet: 'exclude' }, ...FLEET],
    run: bad.run,
    now: NOW
  });
  assert.equal(plan.repos[0].skipped, 'excluded in the registry');
  assert.match(plan.repos[1].error, /502/);
  assert.equal(plan.totals.errors, 1);
});

/** A fake multica that records what it is asked. */
function multica({ existing = null, issues = {}, comments = {} } = {}) {
  const m = { calls: [], comments: { ...comments } };
  m.run = (cmd, args, opts = {}) => {
    m.calls.push({ args, input: opts.input });
    const [a, b] = args;
    if (a === 'issue' && b === 'list') return ok(JSON.stringify(existing ? [existing] : []));
    if (a === 'issue' && b === 'update') return ok('{}');
    if (a === 'issue' && b === 'create')
      return ok(JSON.stringify({ id: 'new-id', identifier: 'OPS-1' }));
    if (a === 'issue' && b === 'metadata') return ok('');
    if (a === 'issue' && b === 'get') {
      const i = issues[args[2]];
      return i ? ok(JSON.stringify(i)) : { code: 1, stdout: '', stderr: 'not found' };
    }
    if (a === 'issue' && b === 'comment' && args[2] === 'list')
      return ok(JSON.stringify(m.comments[args[3]] || []));
    if (a === 'issue' && b === 'comment' && args[2] === 'add') return ok('{}');
    throw new Error(`unexpected multica ${args.join(' ')}`);
  };
  return m;
}

test('fileBranchTickets files one tagged ticket per repo, then replaces its list', () => {
  const plan = planBranches({ repos: FLEET, run: standard().run, now: NOW });
  const m = multica();
  const t = fileBranchTickets(m.run, plan, { workspaceId: 'ws' });
  assert.equal(t.ok, true);
  assert.deepEqual(
    t.created.map((x) => x.identifier),
    ['OPS-1']
  );
  const create = m.calls.find((c) => c.args[1] === 'create');
  assert.match(create.input, /\| `pant-12-old-work` \| PANT-12 \|/);
  assert.match(create.input, /target_repo: acme\/widget/);
  const meta = m.calls.find((c) => c.args[1] === 'metadata').args;
  assert.ok(meta.includes(BRANCH_TICKET_METADATA_KEY) && meta.includes(SLUG));

  const again = multica({
    existing: {
      id: 'old',
      identifier: 'OPS-1',
      status: 'backlog',
      metadata: { [BRANCH_TICKET_METADATA_KEY]: SLUG }
    }
  });
  const u = fileBranchTickets(again.run, plan, { workspaceId: 'ws' });
  assert.deepEqual(
    u.updated.map((x) => x.identifier),
    ['OPS-1']
  );
  assert.ok(!again.calls.some((c) => c.args[1] === 'create'));
});

test('a repo with nothing listed gets no new ticket', () => {
  const plan = {
    generatedAt: daysAgo(0),
    repos: [{ slug: SLUG, line: 'dev', branches: [], recent: [] }]
  };
  const m = multica();
  assert.equal(fileBranchTickets(m.run, plan, {}).created.length, 0);
  assert.match(branchTicketDescription(plan.repos[0], plan.generatedAt), /None left/);
});

test('noteOwnTickets names a branch on its own ticket once', () => {
  const plan = planBranches({ repos: FLEET, run: standard().run, now: NOW });
  const m = multica({ issues: { 'PANT-12': { id: 'i12', description: 'do it' } } });
  const first = noteOwnTickets(m.run, plan);
  assert.deepEqual(
    first.noted.map((x) => x.branch),
    ['pant-12-old-work']
  );
  const add = m.calls.find((c) => c.args[2] === 'add');
  assert.match(add.input, /`pant-12-old-work` in acme\/widget has no pull request/);
  m.comments.i12 = [{ content: add.input }];
  const second = noteOwnTickets(m.run, plan);
  assert.equal(second.noted.length, 0);
  assert.equal(second.already.length, 1);
  const none = noteOwnTickets(multica().run, plan);
  assert.equal(none.unknown.length, 1);
  assert.equal(none.ok, true);
});

const logFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-branches-')), 'log.jsonl');
const verdict = (branch, s, proof, extra = {}) => ({
  repo: SLUG,
  branch,
  sha: s,
  verdict: 'delete',
  reviewer: 'rev',
  proof,
  ...extra
});

test('applyVerdicts deletes only on a proof that checks out, after a backup tag reads back', () => {
  const gh = standard();
  const log = logFile();
  const r = applyVerdicts({
    verdicts: [
      verdict('landed-elsewhere', sha('b'), { kind: 'lines-on-main' }),
      verdict('landed-elsewhere', sha('b'), { kind: 'contained' }),
      verdict('pant-12-old-work', sha('a'), { kind: 'lines-on-main' }),
      verdict('pant-12-old-work', sha('a'), { kind: 'contained' }),
      verdict('pant-12-old-work', sha('a'), { kind: 'looks-fine' }),
      verdict('pant-12-old-work', sha('f'), { kind: 'contained' }),
      verdict('in-review', sha('c'), { kind: 'contained' }),
      verdict('landed-elsewhere', sha('b'), { kind: 'contained' }, { reviewer: '' }),
      { repo: SLUG, branch: 'pant-12-old-work', sha: sha('a'), verdict: 'keep' }
    ],
    repos: FLEET,
    run: gh.run,
    logPath: log,
    now: NOW
  });
  const why = r.results.map((x) => `${x.result} ${x.branch}: ${x.why || ''}`);
  assert.equal(r.deleted, 1, why.join('\n'));
  assert.equal(r.failed, 0);
  assert.ok(!gh.branches.has('landed-elsewhere'));
  assert.ok(gh.branches.has('pant-12-old-work'));
  assert.equal(gh.tags.get('archive/landed-elsewhere'), sha('b'));
  assert.match(why.join('\n'), /1 of 3 added lines|2 of 3 added lines/);
  assert.match(why.join('\n'), /2 commits are not on dev/);
  assert.match(why.join('\n'), /no proof/);
  assert.match(why.join('\n'), /moved since the review/);
  assert.match(why.join('\n'), /pr-open/);
  assert.match(why.join('\n'), /verdict is keep/);
  assert.match(why.join('\n'), /kept landed-elsewhere: no such branch on GitHub/);
  const logged = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  const del = logged.find((l) => l.result === 'deleting');
  assert.match(del.restore, /refs\/heads\/landed-elsewhere -f sha=b{40}/);
});

test('applyVerdicts: no reviewer, no delete; a taken archive tag gets the sha-suffixed name', () => {
  const gh = standard();
  gh.tags.set('archive/landed-elsewhere', sha('9'));
  const r = applyVerdicts({
    verdicts: [
      verdict('landed-elsewhere', sha('b'), { kind: 'lines-on-main' }, { reviewer: ' ' }),
      verdict('landed-elsewhere', sha('b'), { kind: 'lines-on-main' })
    ],
    repos: FLEET,
    run: gh.run,
    logPath: logFile(),
    now: NOW
  });
  assert.equal(r.results[0].why, 'no reviewer named');
  assert.equal(r.results[1].result, 'deleted');
  assert.equal(r.results[1].backup, 'archive/landed-elsewhere-bbbbbbb');
});

test('applyVerdicts: merged-pr proof needs a merged PR into the main line that changed the same files', () => {
  const gh = standard();
  gh.pulls.push(
    {
      number: 8,
      state: 'closed',
      merged: true,
      url: 'u8',
      head: 'other',
      sha: sha('e'),
      headRepo: SLUG,
      base: 'dev'
    },
    {
      number: 9,
      state: 'closed',
      merged: true,
      url: 'u9',
      head: 'other2',
      sha: sha('e'),
      headRepo: SLUG,
      base: 'dev'
    }
  );
  const run = (c, a, o) => {
    if (a.some((x) => /pulls\/8\/files/.test(x))) return ok('src/a.js\nsrc/new.js\n');
    if (a.some((x) => /pulls\/9\/files/.test(x))) return ok('src/a.js\n');
    return gh.run(c, a, o);
  };
  const r = applyVerdicts({
    verdicts: [
      verdict('pant-12-old-work', sha('a'), { kind: 'merged-pr', pr: 9 }),
      verdict('pant-12-old-work', sha('a'), { kind: 'merged-pr', pr: 8 })
    ],
    repos: FLEET,
    run,
    logPath: logFile(),
    now: NOW
  });
  assert.match(r.results[0].why, /did not change src\/new.js/);
  assert.equal(r.results[1].result, 'deleted');
});

test('applyVerdicts never changes an audit-only repo or one outside the fleet', () => {
  const gh = standard();
  const r = applyVerdicts({
    verdicts: [
      verdict('landed-elsewhere', sha('b'), { kind: 'lines-on-main' }),
      { ...verdict('x', sha('b'), { kind: 'contained' }), repo: 'acme/stranger' }
    ],
    repos: [{ ...FLEET[0], fleet: 'audit-only' }],
    run: gh.run,
    logPath: logFile(),
    now: NOW
  });
  assert.deepEqual(
    r.results.map((x) => x.why),
    ['repo is audit-only', 'repo is not in the fleet list']
  );
  assert.ok(gh.branches.has('landed-elsewhere'));
});

test('readVerdicts takes a YAML list or a verdicts key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-verdicts-'));
  fs.writeFileSync(path.join(dir, 'a.yaml'), '- repo: a/b\n  branch: x\n');
  fs.writeFileSync(path.join(dir, 'b.json'), '{"verdicts": [{"repo": "a/b"}]}');
  fs.writeFileSync(path.join(dir, 'c.yaml'), 'nope: 1\n');
  assert.equal(readVerdicts(path.join(dir, 'a.yaml'))[0].branch, 'x');
  assert.equal(readVerdicts(path.join(dir, 'b.json')).length, 1);
  assert.throws(() => readVerdicts(path.join(dir, 'c.yaml')), /list of verdicts/);
});
