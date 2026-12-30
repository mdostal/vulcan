// The tiered test policy's settings (sentence map §2, PANT-4224): which
// suites a repo has, what forces all of them, its smoke suite, its worker
// limit, its release branch and windows, and which machines may run its full
// suite.
//
// Where the values come from, later wins:
//   1. places.test_policy.defaults   (shipped set, then the owner file)
//   2. places.test_policy.repos[slug] (owner file only)
//   3. the repo's .vulcan/settings.yaml test_policy, read off its merged
//      working branch: suites, force_all and smoke; max_workers only lowers
//      the owner's cap. Release branch, windows and machines stay the owner's.
//
// This module only reads and reports. `vulcan provision` and `vulcan
// baseline` show proposeSuiteMap()'s map from what the repo already has;
// `vulcan maintain` reports checkTestPolicy()'s drift. Drift is advisory
// until the owner sets `enforce: blocking`, so a repo's existing gate_steps
// keep working until it is migrated (PANT-4225 runs the impacted gate).
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { layerRecord, writesLayer } from './layer-records.mjs';
import { DEFAULT_GATE_STEP } from './gods-yaml.mjs';
import { fetchFile, probeRepoTree } from './local-verify.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export const TEST_POLICY_CHECKS = Object.freeze([
  'test-policy.no-tests',
  'test-policy.suite-map',
  'test-policy.smoke',
  'test-policy.gate-full-suite',
  'test-policy.worker-limit',
  'test-policy.release-window',
  'test-policy.full-suite-machine'
]);

// ---------------------------------------------------------------------------
// The effective policy for one repo
// ---------------------------------------------------------------------------

const ENTRY_KEYS = [
  'suites',
  'force_all',
  'smoke',
  'max_workers',
  'release_branch',
  'release_timezone',
  'release_windows',
  'full_suite_machines'
];
const REPO_KEYS = ['suites', 'force_all', 'smoke', 'max_workers'];
const BUILTIN = Object.freeze({ release_branch: 'main' });

/** The settings' places.test_policy, or null. */
function placePolicy(settings) {
  const p = settings?.merged?.places?.test_policy;
  return isObj(p) ? p : null;
}

/** The parsed repo override's test_policy for `repo`, or null. */
function repoPolicy(settings, repo) {
  const ov = settings?.override;
  if (!ov || !isObj(ov.doc) || (repo && ov.repo && ov.repo !== repo)) return null;
  return isObj(ov.doc.test_policy) ? ov.doc.test_policy : null;
}

/**
 * The test policy `repo` runs under. Returns
 *   { repo, enforce, suites, force_all, smoke, max_workers, release_branch,
 *     release_timezone, release_windows, full_suite_machines,
 *     source: {key: 'built-in' | 'defaults' | 'owner repo entry' | 'repo override'},
 *     notes: [string] }
 * A key nobody set is null (suites and lists: null, not []), so drift can
 * tell "not set" from "set empty". `smoke` is the declared one, else the
 * suite smokeSuite() picks.
 */
export function effectiveTestPolicy(settings, repo) {
  const place = placePolicy(settings);
  const defaults = isObj(place?.defaults) ? place.defaults : {};
  const entry = repo && isObj(place?.repos?.[repo]) ? place.repos[repo] : {};
  const fromRepo = repoPolicy(settings, repo) || {};
  const out = {
    repo: repo || null,
    enforce: place?.enforce === 'blocking' ? 'blocking' : 'advisory'
  };
  const source = {};
  const notes = [];
  for (const key of ENTRY_KEYS) {
    out[key] = null;
    if (key in BUILTIN) {
      out[key] = BUILTIN[key];
      source[key] = 'built-in';
    }
    if (key in defaults) {
      out[key] = clone(defaults[key]);
      source[key] = 'defaults';
    }
    if (key in entry) {
      out[key] = clone(entry[key]);
      source[key] = 'owner repo entry';
    }
  }
  for (const key of REPO_KEYS) {
    if (!(key in fromRepo)) continue;
    if (
      key === 'max_workers' &&
      Number.isInteger(out.max_workers) &&
      fromRepo.max_workers > out.max_workers
    ) {
      notes.push(
        `the repo asks for ${fromRepo.max_workers} workers; the owner's cap of ${out.max_workers} stays`
      );
      continue;
    }
    out[key] = clone(fromRepo[key]);
    source[key] = 'repo override';
  }
  if (!out.smoke && out.suites) {
    const picked = smokeSuite(out.suites);
    if (picked) {
      out.smoke = picked;
      source.smoke = 'picked';
    }
  }
  return { ...out, source, notes };
}

