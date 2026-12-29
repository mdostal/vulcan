// The design tokens, made from the brand. brand-system.yaml → tokens.json → tokens.css, and a check that they agree.
//   node tools/brand-kit/tokens.mjs           writes .pHive/brand/tokens.json and every css file below
//   node tools/brand-kit/tokens.mjs --check   changes nothing; fails if a file differs, a pair falls below its
//                                              limit, a role lacks a light or a dark value, or motion.yaml is incomplete
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const brandDir = path.join(root, '.pHive/brand');
export const files = {
  brand: path.join(brandDir, 'brand-system.yaml'),
  motion: path.join(brandDir, 'motion.yaml'),
  tokens: path.join(brandDir, 'tokens.json'),
  css: [path.join(root, 'web/src/tokens.css'), path.join(root, 'docs/stylesheets/tokens.css')]
};

/** WCAG 2 relative luminance of #RRGGBB. */
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio, rounded down to two decimals as brand-system.yaml writes it. */
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return Math.floor(((hi + 0.05) / (lo + 0.05)) * 100 + 1e-9) / 100;
}

const kebab = (s) => s.replace(/_/g, '-');

/** tokens.json from the brand: only what a screen needs, in a fixed order. */
export function tokensFrom(brand, motion) {
  const { light, dark, rules, ...rest } = brand.colors;
  const named = Object.fromEntries(
    Object.entries(rest).map(([k, v]) => [k, { name: v.name, hex: v.hex }])
  );
  const t = brand.typography;
  return {
    source: '.pHive/brand/brand-system.yaml',
    made_by: 'node tools/brand-kit/tokens.mjs',
    named,
    light,
    dark,
    pairs: brand.contrast.map(({ ground, use, needs }) => ({ ground, use, needs })),
    font: {
      heading: `'${t.heading_font}', ${t.fallbacks.heading}`,
      body: `'${t.body_font}', ${t.fallbacks.body}`,
      mono: `'${t.mono_font}', ${t.fallbacks.mono}`
    },
    size: t.scale,
    weight: Object.fromEntries(t.weights.map((w) => [w.name.toLowerCase(), w.weight])),
    line_height: t.line_height,
    space: brand.spacing.scale,
    radius: brand.radius,
    focus: { width: 3, offset: 2 },
    touch_target: 44,
    motion: { easing: motion?.easing ?? {}, duration: motion?.durations_ms ?? {}, rise: 8 }
  };
}

/** The css made from tokens.json. Light by default, dark when the system asks or data-theme="dark" is set.
 *  The docs site's Material theme switches with its own toggle, data-md-color-scheme, so that is followed too. */
export function cssFrom(tokens) {
  const roles = (theme, indent) =>
    Object.entries(theme)
      .map(([k, v]) => `${indent}--v-${kebab(k)}: ${v};`)
      .join('\n');
  const list = (prefix, values, unit = 'px') =>
    values.map((v, i) => `  --v-${prefix}-${i + 1}: ${v}${unit};`);
  const shared = [
    ...Object.entries(tokens.font).map(([k, v]) => `  --v-font-${k}: ${v};`),
    ...list('size', tokens.size),
    ...Object.entries(tokens.weight).map(([k, v]) => `  --v-weight-${k}: ${v};`),
    ...Object.entries(tokens.line_height).map(([k, v]) => `  --v-line-${k}: ${v};`),
    ...list('space', tokens.space),
    ...Object.entries(tokens.radius).map(([k, v]) => `  --v-radius-${k}: ${v}px;`),
    `  --v-focus-width: ${tokens.focus.width}px;`,
    `  --v-focus-offset: ${tokens.focus.offset}px;`,
    `  --v-touch-target: ${tokens.touch_target}px;`,
    ...Object.entries(tokens.motion.easing).map(([k, v]) => `  --v-ease-${k}: ${v};`),
    ...Object.entries(tokens.motion.duration).map(([k, v]) => `  --v-duration-${k}: ${v}ms;`),
    `  --v-rise: ${tokens.motion.rise}px;`
  ].join('\n');
  return `/* Made by node tools/brand-kit/tokens.mjs from .pHive/brand/tokens.json. Do not edit: scripts/verify fails if it differs. */
:root {
  color-scheme: light dark;
${roles(tokens.light, '  ')}
${shared}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
${roles(tokens.dark, '    ')}
  }
}

:root[data-theme='dark'],
[data-md-color-scheme='slate'] {
  color-scheme: dark;
${roles(tokens.dark, '  ')}
}

:root[data-theme='light'] {
  color-scheme: light;
}

[data-md-color-scheme='default'] {
  color-scheme: light;
${roles(tokens.light, '  ')}
}

/* Less motion: nothing travels, fades stay short. See .pHive/brand/motion.yaml. */
@media (prefers-reduced-motion: reduce) {
  :root {
    --v-rise: 0px;
    --v-duration-base: ${tokens.motion.duration.quick ?? 0}ms;
    --v-duration-slow: ${tokens.motion.duration.quick ?? 0}ms;
  }
}
`;
}

