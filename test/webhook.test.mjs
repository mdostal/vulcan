import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findUntrackedIssues,
  hookProblems,
  importOpenIssues,
  installIssuesWebhook,
  probeIssuesWebhook,
  resolveWebhookSecret,
  resolveWebhookUrl
} from '../lib/webhook.mjs';

const SLUG = 'acme/widget';
const URL_ = 'https://pantheon.example.com/api/github/webhook';
const SECRET = 's3cret-value';
const ENV = { PANTHEON_WEBHOOK_URL: URL_ };
const noSleep = async () => {};

const goodHook = (over = {}) => ({
  id: 7,
  active: true,
  events: ['issues'],
  config: { url: URL_, content_type: 'json' },
  last_response: { code: 202, status: 'active' },
  ...over
});

/**
 * A fake gh/portunus/multica runner over an in-memory set of hooks. A ping
 * records a delivery answered `pingCode`. Calls are recorded with their stdin.
 */
function fakeGitHub({
  hooks = [],
  pingCode = 202,
  secret = SECRET,
  openIssues = [],
  tickets = {},
  oldCli = false
} = {}) {
  const state = { hooks: hooks.map((h) => structuredClone(h)), deliveries: {}, nextId: 100 };
  const calls = [];
  const ok = (v = '') => ({
    code: 0,
    stdout: typeof v === 'string' ? v : JSON.stringify(v),
    stderr: ''
  });
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ argv: [cmd, ...args], input: opts.input });
    if (cmd === 'portunus') {
      return secret ? ok(secret) : { code: 1, stdout: '', stderr: 'no such reference' };
    }
    if (cmd === 'multica') {
      const meta = args[args.indexOf('--metadata') + 1];
      const [key, ...rest] = meta.split('=');
      // tickets: url -> 'key' or 'key:cancelled'. The current CLI hides
      // cancelled tickets without --include-closed; an old one rejects it.
      const closedFlag = args.includes('--include-closed');
      if (closedFlag && oldCli) {
        return { code: 1, stdout: '', stderr: 'unknown flag: --include-closed' };
      }
      const [tkey, status] = String(tickets[rest.join('=')] || '').split(':');
      const found = tkey === key && (status !== 'cancelled' || closedFlag || oldCli);
      return ok({ issues: found ? [{ id: 'x' }] : [], total: found ? 1 : 0 });
    }
    if (cmd !== 'gh') throw new Error(`unexpected ${cmd}`);
    const method = args[1] === '-X' ? args[2] : 'GET';
    const route = args[1] === '-X' ? args[3] : args.find((a) => a.startsWith('repos/'));
    if (route === `repos/${SLUG}/hooks?per_page=100`) return ok(state.hooks);
    if (route.startsWith(`repos/${SLUG}/issues?state=open`)) return ok(openIssues.join('\n'));
    let m = route.match(/hooks\/(\d+)\/deliveries/);
    if (m) return ok(state.deliveries[m[1]] || []);
    m = route.match(/hooks\/(\d+)\/pings$/);
    if (m) {
      const list = (state.deliveries[m[1]] ||= []);
      list.unshift({ id: list.length + 1, event: 'ping', status_code: pingCode });
      return ok('');
    }
    if (method === 'POST' && route === `repos/${SLUG}/hooks`) {
      const body = JSON.parse(opts.input);
      const hook = { id: state.nextId++, ...body, last_response: { code: null } };
      state.hooks.push(hook);
      return ok(hook);
    }
    m = route.match(/hooks\/(\d+)$/);
    if (m && method === 'PATCH') {
      const hook = state.hooks.find((h) => String(h.id) === m[1]);
      Object.assign(hook, JSON.parse(opts.input));
      return ok(hook);
    }
    if (m && method === 'DELETE') {
      state.hooks = state.hooks.filter((h) => String(h.id) !== m[1]);
      return ok('');
    }
    throw new Error(`unexpected gh ${args.join(' ')}`);
  };
  const writes = () =>
    calls.filter((c) => c.argv[0] === 'gh' && ['POST', 'PATCH', 'DELETE'].includes(c.argv[3]));
  return { run, calls, state, writes };
}

