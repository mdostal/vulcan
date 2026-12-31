// Local verification: scaffold and audit (vulcan#59, PANT-3794).
//
// The process depends on every repo running its own checks locally. Three
// pieces make that real:
//   1. `scripts/verify`: the one entry point for whichever of build, lint,
//      typecheck and test the repo has. The Pantheon merge gate runs it (gate_steps `verify`), so it is
//      only scaffolded when the repo has tests to run: a script that passes
//      trivially would turn the gate into a rubber stamp.
//   2. `.githooks/pre-push`: runs scripts/verify and refuses direct pushes to
//      `main` and the working branch. A convenience (`--no-verify` skips it);
//      gate_steps stays the real gate. Each clone enables it once with
//      `git config core.hooksPath .githooks`.
//   3. Branch protection on `main` and the working branch where the GitHub
//      plan allows it. Private repos on the free plan get a 403, which is
//      reported as an explicit `not-enforceable` finding.
//
// Existing files are never overwritten; a non-executable one only gets its
// executable bit.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import { DEFAULT_GATE_SCRIPT } from './gods-yaml.mjs';
import { usesPantheonGate } from './layer-records.mjs';
import { contentsApiPath } from './repo-read.mjs';

export const VERIFY_SCRIPT_PATH = DEFAULT_GATE_SCRIPT;
export const PRE_PUSH_HOOK_PATH = '.githooks/pre-push';
export const HOOKS_PATH_COMMAND = 'git config core.hooksPath .githooks';
export const GATE_SUMMARY_PATH = 'scripts/gate-summary';
const EXECUTABLE_MODE = '100755';

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

/** npm's `npm init` placeholder: a test script that always fails. */
/**
 * The gate the scaffolded text names (vs-09): the Pantheon gate under the
 * verify-plus-pantheon-gate merge gate (shipped ours, the default), else the
 * local verify script alone.
 */
function gateWords(settings) {
  return usesPantheonGate(settings)
    ? {
        runBy:
          '# The pre-push hook (.githooks/pre-push) and the Pantheon merge gate (gate_steps) run it.',
        realGate: 'the Pantheon gate_steps are the real gate',
        marker: 'pantheon-gate'
      }
    : {
        runBy: '# The pre-push hook (.githooks/pre-push) runs it, and so does every merge.',
        realGate: `${VERIFY_SCRIPT_PATH} before every merge is the real gate`,
        marker: 'verify-gate'
      };
}

/** The HTML comment that opens and closes the gate block in a PR body. */
export function gateMarker(settings) {
  return gateWords(settings).marker;
}

const NPM_PLACEHOLDER_TEST = /no test specified/i;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function nodePlan(paths, readFile) {
  const pkg = parseJson(readFile('package.json') ?? '');
  if (!pkg) return { ok: false, stack: 'node', reason: 'package.json is not readable JSON' };
  const scripts = pkg.scripts || {};
  const test = scripts.test;
  if (!test || NPM_PLACEHOLDER_TEST.test(test)) {
    return {
      ok: false,
      stack: 'node',
      reason: 'package.json has no test script (or only the `npm init` placeholder)'
    };
  }
  const has = (f) => paths.has(f);
  const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
  const install = {
    pnpm: 'pnpm install --frozen-lockfile',
    yarn: 'yarn install --frozen-lockfile',
    npm: has('package-lock.json')
      ? 'npm ci --no-audit --no-fund'
      : 'npm install --no-audit --no-fund'
  }[pm];
  const runScript = (s) => (pm === 'npm' ? `npm run --silent ${s}` : `${pm} run ${s}`);
  const steps = [];
  for (const s of ['build', 'lint', 'typecheck']) {
    if (scripts[s]) steps.push({ label: s, command: runScript(s) });
  }
  steps.push({ label: 'test', command: pm === 'npm' ? 'npm test --silent' : `${pm} test` });
  return { ok: true, stack: 'node', setup: `[ -d node_modules ] || ${install}`, steps };
}

