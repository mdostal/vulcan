import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { auditDecision } from '../lib/decisions.mjs';

test('report approval criteria in stories and ticket markdown, including the original wording', () => {
  for (const text of [
    'The owner has said yes to the words',
    'Owner approves the label',
    'Sign-off on colours'
  ]) {
    assert.equal(
      auditDecision({ acceptance_criteria: [text] })[0].check,
      'approval-belongs-in-uat'
    );
    assert.equal(
      auditDecision({ description: '## Acceptance criteria\n- ' + text })[0].field,
      'acceptance_criteria'
    );
  }
});

test('report approval waits and missing or invented kinds independently', () => {
  const ticket = {
    identifier: 'T-1',
    status: 'blocked',
    blocked_reason: 'Waiting for copy approval'
  };
  for (const decision_kind of [undefined, 'review', 'copy']) {
    assert.deepEqual(
      auditDecision({ ...ticket, decision_kind }).map((f) => f.check),
      ['missing-or-invalid-decision-kind', 'approval-belongs-in-uat']
    );
  }
  assert.equal(auditDecision({ ...ticket, decision_kind: 'data' })[0].field, 'blocker');
});

test('allow architecture decisions and publishing decisions, and waived approvals', () => {
  assert.deepEqual(
    auditDecision({
      status: 'blocked',
      metadata: { decision_kind: 'architecture' },
      title: 'Which store should we use?'
    }),
    []
  );
  assert.deepEqual(
    auditDecision({
      status: 'blocked',
      description: 'decision_kind: public\nOwner approval to publish copy'
    }),
    []
  );
  assert.deepEqual(
    auditDecision({
      acceptance_criteria: ['No approval needed for copy', 'Label added to docs/uat-checklist.md']
    }),
    []
  );
});

test('ticket JSON via stdin produces an advisory report and exits successfully', () => {
  const result = execFileSync(process.execPath, ['bin/vulcan.mjs', 'check-decisions', '-'], {
    input: JSON.stringify([{ status: 'blocked', id: 1 }])
  });
  assert.deepEqual(JSON.parse(result), {
    checked: 1,
    findings: [
      {
        id: 1,
        check: 'missing-or-invalid-decision-kind',
        source: '-',
        field: 'status',
        text: 'blocked',
        fix: 'Name the decision and its decision_kind'
      }
    ]
  });
});

test('security, tests and outbound approval rules do not wait for wording', () => {
  for (const criterion of [
    'Security approval gate for public copy',
    'Tests must pass for the approved label',
    'Nothing leaves without the owner’s approval of the text',
    'A second approval sends the new text.'
  ]) {
    assert.deepEqual(auditDecision({ acceptance_criteria: [criterion] }), []);
  }
});

test('a test repo can change a word and record open UAT without stopping', async (t) => {
  const fs = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = fs.mkdtempSync(join(tmpdir(), 'decision-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const story = join(dir, 'save.yaml');
  fs.writeFileSync(story, 'id: S1\nacceptance_criteria:\n  - Owner approves the label\n');
  const run = () =>
    JSON.parse(execFileSync(process.execPath, ['bin/vulcan.mjs', 'check-decisions', dir]));
  const [finding] = run().findings;
  assert.equal(finding.line, 3);
  assert.equal(finding.fix, 'Move it to the UAT checklist');
  fs.mkdirSync(join(dir, 'docs'));
  fs.writeFileSync(join(dir, 'label.txt'), 'Save draft');
  fs.writeFileSync(
    join(dir, 'docs/uat-checklist.md'),
    '| Label | Editor | Save draft | #1 | open |\n'
  );
  fs.writeFileSync(
    story,
    'id: S1\nacceptance_criteria:\n  - Add the new label to the UAT checklist\n'
  );
  assert.deepEqual(run(), { checked: 1, findings: [] });
});