test('resolveWebhookUrl: requires https, the receiver path and a public host', () => {
  assert.equal(resolveWebhookUrl({ PANTHEON_WEBHOOK_URL: URL_ + '/' }).url, URL_);
  assert.match(resolveWebhookUrl({}).error, /not set/);
  assert.match(
    resolveWebhookUrl({ PANTHEON_WEBHOOK_URL: 'http://x.example.com/api/github/webhook' }).error,
    /https/
  );
  assert.match(
    resolveWebhookUrl({ PANTHEON_WEBHOOK_URL: 'https://x.example.com/hook' }).error,
    /end in/
  );
  assert.match(
    resolveWebhookUrl({ PANTHEON_WEBHOOK_URL: 'https://localhost/api/github/webhook' }).error,
    /not public/
  );
  assert.match(
    resolveWebhookUrl({ PANTHEON_WEBHOOK_URL: 'https://100.70.1.2/api/github/webhook' }).error,
    /not public/
  );
});

test('resolveWebhookSecret: reads the github-webhook reference through portunus resolve --exec', () => {
  const gh = fakeGitHub();
  assert.equal(resolveWebhookSecret({}, { run: gh.run }), SECRET);
  const argv = gh.calls[0].argv;
  assert.deepEqual(argv.slice(0, 5), [
    'portunus',
    'resolve',
    '--exec',
    'env',
    'VULCAN_WEBHOOK_SECRET={{secret:github-webhook}}'
  ]);
  assert.equal(
    resolveWebhookSecret({ PANTHEON_WEBHOOK_SECRET_REF: 'other' }, { run: gh.run }),
    SECRET
  );
  assert.match(gh.calls[1].argv[4], /secret:other/);
  assert.equal(resolveWebhookSecret({}, { run: fakeGitHub({ secret: '' }).run }), '');
});

test('hookProblems: a right hook answered 2xx has none', () => {
  assert.deepEqual(hookProblems(goodHook(), { url: URL_ }), []);
  assert.deepEqual(hookProblems(goodHook({ events: ['push', 'issues'] })), []);
  const bad = hookProblems(
    goodHook({ active: false, events: ['push'], last_response: { code: 401 } })
  );
  assert.equal(bad.length, 3);
  assert.match(bad.join(';'), /inactive.*lack issues.*answered 401/);
  assert.match(hookProblems(goodHook({ last_response: { code: null } })).join(), /unverified/);
});

test('probeIssuesWebhook: ignores non-Pantheon hooks', () => {
  const other = { id: 1, events: ['push'], config: { url: 'https://ci.example.com/hook' } };
  const gh = fakeGitHub({ hooks: [other] });
  assert.equal(probeIssuesWebhook(gh.run, SLUG).state, 'missing');
  const gh2 = fakeGitHub({ hooks: [other, goodHook()] });
  const p = probeIssuesWebhook(gh2.run, SLUG, { url: URL_ });
  assert.equal(p.state, 'ok');
  assert.equal(p.hook.id, 7);
});

test('install: no hook → creates one issues hook with the secret on stdin, ping answered 202', async () => {
  const gh = fakeGitHub();
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.action, 'created');
  assert.match(r.detail, /ping answered 202/);
  assert.equal(gh.state.hooks.length, 1);
  const create = gh.calls.find(
    (c) => c.argv.includes('POST') && c.argv.includes(`repos/${SLUG}/hooks`)
  );
  const body = JSON.parse(create.input);
  assert.deepEqual(body.events, ['issues']);
  assert.equal(body.config.url, URL_);
  assert.equal(body.config.content_type, 'json');
  assert.equal(body.config.secret, SECRET);
  // The secret is never in any argv.
  for (const c of gh.calls) assert.ok(!c.argv.join(' ').includes(SECRET), c.argv.join(' '));
});

test('install: second run changes nothing', async () => {
  const gh = fakeGitHub();
  await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  gh.state.hooks[0].last_response = { code: 202 };
  const before = gh.writes().length;
  const portunusBefore = gh.calls.filter((c) => c.argv[0] === 'portunus').length;
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.action, 'unchanged');
  assert.equal(r.ok, true);
  assert.equal(gh.writes().length, before);
  assert.equal(gh.calls.filter((c) => c.argv[0] === 'portunus').length, portunusBefore);
});

test('install: a failing (401) hook gets its secret re-sent; events are widened, never narrowed', async () => {
  const gh = fakeGitHub({
    hooks: [goodHook({ events: ['push', 'release'], last_response: { code: 401 } })]
  });
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.action, 'updated');
  assert.deepEqual(gh.state.hooks[0].events, ['push', 'release', 'issues']);
  assert.equal(gh.state.hooks[0].config.secret, SECRET);
});

