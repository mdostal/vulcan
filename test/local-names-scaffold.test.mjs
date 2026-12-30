import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
import {
  LOCAL_NAMES_SERVER_RELPATH,
  localNameForRepo,
  localNamesServerTemplate
} from '../lib/local-names/scaffold.mjs';
import {
  checkLocalNames,
  findFixedPorts,
  readLocalNamesBlock,
  registersName
} from '../lib/local-names-check.mjs';
import { provision } from '../lib/provision.mjs';

function request(port, host, reqPath = '/healthz') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, headers: { host } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('localNameForRepo derives valid unreserved DNS labels', () => {
  assert.equal(localNameForRepo('sosia'), 'sosia');
  assert.equal(localNameForRepo('My_Cool_App'), 'my-cool-app');
  assert.equal(localNameForRepo('localhost'), 'localhost-app');
  assert.equal(localNameForRepo('www'), 'www-app');
  assert.equal(localNameForRepo('front-door'), 'front-door-app');
  assert.equal(localNameForRepo('---'), 'app');
});

test('localNamesServerTemplate has no fixed default port and registers its name', () => {
  const code = localNamesServerTemplate('my-app');
  assert.deepEqual(findFixedPorts(code), []);
  assert.equal(registersName(code), true);
});

test('provisioned server/index.mjs listens on port 0 at loopback, registers name, and enforces Host check', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ln04-run-'));
  const regDir = path.join(tmp, 'local-names');
  const serverFile = path.join(tmp, 'server.mjs');
  fs.writeFileSync(serverFile, localNamesServerTemplate('demo-app'));

  let started = null;
  try {
    const mod = await import(`${pathToFileURL(serverFile).href}?t=${Date.now()}`);
    started = await mod.startServer({ dir: regDir });

    assert.equal(started.name, 'demo-app');
    assert.ok(started.port > 0);
    assert.equal(started.directUrl, `http://127.0.0.1:${started.port}`);

    const entryPath = path.join(regDir, 'demo-app.json');
    assert.ok(fs.existsSync(entryPath), 'expected registry entry to be written');
    const entry = JSON.parse(fs.readFileSync(entryPath, 'utf8'));
    assert.equal(entry.schema, 1);
    assert.equal(entry.name, 'demo-app');
    assert.equal(entry.url, started.directUrl);
    assert.equal(entry.pid, process.pid);
    assert.equal(entry.health, '/healthz');

    const okByName = await request(started.port, 'demo-app.localhost');
    assert.equal(okByName.status, 200);

    const okByDirect = await request(started.port, `127.0.0.1:${started.port}`);
    assert.equal(okByDirect.status, 200);

    const refused = await request(started.port, 'evil.example');
    assert.equal(refused.status, 421);

    await started.stop();
    started = null;
    assert.equal(fs.existsSync(entryPath), false, 'expected registry entry to be removed on stop');
  } finally {
    if (started) await started.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('provision() scaffolds local_names profile block and server/index.mjs, passes checkLocalNames, and never overwrites', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ln04-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ln04-meta-'));
  const local = path.join(codeRoot, 'newapp');
  fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), 'repos:\n  - name: newapp\n');

  const run = (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'gh' && a.startsWith('pr list')) return { code: 0, stdout: '[]', stderr: '' };
    if (cmd === 'gh' && a.startsWith('repo view') && args.includes('visibility')) {
      return { code: 0, stdout: 'PRIVATE', stderr: '' };
    }
    if (cmd === 'gh' && a.startsWith('repo view')) return { code: 0, stdout: 'main\n', stderr: '' };
    if (cmd === 'gh' && a.includes('/branches'))
      return { code: 0, stdout: 'main\ndev\n', stderr: '' };
    if (cmd === 'gh' && a.startsWith('api repos/mdostal/newapp --jq')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          allow_merge_commit: true,
          allow_squash_merge: true,
          allow_rebase_merge: false,
          delete_branch_on_merge: true
        }),
        stderr: ''
      };
    }
    if (cmd === 'multica' && a.startsWith('repo list')) {
      return { code: 0, stdout: 'git@github.com:mdostal/newapp.git\n', stderr: '' };
    }
    if (cmd === 'git' && a.includes('fetch')) return { code: 0, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newapp',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      noUiPlan: true
    });
    assert.deepEqual(
      rep.results.filter((r) => !r.ok),
      []
    );

    const profilePath = path.join(local, '.pHive', 'project-profile.yaml');
    const serverPath = path.join(local, LOCAL_NAMES_SERVER_RELPATH);
    assert.ok(fs.existsSync(profilePath));
    assert.ok(fs.existsSync(serverPath));

    const profile = yaml.load(fs.readFileSync(profilePath, 'utf8'));
    assert.deepEqual(readLocalNamesBlock(profile), { state: 'ok', name: 'newapp' });

    const serverCode = fs.readFileSync(serverPath, 'utf8');
    const probe = {
      tree: () => ({ ok: true, files: new Map([[LOCAL_NAMES_SERVER_RELPATH, {}]]) }),
      read: (rel) => (rel === LOCAL_NAMES_SERVER_RELPATH ? serverCode : null)
    };
    const check = checkLocalNames({ profile, repo: 'newapp', probe });
    assert.deepEqual(check.findings, []);

    // Defensive: never overwrites an existing server/index.mjs if setup-vision runs
    const customServer = '// hand-written server\n';
    fs.writeFileSync(serverPath, customServer);
    fs.rmSync(profilePath);
    const rep2 = await provision(undefined, {
      name: 'mdostal/newapp',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      noUiPlan: true
    });
    assert.deepEqual(
      rep2.results.filter((r) => !r.ok),
      []
    );
    assert.equal(fs.readFileSync(serverPath, 'utf8'), customServer);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('no template in templates/ contains a fixed default port', () => {
  const templatesDir = path.resolve('templates');
  for (const name of fs.readdirSync(templatesDir)) {
    const full = path.join(templatesDir, name);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    assert.deepEqual(findFixedPorts(text), [], `fixed port found in templates/${name}`);
  }
});
