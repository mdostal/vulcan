// GitHub Actions migration (vulcan#60, PANT-3796): classify a repo's
// `.github/workflows`, decide which ones can go, and open the PR that removes
// them.
//
// GitHub Actions is not used (operator ruling 2026-12-12, PANT-2260), but the
// workflow files left in repos are not all CI, so deleting them blindly would
// break things. Each file gets one kind:
//
//   gate       runs tests/lint/build on PRs or pushes. Replaced by the repo's
//              `scripts/verify` and its registered Pantheon `gate_steps`.
//   promotion  opens or merges the working branch -> main PR. Replaced by
//              Pantheon's promotion PR (pantheon-v2 core/events/promotion-pr.ts),
//              which needs the repo's registered `working_branch`.
//   deploy     publishes a site or service (Pages, docs, hosting).
//   release    publishes an artifact (package, image, desktop build, release).
//   other      anything else (labelers, bots, scanners).
//
// A file that matches several kinds gets the riskiest one (release, deploy,
// promotion, gate, other in that order), so a CI file that also publishes on
// a tag is never removed as a mere gate.
//
// Only gate and promotion workflows are ever removed automatically, and only
// once their replacement is registered. Deploy, release and other workflows
// stay until a human gives them a documented replacement or an explicit
// exception: a `workflow_exceptions` list on the repo's pantheon-v2
// `pantheon.gods.yaml` entry, each item `{ file, reason, replacement? }`. An
// excepted file is kept whatever its kind.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import { usesPantheonGate } from './layer-records.mjs';
import {
  checkGodsYamlRegistered,
  pantheonV2CheckoutPath,
  parseSlug,
  probeBranches
} from './provision.mjs';

export const WORKFLOWS_DIR = '.github/workflows';
export const WORKFLOW_KINDS = ['gate', 'promotion', 'deploy', 'release', 'other'];
/** The kinds `vulcan nurse` may remove once their replacement is registered. */
export const REMOVABLE_KINDS = ['gate', 'promotion'];
export const REMOVE_WORKFLOWS_BRANCH = 'vulcan/remove-github-actions';

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

