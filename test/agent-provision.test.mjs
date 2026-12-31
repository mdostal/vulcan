import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  mappedAgents,
  pickRuntime,
  provisionAgents,
  runAgentsProvision,
  godAgentDescription
} from '../lib/agent-provision.mjs';
import { mkMulticaHome } from './helpers/multica-home.mjs';

// PANT-3797: the shape of pantheon-v2's pantheon.gods.yaml multica_agent map.
const GODS_YAML = `gods:
  - name: consus
    repo: mdostal/consus
    role: Decisions and escalations
    multica_agent: consus-dev
  - name: heimdall
    repo: mdostal/heimdall
    role: Watches the fleet
    multica_agent: heimdall-dev
  - name: janus
    repo: mdostal/janus
    multica_agent: null
  - name: auriga
    repo: mdostal/auriga
    role: Routing and dispatch
    multica_agent: auriga-dev
`;

// Real `multica runtime list --output json` rows (fields trimmed).
const RUNTIMES = [
  {
    id: 'rt-codex',
    name: 'Codex (host)',
    provider: 'codex',
    status: 'online',
    workspace_id: 'ws-1'
  },
  {
    id: 'rt-claude',
    name: 'Claude (host)',
    provider: 'claude',
    status: 'online',
    workspace_id: 'ws-1'
  },
  {
    id: 'rt-off',
    name: 'Claude (old)',
    provider: 'claude',
    status: 'offline',
    workspace_id: 'ws-1'
  }
];

const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

/** A fake multica: `agent list` from `agents`, `runtime list` from
 * `runtimes`, and `agent create`/`agent get` that store and read back what
 * the create argv asked for (`store` can alter what is stored). */
function fakeMultica({ agents = [], runtimes = RUNTIMES, store = (a) => a, failCreate } = {}) {
  const calls = [];
  const live = [...agents];
  let n = 0;
  const run = (cmd, args = []) => {
    calls.push({ cmd, args });
    const [noun, verb] = args;
    if (noun === 'agent' && verb === 'list')
      return { code: 0, stdout: JSON.stringify(live), stderr: '' };
    if (noun === 'runtime' && verb === 'list')
      return { code: 0, stdout: JSON.stringify(runtimes), stderr: '' };
    if (noun === 'workspace' && verb === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'ws-1', slug: 'pantheon', name: 'Pantheon' }]),
        stderr: ''
      };
    }
    if (noun === 'agent' && verb === 'create') {
      if (failCreate === flag(args, '--name')) return { code: 1, stdout: '', stderr: 'name taken' };
      const mode = flag(args, '--permission-mode') || 'private';
      const agent = store({
        id: `agent-${++n}`,
        name: flag(args, '--name'),
        model: flag(args, '--model') || '',
        runtime_id: flag(args, '--runtime-id'),
        permission_mode: mode,
        invocation_targets: args.includes('--public-to-workspace')
          ? [{ target_type: 'workspace', target_id: 'ws-1' }]
          : [],
        archived_at: null
      });
      live.push(agent);
      return { code: 0, stdout: JSON.stringify(agent), stderr: '' };
    }
    if (noun === 'agent' && verb === 'get') {
      const a = live.find((x) => x.id === args[2]);
      return a
        ? { code: 0, stdout: JSON.stringify(a), stderr: '' }
        : { code: 1, stdout: '', stderr: 'not found' };
    }
    throw new Error(`unexpected multica ${args.join(' ')}`);
  };
  return { run, calls, live };
}

const creates = (calls) => calls.filter((c) => c.args[0] === 'agent' && c.args[1] === 'create');

test('mappedAgents: only gods with a multica_agent, in file order, once each', () => {
  assert.deepEqual(
    mappedAgents(GODS_YAML).map((m) => [m.god, m.agent]),
    [
      ['consus', 'consus-dev'],
      ['heimdall', 'heimdall-dev'],
      ['auriga', 'auriga-dev']
    ]
  );
  assert.deepEqual(
    mappedAgents('gods:\n  - name: a\n    multica_agent: x\n  - name: b\n    multica_agent: x\n')
      .length,
    1
  );
  assert.deepEqual(mappedAgents(''), []);
});

