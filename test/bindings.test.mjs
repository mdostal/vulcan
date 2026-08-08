import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { checkProvisionDrift, verifyProvisionBindings } from '../lib/bindings.mjs';

test('verifyProvisionBindings confirms all expected bindings for a provisioned god', () => {
  const stateRoot = createProvisionedState();

  try {
    const result = verifyProvisionBindings('test-god', { stateRoot });

    assert.equal(result.ok, true);
    assert.deepEqual(result.drift, []);
    assert.deepEqual(
      result.checks.map((check) => check.message),
      ['route binding "/api/v1/test-god" confirmed', 'metadata binding "test-god" confirmed']
    );
  } finally {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('checkProvisionDrift reports manually-modified routing', () => {
  const stateRoot = createProvisionedState({ routingTarget: 'http://manual-edit:9090' });

  try {
    const result = checkProvisionDrift('test-god', { stateRoot });

    assert.equal(result.ok, false);
    assert.equal(result.drift.length, 1);
    assert.deepEqual(
      {
        kind: result.drift[0].kind,
        id: result.drift[0].id,
        message: result.drift[0].message,
        expected: result.drift[0].expected,
        actual: result.drift[0].actual
      },
      {
        kind: 'route',
        id: '/api/v1/test-god',
        message: 'route binding "/api/v1/test-god" drifted at "target"',
        expected: {
          path: '/api/v1/test-god',
          target: 'http://test-god:8080'
        },
        actual: {
          path: '/api/v1/test-god',
          target: 'http://manual-edit:9090'
        }
      }
    );
  } finally {
    fs.rmSync(stateRoot, { recursive: true, force: true });
  }
});

function createProvisionedState({ routingTarget = 'http://test-god:8080' } = {}) {
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-bindings-fixture-'));
  const bindingsDir = path.join(stateRoot, '.vulcan', 'bindings');

  fs.mkdirSync(bindingsDir, { recursive: true });
  fs.writeFileSync(
    path.join(bindingsDir, 'test-god.yaml'),
    [
      'god: test-god',
      'routes:',
      '  - path: /api/v1/test-god',
      '    target: http://test-god:8080',
      'metadata:',
      '  - id: test-god',
      '    name: Test God',
      '    domain: testing'
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(stateRoot, 'routing.yaml'),
    ['routes:', '  - path: /api/v1/test-god', `    target: ${routingTarget}`].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(stateRoot, 'gods.yaml'),
    ['gods:', '  - id: test-god', '    name: Test God', '    domain: testing'].join('\n'),
    'utf8'
  );

  return stateRoot;
}
