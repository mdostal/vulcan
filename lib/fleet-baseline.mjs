// Fleet-wide Pantheon Ways of Working & Hive Full-Loop baseline audit/enforcement.
//
// Collects every active (non-deferred) repo from pantheon.gods.yaml + Multica's
// repository registry, audits each repo against Vulcan's canonical Ways of Working
// and Hive config baseline, and optionally opens idempotent PRs into each repo's
// working branch (`dev` / `development` / default) without touching local checkouts.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { profileArgs } from './multica-workspace.mjs';
import { parseSlug, sshUrl, pantheonV2CheckoutPath, GODS_YAML_RELPATH } from './provision.mjs';
import { legacyWorkingBranch } from './layer-records.mjs';
import { auditWaysOfWorking, wireWaysOfWorking } from './ways-of-working.mjs';
import { checkRepoTestPolicy } from './test-policy.mjs';
import { resolveRepoSettings } from './working-branch.mjs';

/**
 * Collect deduplicated active (non-deferred) repos from `pantheon.gods.yaml`
 * and optionally `multica repo list`.
 *
 * @param {{
 *   godsYamlPath?: string | null,
 *   includeMultica?: boolean,
 *   multicaProfile?: string | null,
 *   run?: typeof defaultRun
 * }} [opts]
 * `fleet` is the entry's raw `fleet:` value when it has one (vulcan fleet's
 * mode: managed, audit-only, exclude; validated in lib/fleet-check.mjs).
 *
 * @returns {Array<{ slug: string, source: string, phase: string, workingBranch: string | null, fleet?: string }>}
 */
export function collectFleetRepos({
  godsYamlPath = null,
  includeMultica = true,
  multicaProfile = null,
  run = defaultRun
} = {}) {
  const bySlug = new Map();
  const deferred = new Set();

  if (godsYamlPath && fs.existsSync(godsYamlPath)) {
    const doc = yaml.load(fs.readFileSync(godsYamlPath, 'utf8')) || {};
    if (doc.host?.repo) {
      bySlug.set(doc.host.repo, {
        slug: doc.host.repo,
        source: 'host',
        phase: doc.host.phase || 'active',
        workingBranch: doc.host.working_branch || null,
        ...(doc.host.fleet !== undefined ? { fleet: doc.host.fleet } : {})
      });
    }
    for (const god of doc.gods || []) {
      if (!god?.repo) continue;
      if (god.phase === 'deferred') {
        deferred.add(god.repo);
        continue;
      }
      if (!bySlug.has(god.repo)) {
        bySlug.set(god.repo, {
          slug: god.repo,
          source: `god:${god.name}`,
          phase: god.phase || 'active',
          workingBranch: god.working_branch || null,
          ...(god.fleet !== undefined ? { fleet: god.fleet } : {})
        });
      }
    }
  }

  if (includeMultica) {
    const res = run('multica', [
      ...profileArgs(multicaProfile),
      'repo',
      'list',
      '--output',
      'json'
    ]);
    if (res.code === 0) {
      try {
        const rows = JSON.parse(res.stdout || '[]');
        for (const row of rows) {
          const match = String(row?.url || '').match(/github\.com[:/]([^/\s]+\/[^/\s.]+)/);
          if (!match) continue;
          const slug = match[1].replace(/\.git$/, '');
          if (deferred.has(slug) || bySlug.has(slug)) continue;
          bySlug.set(slug, {
            slug,
            source: 'multica',
            phase: 'active',
            workingBranch: null
          });
        }
      } catch {
        /* ignore unparsable multica output */
      }
    }
  }

  return Array.from(bySlug.values());
}

/**
 * The gods.yaml `vulcan baseline` reads. An explicit `godsYaml` wins and must
 * exist (PANT-3791: a wrong path used to read as "no gods" and audit only
 * Multica's repos). Otherwise `--pantheon-home` resolves exactly as `maintain`
 * and `provision` resolve it (pantheonV2CheckoutPath: the parent of the
 * pantheon-v2 checkout, or the checkout itself), then `<codeRoot>/pantheon-v2`.
 *
 * @param {{ godsYaml?: string | null, pantheonHome?: string | null, codeRoot: string }} opts
 * @returns {string}
 */
export function baselineGodsYamlPath({ godsYaml = null, pantheonHome = null, codeRoot }) {
  if (godsYaml) {
    if (!fs.existsSync(godsYaml)) throw new Error(`--gods-yaml ${godsYaml} does not exist`);
    return godsYaml;
  }
  if (pantheonHome) return path.join(pantheonV2CheckoutPath(pantheonHome), GODS_YAML_RELPATH);
  return path.join(codeRoot, 'pantheon-v2', GODS_YAML_RELPATH);
}

/**
 * The repos `vulcan baseline` audits: the explicit `--repos a/b,c/d` list when
 * given (never the fleet), else the fleet from gods.yaml + Multica.
 *
 * @param {{
 *   repos?: string | null,
 *   godsYaml?: string | null,
 *   pantheonHome?: string | null,
 *   codeRoot: string,
 *   includeMultica?: boolean,
 *   multicaProfile?: string | null,
 *   run?: typeof defaultRun
 * }} opts
 */
export function resolveBaselineRepos({
  repos = null,
  godsYaml = null,
  pantheonHome = null,
  codeRoot,
  includeMultica = true,
  multicaProfile = null,
  run = defaultRun
}) {
  if (repos !== null && repos !== undefined) {
    const slugs = String(repos)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (slugs.length === 0) throw new Error('--repos needs at least one owner/repo');
    for (const slug of slugs) parseSlug(slug);
    return slugs.map((slug) => ({
      slug,
      source: 'explicit',
      phase: 'active',
      workingBranch: null
    }));
  }
  return collectFleetRepos({
    godsYamlPath: baselineGodsYamlPath({ godsYaml, pantheonHome, codeRoot }),
    includeMultica,
    multicaProfile,
    run
  });
}

