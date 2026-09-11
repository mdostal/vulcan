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
import { provision, probeState, verify, localPathFor, parseSlug } from '../lib/provision.mjs';
import { installSkill, listSkills, addMcp } from '../lib/capabilities.mjs';
import { checkProvisionDrift, verifyProvisionBindings } from '../lib/bindings.mjs';
import { runKickoff } from '../lib/kickoff.mjs';
import readline from 'node:readline/promises';
import fs from 'node:fs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const pos = rest.filter((a) => !a.startsWith('--'));
const flagVal = (name) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};

function out(obj) {
  console.log(JSON.stringify(obj, null, 2));
}
function die(msg) {
  console.error(`vulcan: ${msg}`);
  process.exit(1);
}

function usage() {
  console.log(`vulcan — Pantheon Builder god

Usage:
  vulcan provision [<owner/repo>] [--name <owner/repo>] [--public] [--no-seed] [--kickoff] [--no-brand] [--description "..."] [--pantheon-home <path>] [--workspace <name>] [--dry]
                   (with neither <owner/repo> nor --name, dispatches a naming decision instead of provisioning)
                   (--pantheon-home <path>, or VULCAN_PANTHEON_HOME, opts into the Pantheon-integration
                    layer: link-pantheon-repos symlinks the checkout into <path>/pantheon-repos/<repo>)
                   (--workspace <name> overrides the default --profile target for Multica calls,
                    e.g. create-multica-project's per-god project; falls back to --profile when absent)
  vulcan import    <owner/repo> [--seed] [--seed-dev] [--verify-only] [--report-path <path>] [...same flags as provision]
                   brings an ALREADY-EXISTING repo up to the same end state as provision, reusing
                   the identical gap-detection (probeState/planProvision) -- with two import-only
                   safety defaults:
                     * seeding is OFF by default (--no-seed/--no-seed-dev, opt back in via --seed/--seed-dev)
                       since a real, already-existing repo already has real branches/history.
                     * --verify-only computes the plan (what's missing/misconfigured) and writes it to a
                       JSON report file (default vulcan-import-report-<repo>-<timestamp>.json in the cwd,
                       or --report-path <path>) WITHOUT executing a single step -- zero mutation.
  vulcan status    <owner/repo>
  vulcan kickoff   <owner/repo>          interactively fill in north_star (goal/audience/scale/pain_points)
  vulcan verify    <god>                 confirm provisioned god bindings
  vulcan verify    <owner/repo>          smoke-test buildability (branch + commit + push + PR, then clean up)
  vulcan drift-check <god>               report binding drift from the Vulcan manifest
  vulcan skill install <src-dir> [--user] [--name X]
  vulcan skill list [--user]
  vulcan mcp add <name> <command> [args...] [--scope project|user]

Provision makes a repo whose build stories LAND: repo exists, has a default
branch, has a local checkout, is in the Multica registry, and is in the meta manifest.`);
}

