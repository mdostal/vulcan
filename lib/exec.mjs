// Small, dependency-free shell helper. All side effects in Vulcan funnel through
// run() so tests can inject a fake runner and assert on the *plan* of commands
// without touching git/gh/multica.
import { execFileSync } from 'node:child_process';

/**
 * Run a command, returning { code, stdout, stderr }. Never throws on non-zero
 * exit — callers branch on `code` — so provisioning stays deterministic and each
 * step can decide whether a failure is fatal or just "already in desired state".
 */
export function run(cmd, args = [], opts = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env || {}) },
      timeout: opts.timeout || 120000,
    });
    return { code: 0, stdout: stdout || '', stderr: '' };
  } catch (e) {
    return {
      code: typeof e.status === 'number' ? e.status : 1,
      stdout: e.stdout ? String(e.stdout) : '',
      stderr: e.stderr ? String(e.stderr) : String(e.message || ''),
    };
  }
}
