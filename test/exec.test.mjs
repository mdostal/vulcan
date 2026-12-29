import test from 'node:test';
import assert from 'node:assert/strict';
import { run, runHttp } from '../lib/exec.mjs';

function fakeFetchResolving(status, bodyText, ok = status >= 200 && status < 300) {
  return async () => ({
    status,
    ok,
    text: async () => bodyText
  });
}

test('runHttp: successful 200 JSON response', async () => {
  const original = global.fetch;
  global.fetch = fakeFetchResolving(200, JSON.stringify({ ok: true }));
  try {
    const res = await runHttp('POST', 'https://example.test/api', { body: { a: 1 } });
    assert.equal(res.code, 200);
    assert.equal(res.stdout, JSON.stringify({ ok: true }));
    assert.equal(res.stderr, '');
  } finally {
    global.fetch = original;
  }
});

test('runHttp: JSON-serializes an object body and sets Content-Type', async () => {
  const original = global.fetch;
  let capturedInit;
  global.fetch = async (_url, init) => {
    capturedInit = init;
    return { status: 200, ok: true, text: async () => '' };
  };
  try {
    await runHttp('POST', 'https://example.test/api', { body: { a: 1 } });
    assert.equal(capturedInit.body, JSON.stringify({ a: 1 }));
    assert.equal(capturedInit.headers['Content-Type'], 'application/json');
  } finally {
    global.fetch = original;
  }
});

test('runHttp: non-2xx response returns real status with body in stdout/stderr', async () => {
  const original = global.fetch;
  global.fetch = fakeFetchResolving(404, 'not found');
  try {
    const res = await runHttp('GET', 'https://example.test/missing');
    assert.equal(res.code, 404);
    assert.equal(res.stdout, 'not found');
    assert.equal(res.stderr, 'not found');
  } finally {
    global.fetch = original;
  }
});

test('runHttp: times out when fetch never resolves', async () => {
  const original = global.fetch;
  global.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  try {
    const res = await runHttp('GET', 'https://example.test/slow', { timeoutMs: 20 });
    assert.equal(res.code, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /timed out/);
  } finally {
    global.fetch = original;
  }
});

test('runHttp: rejected/thrown fetch call resolves to code 1 with clear message', async () => {
  const original = global.fetch;
  global.fetch = async () => {
    throw new Error('getaddrinfo ENOTFOUND example.test');
  };
  try {
    const res = await runHttp('GET', 'https://example.test/unreachable');
    assert.equal(res.code, 1);
    assert.equal(res.stdout, '');
    assert.ok(res.stderr.length > 0);
    assert.ok(!res.stderr.includes('ENOTFOUND'));
  } finally {
    global.fetch = original;
  }
});

test('run: opts.input is written to stdin', () => {
  const r = run(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
    input: 'from-stdin'
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'from-stdin');
});
