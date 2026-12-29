// Measures CSS motion on each route: longest transition/animation, infinite animations, transforms in keyframes.
import { chromium } from 'playwright';
const base = process.argv[2] || 'http://127.0.0.1:5183';
const routes = ['/', '/settings', '/settings?edit=1', '/settings/differences', '/settings/setup', '/config', '/workspaces/example-studio', '/workspaces/example-studio/map'];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--disable-gpu'] });
const out = [];
try {
  for (const motion of ['no-preference', 'reduce']) for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ reducedMotion: motion, colorScheme: scheme, viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    for (const r of routes) {
      await page.goto(base + r, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      const m = await page.evaluate(() => {
        const ms = (s) => Math.max(0, ...s.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) : parseFloat(x) * 1000) || 0));
        let maxT = 0, maxA = 0, tEl = '', aEl = ''; const infinite = new Set();
        for (const el of document.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          const t = ms(cs.transitionDuration); if (t > maxT) { maxT = t; tEl = el.tagName.toLowerCase() + '.' + [...el.classList].join('.'); }
          if (cs.animationName !== 'none') { const a = ms(cs.animationDuration); if (a > maxA) { maxA = a; aEl = cs.animationName; } if (cs.animationIterationCount.includes('infinite')) infinite.add(cs.animationName); }
        }
        const running = document.getAnimations().filter((a) => a.playState === 'running').length;
        return { maxTransitionMs: maxT, tEl, maxAnimationMs: maxA, aEl, infinite: [...infinite], running };
      });
      out.push({ motion, scheme, route: r, ...m });
    }
    await ctx.close();
  }
} finally { await browser.close(); }
console.log(JSON.stringify(out, null, 1));
