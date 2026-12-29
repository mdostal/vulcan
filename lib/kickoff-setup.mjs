// Kickoff setup (vulcan#70, PANT-3789): the files that take a product from
// "Vulcan wired the rules" to "set up completely", in the same ways-of-working
// PR. mdostal/sosia#3 is the worked example; this module makes those files
// from what the repo already says:
//
//   hive.config.yaml                 the defaults the owner's repos share
//   .pHive/project-profile.yaml      filled from a scan of the repo
//   .pHive/CONTEXT.md                the glossary page, started
//   .pHive/cross-cutting-concerns.yaml
//   .pHive/teams/<repo>-team.yaml    who builds what, from the stack
//
// Rules: a value the repo already has is never changed. hive.config.yaml and
// the profile only get the keys they lack (inserted as text, so comments and
// layout stay); the other files are only created when absent. What a scan
// cannot find (the north star) is returned as `questions` for `vulcan
// kickoff` to ask.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { detectVerifyPlan, VERIFY_SCRIPT_PATH, GATE_SUMMARY_PATH } from './local-verify.mjs';
import { hiveRecords, keysFromPortunus, layerRecord, usesPantheonGate } from './layer-records.mjs';

export const HIVE_CONFIG_PATH = 'hive.config.yaml';
export const PROFILE_PATH = '.pHive/project-profile.yaml';
export const CONTEXT_PATH = '.pHive/CONTEXT.md';
export const CONCERNS_PATH = '.pHive/cross-cutting-concerns.yaml';
export const EPICS_DIR = '.pHive/epics';
export const teamPath = (repo) => `.pHive/teams/${repo}-team.yaml`;

/** The north-star keys a scan cannot answer (lib/kickoff.mjs asks them). */
export const NORTH_STAR_KEYS = ['goal', 'audience', 'expected_scale', 'pain_points'];

const DEFAULT_METHODOLOGY = 'classic';

// ---------------------------------------------------------------------------
// Reading the working tree
// ---------------------------------------------------------------------------

/** Every file path under `dir`, relative POSIX, skipping .git and node_modules. */
export function listFiles(dir) {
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
  return out.sort();
}

function reader(dir) {
  return (rel) => {
    const abs = path.join(dir, rel);
    return fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null;
  };
}

function loadYaml(text) {
  try {
    return { ok: true, value: yaml.load(text) };
  } catch (e) {
    return { ok: false, error: String(e.message || e).split('\n')[0] };
  }
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isUnknown = (v) =>
  v === undefined || v === null || (typeof v === 'string' && /^(unknown|)$/i.test(v.trim()));

/**
 * The epics under .pHive/epics with their stories, in the order the epic
 * lists them. Returns { epics: [{ id, title, status, methodology, stories:
 * [{ id, epic, title, status, depends_on, description, acceptance_criteria }] }],
 * findings }. A story file that is missing or unreadable is a finding.
 */
export function readEpics(dir) {
  const read = reader(dir);
  const epics = [];
  const findings = [];
  const root = path.join(dir, EPICS_DIR);
  if (!fs.existsSync(root)) return { epics, findings };
  const names = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const name of names) {
    const rel = `${EPICS_DIR}/${name}/epic.yaml`;
    const text = read(rel);
    if (text === null) continue;
    const parsed = loadYaml(text);
    if (!parsed.ok || !isMap(parsed.value)) {
      findings.push({ check: 'epic', detail: `${rel} is not readable YAML` });
      continue;
    }
    const epic = parsed.value;
    const id = String(epic.id || name);
    const listed = Array.isArray(epic.stories) ? epic.stories : [];
    const storyIds = listed
      .map((s) => (isMap(s) ? s.id : s))
      .filter((s) => typeof s === 'string' && s);
    // Story files the epic does not list are still stories of it.
    const storyDir = path.join(root, name, 'stories');
    if (fs.existsSync(storyDir)) {
      for (const f of fs.readdirSync(storyDir).sort()) {
        const sid = f.replace(/\.ya?ml$/, '');
        if (sid !== f && !storyIds.includes(sid)) storyIds.push(sid);
      }
    }
    const stories = [];
    for (const sid of storyIds) {
      const srel = `${EPICS_DIR}/${name}/stories/${sid}.yaml`;
      const stext = read(srel) ?? read(srel.replace(/\.yaml$/, '.yml'));
      const listedStatus = listed.find((s) => isMap(s) && s.id === sid)?.status;
      if (stext === null) {
        findings.push({ check: 'story', detail: `${id} lists ${sid} but ${srel} is missing` });
        continue;
      }
      const sp = loadYaml(stext);
      if (!sp.ok || !isMap(sp.value)) {
        findings.push({ check: 'story', detail: `${srel} is not readable YAML` });
        continue;
      }
      const s = sp.value;
      stories.push({
        id: String(s.id || sid),
        epic: id,
        title: String(s.title || sid),
        status: String(s.status || listedStatus || 'pending'),
        depends_on: (Array.isArray(s.depends_on) ? s.depends_on : []).map(String),
        description: s.description ? String(s.description) : '',
        acceptance_criteria: (Array.isArray(s.acceptance_criteria)
          ? s.acceptance_criteria
          : []
        ).map(String),
        path: srel
      });
    }
    epics.push({
      id,
      title: String(epic.title || id),
      status: String(epic.status || 'active'),
      methodology: epic.methodology ? String(epic.methodology) : null,
      stories
    });
  }
  return { epics, findings };
}