/** The smoke suite to fall back to: `smoke`, else `unit`, else the first one not release-only. */
export function smokeSuite(suites) {
  if (!isObj(suites)) return null;
  const names = Object.keys(suites);
  if (names.includes('smoke')) return 'smoke';
  if (names.includes('unit') && !suites.unit.release_only) return 'unit';
  return names.find((n) => !suites[n].release_only && n !== 'build') || null;
}

// ---------------------------------------------------------------------------
// Proposing a suite map from what the repo already has
// ---------------------------------------------------------------------------

const NPM_PLACEHOLDER_TEST = /no test specified/i;
const JS_TEST_FILE = /(^|\/)(__tests__\/.+|[^/]+\.(test|spec)\.[cm]?[jt]sx?)$/;
const JS_TEST_DIR_FILE = /(^|\/)(test|tests)\/.+\.[cm]?[jt]sx?$/;
const PY_TEST_FILE = /(^|\/)tests?\/.*\.py$|(^|\/)(test_[^/]*|[^/]*_test)\.py$/;
const SOURCE_DIRS = [
  'src',
  'lib',
  'app',
  'server',
  'bin',
  'packages',
  'apps',
  'pkg',
  'cmd',
  'internal'
];
const FORCE_ALL_FILES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lockb',
  'pyproject.toml',
  'setup.cfg',
  'setup.py',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'pytest.ini',
  'tox.ini',
  'conftest.py',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'Makefile'
];
const FORCE_ALL_RE = [
  /^requirements[^/]*\.txt$/,
  /^tsconfig[^/]*\.json$/,
  /^(vitest|vite|jest|playwright)\.config\.[cm]?[jt]s$/,
  /^\.?eslint[^/]*$/,
  /(^|\/)schema\.(prisma|graphql|gql|sql|json|ya?ml)$/
];

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function parseYaml(text) {
  try {
    return yaml.load(text, { schema: yaml.JSON_SCHEMA });
  } catch {
    return null;
  }
}

/** A workspace glob ("packages/*", "apps/**") as a RegExp over directory paths. */
function globToRegExp(glob) {
  const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

const suiteName = (s) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9_:.-]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, 48) || null;

/** `dir/**` for each top-level directory any of `files` sits in (root files: `**`). */
function dirGlobs(files) {
  const out = new Set();
  for (const f of files) {
    const top = f.includes('/') ? f.split('/')[0] : null;
    out.add(top ? `${top}/**` : f);
  }
  return [...out].sort();
}

function nodeRunner(paths) {
  const pm = paths.has('pnpm-lock.yaml')
    ? 'pnpm'
    : paths.has('yarn.lock')
      ? 'yarn'
      : paths.has('bun.lockb')
        ? 'bun'
        : 'npm';
  return {
    pm,
    run: (script) => (script === 'test' ? `${pm} test` : `${pm} run ${script}`),
    inDir: (dir, script) =>
      ({
        npm: `npm run ${script} --workspace ${dir}`,
        pnpm: `pnpm --filter ./${dir} run ${script}`,
        yarn: `yarn --cwd ${dir} run ${script}`,
        bun: `bun run --cwd ${dir} ${script}`
      })[pm]
  };
}

