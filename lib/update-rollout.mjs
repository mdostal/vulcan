// Consume a reviewed, read-only fleet report. Never repair a product here.
import { run as defaultRun } from './exec.mjs';

const tracker = 'https://github.com/mdostal/vulcan/issues/3';
// Issues filed before the public release link the tracker's old number.
const linksTracker = (body) => /mdostal\/vulcan\/issues\/(3|64)(?!\d)/.test(body || '');
const standard = 'https://github.com/mdostal/vulcan/blob/dev/docs/self-update.md';
const marker = '<!-- vulcan:product-self-update:v1 -->';
const title = 'Adopt the shared self-update contract for this product';

function issueBody(gaps) {
  return [
    marker,
    'Follow [vulcan#3](' + tracker + ') and [docs/self-update.md](' + standard + ').',
    'The fleet audit reported ' + gaps.map((g) => '`' + g + '`').join(', ') + '.',
    'Use the shared updater. Check the release manifest, configuration, shipped verification key, release guard and restore test. Verify signed files before installing.',
    'Test an easy update while idle with a notice afterwards, confirmation and a verified snapshot for breaking changes, and automatic rollback after a failed health check. Respect the off switch.',
    'Re-run `vulcan maintain` and record the update checks. If this is a library or one-off tool, document an exemption with a reason instead.'
  ].join('\n\n');
}

function github(run, path, data) {
  const args = data ? ['--input', '-'] : ['--paginate', '--slurp'];
  const res = run('gh', ['api', path, ...args], {
    input: data && JSON.stringify(data),
    maxBuffer: 32 * 1024 * 1024
  });
  if (res.code !== 0) throw new Error(path + ': ' + res.stderr);
  return JSON.parse(res.stdout);
}

function productIssue(run, slug, gaps, file) {
  const path = 'repos/' + slug + '/issues';
  // List directly. GitHub search can lag behind a just-created issue.
  const pages = github(run, path + '?state=open&per_page=100');
  const matches = pages.flat().filter((i) => {
    if (i.pull_request || (slug === 'mdostal/vulcan' && i.number === 3)) return false;
    const body = i.body || '';
    return (
      (slug === 'mdostal/gigradar' && i.number === 667) ||
      i.title === title ||
      body.includes(marker) ||
      (linksTracker(body) && body.includes(standard))
    );
  });
  if (matches.length > 1) throw new Error('Multiple open update issues in ' + slug);
  let issue = matches[0];
  if (!issue) {
    if (!file) return 'Would file';
    issue = github(run, path, { title, body: issueBody(gaps) });
  }
  const url = 'https://github.com/' + slug + '/issues/' + issue.number;
  if (!linksTracker(issue.body) || !issue.body.includes(standard)) {
    throw new Error('Add the tracker and standard links to ' + url + ' before continuing');
  }
  return '[#' + issue.number + '](' + url + ')';
}

export function updateRollout(report, { file = false, run = defaultRun } = {}) {
  if (!report.results?.length || report.apply) throw new Error('Expected a read-only fleet report');
  const seen = new Set();
  const rows = report.results.map(({ slug, mode, status, update }) => {
    if (!/^[\w-]+\/[\w.-]+$/.test(slug) || seen.has(slug.toLowerCase()))
      throw new Error('Invalid or repeated product: ' + slug);
    seen.add(slug.toLowerCase());
    const gaps = update.checks
      .filter((c) => c.state === 'fail' && /^update\.[a-z-]+$/.test(c.check))
      .map((c) => c.check);
    const eligible =
      mode === 'managed' &&
      ['ok', 'drift'].includes(status) &&
      update.state === 'fail' &&
      gaps.length > 0;
    const state = status === 'error' ? 'audit error' : update.state;
    return { slug, mode, state, gaps, eligible };
  });
  const lines = ['| Product | Mode | Update state | Issue |', '|---|---|---|---|'];
  for (const { slug, mode, state, gaps, eligible } of rows) {
    const link = eligible ? productIssue(run, slug.toLowerCase(), gaps, file) : '—';
    const detail = state === 'fail' ? ' (' + gaps.join(', ') + ')' : '';
    lines.push('| ' + [slug, mode, state + detail, link].join(' | ') + ' |');
  }
  return lines.join('\n');
}
