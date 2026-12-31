// The same checked-in map is consumed by Pantheon's gate and backup CI.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import yaml from 'js-yaml';
import { root } from './suite-map.mjs';

export function matches(file, glob) {
  const pattern = glob
    .split('**')
    .map((part) =>
      part
        .split('*')
        .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')
    )
    .join('.*');
  return new RegExp(`^${pattern}$`).test(file);
}
export function selectSuites(policy, files, release = false) {
  const all = files.some((f) => policy.force_all.some((g) => matches(f, g)));
  const picked = Object.entries(policy.suites).filter(
    ([, suite]) =>
      release ||
      (!suite.release_only && (all || suite.paths?.some((g) => files.some((f) => matches(f, g)))))
  );
  return picked.length ? picked : [[policy.smoke, policy.suites[policy.smoke]]];
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const policy = yaml.load(
    fs.readFileSync(path.join(root, '.vulcan/settings.yaml'), 'utf8')
  ).test_policy;
  const release = args.includes('--release');
  const plan = args.includes('--plan');
  const changed = args.indexOf('--changed');
  const files =
    changed >= 0
      ? execFileSync(
          'git',
          ['diff', '--name-only', '-z', '--no-renames', `${args[changed + 1]}...HEAD`],
          { cwd: root, encoding: 'utf8' }
        )
          .split('\0')
          .filter(Boolean)
      : args.filter((a) => !a.startsWith('--'));
  if (!release && changed < 0 && !plan)
    throw new Error('Use --changed <base> or --release; --plan accepts paths');
  const selected = selectSuites(policy, files, release);
  console.log(`Suites: ${selected.map(([name]) => name).join(', ')}`);
  if (!plan) {
    // Release verify owns lint. PR lint remains a fast, unconditional check.
    const commands = release ? selected : [['lint', { command: 'npm run lint' }], ...selected];
    for (const [name, suite] of commands) {
      const start = performance.now();
      const result = spawnSync(suite.command, { cwd: root, shell: true, stdio: 'inherit' });
      console.log(`${name}: ${((performance.now() - start) / 1000).toFixed(2)} s`);
      if (result.error || result.status !== 0) process.exit(result.status || 1);
    }
  }
}
