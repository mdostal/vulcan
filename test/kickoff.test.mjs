import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { readProfile, runKickoff, northStarQuestions } from '../lib/kickoff.mjs';

function makeCheckout() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-kickoff-'));
}

function writeProfile(local, profile) {
  const dir = path.join(local, '.pHive');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project-profile.yaml'), yaml.dump(profile));
}

function readWrittenProfile(local) {
  return yaml.load(fs.readFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'utf8'));
}

test('northStarQuestions is the fixed 4-question ordered list', () => {
  assert.deepEqual(
    northStarQuestions.map((q) => q.key),
    ['goal', 'audience', 'expected_scale', 'pain_points']
  );
  assert.equal(northStarQuestions[0].prompt, 'What is the overall goal of the product?');
});

test('readProfile throws a clear, specific error when no scaffold exists', () => {
  const local = makeCheckout();
  assert.throws(() => readProfile(local), (err) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /project-profile\.yaml/);
    assert.match(err.message, /provision|setup-vision/);
    assert.notEqual(err.code, 'ENOENT'); // not a raw fs error surfaced as-is
    return true;
  });
});

test('runKickoff throws the same clear error when no scaffold exists', async () => {
  const local = makeCheckout();
  await assert.rejects(
    runKickoff({ local, prompt: async () => 'never called' }),
    /provision|setup-vision/
  );
});

test('runKickoff prompts for all 4 fields in order on a fresh scaffold and writes answers back', async () => {
  const local = makeCheckout();
  writeProfile(local, {
    project_name: 'money-lab',
    type: 'greenfield',
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  });

  const calls = [];
  const answers = {
    goal: 'Help people budget',
    audience: 'Freelancers',
    expected_scale: '500',
    pain_points: 'Manual spreadsheets'
  };
  const prompt = async (question, currentValue) => {
    calls.push({ key: question.key, currentValue });
    return answers[question.key];
  };

  await runKickoff({ local, prompt });

  assert.deepEqual(
    calls.map((c) => c.key),
    ['goal', 'audience', 'expected_scale', 'pain_points']
  );
  // every field was still 'unknown' at prompt time
  assert.ok(calls.every((c) => c.currentValue === 'unknown'));

  const written = readWrittenProfile(local);
  assert.deepEqual(written.north_star, answers);
});

test('partially-answered profile: only the open fields are asked; the answered one is kept (PANT-3789)', async () => {
  const local = makeCheckout();
  writeProfile(local, {
    project_name: 'money-lab',
    type: 'greenfield',
    north_star: {
      goal: 'Help people budget',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  });

  const seenCurrentValues = {};
  const prompt = async (question, currentValue) => {
    seenCurrentValues[question.key] = currentValue;
    // "operator" chooses to keep the already-answered goal field unchanged,
    // and answers the rest.
    if (question.key === 'goal') return currentValue;
    if (question.key === 'audience') return 'Freelancers';
    if (question.key === 'expected_scale') return '500';
    return 'Manual spreadsheets';
  };

  await runKickoff({ local, prompt });

  // the already-answered field is never asked
  assert.equal('goal' in seenCurrentValues, false);
  // still invoked for the unknown ones
  assert.equal(seenCurrentValues.audience, 'unknown');
  assert.equal(seenCurrentValues.expected_scale, 'unknown');
  assert.equal(seenCurrentValues.pain_points, 'unknown');

  const written = readWrittenProfile(local);
  assert.equal(written.north_star.goal, 'Help people budget');
  assert.equal(written.north_star.audience, 'Freelancers');
  assert.equal(written.north_star.expected_scale, '500');
  assert.equal(written.north_star.pain_points, 'Manual spreadsheets');
});

test('runKickoff preserves other top-level fields untouched (full read-modify-write)', async () => {
  const local = makeCheckout();
  writeProfile(local, {
    project_name: 'money-lab',
    type: 'brownfield',
    extra_field: { nested: true, list: [1, 2, 3] },
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  });

  await runKickoff({
    local,
    prompt: async (question) => `answer-${question.key}`
  });

  const written = readWrittenProfile(local);
  assert.equal(written.project_name, 'money-lab');
  assert.equal(written.type, 'brownfield');
  assert.deepEqual(written.extra_field, { nested: true, list: [1, 2, 3] });
  assert.equal(written.north_star.goal, 'answer-goal');
});

test('runKickoff supports an injected readProfileFn for testing without real files', async () => {
  const fakeProfile = {
    project_name: 'fake-repo',
    type: 'greenfield',
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  };
  // point at a real temp dir so the write side still round-trips via fs
  const local = makeCheckout();
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });

  const readProfileFn = () => fakeProfile;
  const result = await runKickoff({
    local,
    prompt: async (question) => `answer-${question.key}`,
    readProfileFn
  });

  assert.equal(result.north_star.goal, 'answer-goal');
  const written = readWrittenProfile(local);
  assert.equal(written.project_name, 'fake-repo');
  assert.equal(written.north_star.audience, 'answer-audience');
});

test('runKickoff: a fully answered profile is not asked or rewritten (PANT-3789)', async () => {
  const local = makeCheckout();
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  const file = path.join(local, '.pHive', 'project-profile.yaml');
  const text =
    '# hand-written\nproject_name: twin\nnorth_star:\n  goal: Be a twin # why\n' +
    '  audience: One person\n  expected_scale: "1"\n  pain_points: Trust\n';
  fs.writeFileSync(file, text);
  let asked = 0;
  await runKickoff({ local, prompt: async () => (asked++, 'x') });
  assert.equal(asked, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('runKickoff: answers replace only their own lines; comments survive; --all re-asks', async () => {
  const local = makeCheckout();
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  const file = path.join(local, '.pHive', 'project-profile.yaml');
  fs.writeFileSync(
    file,
    '# Added by Vulcan kickoff\nproject_name: twin\nnorth_star:\n  goal: Be a twin\n' +
      '  audience: unknown # ask\n  expected_scale: unknown\n  pain_points: unknown\n'
  );
  await runKickoff({ local, prompt: async (q) => `a: ${q.key}` });
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /^# Added by Vulcan kickoff\n/);
  assert.match(after, /  goal: Be a twin\n/);
  assert.match(after, /  audience: "a: audience" # ask\n/);

  const seen = [];
  await runKickoff({ local, all: true, prompt: async (q, cur) => (seen.push(q.key), cur) });
  assert.deepEqual(seen, ['goal', 'audience', 'expected_scale', 'pain_points']);
  assert.equal(fs.readFileSync(file, 'utf8'), after, 'unchanged answers write nothing');
});
