// The image holds only what the Dockerfile copies. A file the CLI reads at start
// but the Dockerfile leaves out makes every `docker run vulcan ...` crash (PANT-4650).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every `COPY <src>... <dest>` of the Dockerfile that lands in the app folder. */
function appCopies() {
  const lines = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').split('\n');
  return lines
    .filter((l) => l.startsWith('COPY '))
    .map((l) => l.trim().split(/\s+/).slice(1))
    .map((parts) => ({ sources: parts.slice(0, -1), dest: parts.at(-1) }))
    .filter(({ dest }) => dest.startsWith('./'));
}

test('the files the Dockerfile copies are enough to start the CLI', (t) => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-image-'));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  for (const { sources, dest } of appCopies()) {
    for (const src of sources) {
      const from = path.join(ROOT, src);
      const to = fs.statSync(from).isDirectory() ? path.join(app, dest) : path.join(app, dest, path.basename(src));
      fs.cpSync(from, to, { recursive: true });
    }
  }
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'));

  const run = spawnSync(process.execPath, [path.join(app, 'bin', 'vulcan.mjs'), '--help'], { cwd: app, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /vulcan provision/);
});

test('every template is in the image', () => {
  assert.ok(appCopies().some(({ sources, dest }) => sources.includes('templates') && dest === './templates'));
});
