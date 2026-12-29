// Import first in a test file that runs Vulcan code in-process: renders are
// appended to $VULCAN_HOME/rendered.jsonl (vs-05), never to the real ~/.vulcan.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.VULCAN_HOME) {
  process.env.VULCAN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-test-home-'));
}