test('pickRuntime: flag, env, then an online runtime of the preferred provider', () => {
  assert.equal(
    pickRuntime(RUNTIMES, { runtimeId: 'rt-flag', env: { VULCAN_RUNTIME_ID: 'rt-env' } }).id,
    'rt-flag'
  );
  assert.equal(pickRuntime(RUNTIMES, { env: { VULCAN_RUNTIME_ID: 'rt-env' } }).id, 'rt-env');
  assert.equal(pickRuntime(RUNTIMES, { env: {} }).id, 'rt-claude');
  assert.equal(pickRuntime(RUNTIMES, { env: {}, provider: 'codex' }).id, 'rt-codex');
  assert.equal(pickRuntime(RUNTIMES, { env: { VULCAN_AGENT_PROVIDER: 'codex' } }).id, 'rt-codex');
  // No runtime of the wanted provider: any online one, and the source says so.
  const fallback = pickRuntime([RUNTIMES[0]], { env: {} });
  assert.equal(fallback.id, 'rt-codex');
  assert.match(fallback.source, /no claude runtime online/);
  // Offline and other-workspace runtimes never count.
  assert.equal(pickRuntime([RUNTIMES[2]], { env: {} }).ok, false);
  assert.equal(pickRuntime(RUNTIMES, { env: {}, workspaceId: 'ws-2' }).ok, false);
  assert.match(pickRuntime([], { env: {} }).error, /no online Multica runtime/);
});

test('provisionAgents: a fresh workspace (no agents) gets every mapped agent, open and with a model', () => {
  const fake = fakeMultica();
  const rep = provisionAgents(fake.run, {
    godsYamlText: GODS_YAML,
    model: 'claude-opus-5-5',
    env: {},
    workspaceId: 'ws-1'
  });
  assert.equal(rep.ok, true, JSON.stringify(rep));
  assert.deepEqual(
    rep.agents.map((a) => [a.agent, a.status]),
    [
      ['consus-dev', 'created'],
      ['heimdall-dev', 'created'],
      ['auriga-dev', 'created']
    ]
  );
  const made = creates(fake.calls);
  assert.equal(made.length, 3);
  for (const c of made) {
    assert.equal(flag(c.args, '--runtime-id'), 'rt-claude');
    assert.equal(flag(c.args, '--model'), 'claude-opus-5-5');
    assert.equal(flag(c.args, '--permission-mode'), 'public_to');
    assert.ok(c.args.includes('--public-to-workspace'));
    assert.equal(flag(c.args, '--workspace-id'), 'ws-1');
  }
  assert.equal(
    flag(made[0].args, '--description'),
    godAgentDescription(mappedAgents(GODS_YAML)[0])
  );
  assert.match(flag(made[0].args, '--description'), /Decisions and escalations/);
  // Each one was read back.
  assert.equal(fake.calls.filter((c) => c.args[0] === 'agent' && c.args[1] === 'get').length, 3);
});

test('provisionAgents: existing agents are reported and left alone; a rerun creates nothing', () => {
  const fake = fakeMultica({ agents: [{ id: 'a-consus', name: 'consus-dev', archived_at: null }] });
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, model: 'm', env: {} });
  assert.equal(rep.ok, true);
  assert.deepEqual(
    rep.agents.map((a) => [a.agent, a.status]),
    [
      ['consus-dev', 'present'],
      ['heimdall-dev', 'created'],
      ['auriga-dev', 'created']
    ]
  );
  assert.deepEqual(
    creates(fake.calls).map((c) => flag(c.args, '--name')),
    ['heimdall-dev', 'auriga-dev']
  );

  const again = provisionAgents(fake.run, { godsYamlText: GODS_YAML, env: {} });
  assert.equal(again.ok, true);
  assert.ok(again.agents.every((a) => a.status === 'present'));
  assert.equal(creates(fake.calls).length, 2);
});

test('provisionAgents: an archived agent of the same name does not count as present', () => {
  const fake = fakeMultica({
    agents: [{ id: 'old', name: 'consus-dev', archived_at: '2026-01-01T00:00:00Z' }]
  });
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, model: 'm', env: {} });
  assert.equal(rep.agents[0].status, 'created');
});

test('provisionAgents: no model fails before any create, naming the fix', () => {
  const fake = fakeMultica();
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, env: {} });
  assert.equal(rep.ok, false);
  assert.match(rep.error, /--model <id> or set VULCAN_AGENT_MODEL/);
  assert.equal(creates(fake.calls).length, 0);
  // VULCAN_AGENT_MODEL is enough.
  assert.equal(
    provisionAgents(fake.run, { godsYamlText: GODS_YAML, env: { VULCAN_AGENT_MODEL: 'm' } }).ok,
    true
  );
});

