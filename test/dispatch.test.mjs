import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchAndDefer } from '../lib/dispatch.mjs';

const taskBrief = { title: 'Name the new service', body: 'Brainstorm 5 candidate names.' };
const decisionSpec = {
  decision_type: 'choose',
  title: 'Pick a name for the new service',
  options: ['placeholder']
};

const CORE_API_URL = 'http://core-api.test:3000';
const CALLER_TOKEN = 'vulcan-test-caller-token';

async function withCoreApiEnv(overrides, fn) {
  const keys = [
    'PANTHEON_API_URL',
    'PANTHEON_CALLER_TOKEN',
    'PANTHEON_CALLER_TOKEN_FILE',
    'PANTHEON_SECRETS_DIR',
    'PANTHEON_CALLER_TOKEN_REF'
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) {
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  try {
    return await fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('dispatchAndDefer: full success routes POST through core-api /api/consus/decisions with Bearer token', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const runCalls = [];
      const runHttpCalls = [];

      const fakeRun = (cmd, args) => {
        runCalls.push({ cmd, args });
        return { code: 0, stdout: JSON.stringify({ id: 'task-123' }), stderr: '' };
      };
      const fakeRunHttp = async (method, url, opts) => {
        runHttpCalls.push({ method, url, opts });
        return { code: 201, stdout: JSON.stringify({ id: 'dec-1', url: 'https://consus/d/1' }), stderr: '' };
      };

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.deepEqual(result, {
        ok: true,
        decisionId: 'dec-1',
        decisionUrl: 'https://consus/d/1',
        taskId: 'task-123'
      });

      assert.equal(runCalls.length, 1);
      assert.equal(runCalls[0].cmd, 'multica');
      assert.deepEqual(runCalls[0].args, [
        'issue',
        'create',
        '--title',
        'Name the new service',
        '--description',
        'Brainstorm 5 candidate names.'
      ]);
      assert.ok(!runCalls[0].args.includes('--body'), '--body is not a multica issue create flag');

      assert.equal(runHttpCalls.length, 1);
      assert.equal(runHttpCalls[0].method, 'POST');
      assert.equal(runHttpCalls[0].url, `${CORE_API_URL}/api/consus/decisions`);
      assert.deepEqual(runHttpCalls[0].opts.headers, { Authorization: `Bearer ${CALLER_TOKEN}` });
      assert.equal(runHttpCalls[0].opts.body.decision_type, 'choose');
      assert.equal(runHttpCalls[0].opts.body.task_id, 'task-123');
    }
  );
});

test('dispatchAndDefer: forwards --workspace-id and --profile, never --body, and keeps multi-line bodies intact', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const runCalls = [];
      const fakeRun = (cmd, args) => {
        runCalls.push({ cmd, args });
        return { code: 0, stdout: JSON.stringify({ id: 'task-7' }), stderr: '' };
      };
      const fakeRunHttp = async () => ({ code: 201, stdout: JSON.stringify({ id: 'd', url: 'u' }), stderr: '' });
      const body = 'Line one.\nLine two.';

      const result = await dispatchAndDefer({
        taskBrief: { title: 'Branding for mdostal/x', description: body },
        decisionSpec,
        profile: 'dostal',
        workspaceId: 'ws-uuid-1',
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(result.ok, true);
      assert.deepEqual(runCalls[0].args, [
        'issue',
        'create',
        '--workspace-id',
        'ws-uuid-1',
        '--title',
        'Branding for mdostal/x',
        '--description',
        body,
        '--profile',
        'dostal'
      ]);
      assert.ok(!runCalls[0].args.includes('--body'));
    }
  );
});

test('dispatchAndDefer: no body means no --description flag at all', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const runCalls = [];
      const fakeRun = (cmd, args) => {
        runCalls.push({ cmd, args });
        return { code: 0, stdout: JSON.stringify({ id: 'task-8' }), stderr: '' };
      };
      const fakeRunHttp = async () => ({ code: 201, stdout: JSON.stringify({ id: 'd', url: 'u' }), stderr: '' });

      await dispatchAndDefer({ taskBrief: { title: 'T' }, decisionSpec, run: fakeRun, runHttp: fakeRunHttp });

      assert.deepEqual(runCalls[0].args, ['issue', 'create', '--title', 'T']);
    }
  );
});

test('dispatchAndDefer: Multica dispatch failure short-circuits before any core-api call', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const fakeRun = () => ({ code: 1, stdout: '', stderr: 'multica: not authenticated' });
      let runHttpCalled = false;
      const fakeRunHttp = async () => {
        runHttpCalled = true;
        return { code: 201, stdout: '{}', stderr: '' };
      };

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(result.ok, false);
      assert.equal(result.stage, 'dispatch');
      assert.match(result.error, /not authenticated/);
      assert.equal(result.taskId, undefined);
      assert.equal(runHttpCalled, false, 'runHttp must never be called when the dispatch fails');
    }
  );
});

