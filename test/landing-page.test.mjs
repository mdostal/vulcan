// The public page (docs/index.html): what it promises is what the code does, and everything it needs is published.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, demoData, planSteps } from '../tools/landing-page/build.mjs';
import { parseArgs } from '../lib/cli-args.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const html = read('docs/index.html');
const css = read('docs/styles.css');
const js = read('docs/page.js');

test('the generated parts match what Vulcan writes today', () => {
  assert.equal(render(html), html, 'run node tools/landing-page/build.mjs');
});

test('every demo setting changes the rule file, and the plain set leaves some open', () => {
  const data = demoData();
  for (const layer of data) assert.ok(layer.choices.some((c) => c.lines.length), layer.id);
  assert.ok(data.some((l) => l.start.choice === null));
  assert.equal(planSteps().length, 6);
});

test('every local file the page loads exists', () => {
  const refs = [...html.matchAll(/(?:href|src|srcset)="([^"]+)"/g), ...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  const local = refs.filter((r) => !/^(#|https?:|docs\/|\.\/)/.test(r));
  assert.ok(local.length > 10);
  for (const ref of local) assert.ok(fs.existsSync(path.join(ROOT, 'docs', ref)), ref);
});

test('links into the docs lead to pages that exist', () => {
  for (const [, page] of html.matchAll(/href="docs\/([^"#]*)"/g)) {
    const file = page === '' ? 'index.md' : `${page.replace(/\/$/, '')}.md`;
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', file)), file);
  }
});

test('in-page links have a target', () => {
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.match(html, new RegExp(`id="${id}"`), id);
});

test('nothing is loaded from another site', () => {
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.doesNotMatch(html, /<link[^>]+rel="(?:stylesheet|preload|icon|preconnect)"[^>]+href="https?:/);
  assert.doesNotMatch(html, /<img[^>]+src="https?:/);
  assert.doesNotMatch(css + js, /https?:\/\//);
});

test('no internal names, home paths or private repos on the public pages', () => {
  const internal = /dragon|\.ts\.net|\/home\/|\/pantheon\/|dostal\/code|github\.com\/mdostal\/(?:pantheon|janus|argus|vesta)/i;
  for (const p of ['docs/index.html', 'docs/index.md', 'docs/quickstart.md', 'README.md']) assert.doesNotMatch(read(p), internal, p);
});

test('no machine names or machine paths in the rest of the docs and the code', () => {
  const machine = /\bdragon\b|\.ts\.net|(?<![\w./>-])\/(?:home\/(?!me\b|you\b|node\b)|pantheon\/)/i;
  const files = ['docs', 'lib', 'bin', 'server', 'tools', 'scripts', 'templates', 'settings'].flatMap((dir) =>
    fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => path.join(dir, f)));
  const text = ['README.md', 'VISION.md', 'CONTRIBUTING.md', ...files.filter((f) => /\.(md|mjs|ya?ml|html|js|example|service)$/.test(f))];
  assert.ok(text.length > 100);
  assert.deepEqual(text.filter((f) => machine.test(read(f))), []);
});

test('the quickstart runs from a clone, and the README says the same', () => {
  const code = [...html.matchAll(/<div class="command"><pre[^>]*><code>([\s\S]*?)<\/code>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
  assert.equal(code.length, 3);
  const readme = read('README.md');
  for (const line of code.join('\n').split('\n')) {
    assert.ok(readme.includes(line), line);
    assert.doesNotMatch(line, /^vulcan /, 'npm ci does not put vulcan on the PATH');
    if (line.startsWith('node bin/vulcan.mjs ')) assert.doesNotThrow(() => parseArgs(line.split(' ').slice(3)), line);
  }
});

test('both Pages workflows publish the tree scripts/build-pages makes', () => {
  for (const f of ['deploy-page.yml', 'deploy-docs.yml']) assert.match(read(`.github/workflows/${f}`), /run: scripts\/build-pages _site/);
});
