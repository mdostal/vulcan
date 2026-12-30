// "Installed means installed" (vulcan#136, PANT-4427): seven points a product
// meets once ordinary people can install it, checked by evidence and not only
// by what the profile declares. docs/installed.md is the written rule;
// docs/install-test.md is the test whose dated records are the evidence.
//
// A point is:
//   proven    the evidence shows it: a release with packages for Linux and
//             macOS (point 1), and for every required platform a dated
//             install-test record in `.pHive/install-tests/` whose steps for
//             the point all passed;
//   declared  the profile's `installed:` block says it is met, but nothing
//             proves it ("declared, not checked");
//   missing   neither proof nor a declaration that it is met (undeclared,
//             `no`, or `planned: ...`, which the detail keeps);
//   exempt    a library or tool with `product_standard.exempt_reason`;
//   unknown   a GitHub read failed, so the check-up cannot tell.
//
// Report-only, like the product standard: it never changes `ok`, the exit
// code or what `--fix` does.
import { run as defaultRun } from './exec.mjs';
import { PROFILE_REL_PATH, EXEMPT_KINDS, itemState, parseProfile } from './product-standard.mjs';
import {
  checkSlug,
  encodeRef,
  classifyFailure,
  contentsApiPath,
  readFile,
  parseYamlSafe
} from './repo-read.mjs';

/** Where install-test records live, repo-relative POSIX. */
export const INSTALL_TESTS_DIR = '.pHive/install-tests';

/** Platforms a product must pass the install test on today. Windows comes
 * next (the rule says "Linux and macOS, then Windows"): it is read and shown
 * but not required yet. */
export const REQUIRED_PLATFORMS = ['linux', 'macos'];
export const PLATFORMS = ['linux', 'macos', 'windows'];

/** The install-test steps, in the order the test runs them. */
export const INSTALL_TEST_STEPS = [
  { key: 'install', text: 'install the release package on a clean system' },
  {
    key: 'first_start',
    text: 'start it from the app menu icon: it opens its own window, no terminal'
  },
  {
    key: 'login_start',
    text: 'turn on "start at login", log out and in: it starts in the background'
  },
  {
    key: 'single_instance',
    text: 'open it a second time: the first window comes forward, no second copy'
  },
  { key: 'no_fixed_port', text: 'start it while its old default port is taken: it still starts' },
  { key: 'local_name', text: 'open it by its local name' },
  {
    key: 'finds_others',
    text: 'with another product running, it finds it; with none, it still works'
  },
  {
    key: 'version_shown',
    text: 'settings show installed version, newest version and last update result'
  },
  {
    key: 'update',
    text: 'install the version before, then update to this one from its own releases'
  },
  { key: 'uninstall', text: 'uninstall it' },
  {
    key: 'data_unchanged',
    text: 'its data folder is byte-for-byte the same after the update and the uninstall'
  }
];

/** The seven points, in report order, with the install-test steps that prove
 * each. Every point needs a release with packages (see packagesFor). */
export const INSTALLED_POINTS = [
  {
    key: 'real_app',
    label: 'real app',
    rule: 'a package for Linux and macOS (then Windows) with everything inside; an app menu icon and its own window; no terminal, no toolchain',
    steps: ['install', 'first_start']
  },
  {
    key: 'stays',
    label: 'stays',
    rule: 'can start at login and keep running in the background; opening it twice brings the first window forward',
    steps: ['login_start', 'single_instance']
  },
  {
    key: 'no_fixed_port',
    label: 'no fixed port',
    rule: 'holds no fixed port and has a local name (vulcan#134)',
    steps: ['no_fixed_port', 'local_name']
  },
  {
    key: 'updates_itself',
    label: 'updates itself',
    rule: 'updates itself from its own releases (vulcan#64)',
    steps: ['update']
  },
  {
    key: 'finds_others',
    label: 'finds others',
    rule: 'finds the other products (vulcan#135)',
    steps: ['finds_others']
  },
  {
    key: 'data_separate',
    label: 'data separate',
    rule: 'its data is separate from the program; update and uninstall leave it byte for byte the same',
    steps: ['update', 'uninstall', 'data_unchanged']
  },
  {
    key: 'says_what_it_is',
    label: 'says what it is',
    rule: 'its settings show installed version, newest version and last update result',
    steps: ['version_shown']
  }
];

