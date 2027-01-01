// vulcan fleet (vulcan#62, PANT-3795): one fleet-wide check for the whole
// process baseline.
//
// `baseline` covers the fleet but only the Ways of Working files; `maintain`
// covers branch policy, workflows, local verification and gate steps, one
// repo at a time. `vulcan fleet` runs both for every repo and prints one row
// per repo.
//
//   - Report-only by default. `apply` reapplies (maintain --fix, then the same
//     idempotent Ways of Working + local verification PR `vulcan nurse`
//     opens), and only for `managed` repos. The CLI refuses a fleet-wide apply
//     unless asked for it in so many words.
//   - Each repo has a fleet mode: `managed` (default), `audit-only` (checked,
//     never changed, no ticket) or `exclude` (not checked). It comes from the
//     registry entry's `fleet:` key; pantheon.client-repos.yaml entries default
//     to audit-only; --audit-only / --exclude override both.
//   - A state file keeps each repo's last findings, so a scheduled run can tell
//     new drift from old.
//   - Tickets: one open Multica ticket per drifted managed repo, tagged
//     `vulcan_fleet_drift=<owner/repo>`. A re-run files nothing new; new drift
//     on a repo that already has an open ticket is added to it as a comment.
//
// GitHub Actions is not used: the schedule is a local timer (docs/commands/fleet.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { run as defaultRun } from './exec.mjs';
import { profileArgs, workspaceIdArgs } from './multica-workspace.mjs';
import { CLIENT_REPOS_YAML_RELPATH, parseSlug, sshUrl } from './provision.mjs';
import { auditWaysOfWorking, wireWaysOfWorking } from './ways-of-working.mjs';
import { updateSummary } from './update-checks.mjs';
import { maintain as defaultMaintain, blockingFindings } from './maintain.mjs';
import { collectFleetRepos, baselineGodsYamlPath } from './fleet-baseline.mjs';

export const FLEET_MODES = ['managed', 'audit-only', 'exclude'];
export const FLEET_TICKET_METADATA_KEY = 'vulcan_fleet_drift';
export const FLEET_STATE_VERSION = 1;

/** maintain findings nurse's PR fixes (files on the working branch), not maintain --fix. */
const NURSE_PR_CHECKS = new Set(['verify-script', 'pre-push-hook', 'gate-summary']);

const errText = (r, fallback) => (r.stderr || r.stdout || fallback).trim().slice(0, 300);

/**
 * A registry entry's fleet mode. `fleet:` wins when it names a mode; an
 * unknown value is an error, so a typo never silently manages a client repo.
 */
export function fleetModeOf(entry, fallback = 'managed') {
  const v = entry?.fleet;
  if (v === undefined || v === null || v === '') return fallback;
  if (!FLEET_MODES.includes(v)) {
    throw new Error(
      `fleet: ${JSON.stringify(v)} on ${entry.repo || entry.source || entry.name} is not one of ${FLEET_MODES.join(', ')}`
    );
  }
  return v;
}

/** Split a comma-separated `owner/repo` list (flag value); every slug is validated. */
export function parseSlugList(value, flag) {
  if (value === undefined || value === null) return [];
  const slugs = String(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (slugs.length === 0) throw new Error(`${flag} needs at least one owner/repo`);
  return slugs.map((s) => parseSlug(s).slug);
}

/**
 * Client repos from pantheon.client-repos.yaml (`clients: { <tenant>:
 * [ { name, source, branch, fleet? } ] }`). Only entries whose `source` is a
 * GitHub slug or URL can be audited; they default to `audit-only`.
 */
export function collectClientRepos(clientReposPath) {
  if (!clientReposPath || !fs.existsSync(clientReposPath)) return [];
  const doc = yaml.load(fs.readFileSync(clientReposPath, 'utf8')) || {};
  const out = [];
  for (const [tenant, list] of Object.entries(doc.clients || {})) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      const m = String(e?.source || '').match(
        /^(?:(?:https?:\/\/|git@)github\.com[:/])?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/
      );
      if (!m) continue;
      out.push({
        slug: m[1],
        source: `client:${tenant}`,
        phase: 'active',
        workingBranch: e.branch || null,
        fleet: fleetModeOf({ ...e, repo: m[1] }, 'audit-only')
      });
    }
  }
  return out;
}

