// Pantheon Ways of Working + Hive Full-Loop wiring & audit (Vulcan).
//
// Wires and audits target repos against the canonical Pantheon baseline:
//   1. .claude/rules/pantheon-ways-of-working.md (full Hive loop: plan -> grill
//      -> execute -> test -> verify -> ship + Pantheon feedback; local testing
//      before PR; the Pantheon merge gate (gate_steps); no GitHub Actions)
//   2. hive.config.yaml -> task_tracking.adapter: multica (without clobbering
//      other consumer overrides or already-configured adapters)
//   3. CLAUDE.md pointer to .claude/rules/pantheon-ways-of-working.md
//   4. docs/uat-checklist.md, the UAT checklist the rule file's "What may
//      stop work" section names (PANT-4474); written only when missing
//
// The rule file, its path and branch, the pointer and the PR text render from
// the merged settings (lib/rule-file.mjs over templates/sentence-map.yaml,
// vs-04). The exported constants are their values under the "ours" set.
//
// Uses throwaway clones + PRs into the repo's working branch so the operator's
// local checkouts are never touched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import { contentsApiPath } from './repo-read.mjs';
import {
  GATE_SUMMARY_PATH,
  HOOKS_PATH_COMMAND,
  gateMarker,
  scaffoldLocalVerify
} from './local-verify.mjs';
import {
  HIVE_CONFIG_PATH,
  PROFILE_PATH,
  renderHiveConfig,
  scaffoldKickoff
} from './kickoff-setup.mjs';
import { MINIMAL_HIVE_KEYS, hiveRecords, recordKey, ticketsAdapter } from './layer-records.mjs';
import { probeWorkingBranch, resolveRepoSettings } from './working-branch.mjs';
import { claudeMdPointer, prText, renderRules, rulePaths } from './rule-file.mjs';
import { classifyRuleFile, knownHashes, recordRender } from './known-outputs.mjs';
import { SET_NAMES, shippedSettings } from './settings.mjs';
import { UAT_CHECKLIST_PATH, scaffoldUatChecklist, wantsUatChecklist } from './uat-checklist.mjs';

const OURS = rulePaths();
export const WAYS_OF_WORKING_REL_PATH = OURS.rulePath;
export const WAYS_OF_WORKING_BRANCH = OURS.branch;
export const CLAUDE_MD_POINTER = claudeMdPointer();

/**
 * Every rule-file path a Vulcan pointer has named (the shipped sets'), plus
 * the one `settings` render: a CLAUDE.md naming any of them already has a
 * pointer, so wiring never adds a second one (vs-05).
 */
export function knownRulePaths(settings) {
  const paths = new Set(SET_NAMES.map((set) => rulePaths(shippedSettings(set)).rulePath));
  paths.add(rulePaths(settings).rulePath);
  return [...paths];
}

const MINIMAL_HIVE_HEADER = [
  '# Hive configuration (consumer override layer; provisioned by Vulcan).'
];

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
 * Ensure `hive.config.yaml` sets `task_tracking.adapter: multica` when it is
 * currently `null`, empty, or omitted, without clobbering any other setting or
 * an already-configured non-null adapter: only a missing key is inserted and
 * every value the repo has is kept (vs-05). The adapter is inserted only when
 * the tickets layer writes and its choice is multica; any other choice, or a
 * tickets layer that is allowed, off or not chosen, adds no adapter (§6.1).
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
  if (adapter !== 'multica') return { changed: false, content: text };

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

/** Does this CLAUDE.md already point at a Vulcan rule file (any shipped path)? */
export function hasPointer(text, settings) {
  return knownRulePaths(settings).some((p) => text.includes(p));
}

/**
 * Ensure `CLAUDE.md` (when present) references the rule file
 * (`.claude/rules/pantheon-ways-of-working.md` under "ours"). The pointer is
 * inserted only when absent: a CLAUDE.md that already names any shipped rule
 * path keeps its own text (vs-05).
 * Does not create `CLAUDE.md` from scratch if the repo doesn't have one.
 *
 * @param {string | null} text
 * @param {{ settings?: object }} [opts]
 * @returns {{ changed: boolean, content: string | null }}
 */
