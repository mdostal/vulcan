// Parity golden scenarios (vs-01, PANT-3946).
//
// Each scenario builds a fresh fake world (fake GitHub remotes, a code root
// with the meta repo, a pantheon home with pantheon-v2, a seeded Multica
// workspace), runs one Vulcan CLI command against it through the recording
// fakes, and returns everything Vulcan produced: exit code, stdout, stderr,
// the argv of every gh/git/multica call, every push (branch, commit messages,
// pushed file bytes), every PR title/body, every Multica issue, the Multica
// state afterwards, local commits it left in the meta repo, and, for maintain
// and fleet, each finding's blocking/advisory status.
//
// test/goldens.test.mjs compares these against test/fixtures/goldens/;
// test/helpers/regenerate-goldens.mjs (and only it) writes them.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VULCAN_BIN,
  makeRecordingFakes,
  normalizer,
  parseMaybeJson,
  summarizeRecords
} from './recording-fakes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, '..', 'fixtures');
export const GOLDEN_DIR = path.join(FIXTURES, 'goldens');
const REPOS = path.join(FIXTURES, 'repos');

/** Every file under a fixture dir: { 'rel/path': { content, mode? } }. */
export function fixtureTree(name) {
  const base = path.join(REPOS, name);
  const out = {};
  const walk = (dir) => {
    for (const e of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(base, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(base);
  return out;
}

const REFERENCE_AGENT = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'auriga-build',
  runtime_id: '22222222-2222-4222-8222-222222222222',
  model: 'claude-opus-5-5',
  permission_mode: 'public_to',
  invocation_targets: [{ target_type: 'workspace' }],
  instructions:
    'You are agent "auriga-build" (id 11111111-1111-4111-8111-111111111111).\n' +
    'Add the trailer Pantheon-Agent: auriga-build (11111111-1111-4111-8111-111111111111).\n'
};
const RUNTIME = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'golden-runtime',
  provider: 'claude',
  status: 'online'
};

/**
 * The shared fake world. Remotes: mdostal/node-app (main = the fixture tree,
 * dev = empty commit on top), mdostal/bare-app (main only, README), the meta
 * repo and mdostal/pantheon-v2 (dev = the golden gods.yaml). Local: a code
 * root holding the meta repo checkout and a pantheon home holding the
 * pantheon-v2 checkout.
 */
function buildWorld(f) {
  f.createRemote('mdostal/node-app', {
    branches: { main: fixtureTree('node-app'), dev: {} }
  });
  f.createRemote('mdostal/bare-app', {
    branches: { main: { 'README.md': '# bare-app\n' } }
  });
  const code = path.join(f.root, 'code');
  fs.mkdirSync(code);
  f.createRemote('mdostal/Dostal-Pantheon-Hive-v1', {
    branches: { main: { 'README.md': '# Dostal Pantheon Hive (meta)\n' } }
  });
  f.clone('mdostal/Dostal-Pantheon-Hive-v1', path.join(code, 'Dostal-Pantheon-Hive-v1'));
  const ph = path.join(f.root, 'pantheon');
  fs.mkdirSync(ph);
  f.createRemote('mdostal/pantheon-v2', {
    branches: { dev: fixtureTree('pantheon-v2') },
    settings: { default_branch: 'dev' }
  });
  f.clone('mdostal/pantheon-v2', path.join(ph, 'pantheon-v2'));
  f.seedMultica({ agent: [REFERENCE_AGENT], runtime: [RUNTIME] });
  return {
    code,
    ph,
    meta: path.join(code, 'Dostal-Pantheon-Hive-v1'),
    godsYaml: path.join(ph, 'pantheon-v2', 'pantheon.gods.yaml')
  };
}

/** Commits a local checkout has that its origin does not, with file bytes. */
function localCommits(f, dir, base = 'origin/HEAD') {
  if (!fs.existsSync(path.join(dir, '.git'))) return null;
  const shas = f
    .git(['-C', dir, 'rev-list', '--reverse', `${base}..HEAD`])
    .split('\n')
    .filter(Boolean);
  return shas.map((sha) => {
    const message = f.git(['-C', dir, 'log', '-1', '--format=%B', sha]).replace(/\n+$/, '\n');
    const names = f
      .git(['-C', dir, 'diff-tree', '-r', '--root', '--no-renames', '--name-status', sha])
      .split('\n')
      .filter(Boolean)
      .slice(1)
      .map((l) => l.split('\t'));
    const files = names.map(([status, p]) =>
      status === 'D'
        ? { path: p, deleted: true }
        : { path: p, status, content: f.git(['-C', dir, 'show', `${sha}:${p}`]) }
    );
    return { message, files };
  });
}

/** Status of each maintain finding: blocking (counts as drift) or advisory. */
const statusOf = (list) =>
  list.map((x) => ({ check: x.check, status: x.advisory ? 'advisory' : 'blocking' }));

/** Status of each maintain finding: blocking (counts as drift) or advisory.
 * With --fix, `remaining` is the re-check after the fixes. */
export function maintainFindingStatus(report) {
  if (!report || !Array.isArray(report.findings)) return null;
  return {
    findings: statusOf(report.findings),
    ...(Array.isArray(report.remaining) ? { remaining: statusOf(report.remaining) } : {})
  };
}

/**
 * Per-repo finding status of a fleet --json report: the blocking findings
 * (maintain drift and missing baseline items, which make the repo drifted)
 * and the number of advisory maintain findings (reported, not drift).
 */
export function fleetFindingStatus(report) {
  if (!report || !Array.isArray(report.results)) return null;
  return report.results.map((row) => ({
    slug: row.slug,
    mode: row.mode,
    status: row.status,
    blocking: [
      ...((row.baseline && row.baseline.missingItems) || []).map((x) => `baseline:${x}`),
      ...((row.maintain && row.maintain.drift) || []).map((x) => `maintain:${x.check}`)
    ],
    advisoryCount: (row.maintain && row.maintain.advisory) || 0
  }));
}

/**
 * vs-05: mdostal/owned-app, a repo with its own rule file (hand-edited, so
 * neither today's render nor any known Vulcan output), its own
 * hive.config.yaml and a CLAUDE.md that already points at the rule file.
 * Created only by the repo_owned scenarios, so the other goldens' world is
 * unchanged.
 */
const OWNED_RULES = `# Pantheon Ways of Working

Our own version: we merge on two reviews and keep a staging branch.
`;
function ownedApp(f) {
  const exec = (content) => ({ content, mode: 0o755 });
  f.createRemote('mdostal/owned-app', {
    branches: {
      main: {
        // node-app without its GitHub workflows: only the rule file is in question.
        ...Object.fromEntries(
          Object.entries(fixtureTree('node-app')).filter(([rel]) => !rel.startsWith('.github/'))
        ),
        '.claude/rules/pantheon-ways-of-working.md': OWNED_RULES,
        'UAT.md': '# UAT',
        'hive.config.yaml':
          'schema_version: "1.2"\ntask_tracking:\n  adapter: multica\n  gate_mode: strict\n',
        'CLAUDE.md':
          '# owned-app\n\nRules: .claude/rules/pantheon-ways-of-working.md (ours, hand-edited).\n',
        'scripts/verify': exec('#!/usr/bin/env bash\nset -euo pipefail\nnpm test\n'),
        '.githooks/pre-push': exec('#!/usr/bin/env bash\nexec scripts/verify\n'),
        'scripts/gate-summary': exec('#!/usr/bin/env bash\nexec scripts/verify\n')
      },
      dev: {}
    },
    // Merge buttons and branch protection already as Vulcan wants them.
    settings: {
      allow_rebase_merge: false,
      allow_squash_merge: false,
      allow_merge_commit: true,
      protection: { main: {}, dev: {} }
    }
  });
}

/** owned-app's registry: one managed god (fleet scenarios). */
function ownedGodsYaml(f) {
  const p = path.join(f.root, 'owned-gods.yaml');
  fs.writeFileSync(
    p,
    [
      'version: 1',
      'updated: 2026-01-01',
      'host:',
      '  name: pantheon',
      '  repo: mdostal/pantheon-v2',
      '  phase: building',
      '  working_branch: dev',
      'gods:',
      '  - name: owned-app',
      '    repo: mdostal/owned-app',
      '    phase: building',
      '    shape: service',
      '    working_branch: dev',
      ''
    ].join('\n')
  );
  return p;
}

const PROVISION_PATHS = (w) => ['--code-root', w.code, '--pantheon-home', w.ph];

/**
 * The scenarios. `setup(f, w)` may change the world first and returns
 * { args, cwd?, env? }; `collect(f, w, out)` adds extra state to the golden.
 */
export const SCENARIOS = [
  {
    name: 'provision-kickoff',
    description: 'provision a new repo with --kickoff and a pantheon home',
    setup: (f, w) => ({
      args: ['provision', 'mdostal/newrepo', '--kickoff', ...PROVISION_PATHS(w)]
    }),
    collect: (f, w) => ({
      metaLocalCommits: localCommits(f, w.meta),
      pantheonV2LocalCommits: localCommits(f, path.join(w.ph, 'pantheon-v2'))
    })
  },
  {
    name: 'provision-dry',
    description: 'provision --dry --json prints the plan and runs nothing',
    setup: (f, w) => ({
      args: ['provision', 'mdostal/newrepo', '--dry', '--json', ...PROVISION_PATHS(w)]
    })
  },
  {
    name: 'import',
    description: 'import an existing repo (node-app) into Pantheon',
    setup: (f, w) => ({ args: ['import', 'mdostal/node-app', ...PROVISION_PATHS(w)] }),
    collect: (f, w) => ({ metaLocalCommits: localCommits(f, w.meta) })
  },
  {
    name: 'import-kickoff',
    description: 'import --kickoff sets the product up in the same run',
    setup: (f, w) => ({
      args: ['import', 'mdostal/node-app', '--kickoff', ...PROVISION_PATHS(w)]
    }),
    collect: (f, w) => ({ metaLocalCommits: localCommits(f, w.meta) })
  },
  {
    name: 'import-verify-only',
    description: 'import --verify-only writes the plan report and mutates nothing',
    setup: (f, w) => ({
      args: [
        'import',
        'mdostal/node-app',
        '--verify-only',
        '--report-path',
        path.join(f.root, 'import-report.json'),
        ...PROVISION_PATHS(w)
      ]
    }),
    collect: (f) => ({
      report: JSON.parse(fs.readFileSync(path.join(f.root, 'import-report.json'), 'utf8'))
    })
  },
  {
    name: 'baseline-apply',
    description: 'baseline --apply across the golden gods.yaml fleet',
    setup: (f, w) => ({
      args: ['baseline', '--apply', '--json', '--no-multica', '--gods-yaml', w.godsYaml]
    })
  },
  {
    name: 'baseline-report',
    description: 'baseline report-only for one repo',
    setup: () => ({
      args: ['baseline', '--json', '--no-multica', '--repos', 'mdostal/node-app']
    })
  },
  {
    name: 'maintain',
    description: 'maintain --json, report only, no pantheon home',
    setup: () => ({ args: ['maintain', 'mdostal/node-app', '--json'] }),
    findings: (out) => maintainFindingStatus(out)
  },
  {
    name: 'maintain-pantheon-home',
    description: 'maintain --json with the registry: gate steps, exceptions, promotion',
    setup: (f, w) => ({
      args: ['maintain', 'mdostal/node-app', '--json', '--pantheon-home', w.ph]
    }),
    findings: (out) => maintainFindingStatus(out)
  },
  {
    name: 'maintain-fix',
    description: 'maintain --fix --json reapplies drifted settings and re-checks',
    setup: (f, w) => ({
      args: ['maintain', 'mdostal/node-app', '--fix', '--json', '--pantheon-home', w.ph]
    }),
    findings: (out) => maintainFindingStatus(out)
  },
  {
    name: 'nurse',
    description: 'nurse opens the Ways of Working PR',
    setup: () => ({ args: ['nurse', 'mdostal/node-app', '--json'] })
  },
  {
    name: 'nurse-kickoff-pantheon-home',
    description: 'nurse --kickoff with a pantheon home: kickoff PR plus workflow-removal PR',
    setup: (f, w) => ({
      args: ['nurse', 'mdostal/node-app', '--kickoff', '--json', '--pantheon-home', w.ph]
    })
  },
  {
    name: 'fleet',
    description: 'fleet --json over the golden gods.yaml, report only',
    setup: (f, w) => ({
      args: [
        'fleet',
        '--json',
        '--no-multica',
        '--pantheon-home',
        w.ph,
        '--state',
        path.join(f.root, 'fleet-state.json')
      ]
    }),
    findings: (out) => fleetFindingStatus(out),
    collect: (f) => ({
      fleetState: JSON.parse(fs.readFileSync(path.join(f.root, 'fleet-state.json'), 'utf8'))
    })
  },
  {
    name: 'fleet-apply',
    description: 'fleet --apply --repos node-app: maintain --fix and nurse on a managed repo',
    setup: (f, w) => ({
      args: [
        'fleet',
        '--apply',
        '--json',
        '--no-multica',
        '--repos',
        'mdostal/node-app',
        '--pantheon-home',
        w.ph,
        '--no-state'
      ]
    }),
    findings: (out) => fleetFindingStatus(out)
  },
  {
    name: 'baseline-apply-repo-owned',
    description:
      'vs-05: baseline --apply keeps a hand-edited rule file (repo_owned, advisory, no PR)',
    setup: (f) => {
      ownedApp(f);
      return {
        args: ['baseline', '--apply', '--json', '--no-multica', '--repos', 'mdostal/owned-app']
      };
    }
  },
  {
    name: 'maintain-repo-owned',
    description:
      'vs-05: maintain on a repo with its own rule file reports no ways-of-working drift',
    setup: (f) => {
      ownedApp(f);
      return { args: ['maintain', 'mdostal/owned-app', '--json'] };
    },
    findings: (out) => maintainFindingStatus(out)
  },
  {
    name: 'nurse-repo-owned',
    description: 'vs-05: nurse keeps a hand-edited rule file and pushes nothing',
    setup: (f) => {
      ownedApp(f);
      return { args: ['nurse', 'mdostal/owned-app', '--json'] };
    }
  },
  {
    name: 'fleet-repo-owned',
    description:
      'vs-05: fleet --file-tickets: a repo_owned rule file is advisory and files no ticket for it',
    setup: (f) => {
      ownedApp(f);
      return {
        args: [
          'fleet',
          '--json',
          '--file-tickets',
          '--repos',
          'mdostal/owned-app',
          '--gods-yaml',
          ownedGodsYaml(f),
          '--no-state'
        ]
      };
    },
    findings: (out) => fleetFindingStatus(out),
    collect: (f) => ({ multicaIssues: f.multica().issue || [] })
  }
];

function runCli(f, args, { cwd, env }) {
  f.resetRecords();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [VULCAN_BIN, ...args], {
      cwd,
      env: f.env(env),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 300000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, records: f.records() });
    });
  });
}

