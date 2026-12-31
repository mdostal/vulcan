// Provisioning run log + metrics (VISION.md's KPIs: Time-To-Ready,
// capability-install success rate, CLI execution duration).
//
// Every `provision`, `import`, `verify` and `skill install` run appends one
// JSON line to ${VULCAN_HOME:-~/.vulcan}/runs.jsonl. `vulcan metrics` reads
// that file back and summarizes it. Local file only: no network, no polling.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Max length of a step's `detail` in the log -- enough to see why it failed. */
export const DETAIL_MAX = 200;

/** Env vars whose values are treated as secrets and redacted from the log. */
const SECRET_ENV_RE = /(TOKEN|API_KEY|SECRET|PASSWORD)/i;

/** Resolve the run log path: explicit override, else $VULCAN_HOME, else ~/.vulcan. */
export function runLogPath({ file, env = process.env, home = os.homedir() } = {}) {
  if (file) return file;
  const root = env.VULCAN_HOME || path.join(home, '.vulcan');
  return path.join(root, 'runs.jsonl');
}

/** Same shape as lib/dispatch.mjs's / lib/provision.mjs's private redact(). */
function redact(text, secret) {
  if (!secret || !text) return text;
  return String(text).split(secret).join('[REDACTED]');
}

/** Secret values to scrub: every non-trivial env var that looks like a credential
 * (CONSUS_API_KEY, MNEMOSYNE_API_KEY, GH_TOKEN, ...). Short values are skipped so
 * a stray `TOKEN=1` can't blank out every digit in the log. */
export function secretsFromEnv(env = process.env) {
  return Object.entries(env)
    .filter(([k, v]) => SECRET_ENV_RE.test(k) && typeof v === 'string' && v.length >= 8)
    .map(([, v]) => v);
}

function redactAll(text, secrets) {
  let s = text;
  for (const secret of secrets) s = redact(s, secret);
  return s;
}

/** Stringify, redact, then truncate a step detail. Redact first so truncation can
 * never leave half a secret behind. */
export function cleanDetail(detail, secrets = []) {
  if (detail === undefined || detail === null) return '';
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  const scrubbed = redactAll(text ?? '', secrets);
  return scrubbed.length > DETAIL_MAX ? `${scrubbed.slice(0, DETAIL_MAX - 1)}…` : scrubbed;
}

/**
 * Build one run-log record.
 * @param {object} r
 * @param {string} r.command    provision | import | verify | skill-install
 * @param {string|null} r.repo  owner/repo (or god / skill name), null when unknown
 * @param {number} r.startedAt  epoch ms
 * @param {number} r.finishedAt epoch ms
 * @param {boolean} r.ok
 * @param {Array<{step?: string, name?: string, ok: boolean, duration_ms?: number, detail?: any}>} [r.steps]
 * @param {boolean} [r.dry]     true when nothing was executed (--dry / --verify-only)
 * @param {string[]} [r.secrets]
 * @param {object} [r.settings] settings provenance (lib/settings.mjs provenance(), vs-03)
 */
export function buildRunRecord({
  command,
  repo = null,
  startedAt,
  finishedAt,
  ok,
  steps = [],
  dry = false,
  error,
  settings,
  secrets = secretsFromEnv()
}) {
  const rec = {
    command,
    repo: repo || null,
    started_at: new Date(startedAt).toISOString(),
    finished_at: new Date(finishedAt).toISOString(),
    duration_ms: Math.max(0, finishedAt - startedAt),
    ok: !!ok,
    steps: steps.map((s) => ({
      step: s.step ?? s.name,
      ok: !!s.ok,
      duration_ms: typeof s.duration_ms === 'number' ? s.duration_ms : null,
      detail: cleanDetail(s.detail, secrets)
    }))
  };
  if (dry) rec.dry = true;
  if (error) rec.error = cleanDetail(error, secrets);
  if (settings) rec.settings = settings;
  return rec;
}

/** Append one record as a JSON line, creating the directory if needed. */
export function appendRun(record, opts = {}) {
  const file = runLogPath(opts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  return file;
}

/** Read the run log. Missing file -> []. Unparseable lines are skipped, not fatal. */
export function readRuns(opts = {}) {
  const file = runLogPath(opts);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const runs = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      runs.push(JSON.parse(line));
    } catch {
      // skip a malformed/partially-written line rather than losing the whole log
    }
  }
  return runs;
}

/** Nearest-rank percentile of an already-sorted ascending array. */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

