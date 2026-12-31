import { readFileSync } from 'node:fs';
import { updateRollout } from '../lib/update-rollout.mjs';

const args = process.argv.slice(2);
if (args.length && !(args.length === 1 && args[0] === '--file')) {
  throw new Error('Usage: node bin/update-rollout.mjs [--file] < fleet.json');
}
console.log(updateRollout(JSON.parse(readFileSync(0, 'utf8')), { file: args.length === 1 }));
