// A throwaway multica config dir holding the named profiles, so tests that
// pass `profile: '<name>'` get past assertMulticaProfile() (PANT-1312)
// without depending on the host's real ~/.multica.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function mkMulticaHome(...profiles) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-multica-home-'));
  for (const p of profiles) {
    fs.mkdirSync(path.join(home, 'profiles', p), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', p, 'config.json'), '{}');
  }
  return home;
}