/**
 * The repos `vulcan fleet` checks, each with its fleet mode. `repos` (an
 * explicit list) limits the run to those repos; their modes still come from
 * the registry when it lists them. --audit-only / --exclude override.
 */
export function resolveFleetRepos({
  repos = null,
  godsYaml = null,
  pantheonHome = null,
  codeRoot,
  includeMultica = true,
  multicaProfile = null,
  auditOnly = [],
  exclude = [],
  run = defaultRun
}) {
  const named = repos === null || repos === undefined ? null : parseSlugList(repos, '--repos');
  // An explicit list still reads the registry for its modes when one is
  // there, so `--apply --repos <client repo>` can't change an audit-only repo.
  let godsYamlPath = baselineGodsYamlPath({ godsYaml, pantheonHome, codeRoot });
  if (named !== null && !godsYaml && !pantheonHome && !fs.existsSync(godsYamlPath)) {
    godsYamlPath = null;
  }
  const registry = collectFleetRepos({
    godsYamlPath,
    includeMultica: named === null && includeMultica,
    multicaProfile,
    run
  });
  const bySlug = new Map(
    registry.map((r) => [
      r.slug.toLowerCase(),
      { ...r, fleet: fleetModeOf({ fleet: r.fleet, repo: r.slug }) }
    ])
  );
  if (godsYamlPath) {
    for (const c of collectClientRepos(
      path.join(path.dirname(godsYamlPath), CLIENT_REPOS_YAML_RELPATH)
    )) {
      if (!bySlug.has(c.slug.toLowerCase())) bySlug.set(c.slug.toLowerCase(), c);
    }
  }

  // A repo asked for by name keeps its mode when it is deferred, unless another row already speaks for it.
  if (named !== null) {
    const all = collectFleetRepos({ godsYamlPath, includeMultica: false, includeDeferred: true, run });
    for (const r of all) {
      const key = r.slug.toLowerCase();
      if (!bySlug.has(key)) bySlug.set(key, { ...r, fleet: fleetModeOf({ fleet: r.fleet, repo: r.slug }) });
    }
  }

  let list;
  if (named !== null) {
    list = named.map(
      (slug) =>
        bySlug.get(slug.toLowerCase()) || {
          slug,
          source: 'explicit',
          phase: 'active',
          workingBranch: null,
          fleet: 'managed'
        }
    );
  } else {
    list = [...bySlug.values()];
  }
  const ao = new Set(parseSlugList(auditOnly.length ? auditOnly.join(',') : null, '--audit-only'));
  const ex = new Set(parseSlugList(exclude.length ? exclude.join(',') : null, '--exclude'));
  const lower = (set) => new Set([...set].map((s) => s.toLowerCase()));
  const aoL = lower(ao);
  const exL = lower(ex);
  return list.map((r) => {
    const k = r.slug.toLowerCase();
    const fleet = exL.has(k) ? 'exclude' : aoL.has(k) ? 'audit-only' : r.fleet || 'managed';
    return { ...r, fleet };
  });
}

const settingsAdvisories = (findings) =>
  findings
    .filter((f) => f.advisory && /^settings-/.test(f.check))
    .map((f) => ({ check: f.check, ...(f.detail ? { detail: f.detail } : {}) }));

/**
 * S-7: a repo's override file is new, changed or gone since the last run.
 * Its own finding (never drift, never a ticket): a repo changing what it
 * overrides is something the owner should see once.
 */
export function overrideChange(row, before) {
  const now = row.override?.sha256 ?? null;
  const prev = before?.override?.sha256 ?? null;
  if (now === prev) return null;
  const kind = !prev ? 'new' : !now ? 'removed' : 'changed';
  return {
    check: `settings-override-${kind}`,
    expected: prev ? `sha256 ${prev}` : 'no override',
    actual: now ? `sha256 ${now}` : 'no override',
    fixable: false,
    advisory: true,
    detail: now
      ? `.vulcan/settings.yaml at ${row.override.ref}@${String(row.override.commit_sha).slice(0, 12)}` +
        (row.override.refused ? ' (refused)' : '')
      : '.vulcan/settings.yaml removed from the working branch'
  };
}