/** Workspace directories declared in package.json or pnpm-workspace.yaml that have a package.json. */
function workspaceDirs(pkg, paths, readFile) {
  let globs = [];
  if (Array.isArray(pkg?.workspaces)) globs = pkg.workspaces;
  else if (Array.isArray(pkg?.workspaces?.packages)) globs = pkg.workspaces.packages;
  if (paths.has('pnpm-workspace.yaml')) {
    const doc = parseYaml(readFile('pnpm-workspace.yaml') ?? '');
    if (Array.isArray(doc?.packages)) globs = globs.concat(doc.packages);
  }
  const res = globs.filter((g) => typeof g === 'string' && !g.startsWith('!')).map(globToRegExp);
  if (!res.length) return [];
  const dirs = [];
  for (const p of paths) {
    if (!p.endsWith('/package.json')) continue;
    const dir = p.slice(0, -'/package.json'.length);
    if (dir.includes('node_modules')) continue;
    if (res.some((re) => re.test(dir))) dirs.push(dir);
  }
  return dirs.sort();
}

const isTestScript = (text) =>
  typeof text === 'string' && text.trim() && !NPM_PLACEHOLDER_TEST.test(text);

function nodeSuites(paths, readFile, notes) {
  const suites = {};
  const pkg = parseJson(readFile('package.json') ?? '');
  if (!pkg) {
    notes.push('package.json is not readable JSON');
    return suites;
  }
  const scripts = isObj(pkg.scripts) ? pkg.scripts : {};
  const r = nodeRunner(paths);
  const files = [...paths];
  const jsTests = files.filter(
    (f) => !f.includes('node_modules/') && (JS_TEST_FILE.test(f) || JS_TEST_DIR_FILE.test(f))
  );
  const srcGlobs = SOURCE_DIRS.filter((d) => files.some((f) => f.startsWith(`${d}/`))).map(
    (d) => `${d}/**`
  );
  const unitFiles = jsTests.filter(
    (f) => !/(^|\/)(integration|e2e|playwright|cypress)(\/|\.)/.test(f)
  );
  const intFiles = jsTests.filter((f) => /(^|\/)integration(\/|\.)/.test(f));
  const e2eFiles = files.filter(
    (f) => /(^|\/)(e2e|playwright|cypress)\//.test(f) || /\.e2e\.[cm]?[jt]sx?$/.test(f)
  );
  const pathsFor = (list) => [...new Set([...dirGlobs(list), ...srcGlobs])].sort();

  const ws = workspaceDirs(pkg, paths, readFile);
  const wsSuites = {};
  for (const dir of ws) {
    const wpkg = parseJson(readFile(`${dir}/package.json`) ?? '');
    if (!isTestScript(wpkg?.scripts?.test)) continue;
    const name = suiteName(`unit:${path.posix.basename(dir)}`);
    if (name && !wsSuites[name])
      wsSuites[name] = { command: r.inDir(dir, 'test'), paths: [`${dir}/**`] };
  }
  if (Object.keys(wsSuites).length) {
    notes.push(`workspaces: ${Object.keys(wsSuites).length} with a test script`);
    Object.assign(suites, wsSuites);
  }

  const pick = (...names) => names.find((n) => isTestScript(scripts[n]));
  const unit = pick('test:unit', 'unit');
  const integration = pick('test:integration', 'test:int', 'integration');
  const e2e = pick('test:e2e', 'e2e', 'test:playwright');
  const smoke = pick('test:smoke', 'smoke');
  if (unit) suites.unit = { command: r.run(unit), paths: pathsFor(unitFiles) };
  if (integration) suites.integration = { command: r.run(integration), paths: pathsFor(intFiles) };
  if (e2e) suites.e2e = { command: r.run(e2e), paths: pathsFor(e2eFiles), release_only: true };
  if (smoke) suites.smoke = { command: r.run(smoke), paths: pathsFor(unitFiles) };
  if (isTestScript(scripts.test)) {
    if (Object.keys(wsSuites).length || unit) {
      // The root test script runs everything the named suites split up.
      suites.all = { command: r.run('test'), paths: ['**'], release_only: true };
    } else {
      suites.unit = {
        command: r.run('test'),
        paths: pathsFor(unitFiles.length ? unitFiles : jsTests)
      };
    }
  }
  const hasVitest = files.some(
    (f) => /^vitest\.config\.[cm]?[jt]s$/.test(f) || /^vitest\.workspace\./.test(f)
  );
  if (hasVitest) {
    notes.push('vitest config found');
    if (!suites.unit && !Object.keys(wsSuites).length) {
      suites.unit = {
        command: 'npx vitest run',
        paths: pathsFor(unitFiles.length ? unitFiles : jsTests)
      };
    }
  }
  if (isTestScript(scripts.build))
    suites.build = { command: r.run('build'), paths: srcGlobs.length ? srcGlobs : ['**'] };
  return suites;
}