// Riskiest first: the first kind with a matching signal wins.
const SIGNALS = [
  {
    kind: 'release',
    content: [
      [/\b(npm|pnpm|yarn) publish\b/, 'npm publish'],
      [/\btwine upload\b|pypa\/gh-action-pypi-publish/, 'PyPI publish'],
      [/\bcargo publish\b/, 'cargo publish'],
      [/\bdocker push\b/, 'docker push'],
      [/docker\/build-push-action/, 'docker/build-push-action'],
      [/\bgh release (create|upload)\b|softprops\/action-gh-release/, 'GitHub release'],
      [/tauri-apps\/tauri-action/, 'tauri-action'],
      [/goreleaser/, 'goreleaser'],
      [/^\s*release:\s*$/m, 'release trigger'],
      [/^\s*tags:\s*(\[|$)/m, 'tag trigger']
    ],
    name: [/release|publish/i]
  },
  {
    kind: 'deploy',
    content: [
      [/actions\/deploy-pages|actions\/upload-pages-artifact/, 'GitHub Pages deploy'],
      [/peaceiris\/actions-gh-pages|JamesIves\/github-pages-deploy-action/, 'gh-pages push'],
      [/\bmkdocs gh-deploy\b/, 'mkdocs gh-deploy'],
      [/^\s*pages:\s*write\b/m, 'pages: write'],
      [
        /\b(vercel|netlify)\b|\bflyctl deploy\b|\bwrangler (pages )?deploy\b|\bfirebase deploy\b|\brailway up\b/i,
        'hosting deploy'
      ]
    ],
    name: [/pages|deploy/i]
  },
  {
    kind: 'promotion',
    content: [
      [
        /\bgh pr create\b[^\n]*--head[ =]['"]?(dev|development|develop)\b/,
        'opens a working-branch PR'
      ],
      [/repos\/[^\s]*\/merges\b/, 'merges branches through the API'],
      [/\bpromot(e|ion)\b/i, 'promotion']
    ],
    name: [/promot/i]
  },
  {
    kind: 'gate',
    content: [
      [
        /\b(npm|pnpm|yarn) (run )?(test|lint|build|typecheck|check)\b|\bnpm (ci|install)\b|\bnpx (vitest|jest|eslint|tsc)\b/,
        'node checks'
      ],
      [/\bpytest\b|\bruff\b|\bmypy\b|\btox\b|\bnox\b/, 'python checks'],
      [/\bgo (test|build|vet)\b|golangci/, 'go checks'],
      [/\bcargo (test|build|clippy|check)\b/, 'cargo checks'],
      [/\b(gradlew?|mvn) /, 'jvm checks'],
      [/\bmake (test|check|lint|ci)\b/, 'make checks'],
      [/\bdocker (build|compose)\b/, 'image build'],
      [/\bmkdocs build\b/, 'docs build'],
      [/\b(eslint|tsc|vitest|jest|playwright|shellcheck)\b/, 'checks']
    ],
    name: [/^(ci|test|tests|lint|check|checks|build|verify)\b/i]
  }
];

// Gate triggers: changes, or a manual run (the old "backup CI" ci.yml is
// workflow_dispatch only). A schedule-only job is not a gate.
const GATE_TRIGGER =
  /^\s*(pull_request|pull_request_target|push|merge_group|workflow_dispatch):|^on:[^\n]*\b(pull_request|push|merge_group|workflow_dispatch)\b/m;

/**
 * Classify one workflow file from its name and text. Pure. Returns
 * { file, kind, reason }; `reason` names the signal that decided the kind.
 */
export function classifyWorkflow(file, text = '') {
  const body = String(text ?? '');
  for (const { kind, content } of SIGNALS) {
    // A gate only counts when it runs on changes or by hand; a cron job
    // running tests is not the merge gate.
    if (kind === 'gate' && !GATE_TRIGGER.test(body)) continue;
    const hit = content.find(([re]) => re.test(body));
    if (hit) return { file, kind, reason: hit[1] };
  }
  // No content signal (unreadable or unusual file): fall back to the name,
  // riskiest kind first.
  for (const { kind, name } of SIGNALS) {
    if (name.some((re) => re.test(file))) return { file, kind, reason: 'file name' };
  }
  return { file, kind: 'other', reason: 'no gate, promotion, deploy or release signal' };
}

/**
 * The valid `workflow_exceptions` of a gods.yaml entry: items with a non-empty
 * `file` and `reason` (a file name under .github/workflows; a path prefix is
 * dropped). Anything else is ignored.
 */
export function workflowExceptions(entry) {
  const list = entry && Array.isArray(entry.workflow_exceptions) ? entry.workflow_exceptions : [];
  return list
    .filter(
      (x) =>
        x &&
        typeof x === 'object' &&
        typeof x.file === 'string' &&
        x.file.trim() &&
        typeof x.reason === 'string' &&
        x.reason.trim()
    )
    .map((x) => ({
      file: path.posix.basename(x.file.trim()),
      reason: x.reason.trim(),
      ...(typeof x.replacement === 'string' && x.replacement.trim()
        ? { replacement: x.replacement.trim() }
        : {})
    }));
}

/**
 * Decide what happens to each classified workflow. `gate` is
 * { known, registered, workingBranch }: `known` is false when the registry
 * was not read (no --pantheon-home), in which case nothing is removable.
 * Each item gains `action`:
 *   remove   gate/promotion whose replacement is registered
 *   blocked  gate/promotion whose replacement is not registered (yet)
 *   unknown  gate/promotion while the registry was not read
 *   excepted kept by a registry exception
 *   manual   deploy/release/other: never removed automatically
 * and `detail`, one line for the report.
 */
export function planWorkflowMigration(
  workflows,
  { gate = { known: false }, exceptions = [] } = {}
) {
  return workflows.map((wf) => {
    const exception = exceptions.find((x) => x.file === wf.file);
    if (exception) {
      return {
        ...wf,
        action: 'excepted',
        exception,
        detail:
          `${wf.kind} workflow kept by a pantheon.gods.yaml workflow_exceptions entry: ` +
          exception.reason +
          (exception.replacement ? ` (replacement: ${exception.replacement})` : '')
      };
    }
    if (!REMOVABLE_KINDS.includes(wf.kind)) {
      return {
        ...wf,
        action: 'manual',
        detail:
          `${wf.kind} workflow (${wf.reason}): never removed automatically. Give it a documented ` +
          "local replacement, or add a workflow_exceptions entry to the repo's pantheon.gods.yaml " +
          'entry ({ file, reason, replacement? })'
      };
    }
    const replacement =
      wf.kind === 'gate'
        ? "the repo's registered gate_steps (scripts/verify)"
        : "Pantheon's promotion PR (needs the repo's registered working_branch)";
    if (!gate.known) {
      return {
        ...wf,
        action: 'unknown',
        detail: `${wf.kind} workflow (${wf.reason}), replaced by ${replacement}; pass --pantheon-home to check the registry`
      };
    }
    const missing = !gate.registered
      ? 'gate_steps'
      : wf.kind === 'promotion' && !gate.workingBranch
        ? 'working_branch'
        : null;
    if (missing) {
      return {
        ...wf,
        action: 'blocked',
        detail:
          `${wf.kind} workflow (${wf.reason}), replaced by ${replacement}; kept until the repo's ` +
          `pantheon.gods.yaml entry has ${missing}`
      };
    }
    return {
      ...wf,
      action: 'remove',
      detail: `${wf.kind} workflow (${wf.reason}), replaced by ${replacement}; \`vulcan nurse\` opens the PR that removes it`
    };
  });
}

/** Read a file's text off `ref` through the contents API; null when unreadable. */
function fetchText(run, slug, rel, ref) {
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/${rel}${ref ? `?ref=${ref}` : ''}`,
    '--jq',
    '.content'
  ]);
  if (r.code !== 0) return null;
  try {
    return Buffer.from((r.stdout || '').replace(/\s+/g, ''), 'base64').toString('utf8');
  } catch {
    return null;
  }
}

/**
 * List `.github/workflows` on `ref` (the default branch when `ref` is
 * undefined). Returns { state: 'absent' } | { state: 'present', files } |
 * { state: 'error', error }.
 */
export function probeWorkflowsDir(run, slug, ref) {
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/${WORKFLOWS_DIR}${ref ? `?ref=${ref}` : ''}`,
    '--jq',
    '.[].name'
  ]);
  if (r.code !== 0) {
    const err = errText(r);
    return /\b404\b|not found/i.test(err) ? { state: 'absent' } : { state: 'error', error: err };
  }
  const files = r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((f) => /\.ya?ml$/i.test(f));
  return files.length ? { state: 'present', files } : { state: 'absent' };
}

