// rc-02 (PANT-4113): the one safe repo reader, lib/repo-read.mjs.
import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PNG_MAX_BYTES,
  READ_WHY,
  TEXT_MAX_BYTES,
  TREE_MAX_BUFFER,
  checkRef,
  checkSlug,
  classifyFailure,
  contentsApiPath,
  encodePath,
  maxBufferFor,
  openSnapshot,
  parseYamlSafe,
  presence,
  readFile,
  readTree
} from '../lib/repo-read.mjs';
import { GATE_SUMMARY_PATH, auditLocalVerify, renderGateSummary } from '../lib/local-verify.mjs';
import { probeProductStandard, PROFILE_REL_PATH } from '../lib/product-standard.mjs';
import { ruleFileState } from '../lib/ways-of-working.mjs';

const SHA = 'a'.repeat(40);
const BLOB_SHA = 'b'.repeat(40);

/** A run that records every call and answers through `answer(args, opts)`. */
function recordingRun(answer) {
  const calls = [];
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });
    return answer(args, opts) || { code: 1, stdout: '', stderr: `unexpected: ${args.join(' ')}` };
  };
  return { run, calls };
}

const fail = (stderr, code = 1) => ({ code, stdout: '', stderr });
const contentAnswer = (text, { type = 'file', size } = {}) => {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(text);
  const b64 = buf.toString('base64').replace(/(.{60})/g, '$1\n');
  return { code: 0, stdout: `${type} ${size ?? buf.length} ${BLOB_SHA} ${b64}\n`, stderr: '' };
};
const treeAnswer = (entries, truncated = false) => ({
  code: 0,
  stdout: [
    `truncated=${truncated}`,
    ...entries.map(([mode, p]) => `${mode} ${JSON.stringify(p)}`)
  ].join('\n'),
  stderr: ''
});

test('checkSlug accepts GitHub names and refuses the rest (RC-S-10)', () => {
  assert.equal(checkSlug('mdostal/vulcan'), true);
  assert.equal(checkSlug('a-b/c.d_e-f'), true);
  for (const bad of ['a/..', 'a/.', `${'o'.repeat(40)}/r`, 'a/b/c', 'a b/c', 'a/b?x=1', '', null]) {
    assert.equal(checkSlug(bad), false, String(bad));
  }
});

test('a refused slug never reaches run', () => {
  const { run, calls } = recordingRun(() => ({ code: 0, stdout: '', stderr: '' }));
  for (const bad of ['a/..', 'a/.', `${'o'.repeat(40)}/r`, 'a/b/c', 'a b/c', 'a/b?x=1']) {
    assert.deepEqual(readFile(run, bad, 'README.md', SHA), {
      state: 'unknown',
      why: READ_WHY.invalid
    });
    assert.deepEqual(readTree(run, bad, SHA), { state: 'unknown', why: READ_WHY.invalid });
    assert.deepEqual(openSnapshot(run, bad, { branch: 'dev' }), {
      state: 'unknown',
      why: READ_WHY.invalid
    });
  }
  assert.equal(calls.length, 0);
});

test('checkRef follows git check-ref-format and allows what git allows', () => {
  for (const ok of ['dev', 'feature/x', 'dev&per_page=1', SHA, 'v1.2.3'])
    assert.equal(checkRef(ok), true, ok);
  for (const bad of [
    '',
    '..',
    'a..b',
    '-dev',
    '/dev',
    'dev/',
    'dev.',
    'dev.lock',
    'a//b',
    'a b',
    'a~1',
    'a^',
    'a:b',
    'a?',
    'a*',
    'a[',
    'a\\b',
    '@{u}',
    '.hidden',
    'x/.y',
    '@'
  ]) {
    assert.equal(checkRef(bad), false, bad);
  }
});

