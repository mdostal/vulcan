// Recording fakes for gh, git and multica (vs-01 parity goldens).
//
// makeRecordingFakes() builds a sandbox: a fake PATH dir whose `gh`, `git` and
// `multica` all run test/helpers/recording-fake-bin.mjs, a state dir holding
// the fake GitHub (one bare repo per owner/repo under state/remotes) and the
// call log, and a sandbox HOME. Every spawned call lands in record.jsonl with
// its argv; every `git push` to a fake remote also records the branch, the
// commit messages and the pushed file bytes, read from the pushed objects.
//
// Git runs with a fixed author, committer and dates so commit ids repeat, and
// with its own global config so the host's config never leaks in.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sandboxEnv } from './sandbox-env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_BIN = path.join(HERE, 'recording-fake-bin.mjs');
const FIXED_CLOCK = path.join(HERE, 'fixed-clock.mjs');
export const VULCAN_BIN = path.join(HERE, '..', '..', 'bin', 'vulcan.mjs');

// Host env that changes what Vulcan does; dropped from every fake run (a
// scenario can still set one on purpose through vulcan(args, { env })).
const HOST_ENV_PREFIXES = ['VULCAN_', 'PANTHEON_', 'MNEMOSYNE_', 'MULTICA_', 'GIT_', 'GH_'];
const HOST_ENV = ['GITHUB_TOKEN', 'CORE_API_URL', 'NODE_OPTIONS'];

export const GIT_IDENTITY = Object.freeze({
  GIT_AUTHOR_NAME: 'Vulcan Golden',
  GIT_AUTHOR_EMAIL: 'golden@vulcan.example.com',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'Vulcan Golden',
  GIT_COMMITTER_EMAIL: 'golden@vulcan.example.com',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z'
});

function realGit() {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(dir, 'git');
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* next */
    }
  }
  return 'git';
}

