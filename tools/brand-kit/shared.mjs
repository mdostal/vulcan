// What every step of the brand kit shares. Keys come in as the environment variable K, never as an argument.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

export const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((a) => a.match(/^--([\w-]+)(?:=(.*))?$/s))
    .filter(Boolean)
    .map((m) => [m[1], m[2] ?? true])
);

export function runDir() {
  if (!args.run || !fs.existsSync(path.join(args.run, 'brief.json')))
    throw new Error('--run=<folder with a brief.json> is needed; see README.md');
  return path.resolve(args.run);
}

export const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const writeJson = (f, v) => fs.writeFileSync(f, `${JSON.stringify(v, null, 1)}\n`);

/** plugin-hive's own logo functions, from its newest installed version, or HIVE_LIB. */
export async function hive() {
  const cache = path.join(os.homedir(), '.claude/plugins/cache/plugin-hive/plugin-hive');
  const newest = () =>
    fs
      .readdirSync(cache)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .at(-1);
  const lib = process.env.HIVE_LIB ?? path.join(cache, newest(), 'hive/lib');
  return import(path.join(lib, 'openai-image-mcp-server.js'));
}

/** Playwright is not a dependency of Vulcan: PLAYWRIGHT names a package.json that has it. */
export async function browser() {
  const from = process.env.PLAYWRIGHT;
  if (!from) throw new Error('PLAYWRIGHT=<a package.json that has playwright> is needed');
  return createRequire(from)('playwright').chromium.launch();
}

export async function postJson(url, headers, body, { tries = 4, timeout = 150_000 } = {}) {
  for (let t = 1; ; t++) {
    let status = 0;
    let text;
    try {
      const r = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(timeout),
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body)
      });
      status = r.status;
      text = await r.text();
      if (r.ok) return JSON.parse(text);
    } catch (e) {
      text = e.message;
    }
    const again = status === 0 || status === 429 || status >= 500;
    if (!again || t >= tries) throw new Error(`${status} ${String(text).slice(0, 300)}`);
    await new Promise((done) => setTimeout(done, 4000 * t));
  }
}

/** Random numbers that are the same on every run, so a sheet can be made again. */
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
}
