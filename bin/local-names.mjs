#!/usr/bin/env node
// local-names: the shared piece of the local-names standard (vulcan#134,
// PANT-4425, docs/local-names.md).
//
//   local-names front-door   run the front door in the foreground (one per user)
//   local-names list         the running apps and the address to open each one
//   local-names prune        remove entries whose process is gone
//   local-names tailnet      private names on your tailnet: switches and check
//
// LOCAL_NAMES_DIR overrides the per-user folder; LOCAL_NAMES_PORT the shared port.
import {
  addressFor,
  frontDoorState,
  listLive,
  prune,
  registryDir
} from '../lib/local-names/registry.mjs';
import { startFrontDoor } from '../lib/local-names/front-door.mjs';

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ensureFrontDoor } from '../lib/local-names/app.mjs';
import { control } from '../lib/local-names/control.mjs';
import { tailnetCommand } from './local-names-tailnet.mjs';

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await localNames(process.argv.slice(2));

export async function localNames([cmd = 'list', ...rest]) {
  const json = rest.includes('--json');

  switch (cmd) {
    case 'front-door': {
      if (rest.length) {
        const [action] = rest;
        if (
          !['start', 'stop', 'status'].includes(action) ||
          rest.slice(1).some((arg) => arg !== '--json')
        )
          throw new Error('usage: local-names front-door start|stop|status [--json]');
        const state = action === 'start' ? await ensureFrontDoor() : await control(action);
        if (action === 'start' && !state) throw new Error('front door failed to start');
        const running = action === 'stop' ? null : state;
        if (json) console.log(JSON.stringify({ frontDoor: running }));
        else
          console.log(
            running
              ? `front door running (process ${running.pid}, port ${running.port})`
              : 'front door stopped'
          );
        break;
      }
      const r = await startFrontDoor();
      if (r.already) {
        console.log(
          `front door already running (process ${r.already.pid}, port ${r.already.port})`
        );
        break;
      }
      const where = r.port === 80 ? 'http://<app>.localhost' : `http://<app>.localhost:${r.port}`;
      console.log(`front door on 127.0.0.1:${r.port}: open ${where}`);
      const stop = () => r.close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      break;
    }
    case 'list': {
      const apps = await listLive({ health: rest.includes('--health') });
      const rows = apps.map((e) => ({ ...e, open: addressFor(e).url }));
      if (json) {
        console.log(
          JSON.stringify({ dir: registryDir(), frontDoor: frontDoorState(), apps: rows }, null, 2)
        );
        break;
      }
      const fd = frontDoorState();
      console.log(
        fd
          ? `front door: port ${fd.port} (process ${fd.pid})`
          : 'front door: not running (apps open at their direct address)'
      );
      if (!rows.length) console.log('no running apps');
      for (const r of rows) console.log(`${r.name}\t${r.open}\t${r.url}\t${r.version ?? ''}`);
      break;
    }
    case 'prune': {
      const removed = prune();
      console.log(removed.length ? `removed: ${removed.join(', ')}` : 'nothing to remove');
      break;
    }
    case 'tailnet':
      await tailnetCommand(rest);
      break;
    default:
      console.error(
        'usage: local-names front-door [start|stop|status] | list [--json] [--health] | prune | tailnet ...'
      );
      process.exit(2);
  }
}