test('install: duplicate Pantheon hooks are deleted, keeping the one on the wanted URL', async () => {
  const old = goodHook({
    id: 3,
    config: { url: 'https://old.example.com/api/github/webhook', content_type: 'json' }
  });
  const gh = fakeGitHub({ hooks: [old, goodHook()] });
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(
    gh.state.hooks.map((h) => h.id),
    [7]
  );
});

test('install: ping answered 401 fails and says the secret does not match', async () => {
  const gh = fakeGitHub({ pingCode: 401 });
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.match(r.detail, /401.*secret does not match/);
});

test('install: no secret in Portunus fails before writing anything', async () => {
  const gh = fakeGitHub({ secret: '' });
  const r = await installIssuesWebhook(gh.run, SLUG, { env: ENV, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.match(r.detail, /github-webhook/);
  assert.equal(gh.writes().length, 0);
});

test('install: no PANTHEON_WEBHOOK_URL fails without calling GitHub', async () => {
  const gh = fakeGitHub();
  const r = await installIssuesWebhook(gh.run, SLUG, { env: {}, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(gh.calls.length, 0);
});

test('findUntrackedIssues: open issues without a github_issue (or githubUrl) ticket', () => {
  const base = 'https://github.com/acme/widget/issues/';
  const gh = fakeGitHub({
    openIssues: [base + '1', base + '2', base + '3'],
    tickets: { [base + '1']: 'github_issue', [base + '3']: 'githubUrl' }
  });
  const r = findUntrackedIssues(gh.run, SLUG);
  assert.equal(r.ok, true);
  assert.equal(r.open, 3);
  assert.deepEqual(r.untracked, [base + '2']);
  const list = gh.calls.find((c) => c.argv[0] === 'gh').argv;
  assert.ok(list.includes('--paginate'));
  assert.match(list.join(' '), /select\(\.pull_request == null\)/);
});

// Review F1: mdostal/consus#191 is open and its only ticket is cancelled.
test('findUntrackedIssues: an issue whose only ticket is cancelled counts as tracked', () => {
  const url = 'https://github.com/acme/widget/issues/7';
  const gh = fakeGitHub({ openIssues: [url], tickets: { [url]: 'github_issue:cancelled' } });
  const r = findUntrackedIssues(gh.run, SLUG);
  assert.deepEqual(r.untracked, []);
  const lists = gh.calls.filter((c) => c.argv[0] === 'multica');
  assert.equal(lists.length, 1);
  assert.ok(lists[0].argv.includes('--include-closed'));
});

test('findUntrackedIssues: an older multica without --include-closed falls back to the plain list', () => {
  const url = 'https://github.com/acme/widget/issues/7';
  const gh = fakeGitHub({
    openIssues: [url, url.replace('7', '8')],
    tickets: { [url]: 'github_issue:cancelled' },
    oldCli: true
  });
  const r = findUntrackedIssues(gh.run, SLUG);
  assert.equal(r.ok, true);
  assert.deepEqual(r.untracked, [url.replace('7', '8')]);
});

test('importOpenIssues: posts import-open with the caller token and reports counts', async () => {
  let seen;
  const runHttp = async (method, url, opts) => {
    seen = { method, url, opts };
    return {
      code: 200,
      stdout: JSON.stringify({ created: 2, linked: 1, truncated: false }),
      stderr: ''
    };
  };
  const env = { PANTHEON_API_URL: 'http://core:8080/', PANTHEON_CALLER_TOKEN: 'tok' };
  const r = await importOpenIssues(SLUG, { env, runHttp });
  assert.equal(r.ok, true);
  assert.equal(r.created, 2);
  assert.equal(seen.method, 'POST');
  assert.equal(seen.url, 'http://core:8080/api/github/repos/acme/widget/issues/import-open');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
});

test('importOpenIssues: 403 names the caller route and never echoes the token', async () => {
  const runHttp = async () => ({ code: 403, stdout: '', stderr: 'forbidden for tok' });
  const env = { PANTHEON_API_URL: 'http://core:8080', PANTHEON_CALLER_TOKEN: 'tok' };
  const r = await importOpenIssues(SLUG, { env, runHttp });
  assert.equal(r.ok, false);
  assert.match(r.detail, /pantheon-callers\.yaml/);
  assert.ok(!r.detail.includes('tok '), r.detail);
});
