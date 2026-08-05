#!/usr/bin/env node
// Vulcan CLI — the Pantheon Builder god's entrypoint.
//
//   vulcan provision <owner/repo>   stand up repo + workspace so build stories land
//   vulcan verify    <owner/repo>   smoke-test that an agent build can land (branch+push+PR)
//   vulcan status    <owner/repo>   show observed provisioning state
//   vulcan skill install <dir>      install a Claude Code skill into a target
//   vulcan skill list               list installed skills
//   vulcan mcp add <name> <cmd..>   add an MCP server (opt-in driver)
//
// Provisioning shells out to gh / git / multica; all of it is idempotent.
import { provision, probeState, parseSlug, sshUrl, localPathFor } from '../lib/provision.mjs';
import { run } from '../lib/exec.mjs';
import { installSkill, listSkills, addMcp } from '../lib/capabilities.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const pos = rest.filter((a) => !a.startsWith('--'));
const flagVal = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };

function out(obj) { console.log(JSON.stringify(obj, null, 2)); }
function die(msg) { console.error(`vulcan: ${msg}`); process.exit(1); }

function usage() {
  console.log(`vulcan — Pantheon Builder god

Usage:
  vulcan provision <owner/repo> [--public] [--no-seed] [--kickoff] [--description "..."] [--dry]
  vulcan status    <owner/repo>
  vulcan verify    <owner/repo>          smoke-test buildability (branch + commit + push + PR, then clean up)
  vulcan skill install <src-dir> [--user] [--name X]
  vulcan skill list [--user]
  vulcan mcp add <name> <command> [args...] [--scope project|user]

Provision makes a repo whose build stories LAND: repo exists, has a default
branch, has a local checkout, is in the Multica registry, and is in the meta manifest.`);
}

async function main() {
  switch (cmd) {
    case 'provision': {
      if (!pos[0]) die('provision needs <owner/repo>');
      const rep = provision(pos[0], {
        public: flags.has('--public'),
        noSeed: flags.has('--no-seed'),
        kickoff: flags.has('--kickoff'),
        dry: flags.has('--dry'),
        description: flagVal('--description') || '',
      });
      out(rep);
      break;
    }
    case 'status': {
      if (!pos[0]) die('status needs <owner/repo>');
      out(probeState(pos[0], {}));
      break;
    }
    case 'verify': {
      if (!pos[0]) die('verify needs <owner/repo>');
      out(verifyBuildable(pos[0]));
      break;
    }
    case 'skill': {
      const sub = pos[0];
      if (sub === 'install') {
        if (!pos[1]) die('skill install needs <src-dir>');
        out(installSkill(pos[1], { scope: flags.has('--user') ? 'user' : 'project', name: flagVal('--name') }));
      } else if (sub === 'list') {
        out(listSkills({ scope: flags.has('--user') ? 'user' : 'project' }));
      } else die('skill <install|list>');
      break;
    }
    case 'mcp': {
      if (pos[0] === 'add') {
        const [, name, command, ...args] = pos;
        if (!name || !command) die('mcp add needs <name> <command> [args...]');
        out(addMcp({ name, command, args, scope: flagVal('--scope') || 'project' }));
      } else die('mcp add ...');
      break;
    }
    case 'help': case undefined: case '--help': case '-h': usage(); break;
    default: die(`unknown command "${cmd}" (try: vulcan help)`);
  }
}

/**
 * Prove a repo can accept build output the way an agent would: clone fresh into a
 * temp dir, branch, empty commit, push, open a PR, then close the PR + delete the
 * branch. If every step succeeds the repo is genuinely buildable.
 */
function verifyBuildable(slugInput) {
  const { slug, repo } = parseSlug(slugInput);
  const url = sshUrl(slug);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-verify-${repo}-`));
  const branch = `vulcan/verify-${Date.now()}`;
  const steps = [];
  const step = (name, r) => { steps.push({ name, ok: r.code === 0, detail: (r.stderr || r.stdout || '').trim().slice(0, 160) }); return r.code === 0; };
  let prUrl = '';
  try {
    if (!step('clone', run('git', ['clone', '--depth', '1', url, tmp]))) return { slug, ok: false, steps };
    step('branch', run('git', ['-C', tmp, 'checkout', '-B', branch]));
    fs.writeFileSync(path.join(tmp, '.vulcan-verify'), `verify ${new Date().toISOString()}\n`);
    step('add', run('git', ['-C', tmp, 'add', '.vulcan-verify']));
    step('commit', run('git', ['-C', tmp, 'commit', '-m', 'chore: vulcan buildability smoke-test']));
    if (!step('push', run('git', ['-C', tmp, 'push', '-u', 'origin', branch]))) return { slug, ok: false, steps };
    const pr = run('gh', ['pr', 'create', '--repo', slug, '--head', branch, '--title', 'Vulcan buildability smoke-test', '--body', 'Automated Vulcan verify. Safe to close.']);
    step('pr-create', pr);
    prUrl = (pr.stdout || '').trim().split('\n').pop();
    // cleanup — this is a smoke test, not real work
    if (prUrl) run('gh', ['pr', 'close', prUrl, '--repo', slug, '--delete-branch']);
    else run('git', ['-C', tmp, 'push', 'origin', '--delete', branch]);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  const ok = steps.every((s) => s.ok);
  return { slug, ok, prUrl, steps, note: ok ? 'repo can accept agent build output (clone→branch→commit→push→PR)' : 'buildability check failed' };
}

main().catch((e) => die(e.message));