/** The `installed` block a fresh profile scaffold carries: every point undeclared. */
export function installedScaffold() {
  return Object.fromEntries(INSTALLED_POINTS.map((p) => [p.key, 'unknown']));
}

// Release asset names that count as an installable package, per platform.
// A bare archive of the source (GitHub adds those itself) is not a package.
const PACKAGE_PATTERNS = {
  linux: [/\.AppImage$/i, /\.deb$/i, /\.rpm$/i, /\.flatpak(ref)?$/i, /\.snap$/i],
  macos: [/\.dmg$/i, /\.pkg$/i, /\.app\.tar\.gz$/i, /(darwin|macos|mac|apple).*\.zip$/i],
  windows: [/\.msi$/i, /\.exe$/i, /\.msix$/i]
};

/** Asset names -> { linux: [...], macos: [...], windows: [...] }. */
export function packagesFor(assetNames) {
  const out = { linux: [], macos: [], windows: [] };
  for (const name of assetNames || []) {
    for (const platform of PLATFORMS) {
      if (PACKAGE_PATTERNS[platform].some((re) => re.test(name))) {
        out[platform].push(name);
        break;
      }
    }
  }
  return out;
}

const PASS = /^(pass|passed|ok|yes|true)$/i;

/**
 * Check one parsed install-test record. Returns
 *   { ok: true, platform, date, version, fromVersion, clean, steps: { key: 'pass'|'fail'|'missing' } }
 * or { ok: false, why } for a record that cannot count as evidence.
 */
export function readInstallRecord(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { ok: false, why: 'not a map' };
  const platform = typeof doc.platform === 'string' ? doc.platform.trim().toLowerCase() : '';
  if (!PLATFORMS.includes(platform))
    return { ok: false, why: `platform must be one of ${PLATFORMS.join(', ')}` };
  const date =
    doc.date instanceof Date ? doc.date.toISOString().slice(0, 10) : String(doc.date ?? '').trim();
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return { ok: false, why: 'date must be YYYY-MM-DD' };
  if (doc.clean_system !== true) return { ok: false, why: 'clean_system must be true' };
  const version =
    doc.version === undefined || doc.version === null ? '' : String(doc.version).trim();
  if (!version) return { ok: false, why: 'version is missing' };
  const raw =
    doc.steps && typeof doc.steps === 'object' && !Array.isArray(doc.steps) ? doc.steps : {};
  const steps = {};
  for (const { key } of INSTALL_TEST_STEPS) {
    const v = raw[key];
    steps[key] =
      v === undefined || v === null || v === ''
        ? 'missing'
        : PASS.test(String(v).trim())
          ? 'pass'
          : 'fail';
  }
  const fromVersion =
    doc.from_version === undefined || doc.from_version === null
      ? ''
      : String(doc.from_version).trim();
  // An update step with no version to update from proves nothing.
  if (
    steps.update === 'pass' &&
    (!fromVersion || fromVersion.replace(/^v/, '') === version.replace(/^v/, ''))
  )
    steps.update = 'fail';
  return { ok: true, platform, date, version, fromVersion, steps };
}

/** The newest valid record per platform (by date, then file name). */
export function newestPerPlatform(records) {
  const best = {};
  for (const r of records) {
    if (!r.ok) continue;
    const cur = best[r.platform];
    if (!cur || r.date > cur.date || (r.date === cur.date && (r.file || '') > (cur.file || ''))) {
      best[r.platform] = r;
    }
  }
  return best;
}

/**
 * Combine the profile and the evidence into the seven points.
 *
 * `profile`: the parsed project profile (null when there is none).
 * `evidence`: { release: { state: 'ok', tag, packages } | { state: 'missing' } | { state: 'unknown', why },
 *               records: { state: 'ok', list: [...] } | { state: 'missing' } | { state: 'unknown', why } }
 * Returns { kind, exempt, reason?, points: [{ key, label, status, detail? }], proven }.
 */
