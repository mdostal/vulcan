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
import { provision, probeState, verify } from '../lib/provision.mjs';
import { installSkill, listSkills, addMcp } from '../lib/capabilities.mjs';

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
        description: flagVal('--description') || ''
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
      out(verify(pos[0]));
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

main().catch((e) => die(e.message));
