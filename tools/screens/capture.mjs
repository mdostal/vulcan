#!/usr/bin/env node
// tools/screens/capture.mjs (PANT-3965, vs-20): picture every screen of the
// running app in light and dark, at 1200 and 390 wide, the same four
// renditions the drawings in .pHive/design/app-look/ have.
//
//   node tools/screens/capture.mjs --base http://127.0.0.1:5183 --out <dir> [--only name,name] [--set main|first-run]
//
// Needs Playwright (`npm i --no-save playwright` and `npx playwright install
// chromium`); Vulcan itself does not depend on it. Chromium runs with
// --disable-gpu, one page at a time. Start tools/screens/sandbox.mjs and the
// web app (VULCAN_API_TARGET=http://127.0.0.1:4210 npm --prefix web run dev)
// first. `--set first-run` pictures the screens a sandbox started with
// --no-owner-file shows.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const base = arg('--base', 'http://127.0.0.1:5183').replace(/\/$/, '');
const out = path.resolve(arg('--out', 'screens'));
const only = (arg('--only', '') || '').split(',').filter(Boolean);
const setName = arg('--set', 'main');

const waitText = (text) => async (page) => page.getByText(text, { exact: false }).first().waitFor({ timeout: 15000 });
// The settings rack (PANT-4054) repeats each layer's title in a cell that is
// hidden at 390 wide, so wait for the row's heading instead.
const waitHeading = (name) => async (page) => page.getByRole('heading', { name }).first().waitFor({ timeout: 15000 });

/** One picture: a route, what to wait for, and optional steps before it. */
export const SHOTS = {
  main: [
    { name: '1-settings', path: '/settings', ready: waitHeading('Way of working') },
    { name: '3-differences', path: '/settings/differences', ready: waitText('example/shop') },
    { name: '4-workspaces', path: '/', ready: waitText('Example studio') },
    { name: '5-workspace', path: '/workspaces/example-studio', ready: waitText('example/shop') },
    { name: '6-map', path: '/workspaces/example-studio/map', ready: waitText('example/shop') },
    { name: '7-config', path: '/config', ready: async (page) => page.getByLabel(/default methodology/i).waitFor({ timeout: 15000 }) },
    {
      name: '1b-settings-edit',
      path: '/settings',
      ready: waitHeading('Way of working'),
      steps: async (page) => {
        await page.getByRole('button', { name: /edit/i }).first().click();
        await page.waitForTimeout(600);
      }
    }
  ],
  'first-run': [
    { name: '8-settings-no-file', path: '/settings', ready: waitText('settings') },
    {
      name: '2-setup',
      path: '/settings/setup',
      ready: waitText('Ours'),
      steps: async (page) => {
        await page.getByText('Compare the two sets').click();
        await page.waitForTimeout(300);
      }
    },
    {
      name: '2c-setup-review',
      path: '/settings/setup',
      ready: waitText('Ours'),
      steps: async (page) => {
        await page.getByRole('button', { name: /^Review all/ }).click();
        await page.waitForTimeout(600);
      }
    },
    {
      name: '2b-setup-step',
      path: '/settings/setup',
      ready: waitText('Ours'),
      steps: async (page) => {
        await page.locator('form button[type="submit"]').first().click();
        await page.waitForTimeout(600);
      }
    }
  ]
};

const RENDITIONS = [
  { suffix: 'light', width: 1200, height: 900, scheme: 'light' },
  { suffix: 'dark', width: 1200, height: 900, scheme: 'dark' },
  { suffix: 'phone-light', width: 390, height: 844, scheme: 'light' },
  { suffix: 'phone-dark', width: 390, height: 844, scheme: 'dark' }
];

async function main() {
  fs.mkdirSync(out, { recursive: true });
  // CHROMIUM_PATH points at another Chromium build when Playwright's own is not installed.
  const browser = await chromium.launch({ args: ['--disable-gpu'], executablePath: process.env.CHROMIUM_PATH || undefined });
  const written = [];
  try {
    for (const shot of SHOTS[setName]) {
      if (only.length && !only.includes(shot.name)) continue;
      for (const r of RENDITIONS) {
        const context = await browser.newContext({
          viewport: { width: r.width, height: r.height },
          colorScheme: r.scheme,
          deviceScaleFactor: 1
        });
        const page = await context.newPage();
        try {
          await page.goto(base + shot.path, { waitUntil: 'networkidle' });
          await shot.ready(page);
          if (shot.steps) await shot.steps(page);
          await page.waitForTimeout(400);
          const file = path.join(out, `${shot.name}-${r.suffix}.png`);
          await page.screenshot({ path: file, fullPage: true });
          written.push(file);
        } catch (err) {
          console.error(`${shot.name}-${r.suffix}: ${err.message.split('\n')[0]}`);
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
  for (const f of written) console.log(path.relative(process.cwd(), f));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