test('paths are encoded per segment; empty segments, . , .. and a leading / are refused', () => {
  assert.equal(encodePath('.github/workflows/ci.yml'), '.github/workflows/ci.yml');
  assert.equal(encodePath('a?b/c#d/e&f'), 'a%3Fb/c%23d/e%26f');
  for (const bad of ['', '/etc/passwd', 'a//b', 'a/', '../../user', 'a/./b', 'a/..']) {
    assert.equal(encodePath(bad), null, bad);
  }
  assert.equal(
    contentsApiPath('a/b', 'x?y', 'dev&per_page=1'),
    'repos/a/b/contents/x%3Fy?ref=dev%26per_page%3D1'
  );
  assert.equal(contentsApiPath('a/b', 'x', ''), 'repos/a/b/contents/x');
  assert.equal(contentsApiPath('a/b', '../../user', 'dev'), null);
  assert.equal(contentsApiPath('a/b', 'x', 'a..b'), null);
});

test("a default branch 'dev&per_page=1' and a path '../../user' never reach argv raw (RC-S-10)", () => {
  const { run, calls } = recordingRun((args) => {
    const a = args[1] || '';
    if (/\/branches\//.test(a)) return fail('gh: Not Found (HTTP 404)');
    if (a === 'repos/o/r') return { code: 0, stdout: 'dev&per_page=1\n', stderr: '' };
    if (a === 'repos/o/r/commits/dev%26per_page%3D1')
      return { code: 0, stdout: `${SHA}\n`, stderr: '' };
    if (a.startsWith(`repos/o/r/git/trees/${SHA}`)) return treeAnswer([['100644', 'README.md']]);
    if (a.startsWith('repos/o/r/contents/')) return contentAnswer('hello');
    return null;
  });
  const snap = openSnapshot(run, 'o/r');
  assert.equal(snap.state, 'ok');
  assert.equal(snap.branch, 'dev&per_page=1');
  assert.equal(snap.sha, SHA);
  const before = calls.length;
  assert.deepEqual(snap.readText('../../user'), { state: 'unknown', why: READ_WHY.invalid });
  assert.deepEqual(readFile(run, 'o/r', '../../user', 'dev&per_page=1'), {
    state: 'unknown',
    why: READ_WHY.invalid
  });
  // The refused path only ever triggered the (one) tree read, never a contents call.
  assert.ok(calls.slice(before).every((c) => !c.args[1].includes('/contents/')));
  assert.equal(snap.readText('README.md').text, 'hello');
  assert.equal(readFile(run, 'o/r', 'README.md', 'dev&per_page=1').state, 'ok');
  assert.ok(calls.some((c) => c.args.includes('repos/o/r/commits/dev%26per_page%3D1')));
  assert.ok(
    calls.some((c) => c.args.includes('repos/o/r/contents/README.md?ref=dev%26per_page%3D1'))
  );
  for (const c of calls) {
    for (const el of c.args.filter(
      (x) => !String(x).startsWith('[') && !String(x).startsWith('"')
    )) {
      assert.ok(!el.includes('&'), `raw & in ${el}`);
      assert.ok(!el.includes('..'), `raw .. in ${el}`);
    }
  }
});

test('the older fetchFile and fetchGitHubFile put only the encoded ref in argv (RC-S-10)', () => {
  const ref = 'dev&per_page=1';
  const lv = recordingRun((args) => {
    const a = args[1] || '';
    if (a.includes('/git/trees/'))
      return { code: 0, stdout: `100755 ${GATE_SUMMARY_PATH}`, stderr: '' };
    if (a.includes('/contents/')) {
      return {
        code: 0,
        stdout: Buffer.from(renderGateSummary('dev')).toString('base64'),
        stderr: ''
      };
    }
    if (a.includes('/protection')) return { code: 0, stdout: 'u\n', stderr: '' };
    return null;
  });
  auditLocalVerify(lv.run, { slug: 'a/b', ref });
  const contents = lv.calls.filter((c) => c.args[1].includes('/contents/'));
  assert.deepEqual(
    contents.map((c) => c.args[1]),
    [`repos/a/b/contents/${GATE_SUMMARY_PATH}?ref=dev%26per_page%3D1`]
  );
  for (const c of lv.calls) assert.ok(!c.args[1].includes('&'), c.args[1]);

  const wow = recordingRun((args) => (args[1].includes('/contents/') ? fail('HTTP 404') : null));
  ruleFileState(wow.run, { slug: 'a/b', branch: ref });
  assert.equal(wow.calls.length, 1);
  assert.match(wow.calls[0].args[1], /\?ref=dev%26per_page%3D1$/);
  assert.ok(!wow.calls[0].args[1].includes('&'));
  // A segment with ? or #, through the one encoder both readers call.
  assert.equal(
    contentsApiPath('a/b', 'dir/a?b#c.md', ref),
    'repos/a/b/contents/dir/a%3Fb%23c.md?ref=dev%26per_page%3D1'
  );
});

test('the exit table: 404 is missing, everything else is unknown with a fixed why', () => {
  const cases = [
    [fail('gh: Not Found (HTTP 404)'), { state: 'missing' }],
    [
      fail('gh: Resource not accessible by integration (HTTP 403)'),
      { state: 'unknown', why: READ_WHY.forbidden }
    ],
    [
      fail('gh: API rate limit exceeded for user ID 1. (HTTP 403)'),
      { state: 'unknown', why: READ_WHY.rateLimited }
    ],
    [
      fail('gh: You have exceeded a secondary rate limit (HTTP 429)'),
      { state: 'unknown', why: READ_WHY.rateLimited }
    ],
    [fail('spawnSync gh ETIMEDOUT'), { state: 'unknown', why: READ_WHY.timeout }],
    [fail('spawnSync gh ENOBUFS'), { state: 'unknown', why: READ_WHY.tooLarge }],
    [fail('gh: Server Error (HTTP 502)'), { state: 'unknown', why: READ_WHY.server }],
    [fail(''), { state: 'unknown', why: READ_WHY.failed }],
    [
      { code: 1, stdout: '', stderr: '' },
      { state: 'unknown', why: READ_WHY.failed }
    ]
  ];
  const whys = new Set(Object.values(READ_WHY));
  for (const [answer, expected] of cases) {
    assert.deepEqual(classifyFailure(answer), expected);
    const { run } = recordingRun(() => answer);
    const got = readFile(run, 'o/r', 'a.yaml', SHA);
    assert.deepEqual(got, expected, answer.stderr);
    if (got.state === 'unknown') assert.ok(whys.has(got.why));
  }
});

test('a contents answer: ok text with sha; symlink, directory and bad payload are unknown', () => {
  const ok = readFile(recordingRun(() => contentAnswer('a: 1\n')).run, 'o/r', 'x.yaml', SHA);
  assert.deepEqual(ok, { state: 'ok', text: 'a: 1\n', sha: BLOB_SHA });
  assert.equal(
    readFile(recordingRun(() => contentAnswer('target', { type: 'symlink' })).run, 'o/r', 'x', SHA)
      .why,
    READ_WHY.symlink
  );
  assert.equal(
    readFile(recordingRun(() => contentAnswer('', { type: 'dir' })).run, 'o/r', 'x', SHA).why,
    READ_WHY.notFile
  );
  assert.equal(
    readFile(recordingRun(() => ({ code: 0, stdout: 'garbage', stderr: '' })).run, 'o/r', 'x', SHA)
      .why,
    READ_WHY.badAnswer
  );
  const png = readFile(
    recordingRun(() => contentAnswer(Buffer.from([0x89, 0x50]))).run,
    'o/r',
    'a.png',
    SHA
  );
  assert.deepEqual(png.bytes, Buffer.from([0x89, 0x50]));
});

test('size caps: 5 MiB YAML, 300 KiB JSON and 3 MiB PNG are unknown "file too large" (RC-S-11)', () => {
  const MiB = 1024 * 1024;
  const cases = [
    ['big.yaml', 5 * MiB, TEXT_MAX_BYTES],
    ['big.json', 300 * 1024, TEXT_MAX_BYTES],
    ['big.png', 3 * MiB, PNG_MAX_BYTES]
  ];
  for (const [p, size, cap] of cases) {
    // GitHub sends no content over 1 MiB; under it, it does.
    const body = size > MiB ? '' : 'x'.repeat(size);
    const { run, calls } = recordingRun(() => contentAnswer(body, { size }));
    assert.deepEqual(readFile(run, 'o/r', p, SHA), { state: 'unknown', why: 'file too large' }, p);
    assert.equal(calls[0].opts.maxBuffer, maxBufferFor(cap), p);
  }
  // A size field that lies is still caught by the decoded length.
  const { run } = recordingRun(() => contentAnswer('x'.repeat(TEXT_MAX_BYTES + 1), { size: 10 }));
  assert.equal(readFile(run, 'o/r', 'a.yaml', SHA).why, READ_WHY.tooLarge);
  // The buffer really holds a file at the cap.
  assert.ok(maxBufferFor(TEXT_MAX_BYTES) > Math.ceil(TEXT_MAX_BYTES / 3) * 4 * (61 / 60));
});

test('YAML: anchors, aliases and an alias bomb are refused; plain YAML parses with JSON_SCHEMA (RC-S-11)', () => {
  assert.deepEqual(parseYamlSafe('a: &x 1\nb: *x\n'), {
    state: 'unknown',
    why: READ_WHY.yamlAnchors
  });
  assert.deepEqual(parseYamlSafe('a: &x 1\n'), { state: 'unknown', why: READ_WHY.yamlAnchors });
  assert.deepEqual(parseYamlSafe('b: *x\n'), { state: 'unknown', why: READ_WHY.yamlAnchors });
  const bomb = [
    'a: &a ["lol","lol","lol","lol","lol","lol","lol","lol","lol"]',
    'b: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]',
    'c: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]',
    'd: &d [*c,*c,*c,*c,*c,*c,*c,*c,*c]',
    'e: &e [*d,*d,*d,*d,*d,*d,*d,*d,*d]',
    'f: &f [*e,*e,*e,*e,*e,*e,*e,*e,*e]',
    'g: &g [*f,*f,*f,*f,*f,*f,*f,*f,*f]',
    'h: &h [*g,*g,*g,*g,*g,*g,*g,*g,*g]',
    'i: &i [*h,*h,*h,*h,*h,*h,*h,*h,*h]'
  ].join('\n');
  assert.deepEqual(parseYamlSafe(bomb), { state: 'unknown', why: READ_WHY.yamlAnchors });
  // JSON_SCHEMA: no timestamps, no yes/no booleans.
  assert.deepEqual(parseYamlSafe('kind: product\nwhen: 2026-01-01\nok: true\nn: 3\n'), {
    state: 'ok',
    doc: { kind: 'product', when: '2026-01-01', ok: true, n: 3 }
  });
  assert.equal(parseYamlSafe('a: [').why, READ_WHY.yamlParse);
  assert.equal(parseYamlSafe(`a: "${'x'.repeat(TEXT_MAX_BYTES)}"`).why, READ_WHY.tooLarge);
});

test('tree: one recursive call; truncated makes not-found unknown (RC-S-13)', () => {
  const { run, calls } = recordingRun(() => treeAnswer([['100755', 'scripts/verify']], true));
  const tree = readTree(run, 'o/r', SHA);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[1], `repos/o/r/git/trees/${SHA}?recursive=1`);
  assert.equal(calls[0].opts.maxBuffer, TREE_MAX_BUFFER);
  assert.deepEqual(presence(tree, 'scripts/verify'), { state: 'ok', mode: '100755' });
  assert.deepEqual(presence(tree, '.githooks/pre-push'), {
    state: 'unknown',
    why: 'repo too large for one tree call'
  });
  const whole = readTree(recordingRun(() => treeAnswer([['100644', 'a']])).run, 'o/r', SHA);
  assert.deepEqual(presence(whole, 'b'), { state: 'missing' });
  const huge = readTree(recordingRun(() => fail('spawnSync gh ENOBUFS')).run, 'o/r', SHA);
  assert.deepEqual(huge, { state: 'unknown', why: READ_WHY.treeTooLarge });
  assert.equal(presence(huge, 'a').state, 'unknown');
});

