import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import yaml from 'js-yaml';
import { contrast, cssFrom, files, problems, tokensFrom } from '../tools/brand-kit/tokens.mjs';

const brand = () => yaml.load(fs.readFileSync(files.brand, 'utf8'));
const motion = () => yaml.load(fs.readFileSync(files.motion, 'utf8'));

test('contrast follows WCAG 2 and rounds down', () => {
  assert.equal(contrast('#000000', '#FFFFFF'), 21);
  assert.equal(contrast('#FFFFFF', '#FFFFFF'), 1);
  assert.equal(contrast('#C1440E', '#FFFFFF'), 5.12);
});

test('the brand as it stands has no problems', () => {
  assert.deepEqual(problems(brand(), motion()), []);
});

test('a role without a dark value is a problem', () => {
  const b = brand();
  delete b.colors.dark.soft;
  assert.ok(
    problems(b, motion()).some((p) => p.includes('role soft has a light value and no dark one'))
  );
});

test('a text pair below 4.5 to 1 is a problem', () => {
  const b = brand();
  b.colors.light.soft = '#9F9892';
  assert.ok(
    problems(b, motion()).some((p) => p.startsWith('light: soft on page is 2.24 to 1, needs 4.5'))
  );
});

test('an outline pair below 3 to 1 is a problem', () => {
  const b = brand();
  b.colors.dark.edge = '#3A424A';
  assert.ok(
    problems(b, motion()).some((p) => /^dark: edge on page is [\d.]+ to 1, needs 3$/.test(p))
  );
});

test('a written ratio that does not measure true is a problem', () => {
  const b = brand();
  b.contrast[0].light = 12;
  assert.ok(problems(b, motion()).some((p) => p.includes('is written 12')));
});

test('a movement without what happens with less motion is a problem', () => {
  const m = motion();
  delete m.movements.save.reduced;
  assert.ok(problems(brand(), m).includes('motion save has no reduced'));
});

test('the committed tokens and css are what tokens.mjs makes', () => {
  const tokens = tokensFrom(brand(), motion());
  assert.deepEqual(JSON.parse(fs.readFileSync(files.tokens, 'utf8')), tokens);
  for (const f of files.css) assert.equal(fs.readFileSync(f, 'utf8'), cssFrom(tokens));
});

test('the css has every role for light and dark', () => {
  const css = cssFrom(tokensFrom(brand(), motion()));
  // light in :root and for Material's default scheme, dark for the system, data-theme and Material's slate
  for (const k of Object.keys(brand().colors.light))
    assert.equal(css.split(`--v-${k.replace(/_/g, '-')}:`).length - 1, 4, k);
});
