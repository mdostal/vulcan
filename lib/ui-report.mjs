// PANT-4780: a big UI change needs a fresh Ariadne page report before it
// merges, and a repo with a UI needs one every 90 days.
//
// checkUiReport() reads the local git repo only (no network), so a builder, a
// reviewer and a gate step all get the same answer for the same commit.
// checkReportAge() reads a repo on GitHub at its working branch; fileReportTickets()
// keeps at most one open ticket per repo.
import { run as defaultRun } from './exec.mjs';
import { workspaceIdArgs, profileArgs } from './multica-workspace.mjs';
import { openSnapshot, parseYamlSafe } from './repo-read.mjs';
import { isClosedTicket, parseJson, errText } from './fleet-check.mjs';

export const UI_REPORT_MAX_AGE_DAYS = 90;
export const UI_REPORT_TICKET_METADATA_KEY = 'vulcan_ui_report';
/** This many changed style lines (that are not tokens, type or motion) make a new layout. */
export const LAYOUT_LINES = 10;

const REPORT_KIND = 'ariadne-pages';
const WIDTHS = [390, 1280];
const SCHEMES = ['light', 'dark'];
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

// --- what counts as UI --------------------------------------------------------

const STYLE_EXT = /\.(css|scss|sass|less)$/i;
const VIEW_EXT = /\.(html|tsx|jsx|vue|svelte|astro)$/i;
const SCRIPT_EXT = /\.(m?js|ts)$/i;
const TOKEN_FILE = /(^|\/)(tailwind\.config\.\w+|(design-)?tokens?\.(json|js|mjs|ts))$/i;
// Not shipped, or not written by hand.
const LEFT_OUT =
  /(^|\/)(\.pHive|node_modules|vendor|third[-_]party|dist|build|out|coverage|tests?|__tests__|e2e|fixtures?|__snapshots__|goldens?|storybook-static|\.next)\/|(^|\/)docs\/ariadne\/|\.(test|spec|stories)\.\w+$|\.min\.(css|js)$/i;
const SCREEN =
  /\.html$|(^|\/)(pages|routes|screens|views)\/.*\.(tsx|jsx|vue|svelte|astro)$|(^|\/)(page|index|\+page)\.(tsx|jsx|vue|svelte|astro)$|(Page|Screen|View)\.(tsx|jsx|vue|svelte)$/;

/** 'style' | 'view' | 'tokens' | 'script', or null when the file is no UI. */
export function uiFileKind(file) {
  if (LEFT_OUT.test(file)) return null;
  if (TOKEN_FILE.test(file)) return 'tokens';
  if (STYLE_EXT.test(file)) return 'style';
  if (VIEW_EXT.test(file)) return 'view';
  if (SCRIPT_EXT.test(file)) return 'script';
  return null;
}

