import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../lib/exec.mjs';
import { scaffoldUpdateContract } from '../lib/update-contract.mjs';

test('update contract writes only to its disposable clone, including from a worktree', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-contract-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = {
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test'
  };
  const git = (args, cwd = root) => {
    const result = run('git', args, { cwd, env });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  git(['init', '--bare', 'target.git']);
  git(['clone', 'target.git', 'seed']);
  const seed = path.join(root, 'seed');
  git(['checkout', '-b', 'dev'], seed);
  git(
    [
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--allow-empty',
      '-m',
      'Seed fixture\n\nPantheon-Agent: auriga-build ((see board))'
    ],
    seed
  );
  git(['push', 'origin', 'dev'], seed);

  // Resolve metadata through Git: .git itself is a file in a linked worktree.
  const caller = git(['rev-parse', '--show-toplevel'], process.cwd());
  const snapshot = () => ({
    status: git(['status', '--porcelain', '--untracked-files=all'], caller),
    metadata: ['HEAD', 'index', 'config'].map((name) => {
      const file = path.resolve(caller, git(['rev-parse', '--git-path', name], caller));
      return fs.readFileSync(file).toString('base64');
    }),
    files: [
      'package.json',
      'release.json',
      'update.config.json',
      'scripts/release-guard',
      'scripts/release-surface'
    ].map((name) =>
      fs.existsSync(path.join(caller, name))
        ? fs.readFileSync(path.join(caller, name)).toString('base64')
        : null
    )
  });
  const before = snapshot();
  let disposable;
  const result = scaffoldUpdateContract(
    (cmd, args, opts) => {
      assert.ok(opts?.cwd, 'every scaffold command must keep its disposable cwd');
      const cwd = fs.realpathSync(opts.cwd);
      assert.notEqual(cwd, fs.realpathSync(caller));
      disposable ??= cwd;
      assert.equal(cwd, disposable);
      if (cmd === 'gh') {
        const stdout =
          args[0] === 'repo'
            ? 'PRIVATE'
            : args[1] === 'list'
              ? '[]'
              : 'https://example.test/pull/1';
        return { code: 0, stdout, stderr: '' };
      }
      assert.equal(cmd, 'git');
      // Exercise real clone/stage/commit/push against a local remote only.
      return run(cmd, ['-c', 'core.hooksPath=/dev/null', ...args], { ...opts, env });
    },
    { slug: 'fixture/target', url: path.join(root, 'target.git'), workingBranch: 'dev' }
  );
  assert.equal(result.ok, true, result.detail);
  assert.deepEqual(snapshot(), before, 'Vulcan checkout and Git metadata must be untouched');
  assert.equal(fs.existsSync(disposable), false, 'disposable clone is cleaned up');
  const config = JSON.parse(
    git([
      '--git-dir',
      path.join(root, 'target.git'),
      'show',
      'vulcan/scaffold-update-contract:update.config.json'
    ])
  );
  assert.equal(config.product, 'fixture/target');
});
