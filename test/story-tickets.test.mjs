// PANT-3789 (vulcan#70): the repo's planned stories become Multica tickets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORY_METADATA_KEY, fileStoryTickets, orderStories } from '../lib/story-tickets.mjs';

const AGENT = '11111111-2222-3333-4444-555555555555';

/** A fake Multica that stores issues and answers issue list/create/metadata set. */
function fakeMultica({ failMetadata = false } = {}) {
  const issues = [];
  const calls = [];
  const flag = (args, name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'issue' && args[1] === 'list') {
      const [key, value] = flag(args, '--metadata').split(/=(.*)/s);
      const rows = issues.filter((i) => i.metadata[key] === value);
      return { code: 0, stdout: JSON.stringify({ has_more: false, issues: rows }), stderr: '' };
    }
    if (args[0] === 'issue' && args[1] === 'create') {
      const n = issues.length + 1;
      const issue = {
        id: `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
        identifier: `TW-${n}`,
        title: flag(args, '--title'),
        status: flag(args, '--status'),
        status_category: flag(args, '--status'),
        assignee_id: flag(args, '--assignee-id') || null,
        blocked_by: args.flatMap((a, i) => (a === '--blocked-by' ? [args[i + 1]] : [])),
        project_id: flag(args, '--project') || null,
        metadata: {}
      };
      issues.push(issue);
      return { code: 0, stdout: JSON.stringify(issue), stderr: '' };
    }
    if (args[0] === 'issue' && args[1] === 'metadata' && args[2] === 'set') {
      if (failMetadata) return { code: 1, stdout: '', stderr: 'boom' };
      const issue = issues.find((i) => i.id === args[3]);
      issue.metadata[flag(args, '--key')] = flag(args, '--value');
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  return { run, issues, calls };
}

const story = (id, status, depends_on = [], epic = 'first') => ({
  id,
  epic,
  title: `Story ${id}`,
  status,
  depends_on,
  description: `Do ${id}.`,
  acceptance_criteria: [`${id} works`],
  path: `.pHive/epics/${epic}/stories/${id}.yaml`
});

const EPICS = [
  {
    id: 'first',
    status: 'active',
    stories: [
      // Listed out of order on purpose: dependencies are filed first.
      story('tw-03', 'pending', ['tw-02']),
      story('tw-01', 'done'),
      story('tw-02', 'pending', ['tw-01']),
      story('tw-04', 'pending', ['tw-01'])
    ]
  },
  { id: 'later', status: 'draft', stories: [story('tw-09', 'pending', [], 'later')] }
];

test('orderStories puts dependencies first and reports cycles', () => {
  const { ordered, cycles } = orderStories(EPICS[0].stories);
  assert.deepEqual(
    ordered.map((s) => s.id),
    ['tw-01', 'tw-02', 'tw-03', 'tw-04']
  );
  assert.deepEqual(cycles, []);
  const loop = orderStories([story('a', 'pending', ['b']), story('b', 'pending', ['a'])]);
  assert.equal(loop.cycles.length, 1);
  assert.equal(loop.ordered.length, 2);
});

test('fileStoryTickets: tickets with dependencies; the first ready story goes to the build agent', () => {
  const m = fakeMultica();
  const r = fileStoryTickets(m.run, {
    repo: 'twin',
    slug: 'acme/twin',
    epics: EPICS,
    projectId: 'proj-1',
    workspaceId: 'ws-1',
    profile: 'p',
    agentId: AGENT,
    agentName: 'twin-build'
  });
  assert.equal(r.ok, true, r.error);
  // done story and draft epic get no ticket
  assert.deepEqual(
    r.created.map((c) => [c.story, c.status]),
    [
      ['tw-02', 'todo'],
      ['tw-03', 'backlog'],
      ['tw-04', 'backlog']
    ]
  );
  assert.deepEqual(r.assigned, {
    story: 'tw-02',
    id: m.issues[0].id,
    identifier: 'TW-1',
    status: 'todo',
    agent: 'twin-build'
  });
  assert.equal(m.issues[0].assignee_id, AGENT);
  assert.equal(m.issues[1].assignee_id, null);
  assert.deepEqual(m.issues[1].blocked_by, [m.issues[0].id], 'tw-03 waits on tw-02');
  assert.deepEqual(m.issues[2].blocked_by, [], 'a done dependency blocks nothing');
  assert.equal(m.issues[2].assignee_id, null, 'only one story is assigned');
  assert.ok(m.issues.every((i) => i.project_id === 'proj-1'));
  assert.equal(m.issues[0].metadata[STORY_METADATA_KEY], 'twin/tw-02');
  assert.match(m.issues[0].title, /^\[first\] tw-02: Story tw-02$/);
  assert.ok(r.findings.some((f) => /epic later is a draft/.test(f.detail)));
  // Never forces past Multica's own duplicate guard.
  assert.ok(m.calls.every((c) => !c.includes('--allow-duplicate')));
  for (const c of m.calls) {
    assert.deepEqual(c.slice(c.indexOf('--workspace-id'), c.indexOf('--workspace-id') + 2), [
      '--workspace-id',
      'ws-1'
    ]);
    assert.deepEqual(c.slice(-2), ['--profile', 'p']);
  }

  // A second run changes nothing and makes no second ticket.
  const before = m.issues.length;
  const again = fileStoryTickets(m.run, {
    repo: 'twin',
    epics: EPICS,
    projectId: 'proj-1',
    agentId: AGENT,
    agentName: 'twin-build'
  });
  assert.equal(again.ok, true, again.error);
  assert.deepEqual(again.created, []);
  assert.equal(again.assigned, null);
  assert.equal(again.existing.length, 3);
  assert.equal(m.issues.length, before);
});

test('fileStoryTickets: a new story later joins with a blocker on its existing dependency ticket, the agent keeps its one', () => {
  const m = fakeMultica();
  fileStoryTickets(m.run, { repo: 'twin', epics: EPICS, agentId: AGENT });
  const grown = [
    { ...EPICS[0], stories: [...EPICS[0].stories, story('tw-05', 'pending', ['tw-01'])] }
  ];
  const r = fileStoryTickets(m.run, { repo: 'twin', epics: grown, agentId: AGENT });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(
    r.created.map((c) => [c.story, c.status]),
    [['tw-05', 'backlog']]
  );
  assert.equal(r.assigned, null, 'the build agent already has an open story ticket');
});

test('fileStoryTickets: no build agent is a finding; the ready story is filed unassigned', () => {
  const m = fakeMultica();
  const r = fileStoryTickets(m.run, { repo: 'twin', epics: EPICS });
  assert.equal(r.ok, true);
  assert.equal(r.assigned, null);
  assert.ok(m.issues.every((i) => i.assignee_id === null && i.status === 'backlog'));
  assert.ok(r.findings.some((f) => /no build agent \(twin-build\)/.test(f.detail)));
});

test('fileStoryTickets: a ticket it cannot tag stops the run instead of risking a duplicate', () => {
  const m = fakeMultica({ failMetadata: true });
  const r = fileStoryTickets(m.run, { repo: 'twin', epics: EPICS, agentId: AGENT });
  assert.equal(r.ok, false);
  assert.match(r.error, /could not tag it/);
  assert.equal(m.issues.length, 1);
});

test('fileStoryTickets: nothing to file without stories, and no multica call', () => {
  const m = fakeMultica();
  const r = fileStoryTickets(m.run, { repo: 'twin', epics: [] });
  assert.equal(r.ok, true);
  assert.equal(m.calls.length, 0);
});
