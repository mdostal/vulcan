// The product repo's GitHub `issues` webhook into Pantheon (PANT-3790). An
// issue opened on a product repo becomes a ticket only when the repo carries
// a hook to core-api's `POST /api/github/webhook`, signed with the shared
// secret (GITHUB_WEBHOOK_SECRET on core-api, the `github-webhook` reference in
// Portunus). Provisioning installs that hook and backfills the issues that
// were already open; maintain reports a missing or failing hook and open
// issues with no ticket.
//
// The secret never touches argv, a file or a log: it is read from Portunus
// through `portunus resolve --exec` and handed to `gh api --input -` on stdin.
import { run as defaultRun, runHttp as defaultRunHttp } from './exec.mjs';
import { coreApiUrl, redact, resolveCoreApiConfig } from './core-api.mjs';

/** core-api's receiver; a hook whose URL ends here is Pantheon's. */
export const WEBHOOK_PATH = '/api/github/webhook';

/** The Portunus reference the RUNBOOK stores the webhook secret under. */
export const DEFAULT_WEBHOOK_SECRET_REF = 'github-webhook';

/** The event the hook must carry. Other events on an existing hook (push,
 * release: bin/install-repo-webhooks adds them for CD) are kept. */
export const WEBHOOK_EVENT = 'issues';

const PING_ATTEMPTS = 6;
const PING_INTERVAL_MS = 2000;

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isOk = (code) => typeof code === 'number' && code >= 200 && code < 300;

// GitHub cannot deliver to these, and bin/install-repo-webhooks refuses them too.
const PRIVATE_HOST =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.0\.0\.0$|\[?::1\]?$)/i;

/**
 * The hook URL: PANTHEON_WEBHOOK_URL, the same variable
 * bin/install-repo-webhooks reads. Must be https on a public host and end in
 * /api/github/webhook. Returns { ok, url } | { ok: false, error }.
 */
export function resolveWebhookUrl(env = process.env) {
  const raw = String(env.PANTHEON_WEBHOOK_URL || '')
    .trim()
    .replace(/\/+$/, '');
  if (!raw) {
    return {
      ok: false,
      error:
        "PANTHEON_WEBHOOK_URL is not set: set it to core-api's public receiver, " +
        `https://<public host>${WEBHOOK_PATH} (docs/RUNBOOK.md "Enabling the GitHub webhook")`
    };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: `PANTHEON_WEBHOOK_URL is not a URL: ${raw}` };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `PANTHEON_WEBHOOK_URL must be https: ${raw}` };
  }
  if (!parsed.pathname.endsWith(WEBHOOK_PATH)) {
    return { ok: false, error: `PANTHEON_WEBHOOK_URL must end in ${WEBHOOK_PATH}: ${raw}` };
  }
  if (PRIVATE_HOST.test(parsed.hostname)) {
    return {
      ok: false,
      error: `PANTHEON_WEBHOOK_URL host ${parsed.hostname} is not public; GitHub cannot reach it`
    };
  }
  return { ok: true, url: raw };
}

/**
 * Read the webhook secret from Portunus (PANTHEON_WEBHOOK_SECRET_REF, default
 * `github-webhook`) the way core-api.mjs reads the caller token. Returns ''
 * on any failure: no portunus binary, unknown reference, no grant.
 */
export function resolveWebhookSecret(env = process.env, { run = defaultRun } = {}) {
  const ref = String(env.PANTHEON_WEBHOOK_SECRET_REF || DEFAULT_WEBHOOK_SECRET_REF).trim();
  if (!ref || ref.toLowerCase() === 'none') return '';
  const r = run(
    'portunus',
    [
      'resolve',
      '--exec',
      'env',
      `VULCAN_WEBHOOK_SECRET={{secret:${ref}}}`,
      process.execPath,
      '-e',
      'process.stdout.write(process.env.VULCAN_WEBHOOK_SECRET || "")'
    ],
    { timeout: 30000 }
  );
  if (r.code !== 0) return '';
  const secret = String(r.stdout || '').trim();
  return secret.includes('{{secret:') ? '' : secret;
}