function pythonSuites(paths, readFile, notes) {
  const suites = {};
  const files = [...paths];
  const tests = files.filter((f) => PY_TEST_FILE.test(f));
  if (!tests.length) return suites;
  const pyproject = readFile('pyproject.toml') ?? '';
  const setupCfg = paths.has('setup.cfg') ? (readFile('setup.cfg') ?? '') : '';
  const tox = paths.has('tox.ini') ? (readFile('tox.ini') ?? '') : '';
  const config = paths.has('pytest.ini')
    ? 'pytest.ini'
    : /\[tool\.pytest/.test(pyproject)
      ? 'pyproject.toml [tool.pytest]'
      : /\[tool:pytest\]/.test(setupCfg)
        ? 'setup.cfg [tool:pytest]'
        : /\[pytest\]/.test(tox)
          ? 'tox.ini [pytest]'
          : paths.has('conftest.py')
            ? 'conftest.py'
            : null;
  notes.push(
    config
      ? `pytest config: ${config}`
      : 'python tests without a pytest config; pytest still collects them'
  );
  // Packages: top-level directories with an __init__.py, plus src/.
  const pkgs = [
    ...new Set(
      files
        .filter((f) => /^[^/]+\/__init__\.py$/.test(f) || /^src\/.+\.py$/.test(f))
        .map((f) => f.split('/')[0])
        .filter((d) => !/^tests?$/.test(d))
    )
  ].sort();
  const src = pkgs.map((d) => `${d}/**`);
  const under = (dir) => tests.filter((f) => f.startsWith(`${dir}/`));
  for (const root of ['tests', 'test']) {
    const unit = under(`${root}/unit`);
    const integration = under(`${root}/integration`);
    if (unit.length || integration.length) {
      if (unit.length)
        suites.unit = {
          command: `python -m pytest ${root}/unit`,
          paths: [`${root}/unit/**`, ...src]
        };
      if (integration.length) {
        suites.integration = {
          command: `python -m pytest ${root}/integration`,
          paths: [`${root}/integration/**`, ...src]
        };
      }
      const e2e = under(`${root}/e2e`);
      if (e2e.length)
        suites.e2e = {
          command: `python -m pytest ${root}/e2e`,
          paths: [`${root}/e2e/**`, ...src],
          release_only: true
        };
      return suites;
    }
  }
  suites.unit = {
    command: 'python -m pytest',
    paths: [...new Set([...dirGlobs(tests), ...src])].sort()
  };
  return suites;
}

function otherSuites(paths, readFile) {
  const files = [...paths];
  if (paths.has('go.mod')) return { unit: { command: 'go test ./...', paths: ['**/*.go'] } };
  if (paths.has('Cargo.toml'))
    return { unit: { command: 'cargo test', paths: ['src/**', 'tests/**'] } };
  if (paths.has('Makefile') && /^test\s*:/m.test(readFile('Makefile') ?? '')) {
    return {
      unit: { command: 'make test', paths: dirGlobs(files.filter((f) => f.includes('/'))) }
    };
  }
  return {};
}

/**
 * A suite map from what the repo already has: package scripts (test,
 * test:unit, test:integration, test:e2e, test:smoke, build), workspaces
 * (package.json or pnpm-workspace.yaml), a vitest config, pytest (pytest.ini,
 * pyproject [tool.pytest], setup.cfg, tox.ini, conftest.py, tests/unit and
 * tests/integration), go, cargo, make, and scripts/verify.
 *
 * `paths` is every file path (iterable), `readFile(rel)` returns text or null.
 * Returns { status: 'proposed' | 'no-tests', stacks, suites, force_all, smoke, notes }.
 * A repo with nothing that runs tests is `no-tests`, never an empty map that
 * passes: build and scripts/verify alone are not tests.
 */
export function proposeSuiteMap({ paths, readFile }) {
  const set = new Set(paths);
  const notes = [];
  const stacks = [];
  let suites = {};
  if (set.has('package.json')) {
    stacks.push('node');
    suites = { ...suites, ...nodeSuites(set, readFile, notes) };
  }
  if (
    [
      'pyproject.toml',
      'setup.py',
      'setup.cfg',
      'requirements.txt',
      'pytest.ini',
      'conftest.py'
    ].some((f) => set.has(f)) ||
    [...set].some((f) => f.endsWith('.py'))
  ) {
    const py = pythonSuites(set, readFile, notes);
    if (Object.keys(py).length) {
      stacks.push('python');
      // Node and Python in one repo: the Python suites keep their own names.
      for (const [name, s] of Object.entries(py))
        suites[suites[name] ? suiteName(`py:${name}`) : name] = s;
    }
  }
  if (!Object.keys(suites).some((n) => n !== 'build')) {
    const other = otherSuites(set, readFile);
    if (Object.keys(other).length) {
      stacks.push(set.has('go.mod') ? 'go' : set.has('Cargo.toml') ? 'rust' : 'make');
      suites = { ...suites, ...other };
    }
  }
  const testSuites = Object.keys(suites).filter((n) => n !== 'build');
  if (set.has('scripts/verify')) {
    suites.verify = { command: 'scripts/verify', paths: ['**'], release_only: true };
    notes.push('scripts/verify runs everything: a release-only suite');
  }
  const force_all = [...set]
    .filter((f) => FORCE_ALL_FILES.includes(f) || FORCE_ALL_RE.some((re) => re.test(f)))
    .concat(
      [
        ...new Set(
          [...set]
            .filter((f) => /(^|\/)migrations\//.test(f))
            .map((f) => f.slice(0, f.indexOf('migrations/') + 'migrations'.length))
        )
      ].map((d) => `${d}/**`)
    )
    .sort();
  const status = testSuites.length ? 'proposed' : 'no-tests';
  if (status === 'no-tests')
    notes.push('no tests found: nothing to put in an impacted or smoke run');
  return {
    status,
    stacks,
    suites,
    force_all,
    smoke: status === 'proposed' ? smokeSuite(suites) : null,
    notes
  };
}

/** Every file path under `dir`, relative, skipping .git and node_modules. */
function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (
        e.name === '.git' ||
        e.name === 'node_modules' ||
        e.name === '.venv' ||
        e.name === '__pycache__'
      )
        continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) out.push(child);
    }
  };
  walk('');
  return out;
}