export function readInstalled(profile, evidence = {}) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const kind = typeof p.kind === 'string' && p.kind.trim() ? p.kind.trim() : 'product';
  const ps = p.product_standard && typeof p.product_standard === 'object' ? p.product_standard : {};
  const reason = typeof ps.exempt_reason === 'string' ? ps.exempt_reason.trim() : '';
  if (EXEMPT_KINDS.includes(kind) && reason) {
    return {
      kind,
      exempt: true,
      reason,
      points: INSTALLED_POINTS.map(({ key, label }) => ({ key, label, status: 'exempt' })),
      proven: true
    };
  }
  const block = p.installed && typeof p.installed === 'object' ? p.installed : {};
  const release = evidence.release ?? { state: 'unknown', why: 'not read' };
  const recordsRead = evidence.records ?? { state: 'unknown', why: 'not read' };
  const newest = recordsRead.state === 'ok' ? newestPerPlatform(recordsRead.list) : {};

  const points = INSTALLED_POINTS.map(({ key, label, steps }) => {
    const proof = provePoint(steps, { release, recordsRead, newest });
    if (proof.status === 'proven') return { key, label, status: 'proven', detail: proof.detail };
    const declared = itemState(block[key]);
    if (declared.status === 'met') {
      return {
        key,
        label,
        status: 'declared',
        detail: ['declared, not checked', declared.detail, proof.why].filter(Boolean).join('; ')
      };
    }
    if (proof.status === 'unknown') return { key, label, status: 'unknown', detail: proof.why };
    const said =
      declared.status === 'planned'
        ? declared.detail
        : declared.status === 'not-met'
          ? 'declared not met'
          : 'not declared';
    return { key, label, status: 'missing', detail: [said, proof.why].filter(Boolean).join('; ') };
  });
  return {
    kind,
    exempt: false,
    ...(release.state === 'unknown' || recordsRead.state === 'unknown' ? { incomplete: true } : {}),
    points,
    proven: points.every((x) => x.status === 'proven')
  };
}

function provePoint(steps, { release, recordsRead, newest }) {
  const why = [];
  let unknown = false;
  if (release.state === 'unknown') {
    unknown = true;
    why.push(`release not read: ${release.why}`);
  } else if (release.state !== 'ok') {
    why.push('no release');
  } else {
    const lacking = REQUIRED_PLATFORMS.filter((pl) => !(release.packages?.[pl] || []).length);
    if (lacking.length) why.push(`release ${release.tag} has no package for ${lacking.join(', ')}`);
  }
  if (recordsRead.state === 'unknown') {
    unknown = true;
    why.push(`install tests not read: ${recordsRead.why}`);
  } else {
    const untested = [];
    const failed = [];
    for (const pl of REQUIRED_PLATFORMS) {
      const rec = newest[pl];
      if (!rec) {
        untested.push(pl);
        continue;
      }
      const bad = steps.filter((s) => rec.steps[s] !== 'pass');
      if (bad.length)
        failed.push(`${pl} ${rec.date}: ${bad.map((s) => `${s} ${rec.steps[s]}`).join(', ')}`);
    }
    if (untested.length) why.push(`no install test on ${untested.join(', ')}`);
    if (failed.length) why.push(failed.join('; '));
  }
  if (!why.length) {
    const dates = REQUIRED_PLATFORMS.map(
      (pl) => `${pl} ${newest[pl].date} (${newest[pl].version})`
    );
    return { status: 'proven', detail: `install test ${dates.join(', ')}` };
  }
  return { status: unknown ? 'unknown' : 'gap', why: why.join('; ') };
}