/**
 * Probe and classify every workflow on `ref`. Returns
 * { state: 'absent' } | { state: 'error', error } |
 * { state: 'present', workflows: [{ file, kind, reason }] }.
 */
export function classifyRepoWorkflows(run, slug, ref) {
  const dir = probeWorkflowsDir(run, slug, ref);
  if (dir.state !== 'present') return dir;
  return {
    state: 'present',
    workflows: dir.files.map((file) =>
      classifyWorkflow(file, fetchText(run, slug, `${WORKFLOWS_DIR}/${file}`, ref))
    )
  };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Drop status badges for, and unlink links to, the removed workflow `files`
 * in one markdown/HTML text. Pure. Returns { text, changed, mentions }:
 * `mentions` are the 1-based lines that still name a removed workflow (prose
 * a script cannot safely rewrite), for the PR body.
 */
export function stripWorkflowRefs(text, files) {
  if (!files.length) return { text, changed: false, mentions: [] };
  const alt = files.map(escapeRe).join('|');
  const target = `[^)\\s]*(?:actions/workflows|\\.github/workflows)/(?:${alt})[^)\\s]*`;
  const badgeLinked = new RegExp(`\\[!\\[[^\\]]*\\]\\(${target}\\)\\]\\([^)]*\\)`, 'g');
  const badgeBare = new RegExp(`!\\[[^\\]]*\\]\\(${target}\\)`, 'g');
  const htmlTarget = `(?:actions/workflows|\\.github/workflows)/(?:${alt})`;
  const htmlLinked = new RegExp(`<a\\b[^>]*>\\s*<img\\b[^>]*${htmlTarget}[^>]*>\\s*</a>`, 'gi');
  const htmlBare = new RegExp(`<img\\b[^>]*${htmlTarget}[^>]*>`, 'gi');
  const link = new RegExp(`\\[([^\\]]*)\\]\\(${target}\\)`, 'g');
  const mention = new RegExp(`(?:actions/workflows|\\.github/workflows)/(?:${alt})\\b`);

  const out = [];
  const mentions = [];
  let changed = false;
  for (const line of String(text).split('\n')) {
    const next = line
      .replace(badgeLinked, '')
      .replace(badgeBare, '')
      .replace(htmlLinked, '')
      .replace(htmlBare, '')
      .replace(link, '$1');
    if (next !== line) {
      changed = true;
      // A line that held only badges goes away entirely.
      if (!next.trim()) continue;
    }
    out.push(next);
    if (mention.test(next)) mentions.push(out.length);
  }
  return { text: out.join('\n'), changed, mentions };
}

/** Markdown and HTML docs under `dir`, relative, skipping .git, node_modules and workflows. */
function listDocs(dir) {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (['.git', 'node_modules', 'vendor', 'dist', 'site'].includes(e.name)) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (child !== WORKFLOWS_DIR) walk(child);
      } else if (/\.(md|mdx|markdown|html?)$/i.test(e.name)) out.push(child);
    }
  };
  walk('');
  return out;
}