/** proposeSuiteMap() over a local checkout (provision's clone). */
export function proposeSuiteMapFromDir(dir) {
  const readFile = (rel) => {
    try {
      return fs.readFileSync(path.join(dir, rel), 'utf8');
    } catch {
      return null;
    }
  };
  return proposeSuiteMap({ paths: listFiles(dir), readFile });
}

/** The files proposeSuiteMap() reads: worth fetching from GitHub, if present. */
export function filesToRead(paths) {
  const out = [];
  for (const p of paths) {
    if (
      [
        'package.json',
        'pnpm-workspace.yaml',
        'pyproject.toml',
        'setup.cfg',
        'tox.ini',
        'Makefile'
      ].includes(p)
    )
      out.push(p);
    else if (
      /^(?!node_modules\/)(.+\/)?package\.json$/.test(p) &&
      !p.includes('node_modules/') &&
      p.split('/').length <= 4
    )
      out.push(p);
  }
  return out;
}

/**
 * proposeSuiteMap() over a GitHub branch: `tree` is the file list (iterable)
 * and `fetch(rel)` returns text or null. Only the files filesToRead() names
 * are fetched.
 */
export function proposeSuiteMapRemote(tree, fetch) {
  const paths = [...tree];
  const wanted = new Set(filesToRead(paths));
  const cache = new Map();
  const readFile = (rel) => {
    if (!wanted.has(rel)) return null;
    if (!cache.has(rel)) cache.set(rel, fetch(rel));
    return cache.get(rel);
  };
  return proposeSuiteMap({ paths, readFile });
}