const hookUrl = (h) => String(h?.config?.url || '').replace(/\/+$/, '');

/** A hook pointing at core-api's receiver, on any host. */
export const isPantheonHook = (h) => hookUrl(h).endsWith(WEBHOOK_PATH);

const carriesIssues = (h) =>
  Array.isArray(h?.events) && (h.events.includes(WEBHOOK_EVENT) || h.events.includes('*'));

/**
 * What is wrong with a Pantheon hook, as short strings; [] when it is right.
 * `url` (optional) is the receiver it should point at. A hook GitHub has not
 * delivered to yet (no last_response code) is "unverified".
 */
export function hookProblems(hook, { url } = {}) {
  const problems = [];
  if (url && hookUrl(hook) !== url) problems.push(`url is ${hookUrl(hook)}, want ${url}`);
  if (hook.active === false) problems.push('inactive');
  if (!carriesIssues(hook))
    problems.push(`events ${JSON.stringify(hook.events || [])} lack issues`);
  if (hook.config?.content_type !== 'json') {
    problems.push(`content_type is ${hook.config?.content_type ?? 'unset'}, want json`);
  }
  const code = hook.last_response?.code;
  if (code === null || code === undefined) problems.push('unverified: no delivery yet');
  else if (!isOk(code)) problems.push(`last delivery answered ${code}`);
  return problems;
}

/**
 * List the repo's hooks and judge the Pantheon one. Returns
 * { ok: false, error } | { ok: true, state, hook, duplicates, problems }:
 * state is 'missing' (no Pantheon hook), 'drifted' (one exists with
 * problems or duplicates) or 'ok'.
 */
export function probeIssuesWebhook(run, slug, { url } = {}) {
  const r = run('gh', ['api', `repos/${slug}/hooks?per_page=100`]);
  if (r.code !== 0) return { ok: false, error: errText(r) };
  let hooks;
  try {
    hooks = JSON.parse(r.stdout || '[]');
  } catch {
    return { ok: false, error: 'gh api hooks: unparseable response' };
  }
  const mine = (Array.isArray(hooks) ? hooks : []).filter(isPantheonHook);
  if (mine.length === 0)
    return { ok: true, state: 'missing', hook: null, duplicates: [], problems: [] };
  // Keep the hook that already points at the wanted receiver, else the first.
  const hook = (url && mine.find((h) => hookUrl(h) === url)) || mine[0];
  const duplicates = mine.filter((h) => h !== hook);
  const problems = hookProblems(hook, { url });
  if (duplicates.length) problems.push(`${duplicates.length} duplicate Pantheon hook(s)`);
  return { ok: true, state: problems.length ? 'drifted' : 'ok', hook, duplicates, problems };
}

function ghJson(run, method, route, body) {
  const args = ['api', '-X', method, route];
  const opts = {};
  if (body !== undefined) {
    args.push('--input', '-');
    opts.input = JSON.stringify(body);
  }
  const r = run('gh', args, opts);
  let json = null;
  try {
    json = r.stdout ? JSON.parse(r.stdout) : null;
  } catch {
    json = null;
  }
  return { ...r, json };
}