/** Stable keys for a repo's drift: what the state file stores and diffs. */
export function findingKeys(row) {
  const keys = [];
  for (const item of row.baseline?.missingItems || []) keys.push(`baseline:${item}`);
  for (const f of row.maintain?.drift || []) keys.push(`maintain:${f.check}`);
  if (row.error) keys.push('error');
  return keys;
}

async function checkOne(entry, { apply, pantheonHome, run, maintain, audit, wire, settings }) {
  // Passed only when given, so an injected stub sees the same options as before.
  const withSettings = settings ? { settings } : {};
  const { slug, repo } = parseSlug(entry.slug);
  const row = {
    slug,
    update: { state: entry.fleet === 'exclude' ? 'skipped' : 'unknown', checks: [] },
    source: entry.source || 'explicit',
    mode: entry.fleet || 'managed',
    workingBranch: entry.workingBranch || null
  };
  if (row.mode === 'exclude') return { ...row, status: 'skipped' };

  const mutate = apply && row.mode === 'managed';
  try {
    const m = await maintain(slug, { run, fix: mutate, pantheonHome, ...withSettings });
    const findings = m.remaining ?? m.findings;
    const blocking = blockingFindings(findings);
    row.workingBranch = m.workingBranch || row.workingBranch;
    if (m.update) row.update = m.update;
    row.maintain = {
      ok: blocking.length === 0,
      drift: blocking.map((f) => ({
        check: f.check,
        expected: f.expected,
        actual: f.actual,
        fixable: !!f.fixable,
        ...(f.detail ? { detail: f.detail } : {})
      })),
      advisory: findings.length - blocking.length,
      // vs-08: advisory settings findings (accepted deviation, missing
      // reason) are shown, never drift. Details carry sanitised reasons only.
      ...(settingsAdvisories(findings).length
        ? { settingsAdvisories: settingsAdvisories(findings) }
        : {}),
      gateCheck: m.gateCheck,
      ...(m.fixes ? { fixes: m.fixes } : {})
    };

    // The override file maintain read off the working branch (S-7 hash).
    if (m.overrideSeen) {
      const o = m.overrideSeen;
      row.override = {
        ref: o.ref,
        commit_sha: o.commit_sha,
        sha256: o.sha256,
        refused: !!o.refused
      };
    }

    const b = audit(run, { slug, baseBranch: row.workingBranch, ...withSettings });
    row.workingBranch = row.workingBranch || b.workingBranch;
    row.baseline = {
      ok: b.ok,
      waysOfWorking: b.waysOfWorking,
      hiveConfig: b.hiveConfig,
      claudePointer: b.claudePointer,
      missingItems: b.missingItems,
      // repo_owned files (vs-05): reported, never drift, never a ticket.
      ...(b.advisories ? { advisories: b.advisories } : {})
    };

    // Ways of Working files, scripts/verify and the pre-push hook all land in
    // nurse's one idempotent PR (an open PR gets what it lacks).
    const needsPr = !b.ok || row.maintain.drift.some((f) => NURSE_PR_CHECKS.has(f.check));
    if (mutate && needsPr) {
      row.pr = wire(run, {
        slug,
        url: sshUrl(slug),
        repo,
        baseBranch: row.workingBranch,
        localVerify: true,
        ...withSettings
      });
    }
  } catch (e) {
    row.error = String(e?.message || e).slice(0, 300);
  }
  const drifted = !row.error && (!row.baseline?.ok || !row.maintain?.ok);
  row.status = row.error ? 'error' : drifted ? 'drift' : 'ok';
  row.findingKeys = findingKeys(row);
  return row;
}

/**
 * Check every repo; never mutates unless `apply`, and then only `managed`
 * repos. `previous` is the last state file's `repos` map: each row gets
 * `newDrift` (keys not seen last time) and `resolved` (keys gone since).
 * `settings` (loadSettings() output) goes to maintain, the audit and the PR.
 */
