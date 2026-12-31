// PANT-4780: a big UI change is stopped without a fresh Ariadne report and
// passes with one; a repo with no report in 90 days gets one ticket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkReportAge,
  checkUiReport,
  classifyUiChange,
  fileReportTickets,
  parseDiff,
  reportProblems,
  UI_REPORT_TICKET_METADATA_KEY
} from '../lib/ui-report.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'vulcan.mjs');
const REPORT = 'docs/ariadne/2026-12-31-pages/results.json';

const report = (over = {}) => ({
  kind: 'ariadne-pages',
  version: 1,
  measuredAt: '2026-12-31T10:00:00.000Z',
  commit: null,
  dirty: true,
  ok: true,
  partial: null,
  widths: [390, 1280],
  schemes: ['light', 'dark'],
  pages: ['site/'],
  leftOut: [],
  contrast: { checked: 120, failures: 0 },
  motion: { onLoad: 2, longestTransitionMs: 200, endlessLoops: 0, reducedMoving: 0 },
  findings: [],
  ...over
});

const css = (n, value) =>
  Array.from({ length: n }, (_, i) => `.box${i} {\n  padding: ${value + i}px;\n}\n`).join('');

/** A repo on `dev` with a page and its styles, and a branch checked out from it. */
function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ui-report-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...a) =>
    execFileSync(
      'git',
      ['-C', root, '-c', 'user.name=Vulcan Test', '-c', 'user.email=test@example.com', ...a],
      { encoding: 'utf8' }
    ).trim();
  const commit = (files) => {
    for (const [rel, text] of Object.entries(files)) {
      const p = path.join(root, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, typeof text === 'string' ? text : JSON.stringify(text));
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'step');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'dev');
  commit({
    'site/index.html': '<h1>Hello</h1>\n<p>Some text</p>\n',
    'site/style.css': `:root {\n  --ink: #111;\n}\n${css(12, 4)}`,
    'src/run.js': 'export const a = 1;\n'
  });
  git('checkout', '-q', '-b', 'work');
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [CLI, 'ui-report', 'check', '--base', 'dev', ...args], {
      cwd: root,
      encoding: 'utf8'
    });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { root, git, commit, cli, check: () => checkUiReport({ root, base: 'dev' }) };
}

test('the CLI stops a UI change without a report and passes it with one', (t) => {
  const s = sandbox(t);
  s.commit({ 'site/pricing.html': '<h1>Pricing</h1>\n' });
  const stopped = s.cli();
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /UI-REPORT-FAIL/);
  assert.match(stopped.out, /new screen: site\/pricing\.html/);

  s.commit({ [REPORT]: report() });
  const passed = s.cli();
  assert.equal(passed.code, 0, passed.out);
  assert.match(passed.out, /UI-REPORT-PASS docs\/ariadne\/2026-12-31-pages\/results\.json/);

  assert.equal(JSON.parse(s.cli('--json').out).status, 'fresh');
});

test('a report older than the change does not count', (t) => {
  const s = sandbox(t);
  s.commit({ 'site/pricing.html': '<h1>Pricing</h1>\n', [REPORT]: report() });
  assert.equal(s.check().status, 'fresh');
  // A small fix after the report is fine, a changed token is not.
  s.commit({ 'site/pricing.html': '<h1>Prices</h1>\n' });
  assert.equal(s.check().status, 'fresh');
  s.commit({ 'site/style.css': `:root {\n  --ink: #333;\n}\n${css(12, 4)}` });
  const r = s.check();
  assert.equal(r.ok, false);
  assert.match(r.reports[0].problems.join(), /older than the change \(tokens: site\/style\.css\)/);
});