test('provisionAgents: no online runtime fails before any create', () => {
  const fake = fakeMultica({ runtimes: [RUNTIMES[2]] });
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, model: 'm', env: {} });
  assert.equal(rep.ok, false);
  assert.match(rep.error, /no online Multica runtime/);
  assert.equal(creates(fake.calls).length, 0);
});

test('provisionAgents: --runtime-id skips the runtime list', () => {
  const fake = fakeMultica();
  const rep = provisionAgents(fake.run, {
    godsYamlText: GODS_YAML,
    model: 'm',
    runtimeId: 'rt-x',
    env: {}
  });
  assert.equal(rep.ok, true);
  assert.ok(!fake.calls.some((c) => c.args[0] === 'runtime'));
  assert.ok(creates(fake.calls).every((c) => flag(c.args, '--runtime-id') === 'rt-x'));
});

test('provisionAgents: --dry creates nothing and says what it would do', () => {
  const fake = fakeMultica();
  const rep = provisionAgents(fake.run, {
    godsYamlText: GODS_YAML,
    model: 'm',
    env: {},
    dry: true
  });
  assert.equal(rep.ok, true);
  assert.ok(rep.agents.every((a) => a.status === 'would-create'));
  assert.match(rep.agents[0].detail, /rt-claude/);
  assert.equal(creates(fake.calls).length, 0);
});

test('provisionAgents: created only once read back as startable', () => {
  // The server stored it private with no target (e.g. an older server).
  const fake = fakeMultica({
    store: (a) => ({ ...a, permission_mode: 'private', invocation_targets: [] })
  });
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, model: 'm', env: {} });
  assert.equal(rep.ok, false);
  assert.equal(rep.agents[0].status, 'failed');
  assert.match(rep.agents[0].detail, /router cannot start it: permission_mode is "private"/);
  assert.match(
    rep.agents[0].detail,
    /multica agent update agent-1 --permission-mode public_to --public-to-workspace --model m/
  );
});

test('provisionAgents: one failed create is reported, the rest still run', () => {
  const fake = fakeMultica({ failCreate: 'heimdall-dev' });
  const rep = provisionAgents(fake.run, { godsYamlText: GODS_YAML, model: 'm', env: {} });
  assert.equal(rep.ok, false);
  assert.deepEqual(
    rep.agents.map((a) => a.status),
    ['created', 'failed', 'created']
  );
  assert.match(rep.agents[1].detail, /name taken/);
});

test('provisionAgents: a registry with no mapping is not ok', () => {
  const rep = provisionAgents(fakeMultica().run, {
    godsYamlText: 'gods:\n  - name: a\n    multica_agent: null\n',
    env: {}
  });
  assert.equal(rep.ok, false);
  assert.match(rep.error, /maps no god to a multica_agent/);
});

test('runAgentsProvision: finds gods.yaml under --pantheon-home and resolves --workspace', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-agents-'));
  fs.mkdirSync(path.join(home, 'pantheon-v2', '.git'), { recursive: true });
  fs.writeFileSync(path.join(home, 'pantheon-v2', 'pantheon.gods.yaml'), GODS_YAML);
  const fake = fakeMultica();
  const rep = runAgentsProvision(fake.run, {
    pantheonHome: home,
    workspace: 'pantheon',
    profile: 'test',
    multicaHome: mkMulticaHome('test'),
    model: 'm',
    env: {}
  });
  assert.equal(rep.ok, true, JSON.stringify(rep));
  assert.equal(rep.gods_yaml, path.join(home, 'pantheon-v2', 'pantheon.gods.yaml'));
  assert.ok(
    creates(fake.calls).every(
      (c) => flag(c.args, '--workspace-id') === 'ws-1' && flag(c.args, '--profile') === 'test'
    )
  );
});

test('runAgentsProvision: missing inputs fail without calling multica', () => {
  const never = () => {
    throw new Error('multica must not be called');
  };
  assert.match(runAgentsProvision(never, {}).error, /--gods-yaml <path> or --pantheon-home/);
  assert.match(
    runAgentsProvision(never, { godsYaml: '/nonexistent/pantheon.gods.yaml' }).error,
    /not found/
  );
});