function pythonPlan(paths, readFile) {
  const files = [...paths];
  const hasTests = files.some(
    (f) => /(^|\/)tests?\/.*\.py$/.test(f) || /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(f)
  );
  if (!hasTests) {
    return { ok: false, stack: 'python', reason: 'no test files (tests/, test_*.py, *_test.py)' };
  }
  const pyproject = readFile('pyproject.toml') ?? '';
  const steps = [];
  if (paths.has('ruff.toml') || paths.has('.ruff.toml') || /\[tool\.ruff/.test(pyproject)) {
    steps.push({ label: 'lint', command: 'ruff check .' });
  }
  if (paths.has('mypy.ini') || /\[tool\.mypy/.test(pyproject)) {
    steps.push({ label: 'typecheck', command: 'mypy .' });
  }
  steps.push({ label: 'test', command: 'python -m pytest' });
  return { ok: true, stack: 'python', steps };
}

function goPlan(paths) {
  if (![...paths].some((f) => f.endsWith('_test.go'))) {
    return { ok: false, stack: 'go', reason: 'no *_test.go files' };
  }
  return {
    ok: true,
    stack: 'go',
    steps: [
      { label: 'build', command: 'go build ./...' },
      { label: 'vet', command: 'go vet ./...' },
      { label: 'test', command: 'go test ./...' }
    ]
  };
}

function rustPlan(paths) {
  if (![...paths].some((f) => /^tests\/.*\.rs$/.test(f))) {
    return { ok: false, stack: 'rust', reason: 'no integration tests under tests/' };
  }
  return {
    ok: true,
    stack: 'rust',
    steps: [
      { label: 'build', command: 'cargo build --all-targets' },
      { label: 'test', command: 'cargo test' }
    ]
  };
}

/**
 * Detect what `scripts/verify` should run from the repo's stack. `paths` is
 * every file path in the repo (iterable), `readFile(relPath)` returns a file's
 * text or null. Returns `{ ok: true, stack, setup?, steps }` or
 * `{ ok: false, stack, reason }` when no tests are detectable: then no script
 * is scaffolded, because one that passes trivially is worse than none.
 */
export function detectVerifyPlan({ paths, readFile }) {
  const set = new Set(paths);
  const candidates = [];
  if (set.has('package.json')) candidates.push(nodePlan(set, readFile));
  if (['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'].some((f) => set.has(f))) {
    candidates.push(pythonPlan(set, readFile));
  }
  if (set.has('go.mod')) candidates.push(goPlan(set));
  if (set.has('Cargo.toml')) candidates.push(rustPlan(set));
  if (set.has('Makefile') && /^test\s*:/m.test(readFile('Makefile') ?? '')) {
    candidates.push({ ok: true, stack: 'make', steps: [{ label: 'test', command: 'make test' }] });
  }
  const found = candidates.find((c) => c.ok);
  if (found) return found;
  if (candidates.length === 0) {
    return {
      ok: false,
      stack: 'unknown',
      reason: 'no recognized stack (package.json, pyproject.toml, go.mod, Cargo.toml, Makefile)'
    };
  }
  return {
    ok: false,
    stack: candidates[0].stack,
    reason: candidates.map((c) => c.reason).join('; ')
  };
}

/** The `scripts/verify` text for a detectVerifyPlan() result with `ok`. */
export function renderVerifyScript(plan, settings) {
  const lines = [
    '#!/usr/bin/env bash',
    `# The one verification entry point: ${plan.steps.map((s) => s.label).join(', ')}.`,
    gateWords(settings).runBy,
    `# Scaffolded by Vulcan from the repo's ${plan.stack} setup; extend it as the repo grows.`,
    '# GitHub Actions is not used. Exits non-zero on the first failure.',
    'set -euo pipefail',
    'cd "$(dirname "${BASH_SOURCE[0]}")/.."',
    ''
  ];
  if (plan.setup) lines.push(plan.setup, '');
  for (const s of plan.steps) lines.push(`echo "== ${s.label}"`, s.command, '');
  lines.push('echo "VERIFY-PASS $(git rev-parse HEAD 2>/dev/null || true)"', '');
  return lines.join('\n');
}

/**
 * The `.githooks/pre-push` text: refuses direct pushes to `main` and
 * `workingBranch`, then runs scripts/verify. Without scripts/verify it only
 * guards the branches, so a repo can take the hook before it has tests.
 */
export function renderPrePushHook(workingBranch = 'dev', settings) {
  const protectedRefs = [...new Set(['main', workingBranch])].map((b) => `refs/heads/${b}`);
  return `#!/usr/bin/env bash
# Enable once per clone: ${HOOKS_PATH_COMMAND}
# Refuses direct pushes to ${[...new Set(['main', workingBranch])].join(' and ')} (work lands through PRs), then runs scripts/verify.
# Scaffolded by Vulcan. A convenience: --no-verify skips it; ${gateWords(settings).realGate}.
set -euo pipefail
pushing=0
while read -r _local_ref local_sha remote_ref _remote_sha; do
  case "$remote_ref" in
    ${protectedRefs.join(' | ')})
      echo "pre-push: direct push to \${remote_ref#refs/heads/} refused; open a PR into ${workingBranch}." >&2
      exit 1
      ;;
  esac
  # An all-zero local sha is a branch deletion: nothing to verify.
  [[ "$local_sha" =~ ^0+$ ]] || pushing=1
done
[ "$pushing" -eq 1 ] || exit 0
verify="$(git rev-parse --show-toplevel)/${VERIFY_SCRIPT_PATH}"
if [ ! -x "$verify" ]; then
  echo "pre-push: no executable ${VERIFY_SCRIPT_PATH} yet; only the branch guard ran." >&2
  exit 0
fi
# git exports GIT_DIR to hooks when pushing from a linked worktree. Tests that make their own repos would
# then write into this one (PANT-4649), so the suite starts without git's own variables.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
exec "$verify" </dev/null
`;
}

/**
 * The `scripts/gate-summary` text (vulcan#59): runs scripts/verify on a clean,
 * pushed branch that has the working branch merged in, and prints the
 * `<!-- pantheon-gate -->` block for the pull request body, naming both
 * commits. Exits non-zero when the gate fails.
 *
 * Both commits are read before the tests run (PANT-4005): the tests can take
 * many minutes, and worktrees of one clone share origin/<working branch>, so a
 * fetch anywhere would otherwise put an untested base (or a later HEAD) into a
 * GATE-PASS block. When HEAD moves or files are left behind during the run it
 * prints no block and exits 1; when only the working branch moves, the block
 * names the base that was tested and the gate reads it as stale.
 */
export function renderGateSummary(workingBranch = 'dev', settings) {
  const { marker } = gateWords(settings);
  return `#!/usr/bin/env bash
# Runs ${VERIFY_SCRIPT_PATH} and prints the gate block for the pull request body.
# Merge origin/${workingBranch}, commit and push first: the block names both commits.
# Both commits are read before the tests, so the block never names one that wasn't tested.
# Scaffolded by Vulcan.
set -uo pipefail
cd "$(dirname "\${BASH_SOURCE[0]}")/.."
clean() { [ -z "$(git status --porcelain)" ]; }
if ! clean; then echo "gate-summary: commit your changes first" >&2; exit 1; fi
git fetch --quiet origin ${workingBranch} || exit 1
base=$(git rev-parse origin/${workingBranch}) && head=$(git rev-parse HEAD) || exit 1
if ! git merge-base --is-ancestor "$base" "$head"; then echo "gate-summary: merge origin/${workingBranch} first" >&2; exit 1; fi
if ${VERIFY_SCRIPT_PATH} >&2; then word=GATE-PASS result=pass; else word=GATE-FAIL result=fail; fi
if [ "$(git rev-parse HEAD)" != "$head" ] || ! clean; then
  echo "gate-summary: the checkout changed while the tests ran; run it again" >&2
  exit 1
fi
cat <<BLOCK
<!-- ${marker} -->
$word base=$base head=$head
| step | result |
|---|---|
| verify | $result |
<!-- /${marker} -->
BLOCK
[ "$result" = pass ]
`;
}

/**
 * The first scaffolded `scripts/gate-summary` (vulcan#59, before PANT-4005).
 * It read both commits after the tests, so it could print GATE-PASS for
 * commits it never tested. A repo whose file is exactly this text gets the
 * current one; a file somebody edited is left alone.
 */
export function renderLegacyGateSummary(workingBranch = 'dev', marker = 'pantheon-gate') {
  return `#!/usr/bin/env bash
# Runs ${VERIFY_SCRIPT_PATH} and prints the gate block for the pull request body.
# Merge origin/${workingBranch}, commit and push first: the block names both commits.
# Scaffolded by Vulcan.
set -uo pipefail
cd "$(dirname "\${BASH_SOURCE[0]}")/.."
if [ -n "$(git status --porcelain)" ]; then echo "gate-summary: commit your changes first" >&2; exit 1; fi
git fetch --quiet origin ${workingBranch} || exit 1
if ! git merge-base --is-ancestor origin/${workingBranch} HEAD; then echo "gate-summary: merge origin/${workingBranch} first" >&2; exit 1; fi
if ${VERIFY_SCRIPT_PATH} >&2; then word=GATE-PASS result=pass; else word=GATE-FAIL result=fail; fi
cat <<BLOCK
<!-- ${marker} -->
$word base=$(git rev-parse origin/${workingBranch}) head=$(git rev-parse HEAD)
| step | result |
|---|---|
| verify | $result |
<!-- /${marker} -->
BLOCK
[ "$result" = pass ]
`;
}

/**
 * A gate block that reads its commits when it prints them, i.e. after the
 * tests: the pre-PANT-4005 flaw, also in a copy somebody edited.
 */
const READS_COMMITS_LATE = /base=\$\(git rev-parse [^)]*\) head=\$\(git rev-parse HEAD\)/;

/** True when `text` is the pre-PANT-4005 scaffolded gate-summary, unedited. */
export function isLegacyGateSummary(text, workingBranch = 'dev') {
  // The repo may have switched settings since the script was scaffolded.
  return (
    typeof text === 'string' &&
    (text === renderLegacyGateSummary(workingBranch) ||
      text === renderLegacyGateSummary(workingBranch, 'verify-gate'))
  );
}

/**
 * Add what is missing to a checked-out working tree at `dir` (a throwaway
 * clone): scripts/verify when tests are detectable, the pre-push hook,
 * scripts/gate-summary once scripts/verify exists, and the executable bit on either when it is missing.
 * Never overwrites a file, with one exception: a scripts/gate-summary that is
 * exactly the old scaffolded text (renderLegacyGateSummary, PANT-4005) is
 * replaced with the current one and listed in `replaced`.
 *
 * Returns { created, chmod, replaced, findings }: `created`, `chmod` and
 * `replaced` are repo-relative paths for the caller to `git add --chmod=+x`;
 * `findings` explain what was not scaffolded (no detectable tests).
 */
export function scaffoldLocalVerify(dir, { workingBranch = 'dev', settings } = {}) {
  const created = [];
  const chmod = [];
  const replaced = [];
  const findings = [];
  const abs = (rel) => path.join(dir, rel);
  const isExecutable = (rel) => (fs.statSync(abs(rel)).mode & 0o111) !== 0;

  const ensure = (rel, render) => {
    if (fs.existsSync(abs(rel))) {
      if (!isExecutable(rel)) chmod.push(rel);
      return;
    }
    const text = render();
    if (text === null) return;
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel), text, { mode: 0o755 });
    created.push(rel);
  };

  ensure(VERIFY_SCRIPT_PATH, () => {
    const plan = detectVerifyPlan({
      paths: listFiles(dir),
      readFile: (rel) => (fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf8') : null)
    });
    if (plan.ok) return renderVerifyScript(plan, settings);
    findings.push(noTestsFinding(plan));
    return null;
  });
  ensure(PRE_PUSH_HOOK_PATH, () => renderPrePushHook(workingBranch, settings));
  // The gate block only means something when there is a gate to run.
  if (fs.existsSync(abs(VERIFY_SCRIPT_PATH))) {
    const gs = abs(GATE_SUMMARY_PATH);
    if (fs.existsSync(gs) && isLegacyGateSummary(fs.readFileSync(gs, 'utf8'), workingBranch)) {
      fs.writeFileSync(gs, renderGateSummary(workingBranch, settings));
      fs.chmodSync(gs, 0o755);
      replaced.push(GATE_SUMMARY_PATH);
    } else {
      ensure(GATE_SUMMARY_PATH, () => renderGateSummary(workingBranch, settings));
    }
  }
  return { created, chmod, replaced, findings };
}

