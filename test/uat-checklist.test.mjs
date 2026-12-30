// PANT-4474 (pantheon-v2#1102): "What may stop work" in the rule file, and the
// UAT checklist Vulcan scaffolds next to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderRules, rulePaths } from '../lib/rule-file.mjs';
import { loadShippedSet, mergeSettings } from '../lib/settings.mjs';
import {
  UAT_CHECKLIST_PATH,
  scaffoldUatChecklist,
  uatChecklistScaffold,
  wantsUatChecklist
} from '../lib/uat-checklist.mjs';

const noWay = () =>
  mergeSettings({
    base: loadShippedSet('ours').doc,
    owner: { schema_version: 1, base: 'ours', layers: { way_of_working: { not_chosen: true } } }
  });

test('the rule file says words never stop work and only decisions may', () => {
  const tpl = renderRules();
  assert.match(tpl, /^## \d+\. What may stop work$/m);
  assert.match(tpl, /Words never stop work; only real decisions may\./);
  assert.match(tpl, /\| *Never stops work *\| *May stop work *\|/);
  assert.match(tpl, /^\| What +\| Words, labels/m);
  assert.match(tpl, /^\| What the agent does +\| Decides, builds, ships/m);
  assert.match(tpl, /^\| When the owner looks \| At UAT/m);
  assert.match(tpl, /`docs\/uat-checklist\.md`/);
  assert.match(tpl, /"Needs review" alone is not a reason/);
  assert.match(tpl, /never an acceptance criterion/);
});

test('"When to escalate" points at the table and no longer lists its own reasons', () => {
  const tpl = renderRules();
  const line = tpl.split('\n').find((l) => l.includes('When to escalate'));
  assert.ok(line, 'escalate line present');
  assert.match(line, /"May stop work" column of "What may stop work"/);
  assert.doesNotMatch(line, /brand\/product direction/);
  // the section the line points at comes after it, and the numbering holds
  const headings = tpl.match(/^## \d+\. .*$/gm);
  assert.deepEqual(
    headings.map((h) => Number(h.split('.')[0].slice(3))),
    headings.map((_, i) => i + 1)
  );
  assert.ok(tpl.indexOf('What may stop work') > tpl.indexOf('When to escalate'));
});

test('the section goes when the way of working is not chosen', () => {
  assert.doesNotMatch(renderRules(noWay()), /What may stop work/);
  assert.equal(wantsUatChecklist(noWay()), false);
  assert.equal(wantsUatChecklist(), true);
});

test('the checklist scaffold names the rule file and has one column per point', () => {
  const text = uatChecklistScaffold();
  assert.match(text, /^# UAT checklist\n/);
  assert.ok(text.includes(rulePaths().rulePath));
  assert.match(text, /`open`, `approved`, `change wanted`/);
  assert.match(text, /^\| What to look at \| Where \| What was decided \| PR {2}\| State \|$/m);
  assert.ok(text.endsWith('\n'));
});

test('scaffoldUatChecklist writes only a missing file and never overwrites one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-uat-'));
  try {
    assert.deepEqual(scaffoldUatChecklist(dir), { created: [UAT_CHECKLIST_PATH] });
    const file = path.join(dir, UAT_CHECKLIST_PATH);
    assert.equal(fs.readFileSync(file, 'utf8'), uatChecklistScaffold());

    fs.writeFileSync(file, '# ours\n');
    assert.deepEqual(scaffoldUatChecklist(dir), { created: [] });
    assert.equal(fs.readFileSync(file, 'utf8'), '# ours\n');

    fs.writeFileSync(file, '');
    assert.deepEqual(scaffoldUatChecklist(dir), { created: [] }, 'an empty file is still theirs');
    assert.equal(fs.readFileSync(file, 'utf8'), '');

    fs.unlinkSync(file);
    const target = path.join(dir, 'missing');
    fs.symlinkSync(target, file);
    assert.deepEqual(scaffoldUatChecklist(dir), { created: [] });
    assert.equal(fs.existsSync(target), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scaffoldUatChecklist writes nothing when the way of working is not chosen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-uat-'));
  try {
    assert.deepEqual(scaffoldUatChecklist(dir, { settings: noWay() }), { created: [] });
    assert.equal(fs.existsSync(path.join(dir, UAT_CHECKLIST_PATH)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
