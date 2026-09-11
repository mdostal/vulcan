import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import * as yaml from 'js-yaml';
import { AurigaManager } from './auriga';
import { MetadataManager } from './metadata';
import { atomicWriteWithBackup } from './file-utils';

const TEMP_DIR = path.join(__dirname, '..', '..', 'test-temp-fixtures');

describe('AurigaManager', () => {
  const configPath = path.join(TEMP_DIR, 'routing.yaml');
  let manager: AurigaManager;

  beforeEach(async () => {
    await fs.mkdir(TEMP_DIR, { recursive: true });
    manager = new AurigaManager(configPath);
  });

  afterEach(async () => {
    await fs.rm(TEMP_DIR, { recursive: true, force: true });
  });

  it('Given Auriga routing.yaml, when I add a route, then the file contains the new entry and is valid YAML', async () => {
    await manager.addRoute({ path: '/api/v1/test', target: 'http://test:8080' });
    const content = await fs.readFile(configPath, 'utf8');
    const parsed = yaml.load(content) as Record<string, unknown>;
    expect(parsed.routes).toBeDefined();
    expect(parsed.routes).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((parsed.routes as any[])[0]).toEqual({
      path: '/api/v1/test',
      target: 'http://test:8080'
    });
  });

  it('updates an existing route idempotently', async () => {
    await manager.addRoute({ path: '/api/v1/test', target: 'http://test:8080' });
    await manager.addRoute({ path: '/api/v1/test', target: 'http://test:9090' });
    const content = await fs.readFile(configPath, 'utf8');
    const parsed = yaml.load(content) as Record<string, unknown>;
    expect(parsed.routes).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((parsed.routes as any[])[0].target).toBe('http://test:9090');
  });

  it('removes a route', async () => {
    await manager.addRoute({ path: '/api/v1/test', target: 'http://test:8080' });
    await manager.removeRoute('/api/v1/test');
    const content = await fs.readFile(configPath, 'utf8');
    const parsed = yaml.load(content) as Record<string, unknown>;
    expect(parsed.routes).toHaveLength(0);
  });
});

describe('MetadataManager', () => {
  const configPath = path.join(TEMP_DIR, 'gods.yaml');
  let manager: MetadataManager;

  beforeEach(async () => {
    await fs.mkdir(TEMP_DIR, { recursive: true });
    manager = new MetadataManager(configPath);
  });

  afterEach(async () => {
    await fs.rm(TEMP_DIR, { recursive: true, force: true });
  });

  it('Given gods.yaml, when I add a metadata entry, then the file contains the entry and is valid YAML', async () => {
    await manager.addGod({ id: 'vulcan', name: 'Vulcan' });
    const content = await fs.readFile(configPath, 'utf8');
    const parsed = yaml.load(content) as Record<string, unknown>;
    expect(parsed.gods).toBeDefined();
    expect(parsed.gods).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((parsed.gods as any[])[0]).toEqual({ id: 'vulcan', name: 'Vulcan' });
  });
});

describe('atomicWriteWithBackup', () => {
  const filePath = path.join(TEMP_DIR, 'test.txt');

  beforeEach(async () => {
    await fs.mkdir(TEMP_DIR, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(TEMP_DIR, { recursive: true, force: true });
  });

  it('Given a write failure, when rollback executes, then the original file is restored from backup', async () => {
    await fs.writeFile(filePath, 'original content', 'utf8');

    const originalRename = fs.rename;
    try {
      // Mock rename to fail
      (fs as Record<string, unknown>).rename = async () => {
        throw new Error('Simulated write failure');
      };

      await expect(atomicWriteWithBackup(filePath, 'new content')).rejects.toThrow(
        'Simulated write failure'
      );

      // The original content should be restored
      const content = await fs.readFile(filePath, 'utf8');
      expect(content).toBe('original content');
    } finally {
      (fs as Record<string, unknown>).rename = originalRename;
    }
  });
});