export function makeRecordingFakes({ rules = [] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-golden-')));
  const state = path.join(root, 'state');
  const binDir = path.join(root, 'bin');
  const home = path.join(root, 'home');
  for (const d of [state, binDir, home, path.join(state, 'remotes')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const gitBin = realGit();
  for (const name of ['gh', 'git', 'multica']) {
    const p = path.join(binDir, name);
    fs.writeFileSync(
      p,
      `#!/bin/sh\nexec "${process.execPath}" "${FAKE_BIN}" ${name} "$@"\n`
    );
    fs.chmodSync(p, 0o755);
  }
  // lsof and ps (maintain's local-names "not on the list" check, ln-05) see
  // an empty process table, so the host's running apps never reach a golden.
  for (const name of ['lsof', 'ps']) {
    const p = path.join(binDir, name);
    fs.writeFileSync(p, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(p, 0o755);
  }
  const gitconfig = path.join(state, 'gitconfig');
  fs.writeFileSync(
    gitconfig,
    [
      '[init]',
      '\tdefaultBranch = main',
      '[protocol "file"]',
      '\tallow = always',
      '[advice]',
      '\tdetachedHead = false',
      '[user]',
      `\tname = ${GIT_IDENTITY.GIT_AUTHOR_NAME}`,
      `\temail = ${GIT_IDENTITY.GIT_AUTHOR_EMAIL}`,
      `[url "file://${path.join(state, 'remotes')}/"]`,
      '\tinsteadOf = git@github.com:',
      '\tinsteadOf = https://github.com/',
      '\tinsteadOf = ssh://git@github.com/',
      ''
    ].join('\n')
  );
  const gitEnv = {
    ...GIT_IDENTITY,
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0'
  };
  const fakes = {
    root,
    state,
    binDir,
    home,
    gitEnv,
    env(extra = {}) {
      const base = sandboxEnv(home);
      for (const k of Object.keys(base)) {
        if (HOST_ENV.includes(k) || HOST_ENV_PREFIXES.some((p) => k.startsWith(p))) delete base[k];
      }
      return {
        ...base,
        ...gitEnv,
        FAKE_STATE: state,
        FAKE_REAL_GIT: gitBin,
        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        TZ: 'UTC',
        NODE_OPTIONS: `--import=${pathToFileURL(FIXED_CLOCK).href}`,
        ...extra
      };
    },
    setRules(next) {
      fs.writeFileSync(path.join(state, 'rules.json'), JSON.stringify(next, null, 2));
      fs.rmSync(path.join(state, 'rule-uses.json'), { force: true });
    },
    git(args, opts = {}) {
      return execFileSync(gitBin, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...gitEnv },
        ...opts
      });
    },
    remoteDir: (slug) => path.join(state, 'remotes', `${slug}.git`),
    remoteUrl: (slug) => `file://${path.join(state, 'remotes', `${slug}.git`)}`,
    // A fake GitHub repo. branches: { name: { 'path': 'text' | { content, mode } } };
    // each branch is one commit on top of the first branch listed.
    createRemote(slug, { branches = { main: {} }, settings = {} } = {}) {
      const bare = fakes.remoteDir(slug);
      fs.mkdirSync(path.dirname(bare), { recursive: true });
      fakes.git(['init', '--quiet', '--bare', '--initial-branch=main', bare]);
      fs.writeFileSync(
        path.join(path.dirname(bare), `${path.basename(slug)}.settings.json`),
        JSON.stringify(settings, null, 2)
      );
      const work = fs.mkdtempSync(path.join(root, 'seed-'));
      fakes.git(['init', '--quiet', '--initial-branch=main', work]);
      let first = null;
      for (const [branch, files] of Object.entries(branches)) {
        if (first) fakes.git(['-C', work, 'checkout', '--quiet', '-B', branch, first]);
        else fakes.git(['-C', work, 'checkout', '--quiet', '-B', branch]);
        for (const [rel, spec] of Object.entries(files)) {
          const p = path.join(work, rel);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          const { content, mode } = typeof spec === 'string' ? { content: spec } : spec;
          fs.writeFileSync(p, content);
          if (mode) fs.chmodSync(p, mode);
        }
        fakes.git(['-C', work, 'add', '-A']);
        fakes.git(['-C', work, 'commit', '--quiet', '--allow-empty', '-m', `fixture: ${branch}`]);
        fakes.git(['-C', work, 'push', '--quiet', bare, `HEAD:refs/heads/${branch}`]);
        if (!first) first = branch;
      }
      fs.rmSync(work, { recursive: true, force: true });
      const head = settings.default_branch || Object.keys(branches)[0];
      fakes.git(['--git-dir', bare, 'symbolic-ref', 'HEAD', `refs/heads/${head}`]);
      return bare;
    },
    // A local checkout of a fake remote; its origin keeps the GitHub URL.
    clone(slug, dest) {
      fakes.git(['clone', '--quiet', `git@github.com:${slug}.git`, dest]);
      return dest;
    },
    // Seed the fake Multica workspace: { agent: [...], project: [...], ... }.
    seedMultica(db) {
      fs.writeFileSync(path.join(state, 'multica.json'), JSON.stringify(db, null, 2));
    },
    multica() {
      const p = path.join(state, 'multica.json');
      return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
    },
    records() {
      const p = path.join(state, 'record.jsonl');
      if (!fs.existsSync(p)) return [];
      return fs
        .readFileSync(p, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    },
    resetRecords() {
      fs.rmSync(path.join(state, 'record.jsonl'), { force: true });
    },
    // Run bin/vulcan.mjs with the fakes on PATH.
    vulcan(args, { cwd = root, env = {} } = {}) {
      fakes.resetRecords();
      const r = spawnSync(process.execPath, [VULCAN_BIN, ...args], {
        cwd,
        encoding: 'utf8',
        env: fakes.env(env),
        timeout: 120000
      });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr, records: fakes.records() };
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  if (rules.length) fakes.setRules(rules);
  return fakes;
}

// --- normalisation -------------------------------------------------------------
// Goldens must not change between runs: temp dirs, the sandbox root, run ids
// and wall-clock times are replaced with stable placeholders.
const ESC = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function normalizer({ root, extra = [] }) {
  const tmp = fs.realpathSync(os.tmpdir());
  const pairs = [
    ...extra,
    [new RegExp(ESC(root), 'g'), '<ROOT>'],
    // mkdtemp suffixes: <tmp>/vulcan-wow-repo-AbC123 -> <TMP>/vulcan-wow-repo-XXXXXX
    [new RegExp(`(?:${ESC(tmp)}|${ESC(os.tmpdir())})/([A-Za-z0-9._-]*?-)[A-Za-z0-9]{6}(?=[/"'\\s:]|$)`, 'gm'), '<TMP>/$1XXXXXX'],
    [new RegExp(`${ESC(tmp)}(?=/)`, 'g'), '<TMP>'],
    [/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<TIME>'],
    [/\b1[6-9]\d{11}\b/g, '<EPOCH_MS>'],
    [new RegExp(ESC(process.execPath), 'g'), '<NODE>']
  ];
  const str = (s) => {
    let out = s;
    for (const [re, rep] of pairs) out = out.replace(re, rep);
    return out;
  };
  const deep = (v) => {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [str(k), deep(x)]));
    }
    return v;
  };
  return deep;
}

// Pull the parts a golden keeps out of one fake run's records.
export function summarizeRecords(records) {
  const calls = records.map((r) => ({
    bin: r.bin,
    argv: r.argv,
    ...(r.stdin !== undefined ? { stdin: r.stdin } : {}),
    ...(r.code !== undefined ? { code: r.code } : {})
  }));
  const pushes = records.filter((r) => r.push).map((r) => r.push);
  const flag = (argv, f) => {
    const i = argv.indexOf(f);
    return i === -1 ? undefined : argv[i + 1];
  };
  const prs = records
    .filter((r) => r.bin === 'gh' && r.argv[0] === 'pr' && r.argv[1] === 'create')
    .map((r) => ({
      repo: flag(r.argv, '--repo'),
      base: flag(r.argv, '--base'),
      head: flag(r.argv, '--head'),
      title: flag(r.argv, '--title'),
      body: flag(r.argv, '--body') ?? (r.argv.includes('--body-file') ? r.stdin : undefined)
    }));
  const issues = records
    .filter((r) => r.bin === 'multica' && r.argv.includes('issue') && r.argv.includes('create'))
    .map((r) => ({ title: flag(r.argv, '--title'), argv: r.argv, stdin: r.stdin }));
  return { calls, pushes, prs, issues };
}

export function parseMaybeJson(s) {
  const t = (s || '').trim();
  if (!t) return '';
  try {
    return JSON.parse(t);
  } catch {
    return s;
  }
}