/**
 * Audit (and optionally apply via throwaway-clone PRs) the Pantheon Ways of
 * Working & Hive full-loop baseline across a list of repos.
 *
 * @param {{
 *   repos: Array<{ slug: string, source?: string, phase?: string, workingBranch?: string | null }>,
 *   apply?: boolean,
 *   run?: typeof defaultRun,
 *   settings?: object
 * }} params
 * `settings` (loadSettings() output, shipped ours when absent) decides what
 * the baseline writes and checks: the rule file, its path, the pointer and
 * the PR text (lib/rule-file.mjs); a registry working_branch that would lower
 * the required git layer is ignored (S-8, `ignored` on the row).
 */
export function runFleetBaseline({ repos, apply = false, run = defaultRun, settings }) {
  const results = [];
  let compliant = 0;
  let drifted = 0;
  let applied = 0;
  let failed = 0;

  for (const entry of repos) {
    // PANT-3795: a repo the registry marks `fleet: exclude` is not audited;
    // `fleet: audit-only` is audited but never given a PR.
    if (entry.fleet === 'exclude') continue;
    const { slug, repo } = parseSlug(entry.slug);
    const legacy = legacyWorkingBranch(settings, entry.workingBranch || null);
    const audit = auditWaysOfWorking(run, {
      slug,
      baseBranch: legacy.branch,
      settings
    });

    // PANT-4224: the test policy, with a suite map proposed from the
    // working branch when the repo has none. Advisory here: maintain reports
    // the drift. A tree that cannot be read adds no advice.
    const testPolicy = baselineTestPolicy(run, slug, audit.workingBranch, settings);
    const advisories = [...(audit.advisories || []), ...testPolicyAdvice(testPolicy)];

    const row = {
      slug,
      source: entry.source || 'explicit',
      phase: entry.phase || 'active',
      ...audit,
      ...(advisories.length ? { advisories } : {}),
      ...(testPolicy ? { testPolicy } : {}),
      ...(legacy.ignored ? { ignored: [legacy.ignored] } : {}),
      action: null
    };

    if (audit.ok) {
      compliant++;
    } else {
      drifted++;
      if (apply && entry.fleet !== 'audit-only') {
        const res = wireWaysOfWorking(run, {
          slug,
          url: sshUrl(slug),
          repo,
          baseBranch: audit.workingBranch,
          settings
        });
        row.action = res;
        if (res.ok) {
          applied++;
        } else {
          failed++;
        }
      }
    }

    results.push(row);
  }

  // PANT-3791: auditing nothing is not a pass.
  const total = results.length;
  return {
    ok: total > 0 && (apply ? failed === 0 : drifted === 0),
    ...(total === 0 ? { error: 'no repos audited' } : {}),
    apply,
    total,
    compliant,
    drifted,
    applied,
    failed,
    results
  };
}

/** The test policy report for one baseline row, or undefined without a working branch. */
function baselineTestPolicy(run, slug, workingBranch, owner) {
  if (!workingBranch) return undefined;
  const { settings } = resolveRepoSettings(run, slug, workingBranch, owner);
  return checkRepoTestPolicy(run, slug, { settings, workingBranch });
}

/** The baseline's test-policy advice: no tests, or no suite map (only when the tree was read). */
function testPolicyAdvice(tp) {
  if (!tp || tp.state !== 'checked') return [];
  if (tp.proposal?.status === 'no-tests' && !tp.policy.suites) return ['test-policy:no-tests'];
  if (tp.proposal && !tp.policy.suites) return ['test-policy:no-suite-map'];
  return [];
}

/**
 * Format a fleet baseline report for human-readable terminal output.
 *
 * @param {ReturnType<typeof runFleetBaseline>} report
 * @returns {string}
 */
export function formatFleetReport(report) {
  if (report.total === 0) return 'vulcan baseline: FAIL, no repos audited';
  const lines = [
    `vulcan baseline: ${report.compliant}/${report.total} compliant, ${report.drifted} drifted` +
      (report.apply ? `, ${report.applied} PRs opened/adopted, ${report.failed} failed` : '')
  ];
  for (const r of report.results) {
    const status = r.ok ? 'OK   ' : r.action?.ok ? 'PR   ' : 'DRIFT';
    const advice =
      (r.advisories?.length ? ` advisory=[${r.advisories.join(', ')}]` : '') +
      // vs-08: the repo override this audit used (S-40).
      (r.override
        ? ` override=${r.override.ref}@${String(r.override.commit_sha).slice(0, 12)}`
        : '');
    const detail = r.ok
      ? `wb=${r.workingBranch}${advice}`
      : r.action
        ? r.action.detail
        : `wb=${r.workingBranch} missing=[${r.missingItems.join(', ')}]`;
    lines.push(`  [${status}] ${r.slug.padEnd(34)} ${detail}`);
    const prop = r.testPolicy?.proposal;
    if (prop && !r.testPolicy.policy?.suites) {
      lines.push(
        prop.status === 'no-tests'
          ? `           ${''.padEnd(34)} NO TESTS (${prop.stacks.join(', ') || 'no recognized stack'})`
          : `           ${''.padEnd(34)} proposed suites: ${Object.entries(prop.suites)
              .map(([n, s]) => `${n}=${s.command}`)
              .join('; ')}`
      );
    }
  }
  return lines.join('\n');
}
