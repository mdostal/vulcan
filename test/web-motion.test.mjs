// PANT-4057: how the new settings states move (8-states.html, the polish
// audit's motion notes). jsdom applies no media queries, so the stylesheets
// are read as text: the Checking bar's fill eases with the brand tokens and
// stands still under reduced motion; the finished-check notice and the
// "Saved now" line fade with `in`, and not under reduced motion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const app = read('app.css');
const motion = read('motion.css');
const reduce = motion.slice(motion.indexOf('@media (prefers-reduced-motion: reduce)'));

test('the Checking bar eases its fill, and stands still under reduced motion', () => {
  assert.match(
    app,
    /progress::-webkit-progress-value \{[^}]*transition: inline-size var\(--v-duration-base\) var\(--v-ease-settle\)/
  );
  assert.match(reduce, /progress::-webkit-progress-value \{ transition: none; \}/);
});

test('the notice and the Saved now line fade with `in`, and not under reduced motion', () => {
  assert.match(app, /\.notice \{[^}]*animation: in var\(--v-duration-quick\) var\(--v-ease-settle\)/);
  assert.match(app, /\.saved-now \{[^}]*animation: in var\(--v-duration-quick\) var\(--v-ease-settle\)/);
  assert.match(reduce, /\.notice, \.saved-now,[^{]*\{ animation: none; \}/);
  assert.doesNotMatch(app, /\.notice \{[^}]*animation: slide/);
});