test('a report measured on a clean commit counts from that commit, not from when it was added', (t) => {
  const s = sandbox(t);
  const measured = s.commit({ 'site/pricing.html': '<h1>Pricing</h1>\n' });
  s.commit({ 'site/style.css': `:root {\n  --ink: #333;\n}\n${css(12, 4)}` });
  s.commit({ [REPORT]: report({ commit: measured, dirty: false }) });
  assert.equal(s.check().status, 'missing');
  const now = s.git('rev-parse', 'HEAD');
  s.commit({ [REPORT]: report({ commit: now, dirty: false }) });
  assert.equal(s.check().status, 'fresh');
});

test('a UI change merged in from the base does not make the report old', (t) => {
  const s = sandbox(t);
  s.commit({ 'site/pricing.html': '<h1>Pricing</h1>\n', [REPORT]: report() });
  s.git('checkout', '-q', 'dev');
  s.commit({ 'site/other.html': '<h1>Other</h1>\n' });
  s.git('checkout', '-q', 'work');
  s.git('merge', '-q', '--no-edit', 'dev');
  assert.equal(s.check().status, 'fresh');
});

test('small text and bug fixes, and changes outside the UI, are exempt', (t) => {
  const s = sandbox(t);
  s.commit({
    'site/index.html': '<h1>Hello there</h1>\n<p>Better text</p>\n',
    'site/style.css': `:root {\n  --ink: #111;\n}\n${css(12, 4).replace('padding: 4px', 'padding: 6px')}`,
    'src/run.js': 'export const a = 2;\n',
    'test/fixtures/page.html': '<style>:root { --x: 1; }</style>\n',
    '.pHive/design/draft.html': '<h1>Draft</h1>\n'
  });
  const r = s.check();
  assert.equal(r.status, 'exempt', JSON.stringify(r.reasons));
  assert.equal(s.cli().code, 0);
});

test('an unknown base is an error, never a pass', (t) => {
  const s = sandbox(t);
  const r = spawnSync(process.execPath, [CLI, 'ui-report', 'check', '--base', 'nope'], {
    cwd: s.root,
    encoding: 'utf8'
  });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /UI-REPORT-ERROR cannot compare HEAD with nope/);
});

test('classifies tokens, type, motion and layout; moved lines cancel out', () => {
  const kinds = (file, added, removed = [], extra = {}) =>
    classifyUiChange([{ file, isNew: false, added, removed, ...extra }]).reasons.map((r) => r.what);
  assert.deepEqual(kinds('a.css', ['--ink: #333;'], ['--ink: #111;']), ['tokens']);
  assert.deepEqual(kinds('a.css', ['font-family: Inter;']), ['type']);
  assert.deepEqual(kinds('a.css', ['transition: opacity 200ms;']), ['motion']);
  assert.deepEqual(kinds('a.css', ['@keyframes in {']), ['motion']);
  assert.deepEqual(kinds('ui/card.tsx', ['<div className="animate-pulse p-2">']), ['motion']);
  assert.deepEqual(
    kinds(
      'ui/card.tsx',
      ['const name: string;', 'id: string;'].concat(Array(12).fill('id: string;'))
    ),
    []
  );
  assert.deepEqual(kinds('app/x.js', ['el.animate([], 200);']), ['motion']);
  assert.deepEqual(kinds('app/x.js', ['const transition = 1;']), []);
  assert.deepEqual(kinds('a.css', ['--ink: #111;'], ['--ink: #111;']), []);
  const lines = (n) => Array.from({ length: n }, (_, i) => `padding: ${i}px;`);
  assert.deepEqual(kinds('a.css', lines(9)), []);
  assert.deepEqual(kinds('a.css', lines(10)), ['layout']);
  assert.deepEqual(kinds('tokens.json', ['"ink": "#333"']), ['tokens']);
  assert.deepEqual(kinds('site/old.html', [], ['--ink: #111;'], { isDeleted: true }), []);
  assert.deepEqual(kinds('src/pages/About.tsx', ['x'], [], { isNew: true }), ['new screen']);
  assert.deepEqual(kinds('src/ui/Chip.tsx', ['x'], [], { isNew: true }), []);
});