test('dispatchAndDefer: missing core-api config creates no ticket (PANT-3788) and says how to get a token', async () => {
  await withCoreApiEnv({}, async () => {
    const runCalls = [];
    const fakeRun = (cmd, args) => {
      runCalls.push({ cmd, args });
      return { code: 0, stdout: JSON.stringify({ id: 'task-404' }), stderr: '' };
    };
    let runHttpCalled = false;
    const fakeRunHttp = async () => {
      runHttpCalled = true;
      return { code: 201, stdout: '{}', stderr: '' };
    };

    // Twice: a rerun must not leave a second stray ticket either.
    for (let i = 0; i < 2; i++) {
      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });
      assert.equal(result.ok, false);
      assert.equal(result.stage, 'config');
      assert.equal(result.taskId, undefined);
      assert.match(result.error, /PANTHEON_API_URL/);
      assert.match(result.error, /PANTHEON_CALLER_TOKEN/);
      assert.match(result.error, /portunus drop/);
      assert.match(result.error, /PANTHEON_CALLER_TOKEN_REF/);
    }
    assert.deepEqual(runCalls, [], 'no multica issue create without a token');
    assert.equal(runHttpCalled, false);
  });
});

test('dispatchAndDefer: token from a Portunus reference is used, and the ticket comes after it resolved', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN_REF: 'vulcan-caller-token' },
    async () => {
      const runCalls = [];
      const fakeRun = (cmd, args) => {
        runCalls.push({ cmd, args });
        if (cmd === 'portunus') return { code: 0, stdout: 'tok-from-portunus\n', stderr: '' };
        return { code: 0, stdout: JSON.stringify({ id: 'task-7' }), stderr: '' };
      };
      let auth;
      const fakeRunHttp = async (method, url, opts) => {
        auth = opts.headers.Authorization;
        return { code: 201, stdout: JSON.stringify({ id: 'dec-7', url: 'u' }), stderr: '' };
      };
      const result = await dispatchAndDefer({ taskBrief, decisionSpec, run: fakeRun, runHttp: fakeRunHttp });
      assert.equal(result.ok, true);
      assert.equal(auth, 'Bearer tok-from-portunus');
      assert.deepEqual(runCalls.map((c) => c.cmd), ['portunus', 'multica']);
      assert.ok(runCalls[0].args.includes('VULCAN_CALLER_TOKEN={{secret:vulcan-caller-token}}'));
    }
  );
});

test('dispatchAndDefer: core-api failure after successful dispatch includes taskId', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const fakeRun = () => ({ code: 0, stdout: JSON.stringify({ id: 'task-999' }), stderr: '' });
      const fakeRunHttp = async () => ({ code: 500, stdout: 'internal error', stderr: 'internal error' });

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(result.ok, false);
      assert.equal(result.stage, 'decision');
      assert.equal(result.taskId, 'task-999');
      assert.match(result.error, /internal error/);
    }
  );
});

test('dispatchAndDefer: malformed Consus response (missing id/url) is a schema-mismatch error, not silent undefined', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const fakeRun = () => ({ code: 0, stdout: JSON.stringify({ id: 'task-1' }), stderr: '' });
      const fakeRunHttp = async () => ({
        code: 200,
        stdout: JSON.stringify({ status: 'created' }), // no id/url
        stderr: ''
      });

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(result.ok, false);
      assert.equal(result.stage, 'decision');
      assert.equal(result.taskId, 'task-1');
      assert.match(result.error, /schema mismatch/);
      assert.equal(result.decisionId, undefined);
      assert.equal(result.decisionUrl, undefined);
    }
  );
});

test('dispatchAndDefer: non-JSON Consus response body is also a schema-mismatch error', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: CALLER_TOKEN },
    async () => {
      const fakeRun = () => ({ code: 0, stdout: JSON.stringify({ id: 'task-2' }), stderr: '' });
      const fakeRunHttp = async () => ({ code: 200, stdout: 'not json', stderr: '' });

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(result.ok, false);
      assert.equal(result.stage, 'decision');
      assert.equal(result.taskId, 'task-2');
      assert.match(result.error, /schema mismatch/);
    }
  );
});

test('dispatchAndDefer: PANTHEON_CALLER_TOKEN is sent as a bearer token and never leaks into an error', async () => {
  await withCoreApiEnv(
    { PANTHEON_API_URL: CORE_API_URL, PANTHEON_CALLER_TOKEN: 'super-secret-token' },
    async () => {
      const fakeRun = () => ({ code: 0, stdout: JSON.stringify({ id: 'task-3' }), stderr: '' });
      let capturedHeaders;
      let capturedUrl;
      const fakeRunHttp = async (method, url, opts) => {
        capturedUrl = url;
        capturedHeaders = opts.headers;
        return { code: 500, stdout: 'super-secret-token leaked in body?', stderr: 'super-secret-token leaked in body?' };
      };

      const result = await dispatchAndDefer({
        taskBrief,
        decisionSpec,
        run: fakeRun,
        runHttp: fakeRunHttp
      });

      assert.equal(capturedUrl, `${CORE_API_URL}/api/consus/decisions`);
      assert.equal(capturedHeaders.Authorization, 'Bearer super-secret-token');
      assert.equal(result.ok, false);
      assert.ok(!result.error.includes('super-secret-token'));
      assert.match(result.error, /\[REDACTED\]/);
    }
  );
});
