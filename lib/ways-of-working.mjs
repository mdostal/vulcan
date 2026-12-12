// Pantheon Ways of Working + Hive wiring scaffold (Vulcan).
//
// Wires a target repo with:
//   1. .claude/rules/pantheon-ways-of-working.md (local testing before PR,
//      local Pantheon merge integration gate, GHA as optional final backup only,
//      Multica/Mnemosyne/Consus/Portunus rules)
//   2. hive.config.yaml -> task_tracking.adapter: multica (without clobbering
//      other consumer overrides)
//   3. CLAUDE.md pointer to .claude/rules/pantheon-ways-of-working.md
//
// Uses the same throwaway-clone-and-PR pattern as scaffoldCiWorkflows() in
// lib/provision.mjs so the operator's local checkout is never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as defaultRun } from './exec.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const WAYS_OF_WORKING_TEMPLATE = path.join(
  THIS_DIR,
  '..',
  'templates',
  'pantheon-ways-of-working.md'
);
export const WAYS_OF_WORKING_REL_PATH = '.claude/rules/pantheon-ways-of-working.md';
export const WAYS_OF_WORKING_BRANCH = 'vulcan/pantheon-ways-of-working';
export const CLAUDE_MD_POINTER =
  '\n## Pantheon Ways of Working\n\nFollow `.claude/rules/pantheon-ways-of-working.md` (local tests before every PR, Pantheon local integration merge gate, GitHub Actions is optional final backup/insurance only — never block on GHA, Multica + Mnemosyne + Portunus rules).\n';

const MINIMAL_HIVE_CONFIG = `# Hive configuration (consumer override layer; provisioned by Vulcan).
schema_version: "1.2"

paths:
  state_dir: .pHive

git_flow:
  default_pr_base: dev

task_tracking:
  adapter: multica
`;

/**
 * Ensure `hive.config.yaml` sets `task_tracking.adapter: multica` when it is
 * currently `null`, empty, or omitted, without clobbering any other setting
 * or an already-configured non-null adapter.
 *
 * @param {string | null} text existing file contents, or null if absent
 * @returns {{ changed: boolean, content: string }}
 */