export function patchClaudeMd(text, { settings } = {}) {
  if (text === null || text === undefined) return { changed: false, content: null };
  if (hasPointer(text, settings)) return { changed: false, content: text };
  const base = text.endsWith('\n') ? text : `${text}\n`;
  return { changed: true, content: `${base}${claudeMdPointer(settings)}` };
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
  // The one encoder (lib/repo-read.mjs, rc-02); a refused path or ref reads
  // as a failed read.
  const target = contentsApiPath(slug, filePath, ref);
  if (target === null) return null;
  const res = run('gh', ['api', target, '--jq', '.content']);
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
 * The repo's rule file on `branch` against the render for `settings`
 * (classifyRuleFile()): {path, state}. The differences screen shows a
 * `repo_owned` one (PANT-4055). `known` as in auditWaysOfWorking().
 */
export function ruleFileState(run = defaultRun, { slug, branch, settings, known }) {
  const { rulePath } = rulePaths(settings);
  const text = fetchGitHubFile(run, slug, rulePath, branch);
  return { path: rulePath, state: classifyRuleFile(text, renderRules(settings), { known }) };
}

/**
 * Audit a repo's compliance with Pantheon Ways of Working and Hive baseline
 * via the GitHub API (zero local clone or mutation).
 *
 * @param {typeof defaultRun} run
 * @param {{ slug: string, baseBranch?: string | null, settings?: object }} params
 * @returns {{
 *   slug: string,
 *   ok: boolean,
 *   workingBranch: string,
 *   waysOfWorking: 'current' | 'drifted' | 'missing' | 'repo_owned',
 *   hiveConfig: 'configured' | 'unconfigured' | 'missing',
 *   claudePointer: 'linked' | 'missing' | 'no-claude-md',
 *   uatChecklist: 'present' | 'missing' | 'not-wanted',
 *   missingItems: string[],
 *   advisories?: string[]
 * }}
 *
 * The rule file is `drifted` only when it equals an output Vulcan produced
 * earlier (lib/known-outputs.mjs), which gets an update PR; a file the repo
 * wrote itself is `repo_owned`: ok, listed in `advisories`, never in
 * `missingItems`, so it opens no PR and files no fleet ticket (vs-05, B9).
 * `known` (a Set of sha256) replaces the known-outputs lookup in tests.
 */
export function auditWaysOfWorking(
  run = defaultRun,
  { slug, baseBranch = null, settings: owner, known }
) {
  const workingBranch = baseBranch || resolveWorkingBranch(run, slug);
  // vs-08: compare against this repo's settings, override read off the merged
  // working branch (S-3). Override findings are maintain's; audit only uses
  // the settings and reports which override it used.
  const resolved = resolveRepoSettings(run, slug, workingBranch, owner);
  return auditResolvedRules(run, { slug, workingBranch, resolved, known });
}

// Fleet baseline shares the same merged settings with its test policy audit.
export function auditResolvedRules(run, { slug, workingBranch, resolved, known }) {
  const { settings, override } = resolved;
  const template = renderRules(settings);
  const { rulePath } = rulePaths(settings);

  const ruleText = fetchGitHubFile(run, slug, rulePath, workingBranch);
  const waysOfWorking = classifyRuleFile(ruleText, template, { known });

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
    claudePointer = hasPointer(claudeText, settings) ? 'linked' : 'missing';
  }

  // The UAT checklist (PANT-4474): any file at the path counts; its content
  // is the repo's own.
  let uatChecklist = 'not-wanted';
  if (wantsUatChecklist(settings)) {
    uatChecklist =
      fetchGitHubFile(run, slug, UAT_CHECKLIST_PATH, workingBranch) === null
        ? 'missing'
        : 'present';
  }

  const missingItems = [];
  const advisories = [];
  if (waysOfWorking === 'repo_owned') advisories.push('ways-of-working:repo_owned');
  else if (waysOfWorking !== 'current') missingItems.push(`ways-of-working:${waysOfWorking}`);
  if (hiveConfig !== 'configured') missingItems.push(`hive-config:${hiveConfig}`);
  if (claudePointer === 'missing') missingItems.push('claude-md:missing-pointer');
  if (uatChecklist === 'missing') missingItems.push('uat-checklist:missing');

  return {
    slug,
    ok: missingItems.length === 0,
    workingBranch,
    waysOfWorking,
    hiveConfig,
    claudePointer,
    uatChecklist,
    missingItems,
    // Present only when there is one, so repos without advice report as before.
    ...(advisories.length ? { advisories } : {}),
    ...(override ? { override } : {})
  };
}

