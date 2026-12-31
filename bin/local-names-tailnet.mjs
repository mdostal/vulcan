// `vulcan local-names tailnet ...` (PANT-4789, docs/local-names.md section 9).
import path from 'node:path';
import { control } from '../lib/local-names/control.mjs';
import { registryDir } from '../lib/local-names/registry.mjs';
import { NOT_CHECKED_HERE, checkTailnetName } from '../lib/local-names/tailnet-check.mjs';
import { stateText } from '../lib/local-names/tailnet-page.mjs';
import {
  changeSettings,
  readSettings,
  setAllowed,
  setSwitch,
  tailnetDir
} from '../lib/local-names/tailnet-settings.mjs';

const USAGE = `usage: local-names tailnet [status] [--json]
       local-names tailnet on|off <app>|--all
       local-names tailnet allow|disallow <login>
       local-names tailnet key <file>|--none     sign devices in with an auth key kept in this file
       local-names tailnet check [--json]        exits 1 when a name is open to somebody it should not be,
                                                 3 when that could not be checked`;

/** The front door's view: { port, tailnet } | { port } (too old) | null (not running). */
async function frontDoor() {
  return control('tailnet', registryDir()).catch(() => null);
}

const pageUrl = (port) => `http://front-door.localhost${port === 80 ? '' : `:${port}`}`;

/** The front door was started with other folders than this command: then a switch flipped here does nothing. */
function otherFolder(fd) {
  const theirs = fd?.tailnet?.folder;
  return theirs && theirs !== tailnetDir()
    ? `the running front door keeps its settings in ${theirs}, this command in ${tailnetDir()}: changes made here do not reach it`
    : null;
}

/** Say so when a change just made does not reach the running front door. */
async function warnOtherFolder() {
  const other = otherFolder(await frontDoor());
  if (other) console.log(other);
}

async function status(json) {
  const settings = readSettings(tailnetDir());
  const fd = await frontDoor();
  if (json) {
    console.log(
      JSON.stringify({ settings, front_door: Boolean(fd), tailnet: fd?.tailnet ?? null }, null, 2)
    );
    return;
  }
  if (settings.error) console.log(settings.error);
  console.log(`every app: ${settings.all ? 'on' : 'off'}`);
  for (const [name, on] of Object.entries(settings.apps))
    console.log(`${name}: ${on ? 'on' : 'off'}`);
  if (settings.allow.length) console.log(`also let in: ${settings.allow.join(', ')}`);
  if (!fd) return console.log('front door: not running; it starts with the next app');
  if (!fd.tailnet)
    return console.log(
      'front door: this one has no tailnet names; restart it with "local-names front-door stop" and "start"'
    );
  const other = otherFolder(fd);
  if (other) console.log(other);
  if (fd.tailnet.error) console.log(fd.tailnet.error);
  console.log(`switches: ${pageUrl(fd.port)}`);
  for (const a of fd.tailnet.apps) {
    const open = a.state === 'ready' ? ` https://${a.host}` : a.auth_url ? ` ${a.auth_url}` : '';
    console.log(`${a.name}\t${stateText(a)}${open}${a.key_error ? ` (${a.key_error})` : ''}`);
  }
}

async function check(json) {
  const fd = await frontDoor();
  const names = [];
  const settings = readSettings(tailnetDir());
  const anyOn = settings.all || Object.values(settings.apps).some(Boolean);
  // Why an answer of "nothing is wrong" would be more than we know.
  const gaps = [settings.error, otherFolder(fd)].filter(Boolean);
  if (!fd?.tailnet && anyOn)
    gaps.push('tailnet names are on, but the front door does not answer about them');
  for (const app of fd?.tailnet?.apps ?? []) {
    if (app.state === 'unsafe')
      names.push({ name: app.name, host: null, checks: app.check ?? [], failed: true });
    else if (app.host) {
      const checks = await checkTailnetName({
        entry: app.entry,
        host: app.host,
        owner: app.owner,
        socket: path.join(path.resolve(registryDir()), '.tn')
      });
      names.push({
        name: app.name,
        host: app.host,
        checks,
        failed: checks.some((c) => c.result === 'failed')
      });
      for (const c of checks)
        if (c.required && c.result === 'not_checked') gaps.push(`${app.name}: ${c.text}`);
    }
  }
  const failed = names.some((n) => n.failed);
  if (json)
    console.log(
      JSON.stringify({ failed, incomplete: gaps, names, not_checked: [NOT_CHECKED_HERE] }, null, 2)
    );
  else {
    if (!names.length)
      console.log('no app has a tailnet name up right now, so nothing was checked');
    for (const n of names) {
      console.log(`${n.failed ? 'FAILED' : 'ok'}\t${n.name}\t${n.host ?? 'taken down'}`);
      for (const c of n.checks)
        console.log(
          `  ${{ passed: 'passed', failed: 'FAILED', not_checked: 'not checked' }[c.result]}: ${c.text}`
        );
    }
    if (names.length) console.log(`not checked: ${NOT_CHECKED_HERE}`);
    for (const g of gaps) console.log(`INCOMPLETE: ${g}`);
  }
  if (failed) process.exitCode = 1;
  else if (gaps.length) process.exitCode = 3;
}

export async function tailnetCommand([cmd = 'status', ...rest]) {
  if (cmd === '--json') return status(true);
  const dir = tailnetDir();
  const json = rest.includes('--json');
  const args = rest.filter((a) => a !== '--json');
  const one =
    args.length === 1 && (!args[0].startsWith('-') || args[0] === '--all' || args[0] === '--none');
  if (cmd === 'status' && !args.length) return status(json);
  if (cmd === 'check' && !args.length) return check(json);
  if (['on', 'off'].includes(cmd) && one && args[0] !== '--none') {
    const all = args[0] === '--all';
    setSwitch(dir, all ? null : args[0], cmd === 'on');
    console.log(`tailnet names ${cmd} for ${all ? 'every app' : args[0]}`);
    return status(false);
  }
  if (['allow', 'disallow'].includes(cmd) && one && !args[0].startsWith('-')) {
    setAllowed(dir, args[0], cmd === 'allow');
    console.log(`${args[0]} is ${cmd === 'allow' ? 'let in' : 'no longer let in'}`);
    return warnOtherFolder();
  }
  if (cmd === 'key' && one && args[0] !== '--all') {
    const file = args[0] === '--none' ? null : path.resolve(args[0]);
    changeSettings(dir, (s) => {
      s.auth_key_file = file;
    });
    console.log(
      file ? `devices sign in with the key in ${file}` : 'devices sign in through a link'
    );
    return warnOtherFolder();
  }
  console.error(USAGE);
  process.exitCode = 2;
}