function listDeliveries(run, slug, hookId) {
  const r = run('gh', ['api', `repos/${slug}/hooks/${hookId}/deliveries?per_page=30`]);
  if (r.code !== 0) return null;
  try {
    const list = JSON.parse(r.stdout || '[]');
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/**
 * Ping the hook and wait for core-api's answer. core-api maps no bus event
 * to `ping`, so a verified secret answers 202 ({ ignored: true }); 401 means
 * the secret does not match. Returns { ok, code, detail }.
 */
export async function pingIssuesWebhook(
  run,
  slug,
  hookId,
  { sleep = defaultSleep, attempts = PING_ATTEMPTS, intervalMs = PING_INTERVAL_MS } = {}
) {
  const seen = new Set((listDeliveries(run, slug, hookId) || []).map((d) => d.id));
  const ping = run('gh', ['api', '-X', 'POST', `repos/${slug}/hooks/${hookId}/pings`]);
  if (ping.code !== 0) return { ok: false, code: null, detail: `ping failed: ${errText(ping)}` };
  for (let i = 0; i < attempts; i++) {
    await sleep(intervalMs);
    const fresh = (listDeliveries(run, slug, hookId) || []).find(
      (d) => d.event === 'ping' && !seen.has(d.id)
    );
    if (fresh) {
      const code = fresh.status_code;
      return {
        ok: code === 202,
        code,
        detail:
          code === 202
            ? 'ping answered 202'
            : code === 401
              ? "ping answered 401: the hook secret does not match core-api's GITHUB_WEBHOOK_SECRET"
              : `ping answered ${code}, want 202`
      };
    }
  }
  return { ok: false, code: null, detail: `no ping delivery after ${attempts} checks` };
}

/**
 * Make the repo carry exactly one Pantheon `issues` hook, signed with the
 * Portunus secret, and verify it with a ping answered 202. A hook that is
 * already right (and was last answered 2xx) is left alone: a second run
 * changes nothing. Returns { ok, action, hookId?, detail }; action is
 * 'unchanged' | 'created' | 'updated' | 'failed'.
 */
export async function installIssuesWebhook(
  run,
  slug,
  { env = process.env, sleep = defaultSleep, attempts, intervalMs } = {}
) {
  const target = resolveWebhookUrl(env);
  if (!target.ok) return { ok: false, action: 'failed', detail: target.error };
  const probe = probeIssuesWebhook(run, slug, { url: target.url });
  if (!probe.ok) return { ok: false, action: 'failed', detail: `list hooks: ${probe.error}` };
  if (probe.state === 'ok') {
    return {
      ok: true,
      action: 'unchanged',
      hookId: probe.hook.id,
      detail: `hook ${probe.hook.id} already delivers issues (last answered ${probe.hook.last_response.code})`
    };
  }

  // Only a hook whose last delivery was answered and whose config is right
  // can skip the secret; everything else re-sends it.
  const secret = resolveWebhookSecret(env, { run });
  if (!secret) {
    const ref = env.PANTHEON_WEBHOOK_SECRET_REF || DEFAULT_WEBHOOK_SECRET_REF;
    return {
      ok: false,
      action: 'failed',
      detail:
        `could not read the webhook secret from Portunus reference ${ref}: store it with ` +
        `\`portunus drop ${DEFAULT_WEBHOOK_SECRET_REF} github-webhook-secret --provider github ` +
        "--kind github-webhook-secret` (the value of core-api's GITHUB_WEBHOOK_SECRET) or set " +
        'PANTHEON_WEBHOOK_SECRET_REF'
    };
  }
  const clean = (t) => redact(t, secret);

  for (const dup of probe.duplicates) {
    const d = run('gh', ['api', '-X', 'DELETE', `repos/${slug}/hooks/${dup.id}`]);
    if (d.code !== 0) {
      return {
        ok: false,
        action: 'failed',
        detail: clean(`delete duplicate hook ${dup.id}: ${errText(d)}`)
      };
    }
  }

  const config = { url: target.url, content_type: 'json', insecure_ssl: '0', secret };
  let action;
  let hookId;
  if (!probe.hook) {
    const r = ghJson(run, 'POST', `repos/${slug}/hooks`, {
      name: 'web',
      active: true,
      events: [WEBHOOK_EVENT],
      config
    });
    if (r.code !== 0 || !r.json?.id) {
      return { ok: false, action: 'failed', detail: clean(`create hook: ${errText(r)}`) };
    }
    action = 'created';
    hookId = r.json.id;
  } else {
    const events = [...new Set([...(probe.hook.events || []), WEBHOOK_EVENT])];
    const r = ghJson(run, 'PATCH', `repos/${slug}/hooks/${probe.hook.id}`, {
      active: true,
      events,
      config
    });
    if (r.code !== 0) {
      return {
        ok: false,
        action: 'failed',
        detail: clean(`update hook ${probe.hook.id}: ${errText(r)}`)
      };
    }
    action = 'updated';
    hookId = probe.hook.id;
  }

  const ping = await pingIssuesWebhook(run, slug, hookId, { sleep, attempts, intervalMs });
  return {
    ok: ping.ok,
    action,
    hookId,
    detail: clean(`hook ${hookId} ${action}; ${ping.detail}`)
  };
}

/** Open issues (pull requests excluded) as html_urls. { ok, urls } | { ok: false, error }. */
export function listOpenIssueUrls(run, slug) {
  const r = run('gh', [
    'api',
    '--paginate',
    `repos/${slug}/issues?state=open&per_page=100`,
    '--jq',
    '.[] | select(.pull_request == null) | .html_url'
  ]);
  if (r.code !== 0) return { ok: false, error: errText(r) };
  return {
    ok: true,
    urls: r.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
  };
}

function hasTicket(run, key, url) {
  const argv = ['issue', 'list', '--metadata', `${key}=${url}`, '--limit', '1'];
  const tail = ['--fields', 'id', '--output', 'json'];
  // Current multica hides cancelled tickets unless --include-closed; older
  // CLIs lack the flag but list every status by default.
  let r = run('multica', [...argv, '--include-closed', ...tail]);
  if (r.code !== 0 && /unknown flag: --include-closed/.test(r.stderr || '')) {
    r = run('multica', [...argv, ...tail]);
  }
  if (r.code !== 0) return { ok: false, error: errText(r) };
  try {
    const body = JSON.parse(r.stdout || '{}');
    return { ok: true, found: (body.issues || []).length > 0 };
  } catch {
    return { ok: false, error: 'multica issue list: unparseable response' };
  }
}

/**
 * Open GitHub issues with no board ticket. core-api links a ticket to its
 * issue through metadata.github_issue (older tickets: githubUrl). Done and
 * cancelled tickets count too (`--include-closed`): core-api's import-open
 * only links such an issue, so counting it as untracked would never settle. Returns { ok, open, untracked } | { ok: false, error }.
 */
export function findUntrackedIssues(run, slug) {
  const open = listOpenIssueUrls(run, slug);
  if (!open.ok) return { ok: false, error: `list open issues: ${open.error}` };
  const untracked = [];
  for (const url of open.urls) {
    let found = false;
    for (const key of ['github_issue', 'githubUrl']) {
      const t = hasTicket(run, key, url);
      if (!t.ok) return { ok: false, error: `ticket lookup for ${url}: ${t.error}` };
      if (t.found) {
        found = true;
        break;
      }
    }
    if (!found) untracked.push(url);
  }
  return { ok: true, open: open.urls.length, untracked };
}

/**
 * Backfill: ask core-api to file a ticket for every open issue that has
 * none (`POST /api/github/repos/:owner/:repo/issues/import-open`). The route
 * is idempotent: issues that already have a ticket are only linked. Returns
 * { ok, created?, linked?, truncated?, detail }.
 */
export async function importOpenIssues(
  slug,
  { env = process.env, run = defaultRun, runHttp = defaultRunHttp } = {}
) {
  const cfg = resolveCoreApiConfig(env, { run });
  if (!cfg.ok) return { ok: false, detail: cfg.error };
  const [owner, repo] = slug.split('/');
  const route = `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/import-open`;
  const r = await runHttp('POST', coreApiUrl(cfg.baseUrl, route), {
    headers: cfg.headers,
    timeoutMs: 120000
  });
  const clean = (t) => redact(t, cfg.token);
  if (!isOk(r.code)) {
    const hint =
      r.code === 401 || r.code === 403
        ? ': the caller token is not allowed this route (pantheon-v2 config/pantheon-callers.yaml, vulcan routes)'
        : '';
    return { ok: false, detail: clean(`import-open answered ${r.code}${hint}: ${errText(r)}`) };
  }
  let body = {};
  try {
    body = JSON.parse(r.stdout || '{}');
  } catch {
    body = {};
  }
  const created = body.created ?? 0;
  const linked = body.linked ?? 0;
  return {
    ok: true,
    created,
    linked,
    truncated: Boolean(body.truncated),
    detail:
      `open issues imported: ${created} ticket(s) created, ${linked} already linked` +
      (body.truncated ? '; truncated, run again for the rest' : '')
  };
}