/** What is wrong with the brand and motion, as sentences. Empty when all is well. */
export function problems(brand, motion) {
  const out = [];
  const { light, dark } = brand.colors;
  for (const k of Object.keys(light))
    if (!(k in dark)) out.push(`role ${k} has a light value and no dark one`);
  for (const k of Object.keys(dark))
    if (!(k in light)) out.push(`role ${k} has a dark value and no light one`);
  for (const [theme, roles] of Object.entries({ light, dark }))
    for (const [k, v] of Object.entries(roles))
      if (!/^#[0-9A-Fa-f]{6}$/.test(v)) out.push(`${theme}.${k} is not #RRGGBB: ${v}`);
  for (const p of brand.contrast) {
    const limit = p.needs === 3 ? 3 : 4.5;
    if (p.needs < limit) out.push(`${p.ground}/${p.use} needs only ${p.needs}`);
    for (const [theme, roles] of Object.entries({ light, dark })) {
      if (!roles[p.ground] || !roles[p.use]) {
        out.push(`${p.ground}/${p.use}: no such role in ${theme}`);
        continue;
      }
      const ratio = contrast(roles[p.ground], roles[p.use]);
      if (ratio < p.needs)
        out.push(`${theme}: ${p.use} on ${p.ground} is ${ratio} to 1, needs ${p.needs}`);
      if (p[theme] !== ratio)
        out.push(`${theme}: ${p.use} on ${p.ground} is written ${p[theme]}, measures ${ratio}`);
    }
  }
  if (!motion) out.push('motion.yaml is missing');
  else
    for (const [k, m] of Object.entries(motion.movements ?? {}))
      for (const field of ['trigger', 'duration_ms', 'means', 'reduced'])
        if (m?.[field] === undefined || m[field] === '') out.push(`motion ${k} has no ${field}`);
  return out;
}

function main() {
  const brand = yaml.load(fs.readFileSync(files.brand, 'utf8'));
  const motion = fs.existsSync(files.motion)
    ? yaml.load(fs.readFileSync(files.motion, 'utf8'))
    : null;
  const tokens = tokensFrom(brand, motion);
  const json = `${JSON.stringify(tokens, null, 2)}\n`;
  const css = cssFrom(tokens);
  const out = problems(brand, motion);
  const check = process.argv.includes('--check');
  for (const [file, want] of [[files.tokens, json], ...files.css.map((f) => [f, css])]) {
    const rel = path.relative(root, file);
    if (!check) fs.writeFileSync(file, want);
    else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== want)
      out.push(`${rel} differs from what tokens.mjs makes; run node tools/brand-kit/tokens.mjs`);
  }
  if (check && fs.existsSync(files.tokens) && fs.readFileSync(files.tokens, 'utf8') === json) {
    // The css must also agree with the tokens.json on disk, not only with the brand.
    const fromDisk = cssFrom(JSON.parse(fs.readFileSync(files.tokens, 'utf8')));
    if (fromDisk !== css) out.push('tokens.css differs from tokens.json');
  }
  for (const p of out) console.error(`brand: ${p}`);
  if (out.length) process.exit(1);
  console.log(`brand: ${brand.contrast.length} pairs pass in light and dark; tokens and css agree`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