/**
 * Settings provenance (vs-03) is not pinned: every settings-reading command
 * adds a top-level `settings` key to its JSON stdout, which the scenario
 * goldens predate. It is split off here and asserted on its own
 * (test/settings-commands.test.mjs); everything else stays byte-equal.
 */
function splitSettings(stdout) {
  if (!stdout || typeof stdout !== 'object' || Array.isArray(stdout) || !('settings' in stdout)) {
    return { stdout, settings: undefined };
  }
  const { settings, ...rest } = stdout;
  return { stdout: rest, settings };
}

/** Run one scenario in a fresh world; returns the normalised golden object. */
export async function runScenario(scenario) {
  return (await runScenarioWithSettings(scenario)).golden;
}

/**
 * Run one scenario; returns { golden, settings, stderr, stdout, code, records }:
 * the golden object, the settings provenance split off its stdout, the raw
 * stderr and stdout, the exit code and every recorded gh/git/multica call.
 * `extraArgs` are appended to the scenario's args.
 * `extraEnv` is merged over the scenario's own env, which defaults
 * VULCAN_SETTINGS_SET to ours.
 */
export async function runScenarioWithSettings(scenario, { extraEnv = {}, extraArgs = [] } = {}) {
  const f = makeRecordingFakes();
  try {
    const w = buildWorld(f);
    const setup = scenario.setup(f, w);
    const { cwd = f.root, env = {} } = setup;
    const args = [...setup.args, ...extraArgs];
    // vs-10 (S-31): changing commands refuse with no owner file, so the
    // scenarios run the way Pantheon's dispatcher runs the image, on an
    // explicit VULCAN_SETTINGS_SET=ours (pantheon-v2 PANT-4060).
    const r = await runCli(f, args, {
      cwd,
      env: { VULCAN_SETTINGS_SET: 'ours', ...env, ...extraEnv }
    });
    const { stdout, settings } = splitSettings(parseMaybeJson(r.stdout));
    const golden = {
      scenario: scenario.name,
      description: scenario.description,
      args,
      exit: r.code,
      ...(r.signal ? { signal: r.signal } : {}),
      stdout,
      stderr: r.stderr,
      ...(scenario.findings ? { findingStatus: scenario.findings(stdout) } : {}),
      ...summarizeRecords(r.records),
      multica: f.multica(),
      ...(scenario.collect ? scenario.collect(f, w, stdout) : {})
    };
    return {
      golden: normalizer({ root: f.root })(golden),
      settings,
      stderr: r.stderr,
      stdout: r.stdout,
      code: r.code,
      records: r.records
    };
  } finally {
    f.cleanup();
  }
}

/** Stable JSON for a golden file. */
export const goldenText = (obj) => `${JSON.stringify(obj, null, 2)}\n`;
export const goldenPath = (name) => path.join(GOLDEN_DIR, `${name}.json`);