// ---------------------------------------------------------------------------
// Drift
// ---------------------------------------------------------------------------

// A command that runs a whole test suite, unless an impacted marker narrows it.
const FULL_SUITE_RES = [
  /^(\.\/)?scripts\/verify$/,
  /^(\.\/)?scripts\/verify\s/,
  /^(npm|pnpm|yarn|bun)(\s+run)?\s+test(\s|$)/,
  /^npm\s+t(\s|$)/,
  /^(python3?\s+-m\s+)?pytest(\s|$)/,
  /^(npx\s+)?(vitest|jest)(\s+run)?(\s|$)/,
  /^node\s+--test(\s|$)/,
  /^make\s+(test|check|verify)(\s|$)/,
  /^go\s+test\s+\.\/\.\.\./,
  /^cargo\s+test(\s|$)/,
  /^tox(\s|$)/
];
export const IMPACTED_MARKER_RE =
  /(^|\s)--(impacted|changed|since|tier|onlyChanged|findRelatedTests|related|testmon|picked|lf)(\s|=|$)|(^|\s)vitest\s+related(\s|$)/;

/** The command without leading `VAR=value` assignments. */
const bareCommand = (cmd) =>
  String(cmd || '')
    .trim()
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');

/**
 * Does gate step `step` ({step, command}) run a full suite? A step that runs
 * a suite of the map is full when that suite is release-only; otherwise the
 * known full-suite commands count unless an impacted marker narrows them.
 */
export function runsFullSuite(step, suites = null) {
  const cmd = bareCommand(step?.command);
  if (!cmd || IMPACTED_MARKER_RE.test(cmd)) return false;
  if (isObj(suites)) {
    const hit = Object.values(suites).find((s) => bareCommand(s.command) === cmd);
    if (hit) return !!hit.release_only;
  }
  return FULL_SUITE_RES.some((re) => re.test(cmd));
}

/** Is the test policy checked under these settings? When places.test_policy is set or the merge gate layer is written. */
export function testPolicyApplies(settings) {
  return !!placePolicy(settings) || writesLayer(layerRecord(settings, 'merge_gate'));
}

const summarizeSuites = (suites) =>
  Object.entries(suites || {})
    .map(([n, s]) => `${n} (${s.command}${s.release_only ? ', release only' : ''})`)
    .join('; ');

/**
 * The test-policy drift for one repo:
 *   policy      effectiveTestPolicy()
 *   gateSteps   the repo's gate steps ([{step, command}]); null means the
 *               default (verify -> scripts/verify)
 *   proposal    proposeSuiteMap() over the repo, or null when it could not be read
 *   workingBranch  the branch the gate runs on (for the wording)
 * Returns maintain-shaped findings; `advisory: true` unless enforce is blocking.
 */
