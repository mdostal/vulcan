// Pantheon Ways of Working + Hive Full-Loop wiring & audit (Vulcan).
//
// Wires and audits target repos against the canonical Pantheon baseline:
//   1. .claude/rules/pantheon-ways-of-working.md (full Hive loop: plan -> grill
//      -> execute -> test -> verify -> ship + Pantheon feedback; local testing
//      before PR; the Pantheon merge gate (gate_steps); no GitHub Actions)
//   2. hive.config.yaml -> task_tracking.adapter: multica (without clobbering
//      other consumer overrides or already-configured adapters)
//   3. CLAUDE.md pointer to .claude/rules/pantheon-ways-of-working.md
//
// Uses throwaway clones + PRs into the repo's working branch so the operator's
// local checkouts are never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as defaultRun } from './exec.mjs';
import { GATE_SUMMARY_PATH, HOOKS_PATH_COMMAND, scaffoldLocalVerify } from './local-verify.mjs';
import {
  HIVE_CONFIG_PATH,
  PROFILE_PATH,
  renderHiveConfig,
  scaffoldKickoff
} from './kickoff-setup.mjs';
import { MINIMAL_HIVE_KEYS, hiveRecords, recordKey, ticketsAdapter } from './layer-records.mjs';
import { probeWorkingBranch } from './working-branch.mjs';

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
  '\n## Pantheon Ways of Working\n\nFollow `.claude/rules/pantheon-ways-of-working.md` (full Hive loop, run through the named `plugin-hive` skills: plan → grill → execute → test → verify → ship; local tests before every PR; Pantheon gate steps as the merge gate; GitHub Actions not used; Multica + Mnemosyne + Portunus rules).\n';

const MINIMAL_HIVE_HEADER = ['# Hive configuration (consumer override layer; provisioned by Vulcan).'];

/**
 * The minimal hive.config.yaml a ways-of-working PR adds when the repo has
 * none: the minimal renderer over the same hive records as kickoff's full
 * one (lib/layer-records.mjs), keeping only MINIMAL_HIVE_KEYS. Under "ours":
 * schema_version, paths.state_dir, git_flow.default_pr_base and
 * task_tracking.adapter.
 */
export function minimalHiveConfig({ defaultPrBase, settings } = {}) {
  const rows = hiveRecords(settings, { baseBranch: defaultPrBase })
    .filter((r) => MINIMAL_HIVE_KEYS.includes(recordKey(r)))
    .map((r) => [r.section, r.key, r.value]);
  return renderHiveConfig(rows, MINIMAL_HIVE_HEADER);
}

/**
 * Ensure `hive.config.yaml` sets `task_tracking.adapter` to the tickets
 * layer's choice (multica under "ours") when it is currently `null`, empty,
 * or omitted, without clobbering any other setting or an already-configured
 * non-null adapter. A tickets layer that is allowed, off or not chosen adds
 * no adapter (§6.1).
 *
 * @param {string | null} text existing file contents, or null if absent
 * @param {{ defaultPrBase?: string, settings?: object }} [opts]
 * @returns {{ changed: boolean, content: string }}
 */