async function main() {
  switch (cmd) {
    case 'provision': {
      // <owner/repo> is now optional: with neither a positional slug nor
      // --name, Vulcan dispatches a naming decision instead of requiring one
      // up front. Re-invoke with --name <chosen> (or the positional slug)
      // once the operator has a resolved name.
      const rep = await provision(pos[0], {
        name: flagVal('--name'),
        public: flags.has('--public'),
        noSeed: flags.has('--no-seed'),
        kickoff: flags.has('--kickoff'),
        noBrand: flags.has('--no-brand'),
        dry: flags.has('--dry'),
        description: flagVal('--description') || '',
        // Pantheon-integration layer, opt-in only: --pantheon-home (falling
        // back to VULCAN_PANTHEON_HOME) is the single switch that turns on
        // link-pantheon-repos and everything downstream of it in this
        // epic. Never part of the default plan otherwise.
        pantheonHome: flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME,
        // Narrow, explicit override of the existing --profile default (falls
        // back to it when absent) — future-proofs create-multica-project for
        // either outcome of the still-open pant-124 workspace-hierarchy
        // decision, without inventing new hierarchy semantics here.
        workspace: flagVal('--workspace')
      });
      out(rep);
      break;
    }
    case 'import': {
      // Brings an ALREADY-EXISTING repo up to the same end state as
      // `provision`, reusing the exact same slug parsing / opts flow / plan
      // computation (planProvision()/probeState()) — see lib/provision.mjs.
      // Two import-specific safety defaults on top of that shared plumbing:
      const nameCandidate = flagVal('--name') || pos[0];
      if (!nameCandidate) die('import needs <owner/repo> (or --name)');
      const verifyOnly = flags.has('--verify-only');
      const rep = await provision(pos[0], {
        name: flagVal('--name'),
        public: flags.has('--public'),
        // p-15: --no-seed/--no-seed-dev are the DEFAULT for import (not
        // opt-in) — an already-existing repo has real branches/history, so
        // seeding it is actively wrong unless the operator explicitly opts
        // back in via --seed/--seed-dev.
        noSeed: !flags.has('--seed'),
        noSeedDev: !flags.has('--seed-dev'),
        kickoff: flags.has('--kickoff'),
        noBrand: flags.has('--no-brand'),
        verifyOnly,
        description: flagVal('--description') || '',
        pantheonHome: flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME,
        workspace: flagVal('--workspace')
      });
      if (verifyOnly) {
        // provision() already short-circuited before its executor loop (see
        // opts.verifyOnly in lib/provision.mjs) — `rep` here is just
        // { slug, local, url, dry, verifyOnly, state, plan }, never touched
        // by a single mutating step. Write it out as the report.
        const { repo } = parseSlug(nameCandidate);
        const reportPath =
          flagVal('--report-path') || `vulcan-import-report-${repo}-${Date.now()}.json`;
        fs.writeFileSync(reportPath, JSON.stringify(rep, null, 2));
        out({ ...rep, reportPath });
      } else {
        out(rep);
      }
      break;
    }
    case 'status': {
      if (!pos[0]) die('status needs <owner/repo>');
      out(await probeState(pos[0], {}));
      break;
    }
    case 'kickoff': {
      if (!pos[0]) die('kickoff needs <owner/repo>');
      const { repo } = parseSlug(pos[0]);
      const local = localPathFor(repo);
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const prompt = async (question, currentValue) => {
        const suffix =
          currentValue && currentValue !== 'unknown' ? ` [current: ${currentValue}]` : '';
        const answer = await rl.question(`${question.prompt}${suffix}\n> `);
        return answer.trim() === '' && currentValue !== undefined ? currentValue : answer;
      };
      try {
        const profile = await runKickoff({ local, prompt });
        out(profile);
      } catch (e) {
        rl.close();
        die(e.message);
        break;
      }
      rl.close();
      break;
    }
    case 'verify': {
      if (!pos[0]) die('verify needs <god|owner/repo>');
      const rep = pos[0].includes('/')
        ? verify(pos[0])
        : verifyProvisionBindings(pos[0], bindingOpts());
      out(rep);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'drift-check': {
      if (!pos[0]) die('drift-check needs <god>');
      const rep = checkProvisionDrift(pos[0], bindingOpts());
      out(rep);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'skill': {
      const sub = pos[0];
      if (sub === 'install') {
        if (!pos[1]) die('skill install needs <src-dir>');
        out(
          installSkill(pos[1], {
            scope: flags.has('--user') ? 'user' : 'project',
            name: flagVal('--name')
          })
        );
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
    case 'help':
    case undefined:
    case '--help':
    case '-h':
      usage();
      break;
    default:
      die(`unknown command "${cmd}" (try: vulcan help)`);
  }
}

function bindingOpts() {
  return {
    stateRoot: flagVal('--state-root'),
    manifest: flagVal('--manifest'),
    routing: flagVal('--routing'),
    metadata: flagVal('--metadata')
  };
}

main().catch((e) => die(e.message));