test('parseDiff reads files, new files and lines that look like headers', () => {
  const d = parseDiff(
    [
      'diff --git a/a.css b/a.css',
      '--- a/a.css',
      '+++ b/a.css',
      '@@ -1 +1,2 @@',
      '--- a/not-a-header',
      '+  --ink:   #333;',
      '+/* note */',
      'diff --git a/b.html b/b.html',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/b.html',
      '@@ -0,0 +1 @@',
      '+<h1>B</h1>'
    ].join('\n')
  );
  assert.deepEqual(
    d.map((f) => [f.file, f.isNew]),
    [
      ['a.css', false],
      ['b.html', true]
    ]
  );
  assert.deepEqual(d[0].added, ['--ink: #333;']);
  assert.deepEqual(d[0].removed, ['-- a/not-a-header']);
});

test('a report without figures, sizes, themes or reasons does not count', () => {
  const p = (over) => reportProblems(report(over)).join('; ');
  assert.equal(p({}), '');
  assert.match(p({ contrast: null }), /no contrast figures/);
  assert.match(p({ contrast: { checked: 5, failures: 2 } }), /2 contrast failure/);
  assert.match(p({ motion: null }), /no motion figures/);
  assert.match(p({ partial: 'only site/' }), /only a part of the pages/);
  assert.match(p({ widths: [1280] }), /390 px/);
  assert.match(p({ schemes: ['light'] }), /in dark/);
  assert.match(
    p({ leftOut: [{ page: 'site/x', why: ' ' }] }),
    /leaves out site\/x without a reason/
  );
  assert.match(p({ ok: false }), /open findings/);
  assert.deepEqual(reportProblems({}), ['is not an ariadne-pages report']);
});

// --- every 90 days --------------------------------------------------------------

const SHA = 'a'.repeat(40);
const NOW = new Date('2026-12-31T12:00:00Z');

/** gh for one repo: its tree, file bodies and last-commit dates. */
function fakeGh(files, { commitDate = '', treeFails = false } = {}) {
  return (cmd, args) => {
    assert.equal(cmd, 'gh');
    const url = args[1];
    const ok = (stdout) => ({ code: 0, stdout, stderr: '' });
    if (url.includes('/commits?')) return ok(commitDate);
    if (url.includes('/commits/')) return ok(SHA);
    if (url.includes('/git/trees/')) {
      if (treeFails) return { code: 1, stdout: '', stderr: 'gh: HTTP 502' };
      return ok(
        ['truncated=false', ...Object.keys(files).map((f) => `100644 ${JSON.stringify(f)}`)].join(
          '\n'
        )
      );
    }
    const name = Object.keys(files).find((f) => url.includes(`/contents/${f}?`));
    if (!name) return { code: 1, stdout: '', stderr: 'gh: HTTP 404' };
    const body = files[name];
    return ok(`file ${Buffer.byteLength(body)} ${SHA} ${Buffer.from(body).toString('base64')}`);
  };
}
const age = (files, opts) =>
  checkReportAge({ slug: 'o/a', branch: 'dev' }, { run: fakeGh(files, opts), now: NOW });