/**
 * Summarize run records.
 * - dry runs (nothing executed) are excluded from every figure.
 * - TTR = duration_ms of successful, non-dry `provision` runs.
 * - step_failures: every failed step, grouped by command+step, most failures first.
 */
export function summarizeRuns(runs, { since } = {}) {
  const sinceMs = since ? Date.parse(since) : NaN;
  if (since && Number.isNaN(sinceMs)) throw new Error(`invalid --since "${since}"`);
  const live = runs.filter(
    (r) => !r.dry && (Number.isNaN(sinceMs) || Date.parse(r.started_at) >= sinceMs)
  );

  const succeeded = live.filter((r) => r.ok).length;
  const byCommand = {};
  for (const r of live) {
    const c = (byCommand[r.command] ||= { runs: 0, ok: 0 });
    c.runs++;
    if (r.ok) c.ok++;
  }
  for (const c of Object.values(byCommand)) c.success_rate = c.ok / c.runs;

  const ttr = live
    .filter((r) => r.command === 'provision' && r.ok && typeof r.duration_ms === 'number')
    .map((r) => r.duration_ms)
    .sort((a, b) => a - b);

  const failures = new Map();
  for (const r of live) {
    for (const s of r.steps || []) {
      if (s.ok) continue;
      const key = `${r.command}\u0000${s.step}`;
      const f = failures.get(key) || { command: r.command, step: s.step, failures: 0 };
      f.failures++;
      failures.set(key, f);
    }
  }
  const stepFailures = [...failures.values()].sort(
    (a, b) =>
      b.failures - a.failures || a.command.localeCompare(b.command) || a.step.localeCompare(b.step)
  );

  return {
    since: since || null,
    runs: live.length,
    succeeded,
    success_rate: live.length ? succeeded / live.length : null,
    by_command: byCommand,
    ttr_ms: { count: ttr.length, p50: percentile(ttr, 50), p95: percentile(ttr, 95) },
    step_failures: stepFailures
  };
}

function pct(x) {
  return x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`;
}
function ms(x) {
  if (x === null) return 'n/a';
  return x >= 1000 ? `${(x / 1000).toFixed(1)}s` : `${x}ms`;
}

/** Human-readable rendering of summarizeRuns()'s output. */
export function formatSummary(s) {
  const lines = [
    `Vulcan runs${s.since ? ` since ${s.since}` : ''}: ${s.runs} (${s.succeeded} ok, success rate ${pct(s.success_rate)})`
  ];
  for (const [cmd, c] of Object.entries(s.by_command).sort()) {
    lines.push(`  ${cmd.padEnd(14)} ${String(c.runs).padStart(5)} runs  ${pct(c.success_rate)}`);
  }
  lines.push(
    `Time-To-Ready (successful provisions, n=${s.ttr_ms.count}): p50 ${ms(s.ttr_ms.p50)}, p95 ${ms(s.ttr_ms.p95)}`
  );
  if (s.step_failures.length) {
    lines.push('Step failures:');
    for (const f of s.step_failures) {
      lines.push(`  ${String(f.failures).padStart(5)}  ${f.command} ${f.step}`);
    }
  } else {
    lines.push('Step failures: none');
  }
  return lines.join('\n');
}

/**
 * Run `fn`, then append a record built by `toRecord(result)` to the run log.
 * A run-log write failure is reported to `warn` and never fails the command.
 * If `fn` throws, a failed record is still logged and the error rethrown.
 * `opts.settings` (settings provenance) is stamped on the record.
 */
export async function withRunLog(command, repo, fn, toRecord, opts = {}) {
  const now = opts.now || Date.now;
  const warn = opts.warn || ((m) => console.error(`vulcan: ${m}`));
  const startedAt = now();
  let result;
  let rec;
  try {
    result = await fn();
    rec = { ok: false, steps: [], ...toRecord(result) };
  } catch (e) {
    rec = { ok: false, steps: [], error: e?.message || String(e) };
    log();
    throw e;
  }
  log();
  return result;

  function log() {
    try {
      appendRun(
        buildRunRecord({
          command,
          startedAt,
          finishedAt: now(),
          ...rec,
          repo: rec.repo ?? repo,
          // vs-08: a record may carry its own settings provenance (with the
          // repo overrides the run used); otherwise the run's.
          ...(rec.settings || opts.settings ? { settings: rec.settings ?? opts.settings } : {}),
          ...(opts.secrets ? { secrets: opts.secrets } : {})
        }),
        opts
      );
    } catch (e) {
      warn(`could not write run log: ${e.message}`);
    }
  }
}