/** The latest release's packages: { state: 'ok', tag, packages } | missing | unknown. */
export function probeRelease(run, slug) {
  const r = run('gh', [
    'api',
    `repos/${slug}/releases/latest`,
    '--jq',
    '[.tag_name, (.assets[].name)] | join("\\n")'
  ]);
  if (r.code !== 0) {
    const f = classifyFailure(r);
    return f.state === 'missing' ? { state: 'missing' } : { state: 'unknown', why: f.why };
  }
  const [tag, ...assets] = (r.stdout || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  return { state: 'ok', tag: tag || '(untagged)', packages: packagesFor(assets) };
}

/** The install-test records on `ref`: { state: 'ok', list } | missing | unknown. */
export function probeInstallRecords(run, slug, ref) {
  const target = contentsApiPath(slug, INSTALL_TESTS_DIR, ref);
  if (target === null) return { state: 'unknown', why: 'invalid ref' };
  const r = run('gh', ['api', target, '--jq', '.[] | select(.type == "file") | .name']);
  if (r.code !== 0) {
    const f = classifyFailure(r);
    return f.state === 'missing' ? { state: 'missing' } : { state: 'unknown', why: f.why };
  }
  const names = (r.stdout || '')
    .split('\n')
    .map((s) => s.trim())
    .filter((n) => /\.ya?ml$/i.test(n));
  const list = [];
  for (const file of names) {
    const f = readFile(run, slug, `${INSTALL_TESTS_DIR}/${file}`, ref);
    if (f.state !== 'ok') {
      return { state: 'unknown', why: file + ': ' + (f.why || f.state) };
    }
    const parsed = parseYamlSafe(f.text);
    const rec =
      parsed.state === 'ok' ? readInstallRecord(parsed.doc) : { ok: false, why: parsed.why };
    list.push({ ...rec, file });
  }
  return { state: 'ok', list };
}

/**
 * The seven points for one repo, read live: the profile and records on `ref`,
 * the latest release. Adds `profile`: 'present' | 'missing' | 'unparsable' |
 * 'probe failed'. Never throws.
 */
export function probeInstalled(run = defaultRun, { slug, ref = 'dev' }) {
  if (!checkSlug(slug)) {
    return { profile: 'probe failed', detail: 'invalid repo', ...readInstalled(null, {}) };
  }
  const pf = readFile(run, slug, PROFILE_REL_PATH, ref);
  let profile = null;
  let profileState = 'present';
  if (pf.state === 'missing') {
    // A 404 can hide an inaccessible repo or a wrong branch.
    const encoded = encodeRef(ref);
    if (
      !encoded ||
      run('gh', ['api', 'repos/' + slug + '/commits/' + encoded, '--jq', '.sha']).code !== 0
    ) {
      return {
        profile: 'probe failed',
        detail: 'cannot verify working branch',
        ...readInstalled(null, {})
      };
    }
    profileState = 'missing';
  } else if (pf.state !== 'ok') profileState = 'probe failed';
  else {
    profile = parseProfile(pf.text);
    if (!profile) profileState = 'unparsable';
  }
  const evidence = {
    release: probeRelease(run, slug),
    records: probeInstallRecords(run, slug, ref)
  };
  const res = readInstalled(profile, evidence);
  // A profile we could not read hides a possible exemption: say unknown, never missing.
  if (profileState === 'probe failed' || profileState === 'unparsable') {
    for (const pt of res.points) {
      if (pt.status === 'missing') {
        pt.status = 'unknown';
        pt.detail = `profile not read: ${pf.why || profileState}`;
      }
    }
    res.proven = false;
  }
  const bad = evidence.records.state === 'ok' ? evidence.records.list.filter((x) => !x.ok) : [];
  return {
    ...res,
    profile: profileState,
    ...(profileState === 'probe failed' ? { detail: pf.why } : {}),
    ...(bad.length ? { badRecords: bad.map((b) => `${b.file}: ${b.why}`) } : {})
  };
}

const WORD = {
  proven: 'proven',
  declared: 'declared',
  missing: 'missing',
  exempt: 'exempt',
  unknown: 'unknown'
};

/** One line for the non-JSON maintain report. */
export function formatInstalled(inst) {
  if (!inst) return '';
  if (inst.exempt) return `installed: exempt (${inst.kind}: ${inst.reason})`;
  const parts = inst.points.map((p) => `${p.label} ${WORD[p.status] ?? p.status}`);
  const notes = [];
  if (inst.profile && inst.profile !== 'present') notes.push(`${PROFILE_REL_PATH} ${inst.profile}`);
  if (inst.badRecords?.length) notes.push(`records not counted: ${inst.badRecords.join('; ')}`);
  return `installed (${inst.kind}): ${parts.join('; ')}${notes.length ? ` [${notes.join('; ')}]` : ''}`;
}

/** A markdown table of many repos against the seven points. */
export function formatInstalledTable(rows) {
  const head = `| Repo | ${INSTALLED_POINTS.map((p) => p.label).join(' | ')} |`;
  const sep = `| --- | ${INSTALLED_POINTS.map(() => '---').join(' | ')} |`;
  const body = rows.map(({ slug, installed }) => {
    const cells = installed.points.map((p) => WORD[p.status] ?? p.status);
    return `| ${slug} | ${cells.join(' | ')} |`;
  });
  return [head, sep, ...body].join('\n');
}

/** The title prefix every gap issue starts with; the dedupe key. */
export const GAP_ISSUE_PREFIX = 'Install gaps:';

/** The one issue a product with a gap gets, naming each missing piece. Null
 * when nothing is missing (proven, declared-only and unknown points file nothing:
 * a declaration is checked by its install test, an unknown is checked again). */
export function installedGapIssue(slug, inst) {
  if (!inst || inst.exempt) return null;
  const gaps = inst.points.filter((p) => p.status === 'missing' || p.status === 'declared');
  if (!gaps.length) return null;
  const rule = Object.fromEntries(INSTALLED_POINTS.map((p) => [p.key, p.rule]));
  const lines = gaps.map(
    (g) =>
      `- [ ] **${g.label}** (${g.status}): ${rule[g.key]}.${g.detail ? ` Now: ${g.detail}.` : ''}`
  );
  return {
    title: `${GAP_ISSUE_PREFIX} ${gaps.map((g) => g.label).join(', ')}`,
    body:
      `Vulcan's install check (mdostal/vulcan#136, \`docs/installed.md\`) finds ${slug} short of ` +
      'what "installed" means for a product. A point counts only with proof: a release with ' +
      'packages for Linux and macOS, and a dated install-test record per platform in ' +
      `\`${INSTALL_TESTS_DIR}/\` (see \`docs/install-test.md\` in vulcan). A point the profile ` +
      'declares but no record proves reads "declared, not checked".\n\n' +
      '## Missing\n\n' +
      `${lines.join('\n')}\n\n` +
      '## Done when\n\n' +
      '- [ ] Every point above is built.\n' +
      '- [ ] A release carries packages for Linux and macOS.\n' +
      `- [ ] \`${INSTALL_TESTS_DIR}/\` has a passing install-test record for Linux and for macOS.\n\n` +
      'If this repo is a library or a one-off tool, set `kind: library` or `kind: tool` with ' +
      `\`product_standard.exempt_reason\` in \`${PROFILE_REL_PATH}\` and close this.\n`
  };
}

/**
 * `vulcan installed`: the seven points for each repo in `repos`
 * ([{ slug, workingBranch? }]), on its working branch. Returns
 * { rows: [{ slug, ref, installed }], counts: { proven, declared, missing, exempt, unknown } }.
 * Report-only: never writes.
 */
export function runInstalledCheck({ repos, run = defaultRun, resolveBranch }) {
  const rows = repos.map(({ slug, workingBranch }) => {
    const ref = workingBranch || resolveBranch(run, slug);
    return { slug, ref, installed: probeInstalled(run, { slug, ref }) };
  });
  const counts = { proven: 0, declared: 0, missing: 0, exempt: 0, unknown: 0 };
  for (const r of rows) for (const p of r.installed.points) counts[p.status] += 1;
  return { rows, counts };
}

/**
 * File the gap issue (GitHub) for each row that has one, once: a repo with an
 * open issue whose title starts with GAP_ISSUE_PREFIX gets nothing new.
 * Returns [{ slug, action: 'filed' | 'exists' | 'none' | 'failed', url?, detail? }].
 * `dry` lists what would be filed and writes nothing.
 */
export function fileInstalledGapIssues(rows, { run = defaultRun, dry = false } = {}) {
  return rows.map(({ slug, installed }) => {
    // An unknown point is checked again first; filing on a partial read could
    // name the wrong pieces.
    if (installed.incomplete || installed.points.some((p) => p.status === 'unknown')) {
      return { slug, action: 'failed', detail: 'a point is unknown; check again before filing' };
    }
    const issue = installedGapIssue(slug, installed);
    if (!issue) return { slug, action: 'none' };
    const list = run('gh', [
      'issue',
      'list',
      '-R',
      slug,
      '--state',
      'open',
      '--search',
      `"${GAP_ISSUE_PREFIX}" in:title`,
      '--json',
      'title,url'
    ]);
    if (list.code !== 0) {
      return {
        slug,
        action: 'failed',
        detail: (list.stderr || list.stdout || '').trim().slice(0, 200)
      };
    }
    let open = [];
    try {
      open = JSON.parse(list.stdout || '[]');
    } catch {
      return { slug, action: 'failed', detail: 'unexpected answer from gh issue list' };
    }
    const same = open.find((i) => String(i.title || '').startsWith(GAP_ISSUE_PREFIX));
    if (same) return { slug, action: 'exists', url: same.url };
    if (dry) return { slug, action: 'would file', title: issue.title };
    const r = run('gh', [
      'issue',
      'create',
      '-R',
      slug,
      '--title',
      issue.title,
      '--body',
      issue.body
    ]);
    if (r.code !== 0) {
      return { slug, action: 'failed', detail: (r.stderr || r.stdout || '').trim().slice(0, 200) };
    }
    return { slug, action: 'filed', url: (r.stdout || '').trim() };
  });
}