const COMMENT = /^(\/\/|\/\*|\*|<!--|\{\/\*)/;
const TOKEN_LINE = /(^|[\s;{"'])--[\w-]+["']?\s*:/;
const MOTION_LINE =
  /@keyframes|@starting-style|view-transition|startViewTransition|\.animate\(|\b(animation|transition)(-[a-z]+|[A-Z]\w+)?["']?\s*:|<(motion|m)\.|\banimate-(spin|pulse|bounce|ping|in|out|\[)|\btransition-(all|colors|opacity|transform|shadow|\[)/;
const TYPE_LINE = /@font-face|\b(font-family|fontFamily|font)["']?\s*:/;
const STYLE_DECLARATION = /^(?:[.#&@\w[\]:*>+~\s()-]*\{\s*)?-?[a-z][a-z-]+\s*:\s*[^;{]+;?\s*\}?$/;
const VIEW_STYLE = /\b(class|className|style|sx|css)\s*=|\bclass:list=/;

const tidy = (line) => line.replace(/\s+/g, ' ').trim();

/** Added and removed lines that are really different: moves and re-indents cancel out. */
function changedLines(added, removed) {
  const count = new Map();
  for (const l of removed) count.set(l, (count.get(l) || 0) + 1);
  const onlyAdded = added.filter((l) => {
    const n = count.get(l) || 0;
    if (n) count.set(l, n - 1);
    return !n;
  });
  const onlyRemoved = [...count].flatMap(([l, n]) => Array(n).fill(l));
  return { onlyAdded, onlyRemoved };
}

/** `git diff --unified=0` text → [{ file, isNew, added, removed }]. */
export function parseDiff(text) {
  const files = [];
  let cur = null;
  let inHunk = false;
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = { file: null, isNew: false, isDeleted: false, added: [], removed: [] };
      files.push(cur);
      inHunk = false;
    } else if (!cur) continue;
    else if (line.startsWith('@@')) inHunk = true;
    else if (!inHunk) {
      if (line.startsWith('new file mode')) cur.isNew = true;
      else if (line.startsWith('deleted file mode')) cur.isDeleted = true;
      else if (line.startsWith('--- a/')) cur.file = line.slice(6).replace(/\t$/, '');
      else if (line.startsWith('+++ b/')) cur.file = line.slice(6).replace(/\t$/, '');
    } else if (line[0] === '+' || line[0] === '-') {
      const body = tidy(line.slice(1));
      if (body && !COMMENT.test(body)) (line[0] === '+' ? cur.added : cur.removed).push(body);
    }
  }
  return files.filter((f) => f.file);
}

/**
 * Is this diff a big UI change? Returns { big, reasons: [{ what, file, line? }] }.
 * New screen, any changed token, type or motion rule, or LAYOUT_LINES changed
 * style lines over all files. Text and small fixes are none of these.
 */
export function classifyUiChange(files) {
  const reasons = [];
  let layout = 0;
  const layoutFiles = new Set();
  for (const f of files) {
    const kind = uiFileKind(f.file);
    // A removed screen leaves nothing to measure; a removed style sheet still changes the rest.
    if (!kind || (f.isDeleted && kind === 'view')) continue;
    const { onlyAdded, onlyRemoved } = changedLines(f.added, f.removed);
    const changed = [...onlyAdded, ...onlyRemoved];
    if (!changed.length) continue;
    const add = (what, line) => reasons.push({ what, file: f.file, ...(line ? { line } : {}) });
    const find = (re) => changed.find((l) => re.test(l));
    if (kind === 'script') {
      const l = changed.find((x) => /\.animate\(|startViewTransition/.test(x));
      if (l) add('motion', l);
      continue;
    }
    if (f.isNew && kind === 'view' && SCREEN.test(f.file)) add('new screen');
    if (kind === 'tokens') {
      add('tokens', changed[0]);
      continue;
    }
    for (const [what, re] of [
      ['tokens', TOKEN_LINE],
      ['motion', MOTION_LINE],
      ['type', TYPE_LINE]
    ]) {
      const l = find(re);
      if (l) add(what, l);
    }
    const isStyle = (l) =>
      STYLE_DECLARATION.test(l) && !/^(https?|import|export|return|case|default)\b/.test(l);
    const styled = (l) =>
      kind === 'style'
        ? isStyle(l)
        : VIEW_STYLE.test(l) || (!/\.[jt]sx$/.test(f.file) && /;$/.test(l) && isStyle(l));
    const n = Math.max(onlyAdded.filter(styled).length, onlyRemoved.filter(styled).length);
    if (n) {
      layout += n;
      layoutFiles.add(f.file);
    }
  }
  if (layout >= LAYOUT_LINES) {
    reasons.push({
      what: 'layout',
      file: [...layoutFiles].join(', '),
      line: `${layout} style lines`
    });
  }
  return { big: reasons.length > 0, reasons };
}

// --- the report ----------------------------------------------------------------

const isReportPath = (p) =>
  /(^|\/)ariadne\/(.*\/)?results\.json$/.test(p) && !/(^|\/)(tests?|fixtures?)\//.test(p);

/** What keeps a results.json from counting as a full report. Empty = it counts. */
export function reportProblems(doc) {
  if (doc?.kind !== REPORT_KIND) return [`is not an ${REPORT_KIND} report`];
  const out = [];
  if (!(doc.contrast?.checked > 0)) out.push('has no contrast figures');
  else if (doc.contrast.failures > 0) out.push(`has ${doc.contrast.failures} contrast failure(s)`);
  const motionKeys = ['onLoad', 'longestTransitionMs', 'endlessLoops', 'reducedMoving'];
  if (!motionKeys.every((k) => Number.isFinite(doc.motion?.[k]))) out.push('has no motion figures');
  if (doc.partial) out.push(`covers only a part of the pages (${doc.partial})`);
  if (!Array.isArray(doc.pages) || !doc.pages.length) out.push('names no pages');
  for (const w of WIDTHS) if (!doc.widths?.includes(w)) out.push(`was not measured at ${w} px`);
  for (const s of SCHEMES) if (!doc.schemes?.includes(s)) out.push(`was not measured in ${s}`);
  for (const l of doc.leftOut || []) {
    if (!String(l?.why || '').trim()) out.push(`leaves out ${l?.page} without a reason`);
  }
  if (doc.ok !== true) out.push('has open findings');
  return out;
}

/**
 * The merge check. `base` is the branch the PR goes to.
 * { ok, status: 'exempt'|'fresh'|'missing'|'error', reasons, reports, report?, error? }
 */
export function checkUiReport({
  root = process.cwd(),
  base = 'origin/dev',
  run = defaultRun
} = {}) {
  const git = (...args) =>
    run('git', ['-C', root, '-c', 'core.quotepath=off', ...args], { maxBuffer: GIT_MAX_BUFFER });
  const fail = (error) => ({ ok: false, status: 'error', reasons: [], reports: [], error });
  const text = (r) => r.stdout.trim();

  const mb = git('merge-base', base, 'HEAD');
  if (mb.code !== 0)
    return fail(`cannot compare HEAD with ${base}: ${errText(mb, 'no common commit')}`);
  const diffOf = (from, files) =>
    git(
      'diff',
      '--no-color',
      '--no-ext-diff',
      '-M',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--unified=0',
      from,
      'HEAD',
      ...(files ? ['--', ...files.map((f) => `:(top,literal)${f}`)] : [])
    );
  const d = diffOf(text(mb));
  if (d.code !== 0) return fail(`git diff failed: ${errText(d, 'non-zero exit')}`);
  const files = parseDiff(d.stdout);
  const change = classifyUiChange(files);
  if (!change.big) return { ok: true, status: 'exempt', reasons: [], reports: [] };

  const ls = git('ls-tree', '-r', '--name-only', '--full-tree', 'HEAD');
  if (ls.code !== 0) return fail(`git ls-tree failed: ${errText(ls, 'non-zero exit')}`);
  const uiFiles = files.map((f) => f.file).filter((f) => uiFileKind(f));
  const reports = [];
  for (const file of ls.stdout.split('\n').filter(isReportPath)) {
    const body = git('show', `HEAD:${file}`);
    const doc = body.code === 0 ? parseJson(body.stdout).value : null;
    if (doc?.kind !== REPORT_KIND) continue;
    const problems = reportProblems(doc);
    // A report measured on a clean commit speaks for that commit. One measured
    // before its changes were committed speaks for the commit that added it.
    let since = text(git('log', '-1', '--format=%H', 'HEAD', '--', `:(top,literal)${file}`));
    if (!doc.dirty && /^[0-9a-f]{7,40}$/.test(doc.commit || '')) {
      if (git('merge-base', '--is-ancestor', doc.commit, 'HEAD').code === 0) since = doc.commit;
    }
    // Only files this change touches: what others merged meanwhile has its own report.
    const later = since ? diffOf(since, uiFiles) : { code: 1 };
    if (later.code !== 0) problems.push('cannot be placed in the history');
    else {
      const newer = classifyUiChange(parseDiff(later.stdout));
      if (newer.big)
        problems.push(
          `is older than the change (${newer.reasons[0].what}: ${newer.reasons[0].file})`
        );
    }
    reports.push({ file, measuredAt: doc.measuredAt || null, problems });
  }
  reports.sort((a, b) => String(b.measuredAt).localeCompare(String(a.measuredAt)));
  const good = reports.find((r) => !r.problems.length);
  return {
    ok: Boolean(good),
    status: good ? 'fresh' : 'missing',
    reasons: change.reasons,
    reports,
    ...(good ? { report: good.file } : {})
  };
}

export function formatUiReport(r) {
  if (r.status === 'error') return `UI-REPORT-ERROR ${r.error}`;
  if (r.status === 'exempt') return 'UI-REPORT-PASS no big UI change';
  const seen = new Set();
  const why = r.reasons
    .filter((x) => !seen.has(x.what + x.file) && seen.add(x.what + x.file))
    .slice(0, 12)
    .map((x) => `  ${x.what}: ${x.file}${x.line ? ` (${x.line.slice(0, 80)})` : ''}`);
  if (r.ok) return [`UI-REPORT-PASS ${r.report}`, 'Big UI change:', ...why].join('\n');
  return [
    'UI-REPORT-FAIL this big UI change has no fresh Ariadne report with contrast and motion',
    'Big UI change:',
    ...why,
    r.reports.length ? 'Reports found:' : 'No Ariadne page report found.',
    ...r.reports.slice(0, 5).map((x) => `  ${x.file} ${x.problems.join('; ')}`),
    'Fix: run `ariadne pages --config docs/ariadne/pages.json --out docs/ariadne/<date>-pages`,',
    'fix what it finds, and commit the report after the last UI change.'
  ].join('\n');
}

// --- every 90 days --------------------------------------------------------------

const REPORT_DIR = /^(docs|\.pHive)\//;
const pathDate = (p) =>
  p
    .match(/(?:^|\/)(20\d\d-\d\d-\d\d)(?=[-T/._]|$)/g)
    ?.at(-1)
    ?.replace(/^\//, '');

/** Newest date of evidence whose path matches `re`: dates in the path first, else its last commit. */
function newestEvidence(run, slug, sha, files, re) {
  const hits = files.filter((p) => REPORT_DIR.test(p) && re.test(p));
  const dates = [];
  const undated = new Set();
  for (const p of hits) {
    const d = pathDate(p);
    if (d) dates.push(d);
    else undated.add(p.slice(0, p.search(re) + p.match(re)[0].length).replace(/\/$/, ''));
  }
  for (const dir of [...undated].slice(0, 5)) {
    const q = `repos/${slug}/commits?sha=${sha}&per_page=1&path=${encodeURIComponent(dir)}`;
    const r = run('gh', ['api', q, '--jq', '.[0].commit.committer.date']);
    if (r.code !== 0) return { error: errText(r, 'gh api failed') };
    if (/^20\d\d-/.test(r.stdout.trim())) dates.push(r.stdout.trim());
  }
  return { date: dates.sort().at(-1) || null };
}

/**
 * How old is the repo's newest Ariadne report with contrast and motion?
 * { slug, mode, branch, status: 'no-ui'|'fresh'|'overdue'|'unknown', date, ageDays, why? }
 * A repo that cannot be read is `unknown` and never gets a ticket.
 */
export function checkReportAge(
  { slug, mode = 'managed', branch, preferred = null },
  { run = defaultRun, now = new Date(), maxAgeDays = UI_REPORT_MAX_AGE_DAYS } = {}
) {
  const row = { slug, mode, branch: branch || null, date: null, ageDays: null };
  const unknown = (why) => ({ ...row, status: 'unknown', why });
  const snap = openSnapshot(run, slug, { branch, preferred });
  if (snap.state !== 'ok') return unknown(snap.why || 'branch not found');
  row.branch = snap.branch;
  const tree = snap.tree();
  if (tree.state !== 'ok') return unknown(tree.why || 'tree not found');
  if (tree.truncated) return unknown('the file list is too long to read whole');
  const files = [...tree.files.keys()];

  const profile = '.pHive/project-profile.yaml';
  let hasUi = files.some((f) => uiFileKind(f) === 'view');
  if (hasUi && tree.files.has(profile)) {
    const p = snap.readText(profile);
    // Not `has_ui: false`: kickoff wrote that once, and repos that grew a UI later still say it.
    const why = p.state === 'ok' && parseYamlSafe(p.text).doc?.ui_report?.exempt_reason;
    if (typeof why === 'string' && why.trim()) hasUi = false;
  }
  if (!hasUi) return { ...row, status: 'no-ui' };

  let date = null;
  const measured = files
    .filter(isReportPath)
    .sort((a, b) => String(pathDate(b) || '').localeCompare(String(pathDate(a) || '')))
    .slice(0, 3);
  for (const f of measured) {
    const r = snap.readJson(f);
    if (r.state !== 'ok') return unknown(`${f}: ${r.why || 'not found'}`);
    // Open findings do not make a report old; the merge check deals with them.
    if (r.doc?.kind !== REPORT_KIND || !r.doc.contrast || !r.doc.motion || r.doc.partial) continue;
    if (!date || r.doc.measuredAt > date) date = r.doc.measuredAt;
  }
  if (!date) {
    // Reports from before `ariadne pages`: contrast and motion saved apart.
    // The older of the two decides.
    const judged = newestEvidence(run, slug, snap.sha, files, /(^|\/)ariadne\//);
    const motion = newestEvidence(
      run,
      slug,
      snap.sha,
      files,
      /(^|\/)(audits|ariadne)\/(.*\/)?[^/]*motion[^/]*(\/|$)/
    );
    if (judged.error || motion.error) return unknown(judged.error || motion.error);
    if (judged.date && motion.date) date = judged.date < motion.date ? judged.date : motion.date;
  }
  if (!date || Number.isNaN(Date.parse(date))) {
    return { ...row, status: 'overdue', why: 'no Ariadne report with contrast and motion' };
  }
  const ageDays = Math.floor((now.getTime() - Date.parse(date)) / DAY_MS);
  const overdue = ageDays > maxAgeDays;
  return {
    ...row,
    date: date.slice(0, 10),
    ageDays,
    status: overdue ? 'overdue' : 'fresh',
    ...(overdue ? { why: `the newest report is ${ageDays} days old` } : {})
  };
}

export function reportTicketDescription(row, maxAgeDays = UI_REPORT_MAX_AGE_DAYS) {
  return [
    `target_repo: ${row.slug}`,
    `base_branch: ${row.branch || 'unknown'}`,
    '',
    `This repo has a UI and no Ariadne report from the last ${maxAgeDays} days: ${row.why}.`,
    '',
    '## Fix',
    '',
    '- Measure every page with `ariadne pages`: contrast in light and dark at 390 and 1280 px, and motion in a real browser.',
    '- Fix what fails.',
    '- Save the report under `docs/ariadne/<date>-pages/` and open one PR.',
    '',
    'Filed by `vulcan fleet --file-tickets`. While this ticket is open no second one is filed.'
  ].join('\n');
}

/** One open ticket per overdue managed repo; an open one is left as it is. */
export function fileReportTickets(
  run,
  rows,
  { workspaceId, profile, projectId, status = 'backlog', maxAgeDays } = {}
) {
  const created = [];
  const existing = [];
  const errors = [];
  const tail = ['--output', 'json', ...profileArgs(profile)];
  for (const row of rows) {
    if (row.status !== 'overdue' || row.mode !== 'managed') continue;
    const fail = (error) => errors.push({ slug: row.slug, error });
    const tag = `${UI_REPORT_TICKET_METADATA_KEY}=${row.slug}`;
    const l = run('multica', [
      'issue',
      'list',
      ...workspaceIdArgs(workspaceId),
      '--metadata',
      tag,
      '--limit',
      '20',
      '--fields',
      'id,identifier,status,status_category,metadata',
      ...tail
    ]);
    const list = l.code === 0 ? parseJson(l.stdout) : { ok: false };
    if (!list.ok) {
      fail(`multica issue list failed: ${errText(l, 'invalid JSON')}`);
      continue;
    }
    const issues = Array.isArray(list.value) ? list.value : list.value?.issues || [];
    const open = issues.find(
      (i) => i?.metadata?.[UI_REPORT_TICKET_METADATA_KEY] === row.slug && !isClosedTicket(i)
    );
    if (open) {
      existing.push({ slug: row.slug, id: open.id, identifier: open.identifier });
      continue;
    }
    const c = run('multica', [
      'issue',
      'create',
      ...workspaceIdArgs(workspaceId),
      '--title',
      `Ariadne report due: ${row.slug}`,
      '--description',
      reportTicketDescription(row, maxAgeDays),
      '--status',
      status,
      ...(projectId ? ['--project', projectId] : []),
      ...tail
    ]);
    const parsed = c.code === 0 ? parseJson(c.stdout) : { ok: false };
    const issue = parsed.value?.issue || parsed.value;
    if (!issue?.id) {
      fail(`multica issue create failed: ${errText(c, 'no issue id returned')}`);
      continue;
    }
    created.push({ slug: row.slug, id: issue.id, identifier: issue.identifier });
    const m = run('multica', [
      'issue',
      'metadata',
      'set',
      issue.id,
      ...workspaceIdArgs(workspaceId),
      '--key',
      UI_REPORT_TICKET_METADATA_KEY,
      '--value',
      row.slug,
      '--type',
      'string',
      ...profileArgs(profile)
    ]);
    if (m.code !== 0) {
      // Untagged, the next run could not find it and would file a second one.
      fail(
        `${issue.identifier || issue.id} was filed but not tagged ${tag}; tag it by hand before the next run: ${errText(m, 'non-zero exit')}`
      );
      break;
    }
  }
  return { ok: errors.length === 0, created, existing, errors };
}

export function formatReportAges({ rows, tickets, maxAgeDays = UI_REPORT_MAX_AGE_DAYS }) {
  const n = (s) => rows.filter((r) => r.status === s).length;
  const lines = [
    `ui reports: ${n('fresh')} fresh, ${n('overdue')} overdue (over ${maxAgeDays} days), ${n('no-ui')} without a UI, ${n('unknown')} not readable`
  ];
  for (const r of rows) {
    if (r.status === 'overdue' || r.status === 'unknown') {
      lines.push(`  [${r.status.toUpperCase()}] ${r.slug} ${r.why}`);
    }
  }
  if (tickets) {
    lines.push(
      `ui report tickets: ${tickets.created.length} filed, ${tickets.existing.length} already open` +
        (tickets.errors.length ? `, ${tickets.errors.length} failed` : '')
    );
    for (const c of tickets.created) lines.push(`  + ${c.identifier || c.id} ${c.slug}`);
    for (const e of tickets.errors) lines.push(`  ! ${e.slug}: ${e.error}`);
  }
  return lines.join('\n');
}
