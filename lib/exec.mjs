// Small, dependency-free shell helper. All side effects in Vulcan funnel through
// run() so tests can inject a fake runner and assert on the *plan* of commands
// without touching git/gh/multica.
import { execFileSync } from 'node:child_process';

/**
 * Run a command, returning { code, stdout, stderr }. Never throws on non-zero
 * exit — callers branch on `code` — so provisioning stays deterministic and each
 * step can decide whether a failure is fatal or just "already in desired state".
 * `opts.input` is written to the child's stdin: the way to hand a command a
 * secret (e.g. `gh api --input -`) without it ever appearing in argv.
 * `opts.maxBuffer` caps stdout; an overflow comes back as a non-zero code
 * whose stderr names ENOBUFS.
 */
export function run(cmd, args = [], opts = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      input: opts.input,
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env || {}) },
      timeout: opts.timeout || 120000,
      // Only when set: execFileSync's own default (1 MiB) applies otherwise.
      ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {})
    });
    return { code: 0, stdout: stdout || '', stderr: '' };
  } catch (e) {
    return {
      code: typeof e.status === 'number' ? e.status : 1,
      stdout: e.stdout ? String(e.stdout) : '',
      stderr: e.stderr ? String(e.stderr) : String(e.message || '')
    };
  }
}

const DEFAULT_TIMEOUT_MS = 10000;

/**
 * Run a raw HTTP request, returning { code, stdout, stderr } — the same shape
 * as run() — so HTTP-backed callers (Mnemosyne scope registration, Consus
 * decision filing, etc.) share one error-handling convention with CLI-backed
 * ones. Never throws: network errors and timeouts resolve to code 1 with a
 * clear stderr message rather than rejecting. On a real HTTP response, code
 * is the actual status (200, 404, 429, ...) and stdout carries the raw
 * response body text, whether or not the status was a 2xx.
 *
 * opts:
 *   - headers: object merged into the request headers
 *   - body: string sent as-is, or a plain object JSON-serialized with a
 *     Content-Type: application/json header set automatically
 *   - timeoutMs: abort the request after this many ms (default 10000)
 *
 * Never logs raw header or body values — only shapes/lengths — since these
 * carry bearer tokens.
 */
export async function runHttp(method, url, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body !== undefined && body !== null && typeof body !== 'string') {
    body = JSON.stringify(body);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal
    });
    const text = await res.text();
    return { code: res.status, stdout: text || '', stderr: res.ok ? '' : text || '' };
  } catch (e) {
    const isAbort = e && (e.name === 'AbortError' || controller.signal.aborted);
    const message = isAbort
      ? `runHttp: request timed out after ${timeoutMs}ms`
      : `runHttp: request failed (${e && e.name ? e.name : 'Error'})`;
    return { code: 1, stdout: '', stderr: message };
  } finally {
    clearTimeout(timer);
  }
}