test('report age: page reports, older formats, no UI, unreadable', () => {
  const ui = { 'site/index.html': '<h1>x</h1>' };
  const saved = (measuredAt, over) => ({
    ...ui,
    [REPORT]: JSON.stringify(report({ measuredAt, ...over }))
  });
  assert.equal(age(ui).status, 'overdue');
  assert.equal(age(saved('2026-12-01T00:00:00Z')).status, 'fresh');
  assert.equal(age(saved('2026-12-01T00:00:00Z', { ok: false })).status, 'fresh');
  assert.equal(age(saved('2026-10-02T12:00:00Z')).status, 'fresh'); // 90 days
  const old = age(saved('2026-10-01T12:00:00Z')); // 91 days
  assert.equal(old.status, 'overdue');
  assert.equal(old.ageDays, 91);

  // Contrast alone is not enough; the older of contrast and motion decides.
  assert.equal(age({ ...ui, 'docs/ariadne/2026-12-30/contrast.json': '' }).status, 'overdue');
  const dated = age({
    ...ui,
    'docs/ariadne/2026-12-30/contrast.json': '',
    'docs/ariadne/2026-12-20/motion/results.json': '{}'
  });
  assert.deepEqual([dated.status, dated.date], ['fresh', '2026-12-20']);
  const undated = { ...ui, '.pHive/audits/ariadne/pass-1/motion/a.json': '' };
  assert.equal(age(undated, { commitDate: '2026-12-15T00:00:00Z' }).date, '2026-12-15');

  assert.equal(age({ 'src/a.js': '', 'test/page.html': '' }).status, 'no-ui');
  // An exemption needs a written reason; kickoff's old `has_ui: false` is not one.
  const profile = (text) => age({ ...ui, '.pHive/project-profile.yaml': text }).status;
  assert.equal(profile('ui_report:\n  exempt_reason: pages are templates\n'), 'no-ui');
  assert.equal(profile("ui_report:\n  exempt_reason: ''\n"), 'overdue');
  assert.equal(profile('has_ui: false\n'), 'overdue');
  assert.equal(age(ui, { treeFails: true }).status, 'unknown');
  assert.equal(age({ ...ui, [REPORT]: 'not json' }).status, 'unknown');
});

/** A Multica that remembers its tickets, so two runs in a row are a real re-run. */
function fakeMultica({ tagFails = false } = {}) {
  const issues = [];
  const run = (cmd, args) => {
    assert.equal(cmd, 'multica');
    const val = (f) => args[args.indexOf(f) + 1];
    const ok = (v) => ({ code: 0, stdout: JSON.stringify(v), stderr: '' });
    if (args[1] === 'list') {
      const [k, v] = val('--metadata').split('=');
      return ok(issues.filter((i) => i.metadata[k] === v));
    }
    if (args[1] === 'create') {
      const i = {
        id: `id-${issues.length + 1}`,
        identifier: `T-${issues.length + 1}`,
        status: val('--status'),
        title: val('--title'),
        metadata: {}
      };
      issues.push(i);
      return ok(i);
    }
    if (tagFails) return { code: 1, stdout: '', stderr: 'nope' };
    issues.find((i) => i.id === args[3]).metadata[val('--key')] = val('--value');
    return ok({});
  };
  return { issues, run };
}
const due = (slug, over = {}) => ({
  slug,
  mode: 'managed',
  branch: 'dev',
  status: 'overdue',
  why: 'none',
  ...over
});

test('an overdue repo gets one ticket, and no second while the first is open', () => {
  const m = fakeMultica();
  const rows = [
    due('o/a'),
    due('o/b', { mode: 'audit-only' }),
    due('o/c', { status: 'fresh' }),
    due('o/d', { status: 'unknown' })
  ];
  const first = fileReportTickets(m.run, rows);
  assert.deepEqual(
    first.created.map((c) => c.slug),
    ['o/a']
  );
  assert.equal(m.issues[0].metadata[UI_REPORT_TICKET_METADATA_KEY], 'o/a');

  const second = fileReportTickets(m.run, rows);
  assert.deepEqual([second.created.length, second.existing.length, m.issues.length], [0, 1, 1]);

  m.issues[0].status = 'done';
  assert.equal(fileReportTickets(m.run, rows).created.length, 1);
});

test('a failed list files nothing; a failed tag stops the run', () => {
  const broken = fileReportTickets(() => ({ code: 1, stdout: '', stderr: 'down' }), [due('o/a')]);
  assert.deepEqual([broken.ok, broken.created.length], [false, 0]);
  const m = fakeMultica({ tagFails: true });
  const r = fileReportTickets(m.run, [due('o/a'), due('o/b')]);
  assert.equal(r.ok, false);
  assert.equal(m.issues.length, 1);
});