/**
 * Scaffold or update the rule file rendered from `settings`
 * (`.claude/rules/pantheon-ways-of-working.md` under "ours"), wire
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
 * @param {{slug: string, url: string, repo: string, baseBranch?: string | null, settings?: object}} params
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

export function wireWaysOfWorking(run = defaultRun, params) {
  const used = {};
  const res = wireWithSettings(run, params, used);
  return used.override ? { ...res, override: used.override } : res;
}

function wireWithSettings(
  run,
  {
    slug,
    url,
    repo,
    baseBranch = null,
    localVerify = false,
    kickoff = false,
    settings,
    known,
    renderLog
  },
  used
) {
  let { rulePath } = rulePaths(settings);
  const { branch: prBranch } = rulePaths(settings);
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
    prBranch,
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
  // vs-08 (S-3): this repo's settings, override read off the merged working
  // branch through the API: never from the clone below, which may be the open
  // ways-of-working PR branch Vulcan pushed.
  const resolved = resolveRepoSettings(run, slug, targetBranch, settings);
  settings = resolved.settings;
  used.override = resolved.override;
  ({ rulePath } = rulePaths(settings));

  const template = renderRules(settings);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-wow-${repo}-`));
  try {
    const clone = run('git', [
      'clone',
      '--quiet',
      '--depth',
      '1',
      '--branch',
      openPrUrl ? prBranch : targetBranch,
      url,
      tmp
    ]);
    if (clone.code !== 0) {
      const branch = openPrUrl ? prBranch : targetBranch;
      return {
        ok: false,
        baseBranch: targetBranch,
        detail: `could not clone ${branch} of ${slug}: ${errText(clone)}`
      };
    }

    const changedFiles = [];

    // 1. the rule file (.claude/rules/pantheon-ways-of-working.md under "ours")
    const ruleFile = path.join(tmp, rulePath);
    // Missing: write. A known earlier Vulcan output: update. Anything else
    // is the repo's own (repo_owned) and is never overwritten (vs-05).
    const existingRule = fs.existsSync(ruleFile) ? fs.readFileSync(ruleFile, 'utf8') : null;
    const ruleState = classifyRuleFile(existingRule, template, {
      known:
        known ??
        (existingRule === null ? undefined : knownHashes('rule_file', { logFile: renderLog }))
    });
    const repoOwned = ruleState === 'repo_owned' ? [rulePath] : [];
    if (ruleState === 'missing' || ruleState === 'drifted') {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      fs.writeFileSync(ruleFile, template, 'utf8');
      changedFiles.push(rulePath);
      recordRender(template, { kind: 'rule_file', rulePath, file: renderLog });
    }

    // 1b. the UAT checklist (PANT-4474): only when missing, never overwritten
    changedFiles.push(...scaffoldUatChecklist(tmp, { settings }).created);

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
      const patchedClaude = patchClaudeMd(fs.readFileSync(claudeFile, 'utf8'), { settings });
      if (patchedClaude.changed && patchedClaude.content !== null) {
        fs.writeFileSync(claudeFile, patchedClaude.content, 'utf8');
        changedFiles.push('CLAUDE.md');
        recordRender(claudeMdPointer(settings), { kind: 'pointer', file: renderLog });
      }
    }

    // 4. scripts/verify and .githooks/pre-push (vulcan#59)
    let lv;
    if (localVerify) {
      lv = scaffoldLocalVerify(tmp, { workingBranch: targetBranch, settings });
      changedFiles.push(...lv.created, ...lv.chmod, ...lv.replaced);
    }
    // 5. hive defaults, project profile, CONTEXT.md, concerns, team (vulcan#70)
    let ko;
    if (kickoff) {
      ko = scaffoldKickoff(tmp, { repo, workingBranch: targetBranch, settings });
      changedFiles.push(...ko.created, ...ko.changed);
    }
    const lvResult = {
      ...(lv ? { localVerify: lv } : {}),
      ...(ko ? { kickoff: ko } : {}),
      ...(repoOwned.length ? { repoOwned } : {})
    };
    const keptNote = repoOwned.length
      ? `; kept the repo's own ${repoOwned.join(', ')} (repo_owned)`
      : '';
    const executables = lv ? [...lv.created, ...lv.chmod, ...lv.replaced] : [];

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
          : repoOwned.length
            ? `nothing to change on ${targetBranch}${keptNote}`
            : `${prText(settings).name} and hive.config.yaml already current on ${targetBranch}`
      };
    }

    const plain = changedFiles.filter((f) => !executables.includes(f));
    const addSteps = [
      ...(plain.length ? [['add', ...plain]] : []),
      ...(executables.length ? [['add', '--chmod=+x', ...executables]] : [])
    ];
    const text = prText(settings, { kickoff, localVerify, files: changedFiles });
    const title = text.title;

    if (openPrUrl) {
      for (const args of [
        ...addSteps,
        ['commit', '--quiet', '-m', text.updateCommit],
        ['push', '--quiet', 'origin', prBranch]
      ]) {
        const r = run('git', ['-C', tmp, ...args]);
        if (r.code !== 0) {
          return {
            ok: false,
            baseBranch: targetBranch,
            ...lvResult,
            detail: `git ${args[0]} on ${prBranch} failed: ${errText(r)}`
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
        detail: `added ${changedFiles.join(', ')} to the open ways-of-working PR: ${openPrUrl}${keptNote}`
      };
    }

    const onRemote = run('git', [
      '-C',
      tmp,
      'ls-remote',
      '--exit-code',
      '--heads',
      'origin',
      prBranch
    ]);
    if (onRemote.code === 0) {
      // Stale remote branch with no open PR — delete it cleanly before pushing fresh off targetBranch.
      run('git', ['-C', tmp, 'push', '--quiet', 'origin', '--delete', prBranch]);
    }

    const steps = [
      ['checkout', '--quiet', '-b', prBranch],
      ...addSteps,
      ['commit', '--quiet', '-m', title],
      ['push', '--quiet', '-u', 'origin', prBranch]
    ];
    for (const args of steps) {
      const r = run('git', ['-C', tmp, ...args]);
      if (r.code !== 0) {
        return {
          ok: false,
          baseBranch: targetBranch,
          ...lvResult,
          detail: `git ${args[0]} on ${prBranch} failed: ${errText(r)}`
        };
      }
    }

    const lvLines = lv
      ? [
          ...(lv.created.includes('scripts/verify') ? [`${text.verifyLine}\n`] : []),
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
                `- Adds \`${GATE_SUMMARY_PATH}\`: runs \`scripts/verify\` and prints the \`<!-- ${gateMarker(settings)} -->\` block for a pull request body\n`
              ]
            : []),
          ...(lv.replaced.includes(GATE_SUMMARY_PATH)
            ? [
                `- Replaces \`${GATE_SUMMARY_PATH}\` with the version that reads both commits before the tests, so its \`<!-- ${gateMarker(settings)} -->\` block never names a commit that wasn't tested (PANT-4005)\n`
              ]
            : []),
          ...lv.findings.map((f) => `- Not added: \`scripts/verify\` (${f.detail})\n`)
        ].join('')
      : '';
    const koLines = ko ? kickoffPrLines(ko) : '';
    const uatLine = changedFiles.includes(UAT_CHECKLIST_PATH)
      ? `- Adds \`${UAT_CHECKLIST_PATH}\`: word changes go here for UAT instead of stopping work\n`
      : '';
    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      slug,
      '--base',
      targetBranch,
      '--head',
      prBranch,
      '--title',
      title,
      '--body',
      `${text.bodyIntro}\n` +
        text.bodyLines.map((l) => `${l}\n`).join('') +
        uatLine +
        lvLines +
        koLines
    ]);
    if (pr.code !== 0) {
      return {
        ok: false,
        baseBranch: targetBranch,
        ...lvResult,
        detail: `pushed ${prBranch} but gh pr create failed: ${errText(pr)}`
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
      detail: `opened ways-of-working PR (${changedFiles.join(', ')}): ${prUrl}${keptNote}`
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