export async function runFleetCheck({
  repos,
  apply = false,
  pantheonHome,
  previous = null,
  run = defaultRun,
  maintain = defaultMaintain,
  audit = auditWaysOfWorking,
  wire = wireWaysOfWorking,
  settings
}) {
  // One repo at a time: maintain() is async (PANT-3790) but its fixes push
  // and open PRs, which should not race across repos.
  const results = [];
  for (const entry of repos) {
    results.push(
      await checkOne(entry, { apply, pantheonHome, run, maintain, audit, wire, settings })
    );
  }
  for (const row of results) {
    if (row.status === 'skipped') continue;
    const before = previous?.[row.slug]?.findingKeys;
    const prev = new Set(before || []);
    const now = new Set(row.findingKeys);
    row.newDrift = row.findingKeys.filter((k) => !prev.has(k));
    row.resolved = [...prev].filter((k) => !now.has(k));
    row.firstSeen = !before;
    const change = overrideChange(row, previous?.[row.slug]);
    if (change && row.status !== 'error') row.overrideChange = change;
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  const checked = results.length - count('skipped');
  const prFailed = results.filter((r) => r.pr && !r.pr.ok).length;
  const fixFailed = results.filter((r) => r.maintain?.fixes?.some((f) => !f.ok)).length;
  return {
    // Checking nothing is not a pass (PANT-3791).
    ok: checked > 0 && count('drift') === 0 && count('error') === 0,
    ...(checked === 0 ? { error: 'no repos checked' } : {}),
    apply,
    total: results.length,
    checked,
    clean: count('ok'),
    drifted: count('drift'),
    errors: count('error'),
    skipped: count('skipped'),
    newDrift: results.reduce((n, r) => n + (r.newDrift?.length || 0), 0),
    overrideChanges: results.filter((r) => r.overrideChange).length,
    ...(apply ? { prFailed, fixFailed } : {}),
    gateCheck: pantheonHome
      ? 'checked'
      : 'skipped: pass --pantheon-home (or set VULCAN_PANTHEON_HOME) to check gate_steps and promotion',
    results
  };
}

/** Default state file: ${VULCAN_HOME:-~/.vulcan}/fleet-state.json. */
export function fleetStatePath({ file, env = process.env, home = os.homedir() } = {}) {
  if (file) return file;
  return path.join(env.VULCAN_HOME || path.join(home, '.vulcan'), 'fleet-state.json');
}

/** The last run's per-repo state, or {} when there is none. A corrupt file is an error. */
export function readFleetState(file) {
  if (!fs.existsSync(file)) return {};
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`fleet state ${file} is not valid JSON (${e.message}); move it aside`);
  }
  return doc?.repos && typeof doc.repos === 'object' ? doc.repos : {};
}

/**
 * Merge this run's rows into the state file. Repos not checked this run
 * (a --repos subset, excluded ones) keep their last entry; a repo that
 * errored keeps its last findings, so a transient failure doesn't make every
 * finding "new" next time.
 */
export function writeFleetState(file, previous, report, now = new Date()) {
  const repos = { ...(previous || {}) };
  for (const r of report.results) {
    if (r.status === 'skipped') continue;
    if (r.status === 'error') {
      repos[r.slug] = { ...(repos[r.slug] || { findingKeys: [] }), lastError: r.error };
      continue;
    }
    repos[r.slug] = {
      status: r.status,
      mode: r.mode,
      workingBranch: r.workingBranch,
      findingKeys: r.findingKeys,
      // vs-08 S-7: the override file's hash, so the next run sees a change.
      ...(r.override
        ? { override: { sha256: r.override.sha256, commit_sha: r.override.commit_sha } }
        : {}),
      checkedAt: now.toISOString()
    };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ version: FLEET_STATE_VERSION, updatedAt: now.toISOString(), repos }, null, 2)
  );
  fs.renameSync(tmp, file);
  return repos;
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(String(text || '').trim() || 'null') };
  } catch {
    return { ok: false };
  }
}

const isClosedTicket = (i) =>
  ['done', 'cancelled'].includes(i?.status) ||
  ['done', 'closed', 'cancelled'].includes(i?.status_category);

/** The open drift ticket for a repo, or null. */
export function findDriftTicket(run, slug, { workspaceId, profile } = {}) {
  const r = run('multica', [
    'issue',
    'list',
    ...workspaceIdArgs(workspaceId),
    '--metadata',
    `${FLEET_TICKET_METADATA_KEY}=${slug}`,
    '--limit',
    '20',
    '--output',
    'json',
    '--fields',
    'id,identifier,status,status_category,metadata',
    ...profileArgs(profile)
  ]);
  if (r.code !== 0)
    return { ok: false, error: `multica issue list failed: ${errText(r, 'non-zero exit')}` };
  const parsed = parseJson(r.stdout);
  if (!parsed.ok) return { ok: false, error: 'multica issue list returned invalid JSON' };
  const rows = Array.isArray(parsed.value) ? parsed.value : parsed.value?.issues || [];
  const hit =
    rows.find((i) => i && i.metadata?.[FLEET_TICKET_METADATA_KEY] === slug && !isClosedTicket(i)) ||
    null;
  return { ok: true, issue: hit };
}