export function patchHiveConfig(text) {
  if (text === null || text === undefined || text.trim() === '') {
    return { changed: true, content: MINIMAL_HIVE_CONFIG };
  }

  // Locate a top-level `task_tracking:` block.
  const lines = text.split(/\r?\n/);
  const ttIndex = lines.findIndex((line) => /^task_tracking:\s*(#.*)?$/.test(line));

  if (ttIndex === -1) {
    const sep = text.endsWith('\n') ? '\n' : '\n\n';
    return {
      changed: true,
      content: `${text}${sep}task_tracking:\n  adapter: multica\n`
    };
  }

  // Find end of the indented `task_tracking:` block.
  let end = ttIndex + 1;
  while (end < lines.length && (/^\s+/.test(lines[end]) || lines[end].trim() === '')) {
    end++;
  }

  // Look for `adapter:` inside the block.
  let adapterIdx = -1;
  for (let i = ttIndex + 1; i < end; i++) {
    if (/^\s+adapter\s*:/.test(lines[i])) {
      adapterIdx = i;
      break;
    }
  }

  if (adapterIdx !== -1) {
    const match = lines[adapterIdx].match(/^(\s+adapter\s*:\s*)([^\s#]*)(.*)$/);
    const current = (match?.[2] || '').replace(/^["']|["']$/g, '').trim();
    if (current && current !== 'null' && current !== '~') {
      return { changed: false, content: text };
    }
    const indent = match?.[1] || '  adapter: ';
    lines[adapterIdx] = `${indent}multica`;
    return { changed: true, content: lines.join('\n') };
  }

  // `task_tracking:` exists but has no `adapter:` key.
  lines.splice(ttIndex + 1, 0, '  adapter: multica');
  return { changed: true, content: lines.join('\n') };
}

/**
 * Ensure `CLAUDE.md` (when present) references `.claude/rules/pantheon-ways-of-working.md`.
 * Does not create `CLAUDE.md` from scratch if the repo doesn't have one.
 *
 * @param {string | null} text
 * @returns {{ changed: boolean, content: string | null }}
 */
export function patchClaudeMd(text) {
  if (text === null || text === undefined) return { changed: false, content: null };
  if (text.includes(WAYS_OF_WORKING_REL_PATH)) return { changed: false, content: text };
  const base = text.endsWith('\n') ? text : `${text}\n`;
  return { changed: true, content: `${base}${CLAUDE_MD_POINTER}` };
}

/**
 * Scaffold `.claude/rules/pantheon-ways-of-working.md`, wire `hive.config.yaml`
 * to `task_tracking.adapter: multica`, and add a pointer in `CLAUDE.md` via a
 * throwaway clone and PR into `baseBranch`. Never touches the operator's local
 * checkout. Never throws.
 *
 * @param {typeof defaultRun} run
 * @param {{slug: string, url: string, repo: string, baseBranch?: string, templatePath?: string}} params
 * @returns {{ok: boolean, detail: string, wired?: boolean, adopted?: boolean, prUrl?: string, files?: string[]}}
 */
export function wireWaysOfWorking(
  run = defaultRun,
  { slug, url, repo, baseBranch = 'dev', templatePath = WAYS_OF_WORKING_TEMPLATE }
) {
  const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 200);

  const existing = run('gh', [
    'pr',
    'list',
    '--repo',
    slug,
    '--head',
    WAYS_OF_WORKING_BRANCH,
    '--state',
    'open',
    '--json',
    'url,number'
  ]);
  if (existing.code === 0) {
    try {
      const rows = JSON.parse(existing.stdout || '[]');
      if (rows.length > 0) {
        const prUrl = rows[0].url || `${slug}#${rows[0].number}`;
        return {
          ok: true,
          adopted: true,
          prUrl,
          detail: `ways-of-working PR already open: ${prUrl} (not duplicated)`
        };
      }
    } catch {
      /* treat unparsable payload as no open PR */
    }
  }

  const template = fs.readFileSync(templatePath, 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-wow-${repo}-`));
  try {
    const clone = run('git', [
      'clone',
      '--quiet',
      '--depth',
      '1',
      '--branch',
      baseBranch,
      url,
      tmp
    ]);
    if (clone.code !== 0) {
      return { ok: false, detail: `could not clone ${baseBranch} of ${slug}: ${errText(clone)}` };
    }

    const changedFiles = [];

    // 1. .claude/rules/pantheon-ways-of-working.md
    const ruleFile = path.join(tmp, WAYS_OF_WORKING_REL_PATH);
    const existingRule = fs.existsSync(ruleFile) ? fs.readFileSync(ruleFile, 'utf8') : null;
    if (existingRule !== template) {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      fs.writeFileSync(ruleFile, template, 'utf8');
      changedFiles.push(WAYS_OF_WORKING_REL_PATH);
    }

    // 2. hive.config.yaml
    const hiveFile = path.join(tmp, 'hive.config.yaml');
    const existingHive = fs.existsSync(hiveFile) ? fs.readFileSync(hiveFile, 'utf8') : null;
    const patchedHive = patchHiveConfig(existingHive);
    if (patchedHive.changed) {
      fs.writeFileSync(hiveFile, patchedHive.content, 'utf8');
      changedFiles.push('hive.config.yaml');
    }

    // 3. CLAUDE.md pointer (only when CLAUDE.md already exists)
    const claudeFile = path.join(tmp, 'CLAUDE.md');
    if (fs.existsSync(claudeFile)) {
      const patchedClaude = patchClaudeMd(fs.readFileSync(claudeFile, 'utf8'));
      if (patchedClaude.changed && patchedClaude.content !== null) {
        fs.writeFileSync(claudeFile, patchedClaude.content, 'utf8');
        changedFiles.push('CLAUDE.md');
      }
    }

    if (changedFiles.length === 0) {
      return {
        ok: true,
        wired: false,
        files: [],
        detail: `Pantheon ways-of-working and hive.config.yaml already wired on ${baseBranch}`
      };
    }

    const onRemote = run('git', [
      '-C',
      tmp,
      'ls-remote',
      '--exit-code',
      '--heads',
      'origin',
      WAYS_OF_WORKING_BRANCH
    ]);
    if (onRemote.code !== 0) {
      const steps = [
        ['checkout', '--quiet', '-b', WAYS_OF_WORKING_BRANCH],
        ['add', ...changedFiles],
        [
          'commit',
          '--quiet',
          '-m',
          'chore: wire Pantheon ways of working and Multica hive config (Vulcan)'
        ],
        ['push', '--quiet', '-u', 'origin', WAYS_OF_WORKING_BRANCH]
      ];
      for (const args of steps) {
        const r = run('git', ['-C', tmp, ...args]);
        if (r.code !== 0) {
          return {
            ok: false,
            detail: `git ${args[0]} on ${WAYS_OF_WORKING_BRANCH} failed: ${errText(r)}`
          };
        }
      }
    }

    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      slug,
      '--base',
      baseBranch,
      '--head',
      WAYS_OF_WORKING_BRANCH,
      '--title',
      'chore: wire Pantheon ways of working and Multica hive config (Vulcan)',
      '--body',
      `Wires Pantheon ways of working (${changedFiles.join(', ')}):\n` +
        '- Requires running full local tests before every PR and Pantheon local integration gate before merge\n' +
        '- Clarifies GitHub Actions is optional final backup/insurance only (never block on GHA)\n' +
        '- Configures `hive.config.yaml` with `task_tracking.adapter: multica`'
    ]);
    if (pr.code !== 0) {
      return {
        ok: false,
        detail: `pushed ${WAYS_OF_WORKING_BRANCH} but gh pr create failed: ${errText(pr)}`
      };
    }
    const prUrl = (pr.stdout || '').trim().split('\n').pop() || '';
    return {
      ok: true,
      wired: true,
      prUrl,
      files: changedFiles,
      detail: `opened ways-of-working PR (${changedFiles.join(', ')}): ${prUrl}`
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