export function patchHiveConfig(text, { defaultPrBase, settings } = {}) {
  if (text === null || text === undefined || text.trim() === '') {
    return { changed: true, content: minimalHiveConfig({ defaultPrBase, settings }) };
  }
  const adapter = ticketsAdapter(settings);
  if (!adapter) return { changed: false, content: text };

  // Locate a top-level `task_tracking:` block.
  const lines = text.split(/\r?\n/);
  const ttIndex = lines.findIndex((line) => /^task_tracking:\s*(#.*)?$/.test(line));

  if (ttIndex === -1) {
    const sep = text.endsWith('\n') ? '\n' : '\n\n';
    return {
      changed: true,
      content: `${text}${sep}task_tracking:\n  adapter: ${adapter}\n`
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
    lines[adapterIdx] = `${indent}${adapter}`;
    return { changed: true, content: lines.join('\n') };
  }

  // `task_tracking:` exists but has no `adapter:` key.
  lines.splice(ttIndex + 1, 0, `  adapter: ${adapter}`);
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
 * The repo's working branch for a PR base: the shared resolver
 * (lib/working-branch.mjs: `preferred`, then dev / development / develop,
 * each probed by name), else the repo's `default_branch`.
 *
 * @param {typeof defaultRun} run
 * @param {string} slug
 * @param {string | null} [preferred]
 * @returns {string}
 */
export function resolveWorkingBranch(run = defaultRun, slug, preferred = null) {
  const wb = probeWorkingBranch(run, slug, { registered: preferred });
  if (wb.ok && wb.exists) return wb.branch;
  const def = run('gh', ['api', `repos/${slug}`, '--jq', '.default_branch']);
  if (def.code === 0 && (def.stdout || '').trim()) {
    return def.stdout.trim();
  }
  return preferred || 'dev';
}

function fetchGitHubFile(run, slug, filePath, ref) {
  const res = run('gh', [
    'api',
    `repos/${slug}/contents/${filePath}?ref=${ref}`,
    '--jq',
    '.content'
  ]);
  if (res.code !== 0) return null;
  const b64 = (res.stdout || '').replace(/\s+/g, '');
  if (!b64) return '';
  try {
    return Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Audit a repo's compliance with Pantheon Ways of Working and Hive baseline
 * via the GitHub API (zero local clone or mutation).
 *
 * @param {typeof defaultRun} run
 * @param {{ slug: string, baseBranch?: string | null, templatePath?: string }} params
 * @returns {{
 *   slug: string,
 *   ok: boolean,
 *   workingBranch: string,
 *   waysOfWorking: 'current' | 'drifted' | 'missing',
 *   hiveConfig: 'configured' | 'unconfigured' | 'missing',
 *   claudePointer: 'linked' | 'missing' | 'no-claude-md',
 *   missingItems: string[]
 * }}
 */
export function auditWaysOfWorking(
  run = defaultRun,
  { slug, baseBranch = null, templatePath = WAYS_OF_WORKING_TEMPLATE, settings }
) {
  const workingBranch = baseBranch || resolveWorkingBranch(run, slug);
  const template = fs.readFileSync(templatePath, 'utf8');

  const ruleText = fetchGitHubFile(run, slug, WAYS_OF_WORKING_REL_PATH, workingBranch);
  const waysOfWorking =
    ruleText === null ? 'missing' : ruleText === template ? 'current' : 'drifted';

  const hiveText = fetchGitHubFile(run, slug, 'hive.config.yaml', workingBranch);
  let hiveConfig = 'missing';
  if (hiveText !== null) {
    hiveConfig = patchHiveConfig(hiveText, { defaultPrBase: workingBranch, settings }).changed
      ? 'unconfigured'
      : 'configured';
  }

  const claudeText = fetchGitHubFile(run, slug, 'CLAUDE.md', workingBranch);
  let claudePointer = 'no-claude-md';
  if (claudeText !== null) {
    claudePointer = claudeText.includes(WAYS_OF_WORKING_REL_PATH) ? 'linked' : 'missing';
  }

  const missingItems = [];
  if (waysOfWorking !== 'current') missingItems.push(`ways-of-working:${waysOfWorking}`);
  if (hiveConfig !== 'configured') missingItems.push(`hive-config:${hiveConfig}`);
  if (claudePointer === 'missing') missingItems.push('claude-md:missing-pointer');

  return {
    slug,
    ok: missingItems.length === 0,
    workingBranch,
    waysOfWorking,
    hiveConfig,
    claudePointer,
    missingItems
  };
}

/**
 * Scaffold or update `.claude/rules/pantheon-ways-of-working.md`, wire
 * `hive.config.yaml` to `task_tracking.adapter: multica`, and add a pointer in
 * `CLAUDE.md` via a throwaway clone and PR into `baseBranch`. Never touches the
 * operator's local checkout. Never throws.
 *
 * With `localVerify` (vulcan#59), the same PR also adds `scripts/verify` (when
 * the repo has detectable tests) and `.githooks/pre-push`, or only their
 * executable bit when they exist without it. An open PR is then not merely
 * adopted: whatever it lacks is committed onto its branch, so re-running adds
 * what is missing and never opens a second PR. `localVerify` in the result
 * carries { created, chmod, findings }.
 *
 * @param {typeof defaultRun} run
 * @param {{slug: string, url: string, repo: string, baseBranch?: string | null, templatePath?: string}} params
 * @returns {{ok: boolean, detail: string, wired?: boolean, adopted?: boolean, prUrl?: string, files?: string[], baseBranch?: string}}
 */
/** The PR body lines for what scaffoldKickoff() added. */
function kickoffPrLines(ko) {
  const lines = [];
  if (ko.hiveAdded.length) {
    lines.push(
      `- \`hive.config.yaml\`: adds the shared defaults it lacked (${ko.hiveAdded
        .map((k) => `\`${k}\``)
        .join(', ')}); every value it had is kept\n`
    );
  }
  if (ko.profileAdded.length) {
    lines.push(`- \`${PROFILE_PATH}\`: filled from the repo (${ko.profileAdded.join(', ')})\n`);
  }
  const made = ko.created.filter((f) => f !== PROFILE_PATH && f !== HIVE_CONFIG_PATH);
  if (made.length) lines.push(`- Adds ${made.map((f) => `\`${f}\``).join(', ')}\n`);
  if (ko.questions.length) {
    lines.push(
      `- Still to answer (\`vulcan kickoff <owner/repo>\` asks): north_star ${ko.questions.join(', ')}\n`
    );
  }
  for (const f of ko.findings) lines.push(`- Finding: ${f.detail}\n`);
  return lines.join('');
}

export function wireWaysOfWorking(
  run = defaultRun,
  {
    slug,
    url,
    repo,
    baseBranch = null,
    templatePath = WAYS_OF_WORKING_TEMPLATE,
    localVerify = false,
    kickoff = false,
    settings
  }
) {
  // Kickoff (vulcan#70) sets the product up completely, which includes local verification.
  if (kickoff) localVerify = true;
  const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 200);
  let openPrUrl = null;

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
        // With localVerify, the open PR is completed below instead of adopted as is.
        if (!localVerify) {
          return {
            ok: true,
            adopted: true,
            prUrl,
            detail: `ways-of-working PR already open: ${prUrl} (not duplicated)`
          };
        }
        openPrUrl = prUrl;
      }
    } catch {
      /* treat unparsable payload as no open PR */
    }
  }

  const targetBranch = baseBranch || resolveWorkingBranch(run, slug);

  const template = fs.readFileSync(templatePath, 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-wow-${repo}-`));
  try {
    const clone = run('git', [
      'clone',
      '--quiet',
      '--depth',
      '1',
      '--branch',
      openPrUrl ? WAYS_OF_WORKING_BRANCH : targetBranch,
      url,
      tmp
    ]);
    if (clone.code !== 0) {
      const branch = openPrUrl ? WAYS_OF_WORKING_BRANCH : targetBranch;
      return {
        ok: false,
        baseBranch: targetBranch,
        detail: `could not clone ${branch} of ${slug}: ${errText(clone)}`
      };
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
    // With kickoff, scaffoldKickoff() below fills the whole shared default set instead.
    const patchedHive = kickoff
      ? { changed: false }
      : patchHiveConfig(existingHive, { defaultPrBase: targetBranch, settings });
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

    // 4. scripts/verify and .githooks/pre-push (vulcan#59)
    let lv;
    if (localVerify) {
      lv = scaffoldLocalVerify(tmp, { workingBranch: targetBranch });
      changedFiles.push(...lv.created, ...lv.chmod);
    }
    // 5. hive defaults, project profile, CONTEXT.md, concerns, team (vulcan#70)
    let ko;
    if (kickoff) {
      ko = scaffoldKickoff(tmp, { repo, workingBranch: targetBranch, settings });
      changedFiles.push(...ko.created, ...ko.changed);
    }
    const lvResult = {
      ...(lv ? { localVerify: lv } : {}),
      ...(ko ? { kickoff: ko } : {})
    };
    const executables = lv ? [...lv.created, ...lv.chmod] : [];

    if (changedFiles.length === 0) {
      return {
        ok: true,
        wired: false,
        files: [],
        baseBranch: targetBranch,
        ...(openPrUrl ? { adopted: true, prUrl: openPrUrl } : {}),
        ...lvResult,
        detail: openPrUrl
          ? `ways-of-working PR already open and complete: ${openPrUrl} (not duplicated)`
          : `Pantheon ways-of-working and hive.config.yaml already current on ${targetBranch}`
      };
    }

    const plain = changedFiles.filter((f) => !executables.includes(f));
    const addSteps = [
      ...(plain.length ? [['add', ...plain]] : []),
      ...(executables.length ? [['add', '--chmod=+x', ...executables]] : [])
    ];
    const title = kickoff
      ? 'chore: set the product up for Pantheon: ways of working, local gate, Hive files and Multica (Vulcan kickoff)'
      : localVerify
        ? 'chore: wire Pantheon ways of working, local verification and Multica hive config (Vulcan)'
        : 'chore: wire Pantheon ways of working and Multica hive config (Vulcan)';

    if (openPrUrl) {
      for (const args of [
        ...addSteps,
        ['commit', '--quiet', '-m', `${title}: add what the open PR lacks`],
        ['push', '--quiet', 'origin', WAYS_OF_WORKING_BRANCH]
      ]) {
        const r = run('git', ['-C', tmp, ...args]);
        if (r.code !== 0) {
          return {
            ok: false,
            baseBranch: targetBranch,
            ...lvResult,
            detail: `git ${args[0]} on ${WAYS_OF_WORKING_BRANCH} failed: ${errText(r)}`
          };
        }
      }
      return {
        ok: true,
        wired: true,
        adopted: true,
        updated: true,
        prUrl: openPrUrl,
        files: changedFiles,
        baseBranch: targetBranch,
        ...lvResult,
        detail: `added ${changedFiles.join(', ')} to the open ways-of-working PR: ${openPrUrl}`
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
    if (onRemote.code === 0) {
      // Stale remote branch with no open PR — delete it cleanly before pushing fresh off targetBranch.
      run('git', ['-C', tmp, 'push', '--quiet', 'origin', '--delete', WAYS_OF_WORKING_BRANCH]);
    }

    const steps = [
      ['checkout', '--quiet', '-b', WAYS_OF_WORKING_BRANCH],
      ...addSteps,
      ['commit', '--quiet', '-m', title],
      ['push', '--quiet', '-u', 'origin', WAYS_OF_WORKING_BRANCH]
    ];
    for (const args of steps) {
      const r = run('git', ['-C', tmp, ...args]);
      if (r.code !== 0) {
        return {
          ok: false,
          baseBranch: targetBranch,
          ...lvResult,
          detail: `git ${args[0]} on ${WAYS_OF_WORKING_BRANCH} failed: ${errText(r)}`
        };
      }
    }

    const lvLines = lv
      ? [
          ...(lv.created.includes('scripts/verify')
            ? [
                '- Adds `scripts/verify`, the one entry point for build, lint, typecheck and test; the Pantheon gate step `verify` runs it once this merges\n'
              ]
            : []),
          ...(lv.created.includes('.githooks/pre-push')
            ? [
                `- Adds \`.githooks/pre-push\`: runs \`scripts/verify\` and refuses direct pushes to \`main\` and \`${targetBranch}\`. Enable it once per clone: \`${HOOKS_PATH_COMMAND}\`\n`
              ]
            : []),
          ...(lv.chmod.length
            ? [`- Makes ${lv.chmod.map((f) => `\`${f}\``).join(', ')} executable\n`]
            : []),
          ...(lv.created.includes(GATE_SUMMARY_PATH)
            ? [
                `- Adds \`${GATE_SUMMARY_PATH}\`: runs \`scripts/verify\` and prints the \`<!-- pantheon-gate -->\` block for a pull request body\n`
              ]
            : []),
          ...lv.findings.map((f) => `- Not added: \`scripts/verify\` (${f.detail})\n`)
        ].join('')
      : '';
    const koLines = ko ? kickoffPrLines(ko) : '';
    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      slug,
      '--base',
      targetBranch,
      '--head',
      WAYS_OF_WORKING_BRANCH,
      '--title',
      title,
      '--body',
      `Wires Pantheon ways of working (${changedFiles.join(', ')}):\n` +
        '- Mandates the full Hive loop (plan → grill → execute → test → verify → ship + Pantheon feedback)\n' +
        '- Requires running full local tests before every PR and Pantheon local integration gate before merge\n' +
        '- States the merge gate is the Pantheon gate steps; GitHub Actions is not used\n' +
        (kickoff ? '' : '- Configures `hive.config.yaml` with `task_tracking.adapter: multica`\n') +
        lvLines +
        koLines
    ]);
    if (pr.code !== 0) {
      return {
        ok: false,
        baseBranch: targetBranch,
        ...lvResult,
        detail: `pushed ${WAYS_OF_WORKING_BRANCH} but gh pr create failed: ${errText(pr)}`
      };
    }
    const prUrl = (pr.stdout || '').trim().split('\n').pop() || '';
    return {
      ok: true,
      wired: true,
      prUrl,
      files: changedFiles,
      baseBranch: targetBranch,
      ...lvResult,
      detail: `opened ways-of-working PR (${changedFiles.join(', ')}): ${prUrl}`
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
