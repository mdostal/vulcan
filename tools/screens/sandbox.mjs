#!/usr/bin/env node
// tools/screens/sandbox.mjs (PANT-3965, vs-20): run the real Vulcan server on
// invented example data, so every screen can be opened, crawled and pictured
// without touching the owner's files or GitHub.
//
//   node tools/screens/sandbox.mjs [--port 4210] [--dir <sandbox dir>] [--no-owner-file] [--web-origin <url>]
//
// --web-origin lets the web app on another port save (PANT-4057's capture
// saves a layer); the server's own list only has :5173. Default :5183.
//
// --no-owner-file starts with no settings file, as on a first run: /settings
// shows its empty state and /settings/setup the set picker.
//
// Everything lives in a fresh temp dir (or --dir): VULCAN_HOME with an owner
// settings file, a workspaces file with one example workspace, and a copy of
// hive.config.yaml. GitHub is never called: the server's `run` is a stub that
// answers the differences screen's `gh api` reads with example overrides
// (the same repos the drawings in .pHive/design/app-look/ use). Every other
// command answers "not found", so project rows show as not provisioned.
//
// The server's bearer token is written to <dir>/home/server-token. Pass it to
// the web app as VITE_SETTINGS_TOKEN or paste it where the screen asks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { startServer } from '../../server/index.mjs';
import { createWorkspace, addProjectToWorkspace } from '../../lib/workspace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s ?? '')).digest('hex');

// The repos the drawings show, each with the override on its working branch.
// `null` means the repo has no .vulcan/settings.yaml.
export const EXAMPLE_OVERRIDES = {
  'example/tools': [{ layer: 'tickets', choice: 'github-issues', reason: 'A small repo; its work is kept in GitHub Issues.' }],
  'example/planner': [{ layer: 'main_language', choice: 'python', reason: 'The planner uses a Python solver library.' }],
  'example/notes': [{ layer: 'ui_framework', choice: 'nextjs' }],
  'example/shop': [{ layer: 'merge_gate', choice: 'verify-local' }],
  'example/orders': [{ layer: 'models_keys', choice: 'keyless', reason: 'Orders calls no model and holds no key.' }],
  'example/site': [{ layer: 'git', choice: 'trunk', reason: 'A one-page site; every change goes straight to main.' }],
  'example/billing': null
};

/** The owner settings: the "ours" set, with example/site's reason accepted. */
function ownerSettings() {
  const site = EXAMPLE_OVERRIDES['example/site'][0];
  return {
    schema_version: 1,
    base: 'ours',
    accepted_deviations: [
      { repo: 'example/site', layer: site.layer, reason_sha256: sha256(site.reason), accepted_at: '2026-12-20T10:00:00Z' }
    ]
  };
}

/** A stand-in for lib/exec.mjs's run(): GitHub reads answered from EXAMPLE_OVERRIDES. */
export function exampleRun(cmd, args = []) {
  const notFound = { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' };
  if (cmd !== 'gh' || args[0] !== 'api') return notFound;
  const m = /^repos\/([^/]+\/[^/]+)\/(branches|commits|contents)\/([^?]+)(?:\?ref=(.*))?$/.exec(args[1] || '');
  if (!m) return notFound;
  const [, slug, kind, rest] = m;
  if (!(slug in EXAMPLE_OVERRIDES)) return notFound;
  if (kind === 'branches') return decodeURIComponent(rest) === 'dev' ? { code: 0, stdout: 'dev\n', stderr: '' } : notFound;
  if (kind === 'commits') return { code: 0, stdout: sha256(slug).slice(0, 40) + '\n', stderr: '' };
  const overrides = EXAMPLE_OVERRIDES[slug];
  if (!overrides) return notFound;
  const text = yaml.dump({ schema_version: 1, overrides });
  return { code: 0, stdout: Buffer.from(text).toString('base64'), stderr: '' };
}

export async function startSandbox({ port = 4210, dir = null, ownerFile = true, webOrigin = 'http://127.0.0.1:5183', log = console.log } = {}) {
  const root = dir ? path.resolve(dir) : fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-sandbox-'));
  const home = path.join(root, 'home');
  const codeRoot = path.join(root, 'code');
  const metaRepo = path.join(codeRoot, 'pantheon-v2');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(metaRepo, { recursive: true });
  const settingsFile = path.join(home, 'settings.yaml');
  if (ownerFile) fs.writeFileSync(settingsFile, yaml.dump(ownerSettings()));
  else fs.rmSync(settingsFile, { force: true });

  const workspacesFile = path.join(root, 'workspaces.yaml');
  if (!fs.existsSync(workspacesFile)) {
    const now = () => '2026-12-01T09:00:00Z';
    let text = createWorkspace('', 'example-studio', 'Example studio', { description: 'Four small products made by one person.', now });
    for (const slug of ['example/shop', 'example/site', 'example/notes', 'example/orders']) {
      text = addProjectToWorkspace(text, 'example-studio', slug);
    }
    text = createWorkspace(text, 'example-tools', 'Example tools', { now });
    fs.writeFileSync(workspacesFile, text);
  }

  const hiveConfigPath = path.join(root, 'hive.config.yaml');
  if (!fs.existsSync(hiveConfigPath)) fs.copyFileSync(path.join(repoRoot, 'hive.config.yaml'), hiveConfigPath);

  const env = { ...process.env, VULCAN_HOME: home, VULCAN_CODE_ROOT: codeRoot, VULCAN_META_REPO: metaRepo };
  delete env.VULCAN_SETTINGS;
  delete env.VULCAN_SETTINGS_SET;
  const app = await startServer({
    port,
    env,
    home,
    log,
    workspacesFile,
    hiveConfigPath,
    run: exampleRun,
    allowedOrigins: [webOrigin],
    probeStateOpts: { run: exampleRun, codeRoot, metaRepo },
    differenceEntries: Object.keys(EXAMPLE_OVERRIDES).map((slug) => ({ slug }))
  });
  log(`sandbox: ${root} (token: ${path.join(home, 'server-token')})`);
  return { app, root, home };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startSandbox({
    port: Number(arg('--port', 4210)),
    dir: arg('--dir', null),
    ownerFile: !process.argv.includes('--no-owner-file'),
    webOrigin: arg('--web-origin', 'http://127.0.0.1:5183')
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