export function checkTestPolicy({
  policy,
  gateSteps = null,
  proposal = null,
  workingBranch = 'dev'
}) {
  const advisory = policy.enforce !== 'blocking';
  const findings = [];
  const add = (f) =>
    findings.push({ fixable: false, ...(advisory ? { advisory: true } : {}), ...f });
  const where = policy.repo
    ? `places.test_policy.repos.${policy.repo} in the owner file, or test_policy in the repo's .vulcan/settings.yaml`
    : 'places.test_policy';
  const hasSuites = isObj(policy.suites) && Object.keys(policy.suites).length > 0;

  if (!hasSuites && proposal?.status === 'no-tests') {
    add({
      check: 'test-policy.no-tests',
      expected: 'tests the gate can run',
      actual: 'none found',
      detail: `no test suite found (${proposal.stacks.length ? proposal.stacks.join(', ') : 'no recognized stack'}); add tests, then a suite map`
    });
  }
  if (!hasSuites) {
    const proposed =
      proposal?.status === 'proposed'
        ? `; proposed from the repo: ${summarizeSuites(proposal.suites)}`
        : '';
    add({
      check: 'test-policy.suite-map',
      expected: 'a suite map',
      actual: 'none',
      detail: `set suites under ${where}${proposed}`
    });
  } else if (!policy.smoke || !policy.suites[policy.smoke]) {
    add({
      check: 'test-policy.smoke',
      expected: 'a smoke suite from the map',
      actual: policy.smoke ? `${policy.smoke} (not in the map)` : 'none',
      detail:
        'an impacted run that cannot work out its impact runs the smoke suite; name one with smoke:'
    });
  }

  const steps = Array.isArray(gateSteps) && gateSteps.length ? gateSteps : [DEFAULT_GATE_STEP];
  for (const s of steps) {
    if (!runsFullSuite(s, policy.suites)) continue;
    add({
      check: 'test-policy.gate-full-suite',
      expected: `impacted suites on ${workingBranch || 'the working branch'}; the full suite only on ${policy.release_branch || 'the release branch'}`,
      actual: `${s.step}: ${s.command}`,
      detail:
        'this gate step runs the full suite on every PR; it keeps working until the repo is migrated to the impacted gate (PANT-4225)'
    });
  }

  if (!Number.isInteger(policy.max_workers)) {
    add({
      check: 'test-policy.worker-limit',
      expected: 'a worker limit',
      actual: 'none',
      detail: `set max_workers under places.test_policy.defaults or ${where}`
    });
  }
  for (const note of policy.notes || []) {
    add({
      check: 'test-policy.worker-limit',
      expected: 'the owner cap',
      actual: 'repo asks for more',
      detail: note
    });
  }

  if (
    !policy.release_branch ||
    !Array.isArray(policy.release_windows) ||
    policy.release_windows.length === 0
  ) {
    add({
      check: 'test-policy.release-window',
      expected: 'a release branch and at least one release window',
      actual: !policy.release_branch ? 'no release branch' : 'no release window',
      detail:
        'set release_branch and release_windows (HH:MM) under places.test_policy in the owner file'
    });
  }

  if (
    hasSuites &&
    (!Array.isArray(policy.full_suite_machines) || policy.full_suite_machines.length === 0)
  ) {
    findings.push({
      check: 'test-policy.full-suite-machine',
      expected: 'the machines that may run the full suite',
      actual: 'none named',
      fixable: false,
      advisory: true,
      detail: `name them in full_suite_machines under places.test_policy.repos.${policy.repo || '<repo>'} in the owner file`
    });
  }
  return findings;
}

/**
 * Everything one report needs: the effective policy, the proposal and the
 * drift. `proposal` may be null (not read). Returns
 * { state: 'checked' | 'skipped', reason?, enforce, policy, proposal, findings }.
 */
export function testPolicyReport(
  settings,
  { repo, gateSteps = null, proposal = null, workingBranch } = {}
) {
  if (!testPolicyApplies(settings)) {
    return {
      state: 'skipped',
      reason: 'no places.test_policy and the merge gate layer is open',
      findings: []
    };
  }
  const policy = effectiveTestPolicy(settings, repo);
  const findings = checkTestPolicy({ policy, gateSteps, proposal, workingBranch });
  return { state: 'checked', enforce: policy.enforce, policy, proposal, findings };
}

