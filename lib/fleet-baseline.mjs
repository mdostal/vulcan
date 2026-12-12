// Fleet-wide Pantheon Ways of Working & Hive Full-Loop baseline audit/enforcement.
//
// Collects every active (non-deferred) repo from pantheon.gods.yaml + Multica's
// repository registry, audits each repo against Vulcan's canonical Ways of Working
// and Hive config baseline, and optionally opens idempotent PRs into each repo's
// working branch (`dev` / `development` / default) without touching local checkouts.
import fs from 'node:fs';
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { profileArgs } from './multica-workspace.mjs';
import { parseSlug, sshUrl } from './provision.mjs';
import {
  auditWaysOfWorking,
  wireWaysOfWorking,
  WAYS_OF_WORKING_TEMPLATE
} from './ways-of-working.mjs';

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
 * @returns {Array<{ slug: string, source: string, phase: string, workingBranch: string | null }>}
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
        workingBranch: doc.host.working_branch || null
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
          workingBranch: god.working_branch || null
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
 * Audit (and optionally apply via throwaway-clone PRs) the Pantheon Ways of
 * Working & Hive full-loop baseline across a list of repos.
 *
 * @param {{
 *   repos: Array<{ slug: string, source?: string, phase?: string, workingBranch?: string | null }>,
 *   apply?: boolean,
 *   templatePath?: string,
 *   run?: typeof defaultRun
 * }} params
 */
export function runFleetBaseline({
  repos,
  apply = false,
  templatePath = WAYS_OF_WORKING_TEMPLATE,
  run = defaultRun
}) {
  const results = [];
  let compliant = 0;
  let drifted = 0;
  let applied = 0;
  let failed = 0;

  for (const entry of repos) {
    const { slug, repo } = parseSlug(entry.slug);
    const audit = auditWaysOfWorking(run, {
      slug,
      baseBranch: entry.workingBranch || null,
      templatePath
    });

    const row = {
      slug,
      source: entry.source || 'explicit',
      phase: entry.phase || 'active',
      ...audit,
      action: null
    };

    if (audit.ok) {
      compliant++;
    } else {
      drifted++;
      if (apply) {
        const res = wireWaysOfWorking(run, {
          slug,
          url: sshUrl(slug),
          repo,
          baseBranch: audit.workingBranch,
          templatePath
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

  return {
    ok: apply ? failed === 0 : drifted === 0,
    apply,
    total: repos.length,
    compliant,
    drifted,
    applied,
    failed,
    results
  };
}

/**
 * Format a fleet baseline report for human-readable terminal output.
 *
 * @param {ReturnType<typeof runFleetBaseline>} report
 * @returns {string}
 */
export function formatFleetReport(report) {
  const lines = [
    `vulcan baseline: ${report.compliant}/${report.total} compliant, ${report.drifted} drifted` +
      (report.apply ? `, ${report.applied} PRs opened/adopted, ${report.failed} failed` : '')
  ];
  for (const r of report.results) {
    const status = r.ok ? 'OK   ' : r.action?.ok ? 'PR   ' : 'DRIFT';
    const detail = r.ok
      ? `wb=${r.workingBranch}`
      : r.action
        ? r.action.detail
        : `wb=${r.workingBranch} missing=[${r.missingItems.join(', ')}]`;
    lines.push(`  [${status}] ${r.slug.padEnd(34)} ${detail}`);
  }
  return lines.join('\n');
}