const fmtVal = (v) => (typeof v === 'string' ? v : JSON.stringify(v));

function driftLines(row, only = null) {
  const lines = [];
  for (const item of row.baseline?.missingItems || []) {
    if (only && !only.has(`baseline:${item}`)) continue;
    lines.push(`- baseline \`${item}\``);
  }
  for (const f of row.maintain?.drift || []) {
    if (only && !only.has(`maintain:${f.check}`)) continue;
    lines.push(
      `- maintain \`${f.check}\`: expected ${fmtVal(f.expected)}, got ${fmtVal(f.actual)}` +
        (f.fixable ? ' (fixable by `maintain --fix`)' : '') +
        (f.detail ? `. ${f.detail}` : '')
    );
  }
  return lines;
}

export function driftTicketTitle(row) {
  return `Fleet drift: ${row.slug} is off the process baseline`;
}

export function driftTicketDescription(row) {
  return [
    `target_repo: ${row.slug}`,
    `base_branch: ${row.workingBranch || 'unknown'}`,
    '',
    '## Drift',
    '',
    ...driftLines(row),
    '',
    '## Fix',
    '',
    `Run \`vulcan fleet --repos ${row.slug} --pantheon-home <path>\` to see the current state, then ` +
      `\`vulcan fleet --repos ${row.slug} --apply --pantheon-home <path>\` (or \`vulcan nurse ${row.slug}\`). ` +
      'Items that are not fixable need the change named in their detail.',
    '',
    `Filed by \`vulcan fleet --file-tickets\`. A later run adds new drift here as a comment while this ticket is open.`
  ].join('\n');
}

/**
 * Turn drift into tickets: one open ticket per drifted managed repo.
 * Audit-only repos are reported, never ticketed. An open ticket gets a
 * comment listing only the drift new since the last run.
 */
export function fileDriftTickets(
  run,
  report,
  { workspaceId, profile, projectId, status = 'backlog' } = {}
) {
  const created = [];
  const commented = [];
  const existing = [];
  const errors = [];
  for (const row of report.results) {
    if (row.status !== 'drift' || row.mode !== 'managed') continue;
    const found = findDriftTicket(run, row.slug, { workspaceId, profile });
    if (!found.ok) {
      errors.push({ slug: row.slug, error: found.error });
      continue;
    }
    if (found.issue) {
      const fresh = new Set(row.firstSeen ? [] : row.newDrift || []);
      if (fresh.size === 0) {
        existing.push({ slug: row.slug, id: found.issue.id, identifier: found.issue.identifier });
        continue;
      }
      const c = run('multica', [
        'issue',
        'comment',
        'add',
        found.issue.id,
        '--content',
        ['New drift since the last fleet check:', '', ...driftLines(row, fresh)].join('\n'),
        '--output',
        'json',
        ...profileArgs(profile)
      ]);
      if (c.code !== 0) {
        errors.push({
          slug: row.slug,
          error: `comment on ${found.issue.identifier}: ${errText(c, 'non-zero exit')}`
        });
        continue;
      }
      commented.push({ slug: row.slug, id: found.issue.id, identifier: found.issue.identifier });
      continue;
    }
    const r = run('multica', [
      'issue',
      'create',
      ...workspaceIdArgs(workspaceId),
      '--title',
      driftTicketTitle(row),
      '--description',
      driftTicketDescription(row),
      '--status',
      status,
      ...(projectId ? ['--project', projectId] : []),
      '--output',
      'json',
      ...profileArgs(profile)
    ]);
    if (r.code !== 0) {
      errors.push({
        slug: row.slug,
        error: `multica issue create failed: ${errText(r, 'non-zero exit')}`
      });
      continue;
    }
    const parsed = parseJson(r.stdout);
    const issue = parsed.ok ? parsed.value?.issue || parsed.value : null;
    if (!issue?.id) {
      errors.push({ slug: row.slug, error: 'multica issue create returned no issue id' });
      continue;
    }
    const meta = run('multica', [
      'issue',
      'metadata',
      'set',
      issue.id,
      ...workspaceIdArgs(workspaceId),
      '--key',
      FLEET_TICKET_METADATA_KEY,
      '--value',
      row.slug,
      '--type',
      'string',
      ...profileArgs(profile)
    ]);
    const ref = { slug: row.slug, id: issue.id, identifier: issue.identifier };
    if (meta.code !== 0) {
      // Untagged, a later run can't see it and would file a duplicate: stop here.
      created.push(ref);
      errors.push({
        slug: row.slug,
        error: `filed ${issue.identifier || issue.id} but could not tag it (${FLEET_TICKET_METADATA_KEY}): ${errText(meta, 'non-zero exit')}; tag it before re-running`
      });
      return { ok: false, created, commented, existing, errors };
    }
    created.push(ref);
  }
  return { ok: errors.length === 0, created, commented, existing, errors };
}

