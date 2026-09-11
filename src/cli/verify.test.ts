import { describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { checkGodDrift } from './drift-check';
import { verifyGod } from './verify';

describe('verify command logic', () => {
  it('Given provisioned god, when vulcan verify test-god runs, then all bindings are confirmed', async () => {
    const stateRoot = await createProvisionedState();

    try {
      const result = await verifyGod('test-god', { stateRoot });

      expect(result.ok).toBe(true);
      expect(result.drift).toHaveLength(0);
      expect(result.checks.map((check) => check.message)).toEqual([
        'route binding "/api/v1/test-god" confirmed',
        'metadata binding "test-god" confirmed'
      ]);
    } finally {
      await fs.rm(stateRoot, { recursive: true, force: true });
    }
  });

  it('Given manually-modified routing, when vulcan drift-check test-god runs, then drift is detected and reported', async () => {
    const stateRoot = await createProvisionedState({
      routingTarget: 'http://manual-edit:9090'
    });

    try {
      const result = await checkGodDrift('test-god', { stateRoot });

      expect(result.ok).toBe(false);
      expect(result.drift).toHaveLength(1);
      expect(result.drift[0]).toMatchObject({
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
      });
    } finally {
      await fs.rm(stateRoot, { recursive: true, force: true });
    }
  });
});

async function createProvisionedState(options: { routingTarget?: string } = {}): Promise<string> {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vulcan-verify-fixture-'));
  const bindingsDir = path.join(stateRoot, '.vulcan', 'bindings');

  await fs.mkdir(bindingsDir, { recursive: true });
  await fs.writeFile(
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
  await fs.writeFile(
    path.join(stateRoot, 'routing.yaml'),
    [
      'routes:',
      '  - path: /api/v1/test-god',
      `    target: ${options.routingTarget ?? 'http://test-god:8080'}`
    ].join('\n'),
    'utf8'
  );
  await fs.writeFile(
    path.join(stateRoot, 'gods.yaml'),
    ['gods:', '  - id: test-god', '    name: Test God', '    domain: testing'].join('\n'),
    'utf8'
  );

  return stateRoot;
}