test('tree: a path with a newline cannot spoof another entry', () => {
  const tree = readTree(
    recordingRun(() => treeAnswer([['100644', 'x\n100755 "scripts/verify"']])).run,
    'o/r',
    SHA
  );
  assert.deepEqual(presence(tree, 'scripts/verify'), { state: 'missing' });
  assert.equal(presence(tree, 'x\n100755 "scripts/verify"').state, 'ok');
});

test('tree: a mode 120000 entry is not present, reads unknown, and is never read (RC-S-12)', () => {
  const brand = '.pHive/brand/brand-system.yaml';
  const { run, calls } = recordingRun((args) => {
    if (args[1] === `repos/o/r/commits/dev`) return { code: 0, stdout: SHA, stderr: '' };
    if (args[1].includes('/git/trees/'))
      return treeAnswer([
        ['120000', brand],
        ['100644', 'README.md']
      ]);
    if (args[1].includes('/contents/')) return contentAnswer('secret');
    return null;
  });
  const snap = openSnapshot(run, 'o/r', { branch: 'dev' });
  const tree = snap.tree();
  assert.equal(tree.files.has(brand), false);
  assert.deepEqual(snap.presence(brand), { state: 'unknown', why: READ_WHY.symlink });
  assert.deepEqual(snap.readYaml(brand), { state: 'unknown', why: READ_WHY.symlink });
  assert.ok(!calls.some((c) => c.args[1].includes('/contents/')));
});