/** The methodology the repo's own epics use most (ties: the first epic's), else classic. */
export function detectMethodology(epics) {
  const counts = new Map();
  for (const e of epics)
    if (e.methodology) counts.set(e.methodology, (counts.get(e.methodology) || 0) + 1);
  let best = null;
  for (const [m, n] of counts) if (best === null || n > counts.get(best)) best = m;
  return best || DEFAULT_METHODOLOGY;
}

// ---------------------------------------------------------------------------
// hive.config.yaml
// ---------------------------------------------------------------------------

/**
 * The defaults the owner's repos share, as [section, key, yaml value] rows:
 * the full renderer over the settings' hive records (lib/layer-records.mjs).
 * `baseBranch` defaults to git.details.default_pr_base. Without `settings`,
 * shipped "ours" (the 13 rows Vulcan always wrote).
 */
export function hiveDefaults({ baseBranch, methodology = DEFAULT_METHODOLOGY, settings } = {}) {
  return hiveRecords(settings, { baseBranch, methodology }).map((r) => [r.section, r.key, r.value]);
}

const KICKOFF_HIVE_HEADER = [
  '# Hive settings (consumer override layer; set up by Vulcan kickoff).',
  '# Only overrides live here; everything else falls through to the plugin baseline.'
];

/** Render [section, key, value] rows as hive.config.yaml under `header` lines. */
export function renderHiveConfig(rows, header = KICKOFF_HIVE_HEADER) {
  const lines = [...header];
  let section = null;
  for (const [sec, key, value] of rows) {
    if (key === null) {
      lines.push(`${sec}: ${value}`);
      continue;
    }
    if (sec !== section) {
      lines.push('', `${sec}:`);
      section = sec;
    }
    lines.push(`  ${key}: ${value}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Every leaf path of `a` must hold the same value in `b`. */
function keepsEveryValue(a, b, allow = () => false, at = []) {
  if (isMap(a)) {
    if (!isMap(b)) return false;
    return Object.keys(a).every((k) => keepsEveryValue(a[k], b[k], allow, [...at, k]));
  }
  if (allow(at, a, b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Add the shared defaults `hive.config.yaml` lacks, keeping every value it
 * has. Missing keys are inserted as text at the end of their section (or as a
 * new section at the end of the file), so comments and layout are kept. The
 * one value replaced is an empty `task_tracking.adapter` (null/~), as
 * patchHiveConfig() always did. A section written in flow style (`metrics:
 * {enabled: false}`) or as a scalar is left alone.
 *
 * @returns {{ changed: boolean, content: string | null, added: string[], findings: object[] }}
 */
export function mergeHiveConfig(text, opts = {}) {
  const rows = hiveDefaults(opts);
  if (text === null || text === undefined || text.trim() === '') {
    return {
      changed: true,
      content: renderHiveConfig(rows),
      added: rows.map(([s, k]) => (k ? `${s}.${k}` : s)),
      findings: []
    };
  }
  const parsed = loadYaml(text);
  if (!parsed.ok || (parsed.value !== null && parsed.value !== undefined && !isMap(parsed.value))) {
    return {
      changed: false,
      content: text,
      added: [],
      findings: [
        {
          check: 'hive-config',
          detail: `hive.config.yaml is not a readable YAML map (${parsed.error || 'not a map'}); left as is`
        }
      ]
    };
  }
  const original = parsed.value || {};
  let lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const added = [];
  const findings = [];
  const appended = new Map(); // section -> [line]

  const headerIndex = (sec) => lines.findIndex((l) => new RegExp(`^${sec}:\\s*(#.*)?$`).test(l));
  const blockEnd = (start) => {
    let end = start + 1;
    while (end < lines.length && (/^\s+\S/.test(lines[end]) || lines[end].trim() === '')) end++;
    while (end > start + 1 && lines[end - 1].trim() === '') end--;
    return end;
  };
  const childIndent = (start, end) => {
    for (let i = start + 1; i < end; i++) {
      const m = lines[i].match(/^(\s+)\S/);
      if (m && !lines[i].trim().startsWith('#')) return m[1];
    }
    return '  ';
  };

  for (const [sec, key, value] of rows) {
    if (key === null) {
      if (original[sec] === undefined) {
        lines.unshift(`${sec}: ${value}`);
        added.push(sec);
      }
      continue;
    }
    const current = original[sec];
    if (current !== undefined && current !== null && !isMap(current)) continue;
    if (isMap(current) && current[key] !== undefined && current[key] !== null) continue;
    const at = headerIndex(sec);
    if (current === undefined && at === -1) {
      if (!appended.has(sec)) appended.set(sec, []);
      appended.get(sec).push(`  ${key}: ${value}`);
      added.push(`${sec}.${key}`);
      continue;
    }
    if (at === -1) continue; // flow style or otherwise not a block we can edit
    const end = blockEnd(at);
    const indent = childIndent(at, end);
    if (isMap(current) && current[key] === null) {
      // Only an empty adapter is filled; any other explicit null stays.
      if (!(sec === 'task_tracking' && key === 'adapter')) continue;
      const idx = lines.findIndex(
        (l, i) => i > at && i < end && new RegExp(`^\\s+${key}\\s*:`).test(l)
      );
      if (idx === -1) continue;
      lines[idx] = lines[idx].replace(/^(\s+\w+\s*:\s*)([^#]*?)(\s*#.*)?$/, `$1${value}$3`);
      added.push(`${sec}.${key}`);
      continue;
    }
    lines.splice(end, 0, `${indent}${key}: ${value}`);
    added.push(`${sec}.${key}`);
  }
  for (const [sec, children] of appended) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
    lines.push(`${sec}:`, ...children);
  }
  if (added.length === 0) return { changed: false, content: text, added, findings };

  const content = `${lines.join('\n')}\n`;
  const check = loadYaml(content);
  const allowAdapter = (at, a) =>
    at.join('.') === 'task_tracking.adapter' && (a === null || a === undefined);
  if (!check.ok || !keepsEveryValue(original, check.value || {}, allowAdapter)) {
    findings.push({
      check: 'hive-config',
      detail:
        'adding the shared defaults to hive.config.yaml would have changed a value it has; ' +
        `left as is (missing: ${added.join(', ')})`
    });
    return { changed: false, content: text, added: [], findings };
  }
  return { changed: true, content, added, findings };
}

// ---------------------------------------------------------------------------
// project-profile.yaml
// ---------------------------------------------------------------------------

const LANGUAGE_BY_EXT = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.kt': 'kotlin',
  '.java': 'java',
  '.swift': 'swift',
  '.rb': 'ruby',
  '.dart': 'dart'
};

const TEST_FILE =
  /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;

const KNOWN_TEST_FRAMEWORKS = ['vitest', 'jest', 'mocha', 'ava', 'playwright', '@playwright/test'];
const KNOWN_LINTERS = ['eslint', 'biome', '@biomejs/biome', 'oxlint'];
const KNOWN_FORMATTERS = ['prettier'];

function firstParagraph(markdown) {
  if (!markdown) return null;
  const para = [];
  for (const raw of markdown.split('\n')) {
    const l = raw.trim();
    if (!l) {
      if (para.length) break;
      continue;
    }
    if (/^(#|!\[|\[!\[|<|```|>|---)/.test(l)) {
      if (para.length) break;
      continue;
    }
    para.push(l);
  }
  const text = para.join(' ').replace(/\*\*/g, '').trim();
  return text ? text.slice(0, 400) : null;
}

function ruleLines(markdown, limit = 15) {
  if (!markdown) return [];
  return markdown
    .split('\n')
    .filter((l) => /^\s*[-*]\s+\S/.test(l) && !/^\s*[-*]\s+\[[ x]\]/.test(l))
    .map((l) => `- ${l.replace(/^\s*[-*]\s+/, '').trim()}`)
    .slice(0, limit);
}

/**
 * What a scan of the working tree says about the repo, as project-profile
 * keys. Never invents the north star: those keys stay `unknown`.
 *
 * @param {string} dir checked-out working tree
 * @param {{ repo: string, now?: () => Date }} opts
 */
export function detectProfile(dir, { repo, now = () => new Date(), settings } = {}) {
  const files = listFiles(dir);
  const set = new Set(files);
  const read = reader(dir);
  const pkg = (() => {
    try {
      return JSON.parse(read('package.json') ?? 'null');
    } catch {
      return null;
    }
  })();
  const deps = { ...(pkg?.dependencies || {}) };
  const devDeps = { ...(pkg?.devDependencies || {}) };
  const allDeps = { ...deps, ...devDeps };
  const pyproject = read('pyproject.toml') ?? '';
  const requirements = read('requirements.txt') ?? '';

  const languages = [];
  for (const f of files) {
    if (f.startsWith('.') || f.includes('/.')) continue;
    const lang = LANGUAGE_BY_EXT[path.extname(f)];
    if (lang && !languages.includes(lang)) languages.push(lang);
  }
  const packageManagers = [];
  if (set.has('package.json')) {
    packageManagers.push(
      set.has('pnpm-lock.yaml') ? 'pnpm' : set.has('yarn.lock') ? 'yarn' : 'npm'
    );
  }
  if (set.has('pyproject.toml') || set.has('requirements.txt')) packageManagers.push('pip');
  if (set.has('go.mod')) packageManagers.push('go');
  if (set.has('Cargo.toml')) packageManagers.push('cargo');

  const testFiles = files.filter((f) => TEST_FILE.test(f));
  const testFrameworks = KNOWN_TEST_FRAMEWORKS.filter((n) => allDeps[n]);
  if (pkg?.scripts?.test && /node\s+--test/.test(pkg.scripts.test))
    testFrameworks.push('node:test');
  if (
    /pytest/.test(pyproject + requirements) ||
    files.some((f) => /(^|\/)test_[^/]*\.py$/.test(f))
  ) {
    testFrameworks.push('pytest');
  }
  if (files.some((f) => f.endsWith('_test.go'))) testFrameworks.push('go test');
  if (set.has('Cargo.toml') && testFiles.some((f) => f.endsWith('.rs')))
    testFrameworks.push('cargo test');

  const plan = detectVerifyPlan({ paths: files, readFile: read });
  const docs = ['README.md', 'CLAUDE.md', 'AGENTS.md', 'CONTRIBUTING.md', 'VISION.md']
    .filter((f) => set.has(f))
    .concat(files.filter((f) => /^docs\/[^/]+\.md$/.test(f)).slice(0, 20));
  const workflows = files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  const rules = [...ruleLines(read('CLAUDE.md')), ...ruleLines(read('AGENTS.md'))].slice(0, 15);
  const sourceFiles = files.filter(
    (f) => LANGUAGE_BY_EXT[path.extname(f)] && !TEST_FILE.test(f) && !f.startsWith('.')
  );
  const topDirs = [
    ...new Set(
      files.filter((f) => f.includes('/') && !f.startsWith('.')).map((f) => f.split('/')[0])
    )
  ];
  const entryPoints = [];
  if (pkg?.bin)
    entryPoints.push(...(typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin)));
  if (pkg?.main) entryPoints.push(pkg.main);
  const linters = KNOWN_LINTERS.filter((n) => allDeps[n]);
  if (set.has('ruff.toml') || set.has('.ruff.toml') || /\[tool\.ruff/.test(pyproject))
    linters.push('ruff');
  const formatters = KNOWN_FORMATTERS.filter((n) => allDeps[n]);
  if (/\[tool\.black/.test(pyproject)) formatters.push('black');

  const versions = {};
  if (pkg?.engines?.node) versions.node = String(pkg.engines.node);
  for (const n of ['typescript', ...testFrameworks])
    if (allDeps[n]) versions[n] = String(allDeps[n]);

  const sources = ['codebase scan'];
  for (const d of ['CLAUDE.md', 'README.md', 'AGENTS.md']) if (set.has(d)) sources.unshift(d);

  return {
    project_name: repo,
    type: sourceFiles.length ? 'brownfield' : 'greenfield',
    discovered: now()
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z'),
    source: `Vulcan kickoff: ${sources.join(' + ')}`,
    summary: firstParagraph(read('README.md')) || 'unknown',
    claude_md_summary: rules.length ? `${rules.join('\n')}\n` : 'unknown',
    tech_stack: {
      languages,
      frameworks: Object.keys(deps).sort().slice(0, 20),
      package_managers: packageManagers,
      versions
    },
    structure: { top_level_dirs: topDirs, entry_points: entryPoints },
    test_infrastructure: {
      frameworks: [...new Set(testFrameworks)],
      test_files: testFiles.length,
      test_commands: plan.ok ? [VERIFY_SCRIPT_PATH] : [],
      gaps: plan.ok ? [] : [`no runnable tests: ${plan.reason}`]
    },
    ci_cd: {
      platform: usesPantheonGate(settings)
        ? 'Pantheon merge gate, run locally'
        : `${VERIFY_SCRIPT_PATH}, run locally`,
      workflows,
      gating: plan.ok
        ? `${VERIFY_SCRIPT_PATH}; ${GATE_SUMMARY_PATH} prints the block for the pull request`
        : 'none yet: the repo has no tests to gate on'
    },
    documentation_found: docs.map((p) => ({ path: p })),
    code_quality: { linters, formatters },
    north_star: Object.fromEntries(NORTH_STAR_KEYS.map((k) => [k, 'unknown']))
  };
}

/** The north-star keys still unanswered in a parsed profile. */
export function openQuestions(profile) {
  const ns = isMap(profile?.north_star) ? profile.north_star : {};
  return NORTH_STAR_KEYS.filter((k) => isUnknown(ns[k]));
}

/**
 * Fill a profile from the scan without touching anything it already says:
 * only top-level keys it lacks are appended, as text, below what is there.
 * An answered profile is never rewritten.
 *
 * @returns {{ changed: boolean, content: string | null, added: string[], questions: string[], findings: object[] }}
 */
export function mergeProfile(text, detected) {
  if (text === null || text === undefined || text.trim() === '') {
    const content =
      '# Project profile: filled by Vulcan kickoff from what the repo says.\n' +
      '# `unknown` marks what a scan cannot find; `vulcan kickoff <owner/repo>` asks it.\n' +
      yaml.dump(detected, { lineWidth: 100 });
    return {
      changed: true,
      content,
      added: Object.keys(detected),
      questions: openQuestions(detected),
      findings: []
    };
  }
  const parsed = loadYaml(text);
  if (!parsed.ok || !isMap(parsed.value)) {
    return {
      changed: false,
      content: text,
      added: [],
      questions: [],
      findings: [
        {
          check: 'project-profile',
          detail: `${PROFILE_PATH} is not a readable YAML map; left as is`
        }
      ]
    };
  }
  const profile = parsed.value;
  const missing = Object.keys(detected).filter((k) => profile[k] === undefined);
  const questions = openQuestions({ ...detected, ...profile });
  if (missing.length === 0)
    return { changed: false, content: text, added: [], questions, findings: [] };
  const subset = Object.fromEntries(missing.map((k) => [k, detected[k]]));
  const base = text.endsWith('\n') ? text : `${text}\n`;
  const content = `${base}\n# Added by Vulcan kickoff from the repo scan.\n${yaml.dump(subset, { lineWidth: 100 })}`;
  return { changed: true, content, added: missing, questions, findings: [] };
}

// ---------------------------------------------------------------------------
// CONTEXT.md, cross-cutting concerns, team
// ---------------------------------------------------------------------------

export function renderContext({ repo, summary, settings }) {
  const gate = usesPantheonGate(settings)
    ? 'run before every pull request and by the Pantheon merge gate'
    : 'run before every pull request and before every merge';
  const name = repo.charAt(0).toUpperCase() + repo.slice(1);
  const intro =
    summary && summary !== 'unknown'
      ? summary
      : `${name}: what it is still has to be written down (\`vulcan kickoff\` asks for its goal).`;
  return `# Project CONTEXT

${intro}

This page only defines words: the ones this project uses with a meaning of its own. The design lives in the repo's docs; the rules in CLAUDE.md.

## Terminology

- **${name}**: this product.
- **Story**: one piece of work in \`.pHive/epics/<epic>/stories/\`, with acceptance criteria. Each becomes one ticket and one pull request.
- **Gate**: \`scripts/verify\`, ${gate}.

Add a term the first time a story or a review uses it with a meaning of its own.
`;
}

/** Where the secrets concern says secrets come from: the models_keys layer (vs-09). */
function secretsLine(settings) {
  if (keysFromPortunus(settings)) return 'Secrets resolved at runtime (Portunus), never committed';
  return layerRecord(settings, 'models_keys').source === 'env'
    ? 'Secrets read from environment variables at runtime, never committed'
    : 'Secrets kept out of the repo, never committed';
}

export function renderConcerns(settings) {
  return yaml.dump(
    {
      concerns: [
        {
          id: 'documentation',
          name: 'Documentation Updates',
          description:
            'When a story changes user-facing behavior, workflow steps, or configuration, ' +
            'corresponding documentation must be updated.',
          applies_when:
            'Story modifies workflows, schemas, directory structure, configuration files, ' +
            'or adds/removes/renames reference documents',
          planning_prompt:
            'Which documentation files reference the behavior this story changes? ' +
            'List each doc and what section needs updating.',
          implementation_checklist: [
            'All docs referencing changed behavior identified',
            'Affected sections updated to reflect new behavior',
            'No stale references to old behavior remain'
          ]
        },
        {
          id: 'tests',
          name: 'Tests With The Change',
          description:
            'Every behavior a story adds or changes is covered by a test in the same pull request.',
          applies_when: 'Story changes code',
          planning_prompt: 'Which test proves each acceptance criterion?',
          implementation_checklist: [
            'Each acceptance criterion has a test that fails without the change',
            'scripts/verify passes locally before the pull request'
          ]
        },
        {
          id: 'secrets',
          name: 'No Secrets Or Personal Data In The Repo',
          description:
            'Credentials and personal data never enter code, tests, docs, commits or Hive files.',
          applies_when: 'Story touches configuration, credentials, fixtures or examples',
          planning_prompt: 'Where could a secret or a real person appear, and how is it kept out?',
          implementation_checklist: [
            secretsLine(settings),
            'Fixtures use made-up people and values'
          ]
        }
      ]
    },
    { lineWidth: 100 }
  );
}

/**
 * The team file, from the stack: who writes where, with the review depth and
 * methodology hive.config.yaml settles on.
 */
export function renderTeam({
  repo,
  files,
  methodology,
  reviewDepth,
  hasVerify,
  languages,
  commitGranularity = 'medium',
  prStyle = 'single-commit'
}) {
  const has = (re) => files.some((f) => re.test(f));
  const members = [];
  const srcDirs = ['src', 'lib', 'bin', 'server', 'app', 'cmd', 'pkg', 'internal'].filter((d) =>
    has(new RegExp(`^${d}/`))
  );
  const uiDirs = ['web', 'apps', 'ui', 'frontend', 'src-tauri', 'mobile'].filter((d) =>
    has(new RegExp(`^${d}/`))
  );
  const testGlobs = [];
  for (const d of ['test', 'tests', '__tests__'])
    if (has(new RegExp(`^${d}/`))) testGlobs.push(`${d}/**`);
  if (has(/.\/__tests__\//)) testGlobs.push('**/__tests__/**');
  if (has(/\.test\.[cm]?[jt]sx?$/)) testGlobs.push('**/*.test.*');
  if (has(/\.spec\.[cm]?[jt]sx?$/)) testGlobs.push('**/*.spec.*');
  if (has(/(^|\/)test_[^/]*\.py$/)) testGlobs.push('**/test_*.py');
  if (has(/_test\.go$/)) testGlobs.push('**/*_test.go');
  const domain = (dirs) =>
    dirs.map((d) => ({ path: `${d}/**`, read: true, write: true, delete: false }));
  members.push({
    agent: 'backend-developer',
    role: 'The product code and its docs',
    domain: domain([...(srcDirs.length ? srcDirs : ['src']), 'docs'])
  });
  members.push({
    agent: 'tester',
    role: methodology === 'tdd' ? 'Failing tests first' : 'Tests for every acceptance criterion',
    domain: (testGlobs.length ? testGlobs : ['test/**']).map((g) => ({
      path: g,
      read: true,
      write: true,
      delete: false
    }))
  });
  members.push({
    agent: 'ui-designer',
    role: 'Designs the UI before it is built',
    domain: [{ path: '.pHive/design/**', read: true, write: true, delete: false }]
  });
  members.push({
    agent: 'frontend-developer',
    role: uiDirs.length ? 'The UI' : 'The UI, once its design is accepted (no UI code exists yet)',
    domain: domain(uiDirs.length ? uiDirs : ['apps'])
  });
  members.push({ agent: 'security-reviewer', role: 'Secrets, personal data and trust boundaries' });
  members.push({
    agent: 'reviewer',
    role: `${reviewDepth === 'thorough' ? 'Thorough' : 'Standard'} code review`
  });
  return yaml.dump(
    {
      name: `${repo}-team`,
      description: `Builds and checks ${repo}`,
      lead: 'team-lead',
      methodology,
      members,
      context: {
        languages,
        commit_granularity: commitGranularity,
        pr_style: prStyle,
        review_depth: reviewDepth,
        notes: hasVerify
          ? 'Before a change is done: scripts/verify. Before a pull request: scripts/gate-summary.\n'
          : 'No tests yet: add them, then scripts/verify (Vulcan scaffolds it once tests exist).\n'
      },
      team_memory_path: `.pHive/team-memories/${repo}-team/`
    },
    { lineWidth: 100 }
  );
}

// ---------------------------------------------------------------------------
// The whole step
// ---------------------------------------------------------------------------

/**
 * Add the kickoff files a checked-out working tree lacks. Never overwrites:
 * hive.config.yaml and the profile get only missing keys, the rest only when
 * absent. Run after scaffoldLocalVerify(), so the team notes know whether
 * scripts/verify exists.
 *
 * @returns {{ created: string[], changed: string[], findings: object[],
 *   questions: string[], methodology: string, epics: object[] }}
 */
export function scaffoldKickoff(dir, { repo, workingBranch, now, settings } = {}) {
  const created = [];
  const changed = [];
  const read = reader(dir);
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text, 'utf8');
  };
  const { epics, findings } = readEpics(dir);
  const methodology = detectMethodology(epics);

  const hiveBefore = read(HIVE_CONFIG_PATH);
  const hive = mergeHiveConfig(hiveBefore, { baseBranch: workingBranch, methodology, settings });
  // The team file's defaults come from the same records hive.config.yaml does.
  const wow = Object.fromEntries(
    hiveRecords(settings, { methodology })
      .filter((r) => r.layer === 'way_of_working')
      .map((r) => [r.key, r.value])
  );
  const defaultDepth = wow.review_depth || 'thorough';
  findings.push(...hive.findings);
  if (hive.changed) {
    write(HIVE_CONFIG_PATH, hive.content);
    (hiveBefore === null ? created : changed).push(HIVE_CONFIG_PATH);
  }
  const hiveNow = loadYaml(read(HIVE_CONFIG_PATH) ?? '');
  const reviewDepth = hiveNow.ok
    ? hiveNow.value?.developer?.review_depth || defaultDepth
    : defaultDepth;
  const teamMethodology = hiveNow.ok
    ? hiveNow.value?.execution?.default_methodology || methodology
    : methodology;

  const detected = detectProfile(dir, { repo, now, settings });
  const profileBefore = read(PROFILE_PATH);
  const profile = mergeProfile(profileBefore, detected);
  findings.push(...profile.findings);
  if (profile.changed) {
    write(PROFILE_PATH, profile.content);
    (profileBefore === null ? created : changed).push(PROFILE_PATH);
  }
  // No tests: scaffoldLocalVerify() already reports it (verify-script finding).

  const ensure = (rel, render) => {
    if (read(rel) !== null) return;
    write(rel, render());
    created.push(rel);
  };
  ensure(CONTEXT_PATH, () => renderContext({ repo, summary: detected.summary, settings }));
  ensure(CONCERNS_PATH, () => renderConcerns(settings));
  ensure(teamPath(repo), () =>
    renderTeam({
      repo,
      files: listFiles(dir),
      methodology: teamMethodology,
      reviewDepth,
      hasVerify: read(VERIFY_SCRIPT_PATH) !== null,
      languages: detected.tech_stack.languages,
      ...(wow.commit_granularity ? { commitGranularity: wow.commit_granularity } : {}),
      ...(wow.pr_style ? { prStyle: wow.pr_style } : {})
    })
  );

  return {
    created,
    changed,
    findings,
    questions: profile.questions,
    methodology,
    hiveAdded: hive.added,
    profileAdded: profile.added,
    epics
  };
}