/**
 * The test policy report for one repo (PANT-4224): lib/test-policy.mjs's
 * testPolicyReport(), with a suite map proposed from the working branch's
 * tree when none is configured. A tree that cannot be read proposes nothing
 * and says so; it never reads as a repo with no tests.
 */
export function checkRepoTestPolicy(run, slug, { settings, workingBranch, gateSteps = null }) {
  if (!testPolicyApplies(settings)) return testPolicyReport(settings, { repo: slug });
  let proposal = null;
  let treeError;
  if (!effectiveTestPolicy(settings, slug).suites) {
    const tree = probeRepoTree(run, slug, workingBranch);
    if (tree.ok) {
      proposal = proposeSuiteMapRemote(tree.files.keys(), (rel) => {
        try {
          return fetchFile(run, slug, rel, workingBranch);
        } catch {
          return null;
        }
      });
    } else treeError = tree.error;
  }
  const rep = testPolicyReport(settings, { repo: slug, gateSteps, proposal, workingBranch });
  return treeError ? { ...rep, treeError } : rep;
}

/** Report lines for a testPolicyReport() (maintain and provision). */
export function formatTestPolicy(tp, { indent = '  ' } = {}) {
  if (!tp) return [];
  if (tp.state === 'skipped') return [`${indent}test policy: skipped (${tp.reason})`];
  const lines = [];
  const p = tp.policy;
  if (p) {
    const suites = p.suites ? Object.keys(p.suites).join(', ') : 'none';
    const windows = p.release_windows?.length ? p.release_windows.join(', ') : 'none';
    lines.push(
      `${indent}test policy (${tp.enforce}): suites ${suites}; smoke ${p.smoke || 'none'}; ` +
        `workers ${p.max_workers ?? 'no limit'}; release ${p.release_branch || 'none'} at ${windows}` +
        `${p.release_timezone ? ` ${p.release_timezone}` : ''}; full suite on ${p.full_suite_machines?.length ? p.full_suite_machines.join(', ') : 'any machine'}`
    );
  }
  if (tp.proposal && (!p || !p.suites)) {
    lines.push(...formatProposal(tp.proposal, { indent }));
  }
  for (const f of tp.findings || []) {
    lines.push(
      `${indent}  ${f.advisory ? 'advisory' : 'DRIFT'} ${f.check}: ${f.actual}${f.detail ? ` — ${f.detail}` : ''}`
    );
  }
  return lines;
}

/** Report lines for a proposeSuiteMap() result. */
export function formatProposal(proposal, { indent = '  ' } = {}) {
  if (!proposal) return [];
  if (proposal.status === 'no-tests') {
    return [
      `${indent}suite map: NO TESTS found (${proposal.stacks.join(', ') || 'no recognized stack'}); reported, not passed`
    ];
  }
  const lines = [
    `${indent}suite map proposed (${proposal.stacks.join(', ')}), smoke ${proposal.smoke || 'none'}:`
  ];
  for (const [name, s] of Object.entries(proposal.suites)) {
    lines.push(
      `${indent}  ${name}: ${s.command}${s.release_only ? ' (release only)' : ''} [${(s.paths || []).join(', ')}]`
    );
  }
  if (proposal.force_all.length)
    lines.push(`${indent}  force all: ${proposal.force_all.join(', ')}`);
  return lines;
}

/** The proposal as the YAML a repo can paste into .vulcan/settings.yaml. */
export function proposalYaml(proposal) {
  if (!proposal || proposal.status !== 'proposed') return null;
  const doc = {
    schema_version: 1,
    test_policy: {
      suites: proposal.suites,
      ...(proposal.force_all.length ? { force_all: proposal.force_all } : {}),
      ...(proposal.smoke ? { smoke: proposal.smoke } : {})
    }
  };
  return yaml.dump(doc, { lineWidth: 120, noRefs: true });
}