/**
 * Remove `workflows` (planned items with action `remove`) from `slug` in one
 * PR into `baseBranch`, made in a throwaway clone: `git rm` each file, drop
 * their README/docs badges and links, and list any remaining prose mentions
 * in the PR body. An open PR from the same branch is adopted, never
 * duplicated. Never throws, never touches a local checkout.
 */
export function removeWorkflowsPr(
  run = defaultRun,
  { slug, url, repo, baseBranch, workflows, settings }
) {
  // vs-09: the PR names the Pantheon gate only under verify-plus-pantheon-gate.
  const pantheon = usesPantheonGate(settings);
  const files = workflows.map((w) => w.file);
  if (!files.length) return { ok: true, removed: [], detail: 'no workflow to remove' };

  const existing = run('gh', [
    'pr',
    'list',
    '--repo',
    slug,
    '--head',
    REMOVE_WORKFLOWS_BRANCH,
    '--state',
    'open',
    '--json',
    'url,number'
  ]);
  if (existing.code === 0) {
    try {
      const rows = JSON.parse(existing.stdout || '[]');
      if (rows.length) {
        const prUrl = rows[0].url || `${slug}#${rows[0].number}`;
        return {
          ok: true,
          adopted: true,
          prUrl,
          detail: `workflow removal PR already open: ${prUrl} (not duplicated)`
        };
      }
    } catch {
      /* unparsable: treat as no open PR */
    }
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-wf-${repo}-`));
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

    const docs = [];
    const mentions = [];
    for (const rel of listDocs(tmp)) {
      const abs = path.join(tmp, rel);
      const res = stripWorkflowRefs(fs.readFileSync(abs, 'utf8'), files);
      if (res.changed) {
        fs.writeFileSync(abs, res.text, 'utf8');
        docs.push(rel);
      }
      mentions.push(...res.mentions.map((n) => `${rel}:${n}`));
    }

    const onRemote = run('git', [
      '-C',
      tmp,
      'ls-remote',
      '--exit-code',
      '--heads',
      'origin',
      REMOVE_WORKFLOWS_BRANCH
    ]);
    if (onRemote.code === 0) {
      // A stale branch with no open PR: delete it before pushing fresh off the base.
      run('git', ['-C', tmp, 'push', '--quiet', 'origin', '--delete', REMOVE_WORKFLOWS_BRANCH]);
    }

    const title = `chore: remove GitHub Actions ${files.join(', ')} (replaced by ${pantheon ? 'the Pantheon gate' : 'scripts/verify'}) (Vulcan)`;
    const steps = [
      ['checkout', '--quiet', '-b', REMOVE_WORKFLOWS_BRANCH],
      ['rm', '--quiet', ...files.map((f) => `${WORKFLOWS_DIR}/${f}`)],
      ...(docs.length ? [['add', ...docs]] : []),
      ['commit', '--quiet', '-m', title],
      ['push', '--quiet', '-u', 'origin', REMOVE_WORKFLOWS_BRANCH]
    ];
    for (const args of steps) {
      const r = run('git', ['-C', tmp, ...args]);
      if (r.code !== 0) {
        return {
          ok: false,
          detail: `git ${args[0]} on ${REMOVE_WORKFLOWS_BRANCH} failed: ${errText(r)}`
        };
      }
    }

    const body =
      'Removes GitHub Actions workflows whose replacement is registered (GitHub Actions is not ' +
      'used; vulcan#60):\n' +
      workflows
        .map(
          (w) =>
            `- \`${WORKFLOWS_DIR}/${w.file}\` (${w.kind}): ` +
            (w.kind === 'gate'
              ? pantheon
                ? "replaced by the repo's Pantheon `gate_steps` (`scripts/verify`)"
                : 'replaced by `scripts/verify`'
              : pantheon
                ? "replaced by Pantheon's promotion PR (`core/events/promotion-pr.ts`)"
                : 'replaced by a release PR from the working branch')
        )
        .join('\n') +
      '\n' +
      (docs.length
        ? `\nBadges and links to them dropped in: ${docs.map((d) => `\`${d}\``).join(', ')}.\n`
        : '') +
      (mentions.length
        ? `\nStill mention a removed workflow (prose, check by hand): ${mentions.map((m) => `\`${m}\``).join(', ')}.\n`
        : '') +
      '\nDeploy, release and other workflows are never removed automatically.\n';
    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      slug,
      '--base',
      baseBranch,
      '--head',
      REMOVE_WORKFLOWS_BRANCH,
      '--title',
      title,
      '--body',
      body
    ]);
    if (pr.code !== 0) {
      return {
        ok: false,
        detail: `pushed ${REMOVE_WORKFLOWS_BRANCH} but gh pr create failed: ${errText(pr)}`
      };
    }
    const prUrl = (pr.stdout || '').trim().split('\n').pop() || '';
    return {
      ok: true,
      removed: files,
      docs,
      mentions,
      prUrl,
      detail: `opened workflow removal PR (${files.join(', ')}): ${prUrl}`
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Report only: classify and plan the workflows of every repo in `slugs`, on
 * dev (or the default branch while dev is missing). With `pantheonHome`, each
 * repo's gods.yaml entry decides blocked/remove and supplies exceptions.
 * Returns { audited, withWorkflows, kinds, actions, repos }. Never writes.
 */
export function reportWorkflows(run = defaultRun, slugs, { pantheonHome } = {}) {
  const repos = slugs.map((input) => {
    const { slug, repo } = parseSlug(input);
    // The registry is read first: its working_branch is the branch the shared
    // resolver tries before dev / development / develop (PANT-3792).
    const gods = pantheonHome
      ? checkGodsYamlRegistered(run, pantheonV2CheckoutPath(pantheonHome), repo, slug)
      : null;
    const registered = gods?.ok ? gods.entry?.working_branch || null : null;
    const branches = probeBranches(run, slug, { registered });
    if (!branches.ok) return { slug, state: 'error', error: branches.error };
    if (!branches.hasDefaultBranch) return { slug, state: 'absent', ref: null };
    const ref = branches.hasWorkingBranch ? branches.workingBranch : undefined;
    const wf = classifyRepoWorkflows(run, slug, ref);
    if (wf.state !== 'present') return { slug, ref: ref ?? null, ...wf };
    const gate =
      gods && gods.ok
        ? {
            known: true,
            registered: gods.hasGateSteps,
            workingBranch: gods.entry?.working_branch || null
          }
        : { known: false };
    return {
      slug,
      ref: ref ?? null,
      state: 'present',
      gate,
      items: planWorkflowMigration(wf.workflows, {
        gate,
        exceptions: workflowExceptions(gods?.entry)
      })
    };
  });
  const count = (key) => {
    const out = {};
    for (const r of repos) for (const i of r.items ?? []) out[i[key]] = (out[i[key]] ?? 0) + 1;
    return out;
  };
  return {
    audited: repos.length,
    withWorkflows: repos.filter((r) => r.state === 'present').length,
    kinds: count('kind'),
    actions: count('action'),
    repos
  };
}

/** Plain-text form of reportWorkflows(). */
export function formatWorkflowsReport(rep) {
  const tally = (o) =>
    Object.entries(o)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ') || 'none';
  const out = [
    `${rep.withWorkflows} of ${rep.audited} repo(s) have workflows`,
    `kinds: ${tally(rep.kinds)}`,
    `actions: ${tally(rep.actions)}`
  ];
  for (const r of rep.repos) {
    if (r.state === 'error') out.push(`${r.slug}: probe failed (${r.error})`);
    else if (r.state === 'absent') out.push(`${r.slug}: no workflows`);
    else {
      out.push(`${r.slug} (${r.ref ?? 'default branch'}):`);
      for (const i of r.items) out.push(`  - ${i.file}: ${i.kind} -> ${i.action} (${i.reason})`);
    }
  }
  return out.join('\n');
}