test('a snapshot resolves the head sha once and reads every tree and file at it', () => {
  const { run, calls } = recordingRun((args) => {
    const a = args[1];
    if (a === 'repos/o/r/branches/dev') return { code: 0, stdout: 'dev\n', stderr: '' };
    if (a === 'repos/o/r/commits/dev') return { code: 0, stdout: `${SHA}\n`, stderr: '' };
    if (a === `repos/o/r/git/trees/${SHA}?recursive=1`) {
      return treeAnswer([
        ['100644', 'a.yaml'],
        ['100644', 'b.json'],
        ['100644', 'c.md']
      ]);
    }
    if (a === `repos/o/r/contents/a.yaml?ref=${SHA}`) return contentAnswer('k: v\n');
    if (a === `repos/o/r/contents/b.json?ref=${SHA}`) return contentAnswer('{"n":1}');
    if (a === `repos/o/r/contents/c.md?ref=${SHA}`) return contentAnswer('# c');
    return null;
  });
  const snap = openSnapshot(run, 'o/r');
  assert.equal(snap.state, 'ok');
  assert.deepEqual(snap.readYaml('a.yaml').doc, { k: 'v' });
  assert.deepEqual(snap.readJson('b.json').doc, { n: 1 });
  assert.equal(snap.readText('c.md').text, '# c');
  snap.presence('a.yaml');
  snap.tree();
  assert.equal(calls.filter((c) => c.args[1].includes('/commits/')).length, 1);
  assert.equal(calls.filter((c) => c.args[1].includes('/git/trees/')).length, 1);
  for (const c of calls.filter((c) => /\/(git\/trees|contents)\//.test(c.args[1]))) {
    assert.ok(c.args[1].includes(SHA), c.args[1]);
  }
});

test('a snapshot whose head cannot be read is unknown or missing, never ok', () => {
  assert.deepEqual(
    openSnapshot(recordingRun(() => fail('HTTP 404')).run, 'o/r', { branch: 'dev' }),
    {
      state: 'missing'
    }
  );
  assert.equal(
    openSnapshot(recordingRun(() => fail('HTTP 403')).run, 'o/r', { branch: 'dev' }).why,
    READ_WHY.forbidden
  );
  assert.equal(
    openSnapshot(recordingRun(() => ({ code: 0, stdout: 'nope', stderr: '' })).run, 'o/r', {
      branch: 'dev'
    }).why,
    READ_WHY.badAnswer
  );
  const { run, calls } = recordingRun(() => ({ code: 0, stdout: SHA, stderr: '' }));
  assert.equal(openSnapshot(run, 'o/r', { branch: 'a..b' }).why, READ_WHY.invalid);
  assert.equal(calls.length, 0);
});

test('auditLocalVerify and probeProductStandard read from the pinned sha with a snapshot reader', () => {
  const profile = 'kind: library\nproduct_standard:\n  exempt_reason: a lib\n';
  const { run, calls } = recordingRun((args) => {
    const a = args[1];
    if (a === 'repos/o/r/commits/dev') return { code: 0, stdout: SHA, stderr: '' };
    if (a === `repos/o/r/git/trees/${SHA}?recursive=1`) {
      return treeAnswer([
        ['100755', 'scripts/verify'],
        ['100755', '.githooks/pre-push'],
        ['100755', GATE_SUMMARY_PATH],
        ['100644', PROFILE_REL_PATH]
      ]);
    }
    if (a === `repos/o/r/contents/${GATE_SUMMARY_PATH}?ref=${SHA}`)
      return contentAnswer(renderGateSummary('dev'));
    if (a === `repos/o/r/contents/.pHive/project-profile.yaml?ref=${SHA}`)
      return contentAnswer(profile);
    if (a.includes('/protection')) return { code: 0, stdout: 'u', stderr: '' };
    return null;
  });
  const reader = openSnapshot(run, 'o/r', { branch: 'dev' });
  assert.deepEqual(auditLocalVerify(run, { slug: 'o/r', ref: 'dev', reader }), []);
  const ps = probeProductStandard(run, { slug: 'o/r', ref: 'dev', reader });
  assert.equal(ps.profile, 'present');
  assert.equal(ps.exempt, true);
  for (const c of calls.filter((c) => /\/(git\/trees|contents)\//.test(c.args[1]))) {
    assert.ok(c.args[1].includes(SHA), c.args[1]);
  }
});

test('with a reader, a symlinked or truncated scripts/verify is unknown, never missing', () => {
  const make = (entries, truncated) =>
    recordingRun((args) => {
      if (args[1] === 'repos/o/r/commits/dev') return { code: 0, stdout: SHA, stderr: '' };
      if (args[1].includes('/git/trees/')) return treeAnswer(entries, truncated);
      if (args[1].includes('/protection')) return { code: 0, stdout: 'u', stderr: '' };
      return null;
    }).run;
  const sym = make(
    [
      ['120000', 'scripts/verify'],
      ['100755', '.githooks/pre-push']
    ],
    false
  );
  const f1 = auditLocalVerify(sym, {
    slug: 'o/r',
    reader: openSnapshot(sym, 'o/r', { branch: 'dev' })
  });
  assert.deepEqual(
    f1.map((f) => [f.check, f.actual]),
    [['verify-script', 'unknown']]
  );
  const tr = make([], true);
  const f2 = auditLocalVerify(tr, {
    slug: 'o/r',
    reader: openSnapshot(tr, 'o/r', { branch: 'dev' })
  });
  assert.deepEqual(
    f2.map((f) => [f.check, f.actual]),
    [
      ['verify-script', 'unknown'],
      ['pre-push-hook', 'unknown']
    ]
  );
  assert.match(f2[0].detail, /repo too large for one tree call/);
});

test('probeProductStandard with a reader: missing, anchors, and an unknown read', () => {
  const make = (answer) =>
    recordingRun((args) => {
      if (args[1] === 'repos/o/r/commits/dev') return { code: 0, stdout: SHA, stderr: '' };
      if (args[1].includes('/git/trees/')) return treeAnswer([['100644', PROFILE_REL_PATH]]);
      if (args[1].includes('/contents/')) return answer;
      return null;
    }).run;
  const probe = (answer) => {
    const run = make(answer);
    return probeProductStandard(run, {
      slug: 'o/r',
      reader: openSnapshot(run, 'o/r', { branch: 'dev' })
    });
  };
  assert.equal(probe(fail('HTTP 404')).profile, 'missing');
  assert.equal(probe(contentAnswer('kind: &k product\nx: *k\n')).profile, 'unparsable');
  const failed = probe(fail('API rate limit exceeded (HTTP 403)'));
  assert.equal(failed.profile, 'probe failed');
  assert.equal(failed.detail, READ_WHY.rateLimited);
});

test('probeProductStandard without a reader encodes the ref and keeps its argv otherwise', () => {
  const { run, calls } = recordingRun(() => fail('HTTP 404'));
  assert.equal(probeProductStandard(run, { slug: 'o/r', ref: 'dev' }).profile, 'missing');
  assert.equal(calls[0].args[1], `repos/o/r/contents/${PROFILE_REL_PATH}?ref=dev`);
  probeProductStandard(run, { slug: 'o/r', ref: '' });
  assert.equal(calls[1].args[1], `repos/o/r/contents/${PROFILE_REL_PATH}`);
  probeProductStandard(run, { slug: 'o/r', ref: 'dev&x=1' });
  assert.equal(calls[2].args[1], `repos/o/r/contents/${PROFILE_REL_PATH}?ref=dev%26x%3D1`);
});