/** One line per repo for the terminal. */
export function formatFleetCheckReport(report) {
  if (report.checked === 0) return 'vulcan fleet: FAIL, no repos checked';
  const head =
    `vulcan fleet: ${report.checked} checked, ${report.clean} clean, ${report.drifted} drifted, ` +
    `${report.errors} error(s), ${report.skipped} skipped; ${report.newDrift} new drift item(s)` +
    (report.apply
      ? `; apply: ${report.fixFailed} fix failure(s), ${report.prFailed} PR failure(s)`
      : '');
  const lines = [head];
  const tag = { ok: 'OK   ', drift: 'DRIFT', error: 'ERROR', skipped: 'SKIP ' };
  for (const r of report.results) {
    const cols = [`  [${tag[r.status]}] ${r.slug.padEnd(34)} ${r.mode.padEnd(10)}`];
    cols.push('updates=' + updateSummary(r.update));
    if (r.status === 'skipped') {
      lines.push(cols.join(' ').trimEnd());
      continue;
    }
    cols.push(`wb=${r.workingBranch || '?'}`);
    if (r.status === 'error') cols.push(r.error);
    else if (r.status === 'drift') {
      cols.push(
        `baseline=${r.baseline.missingItems.length} maintain=${r.maintain.drift.length}` +
          (r.newDrift?.length && !r.firstSeen ? ` new=${r.newDrift.length}` : '')
      );
      cols.push(`(${r.findingKeys.map((k) => k.replace(/^(baseline|maintain):/, '')).join(', ')})`);
    }
    // repo_owned files (vs-05): shown, never counted as drift.
    if (r.baseline?.advisories?.length) cols.push(`advisory=[${r.baseline.advisories.join(', ')}]`);
    if (r.pr) cols.push(`pr: ${r.pr.ok ? r.pr.prUrl || r.pr.detail : `FAILED ${r.pr.detail}`}`);
    lines.push(cols.join(' '));
    // vs-08: deviations and override findings, each on its own line.
    for (const f of r.maintain?.drift || []) {
      if (/^settings-/.test(f.check)) lines.push(`      ${f.check}: ${f.detail || f.actual}`);
    }
    for (const f of r.maintain?.settingsAdvisories || []) {
      lines.push(`      ${f.check} [advisory]${f.detail ? `: ${f.detail}` : ''}`);
    }
    if (r.overrideChange) lines.push(`      ${r.overrideChange.check}: ${r.overrideChange.detail}`);
  }
  if (report.gateCheck !== 'checked') lines.push(`gate: ${report.gateCheck}`);
  if (report.tickets) {
    const t = report.tickets;
    lines.push(
      `tickets: ${t.created.length} filed, ${t.commented.length} updated, ${t.existing.length} already open` +
        (t.errors.length ? `, ${t.errors.length} failed` : '')
    );
    for (const x of t.created) lines.push(`  + ${x.identifier || x.id} ${x.slug}`);
    for (const x of t.commented) lines.push(`  ~ ${x.identifier || x.id} ${x.slug}`);
    for (const x of t.errors) lines.push(`  ! ${x.slug}: ${x.error}`);
  }
  return lines.join('\n');
}