function noTestsFinding(plan) {
  return {
    check: 'verify-script',
    expected: 'present and executable',
    actual: 'missing; no detectable tests',
    fixable: false,
    detail:
      `${plan.stack}: ${plan.reason}. Add tests and a test command first; Vulcan does not ` +
      `scaffold a ${VERIFY_SCRIPT_PATH} that passes trivially`
  };
}

/** Every file path under `dir`, relative, skipping .git and node_modules. */
function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk('');
  return out;
}

/**
 * Every blob on `ref` with its git mode, through the recursive trees API.
 * Returns { ok: true, files: Map<path, mode> } or { ok: false, error }.
 */
export function probeRepoTree(run, slug, ref) {
  const r = run('gh', [
    'api',
    `repos/${slug}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    '--jq',
    '.tree[] | select(.type == "blob") | "\\(.mode) \\(.path)"'
  ]);
  if (r.code !== 0) return { ok: false, error: errText(r) };
  const files = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^(\d+) (.+)$/);
    if (m) files.set(m[2], m[1]);
  }
  return { ok: true, files };
}

// Share reads only within one audit of a single repo/ref. A post-fix
// recheck creates a new probe so it can see the changes.
export function repoFileProbe(run, slug, ref) {
  let tree;
  const files = new Map();
  return {
    tree: () => (tree ??= probeRepoTree(run, slug, ref)),
    read(rel) {
      if (!files.has(rel)) files.set(rel, fetchFile(run, slug, rel, ref));
      return files.get(rel);
    }
  };
}

export function fetchFile(run, slug, relPath, ref) {
  // The path (per segment) and ref are encoded by the one encoder (rc-02);
  // a refused path or ref reads as absent, like any other failed read.
  const target = contentsApiPath(slug, relPath, ref);
  if (target === null) return null;
  const r = run('gh', ['api', target, '--jq', '.content']);
  if (r.code !== 0) return null;
  try {
    return Buffer.from((r.stdout || '').replace(/\s+/g, ''), 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Branch protection on `branch`: { state: 'protected' | 'unprotected' |
 * 'no-branch' | 'not-enforceable' | 'error', detail? }. `not-enforceable` is
 * GitHub's 403 for private repos on a plan without protection.
 */
export function probeBranchProtection(run, slug, branch) {
  const r = run('gh', [
    'api',
    `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`,
    '--jq',
    '.url'
  ]);
  if (r.code === 0) return { state: 'protected' };
  const err = errText(r);
  if (/branch not protected/i.test(err)) return { state: 'unprotected' };
  if (/branch not found/i.test(err)) return { state: 'no-branch' };
  if (/upgrade to github pro|make this repository public|\b403\b/i.test(err)) {
    return { state: 'not-enforceable', detail: err };
  }
  return { state: 'error', detail: err };
}

/**
 * Protect `branch`: changes only through PRs (no required approvals, so the
 * review closer can still merge), applied to admins too, no force pushes or
 * deletions. Required status checks stay off: the gate is Pantheon's, not
 * GitHub's. Never throws.
 */
export function applyBranchProtection(run, slug, branch) {
  const r = run('gh', [
    'api',
    `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`,
    '-X',
    'PUT',
    '-F',
    'required_status_checks=null',
    '-F',
    'enforce_admins=true',
    '-F',
    'required_pull_request_reviews[required_approving_review_count]=0',
    '-F',
    'restrictions=null',
    '-F',
    'allow_force_pushes=false',
    '-F',
    'allow_deletions=false'
  ]);
  return r.code === 0
    ? { ok: true, detail: `protected ${branch}` }
    : { ok: false, detail: `protect ${branch}: ${errText(r)}` };
}

/**
 * A snapshot reader's tree (lib/repo-read.mjs) in probeRepoTree's shape.
 * Symlink entries are not in `files`: they count as not present.
 */
function readerTree(reader) {
  const t = reader.tree();
  if (t.state !== 'ok') return { ok: false, error: t.why || 'tree not readable' };
  return { ok: true, files: t.files };
}

/** The why when a snapshot reader cannot say `relPath` is missing, else null. */
function unknownPresence(reader, relPath) {
  if (!reader) return null;
  const p = reader.presence(relPath);
  return p.state === 'unknown' ? p.why : null;
}

function unknownFinding(check, relPath, why) {
  return {
    check,
    expected: 'present and executable',
    actual: 'unknown',
    fixable: false,
    detail: `${relPath}: ${why}`
  };
}

/**
 * Audit `slug` on `ref` (its working branch): scripts/verify and the
 * pre-push hook (present, executable), and branch protection on `branches`.
 * Returns maintain-style findings. `advisory: true` marks a finding that is
 * reported but cannot be acted on (the plan does not allow protection), so it
 * does not count as drift.
 *
 * `reader` (optional) is a snapshot from openSnapshot() (lib/repo-read.mjs):
 * the tree and files are then read at its pinned sha, and a file whose
 * presence is unknown (a symlink, a truncated tree) is reported `unknown`,
 * never `missing`. Branch protection stays a separate call either way.
 */
export function auditLocalVerify(
  run = defaultRun,
  { slug, ref = 'dev', branches = ['main', ref], reader = null, probe = repoFileProbe(run, slug, ref) }
) {
  const findings = [];
  const tree = reader ? readerTree(reader) : probe.tree();
  const read = reader
    ? (rel) => {
        const r = reader.readText(rel);
        return r.state === 'ok' ? r.text : null;
      }
    : probe.read;
  if (!tree.ok) {
    findings.push({
      check: 'local-verify',
      expected: 'readable',
      actual: 'probe failed',
      fixable: false,
      detail: tree.error
    });
  } else {
    const nurse = 'run `vulcan nurse` to open the PR that adds it';
    const mode = tree.files.get(VERIFY_SCRIPT_PATH);
    const verifyUnknown = !mode && unknownPresence(reader, VERIFY_SCRIPT_PATH);
    if (verifyUnknown) {
      findings.push(unknownFinding('verify-script', VERIFY_SCRIPT_PATH, verifyUnknown));
    } else if (!mode) {
      const plan = detectVerifyPlan({
        paths: tree.files.keys(),
        readFile: (rel) => (tree.files.has(rel) ? read(rel) : null)
      });
      findings.push(
        plan.ok
          ? {
              check: 'verify-script',
              expected: 'present and executable',
              actual: 'missing',
              fixable: false,
              detail: `${nurse} (${plan.stack}: ${plan.steps.map((s) => s.label).join(', ')})`
            }
          : noTestsFinding(plan)
      );
    } else if (mode !== EXECUTABLE_MODE) {
      findings.push({
        check: 'verify-script',
        expected: 'present and executable',
        actual: 'not executable',
        fixable: false,
        detail: `run \`vulcan nurse\` (or \`git update-index --chmod=+x ${VERIFY_SCRIPT_PATH}\` in a PR)`
      });
    }
    const hookMode = tree.files.get(PRE_PUSH_HOOK_PATH);
    const hookUnknown = !hookMode && unknownPresence(reader, PRE_PUSH_HOOK_PATH);
    if (hookUnknown) {
      findings.push(unknownFinding('pre-push-hook', PRE_PUSH_HOOK_PATH, hookUnknown));
    } else if (!hookMode || hookMode !== EXECUTABLE_MODE) {
      findings.push({
        check: 'pre-push-hook',
        expected: 'present and executable',
        actual: hookMode ? 'not executable' : 'missing',
        fixable: false,
        detail: `${nurse}; each clone enables it with \`${HOOKS_PATH_COMMAND}\``
      });
    }
    // PANT-4005: the first scaffolded gate-summary could print GATE-PASS for untested commits.
    const gs = tree.files.has(GATE_SUMMARY_PATH) ? read(GATE_SUMMARY_PATH) : null;
    const why =
      'it reads HEAD and the working branch after the tests, so it can print GATE-PASS for ' +
      'commits it never tested';
    if (isLegacyGateSummary(gs, ref)) {
      findings.push({
        check: 'gate-summary',
        expected: 'current',
        actual: 'outdated',
        fixable: false,
        detail: `${why}; run \`vulcan nurse\` to open the PR that replaces it`
      });
    } else if (gs !== null && READS_COMMITS_LATE.test(gs)) {
      // An edited copy: nurse never overwrites it, so it is ported by hand.
      findings.push({
        check: 'gate-summary-edited',
        expected: 'reads both commits before the tests',
        actual: 'reads them after',
        fixable: false,
        detail: `${why}; it was edited, so port the change by hand (Vulcan's renderGateSummary in lib/local-verify.mjs)`
      });
    }
  }

  for (const branch of [...new Set(branches)]) {
    const p = probeBranchProtection(run, slug, branch);
    if (p.state === 'protected' || p.state === 'no-branch') continue;
    if (p.state === 'unprotected') {
      findings.push({
        check: `branch-protection.${branch}`,
        expected: 'protected',
        actual: 'unprotected',
        fixable: true,
        step: 'protect-branches'
      });
    } else if (p.state === 'not-enforceable') {
      findings.push({
        check: `branch-protection.${branch}`,
        expected: 'protected',
        actual: 'not-enforceable',
        fixable: false,
        advisory: true,
        detail:
          'GitHub refuses branch protection on this repo under the current plan (private repo). ' +
          'PR-only merges rest on the pre-push hook and the Pantheon gate'
      });
    } else {
      findings.push({
        check: `branch-protection.${branch}`,
        expected: 'protected',
        actual: 'probe failed',
        fixable: false,
        detail: p.detail
      });
    }
  }
  return findings;
}
