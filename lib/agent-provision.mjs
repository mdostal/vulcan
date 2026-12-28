// `vulcan agents provision` (PANT-3797, vulcan#16): create the Multica agent
// records a workspace is missing, one per god that pantheon.gods.yaml maps
// to a `multica_agent`.
//
// A fresh workspace (`multica setup self-host` + a new workspace) has online
// runtimes but zero agents, so no ticket can be dispatched. pantheon-v2's
// install/stages/40-multica.sh only REPORTS the god->agent map ("Provisioning
// missing agents = Vulcan's job."); this is the same reconcile with real
// creation. Every agent is created the way create-dispatch-agent creates one
// (PANT-3788): open to the workspace, with a model, and read back before it
// counts as created.
import fs from 'node:fs';
import path from 'node:path';
import { readGodsYaml } from './gods-yaml.mjs';
import {
  dispatchAgentProblems,
  GODS_YAML_RELPATH,
  pantheonV2CheckoutPath,
  RUNTIME_ID_ENV
} from './provision.mjs';
import {
  assertMulticaProfile,
  profileArgs,
  resolveWorkspaceId,
  workspaceIdArgs
} from './multica-workspace.mjs';

export const AGENT_MODEL_ENV = 'VULCAN_AGENT_MODEL';
export const AGENT_PROVIDER_ENV = 'VULCAN_AGENT_PROVIDER';
// The runtime provider preferred when several runtimes are online and none
// was named. Models like claude-opus-5-5 only run on a claude runtime.
export const DEFAULT_AGENT_PROVIDER = 'claude';

const cliError = (r, fallback) => (r.stderr || r.stdout || fallback).trim().slice(0, 300);

function parseRows(stdout, key) {
  const parsed = JSON.parse(String(stdout || '').trim() || '[]');
  return Array.isArray(parsed) ? parsed : parsed?.[key] || parsed?.items || [];
}

/** The god -> agent pairs pantheon.gods.yaml maps (multica_agent set, not
 * null). Two gods naming one agent yield it once, under the first god. */
export function mappedAgents(godsYamlText) {
  const seen = new Set();
  const out = [];
  for (const g of readGodsYaml(godsYamlText).gods) {
    const agent = g && typeof g.multica_agent === 'string' ? g.multica_agent.trim() : '';
    if (!agent || seen.has(agent)) continue;
    seen.add(agent);
    out.push({
      god: String(g.name ?? ''),
      agent,
      repo: typeof g.repo === 'string' ? g.repo : null,
      role: typeof g.role === 'string' ? g.role.trim() : ''
    });
  }
  return out;
}

/**
 * Pick the runtime new agents bind to. Order: opts.runtimeId, then
 * VULCAN_RUNTIME_ID (both used as given), then the first online runtime of
 * the preferred provider (opts.provider, VULCAN_AGENT_PROVIDER, default
 * claude), then the first online runtime at all. Runtimes of another
 * workspace are skipped when workspaceId is known. Returns
 * { ok, id, name, source } or { ok: false, error }.
 */
export function pickRuntime(
  runtimes,
  { runtimeId, provider, env = process.env, workspaceId } = {}
) {
  const flag = typeof runtimeId === 'string' ? runtimeId.trim() : '';
  if (flag) return { ok: true, id: flag, name: undefined, source: 'flag' };
  const fromEnv = String(env?.[RUNTIME_ID_ENV] || '').trim();
  if (fromEnv) return { ok: true, id: fromEnv, name: undefined, source: 'env' };
  const online = (Array.isArray(runtimes) ? runtimes : []).filter(
    (r) =>
      r &&
      typeof r.id === 'string' &&
      r.status === 'online' &&
      (!workspaceId || !r.workspace_id || r.workspace_id === workspaceId)
  );
  const wanted = String(provider || env?.[AGENT_PROVIDER_ENV] || DEFAULT_AGENT_PROVIDER).trim();
  const hit = online.find((r) => r.provider === wanted) || online[0];
  if (!hit) {
    return {
      ok: false,
      error:
        `no online Multica runtime (\`multica runtime list\` shows none online` +
        `${workspaceId ? ` in workspace ${workspaceId}` : ''}). Start the agent daemon ` +
        `(\`multica daemon start\`), or pass --runtime-id <id> / set ${RUNTIME_ID_ENV}.`
    };
  }
  return {
    ok: true,
    id: hit.id,
    name: hit.name,
    source:
      hit.provider === wanted
        ? `online ${wanted} runtime`
        : `online runtime (no ${wanted} runtime online)`
  };
}

/** The description a provisioned agent carries. */
export function godAgentDescription({ god, repo, role }) {
  const head = `${god || 'Pantheon'} agent${repo ? ` for ${repo}` : ''}`;
  return role ? `${head}: ${role}` : `${head}.`;
}

/** The starting instructions a provisioned agent carries; the operator (or
 * create-dispatch-agent's reference-agent copy) can replace them. */
export function godAgentInstructions({ god, repo, agent }) {
  return (
    `You are the Multica agent "${agent}", working for the Pantheon god ${god || agent}` +
    `${repo ? ` (repo ${repo})` : ''}. Follow the repo's own CLAUDE.md and ` +
    `.claude/rules/pantheon-ways-of-working.md.`
  );
}

/**
 * Create every mapped agent the workspace lacks.
 *
 * opts: { godsYamlText, workspaceId, profile, runtimeId, provider, model,
 * env, dry }. Returns { ok, runtime, model, agents: [{ god, agent, status,
 * id?, detail }] } with status one of present | created | would-create |
 * failed, or { ok: false, error, agents: [] } when nothing could be tried.
 * ok is true only when every mapped agent is present or was created and
 * read back as one the router can start.
 */
export function provisionAgents(run, opts = {}) {
  const env = opts.env || process.env;
  const { workspaceId, profile, dry } = opts;
  const fail = (error) => ({ ok: false, error, agents: [] });

  let wanted;
  try {
    wanted = mappedAgents(opts.godsYamlText);
  } catch (e) {
    return fail(`pantheon.gods.yaml does not parse: ${e.message}`);
  }
  if (!wanted.length) return fail('pantheon.gods.yaml maps no god to a multica_agent');

  const list = run('multica', [
    'agent',
    'list',
    ...workspaceIdArgs(workspaceId),
    '--output',
    'json',
    ...profileArgs(profile)
  ]);
  if (list.code !== 0)
    return fail(`\`multica agent list\` failed: ${cliError(list, 'non-zero exit')}`);
  let existing;
  try {
    existing = parseRows(list.stdout, 'agents').filter(
      (a) => a && typeof a.name === 'string' && !a.archived_at
    );
  } catch {
    return fail('`multica agent list` returned invalid JSON');
  }
  const byName = new Map(existing.map((a) => [a.name, a]));

  const results = [];
  const missing = [];
  for (const w of wanted) {
    const have = byName.get(w.agent);
    if (have) {
      results.push({
        god: w.god,
        agent: w.agent,
        status: 'present',
        id: have.id,
        detail: 'already exists'
      });
    } else {
      missing.push(w);
    }
  }
  if (!missing.length) return { ok: true, agents: results };

  const model = String(opts.model || env[AGENT_MODEL_ENV] || '').trim();
  if (!model) {
    return {
      ok: false,
      error:
        `${missing.length} agent(s) to create (${missing.map((m) => m.agent).join(', ')}) but no model: ` +
        `pass --model <id> or set ${AGENT_MODEL_ENV} (e.g. claude-opus-5-5). An agent with no model ` +
        `is one the router cannot start.`,
      agents: results
    };
  }

  let runtimes = [];
  const needList =
    !String(opts.runtimeId || '').trim() && !String(env[RUNTIME_ID_ENV] || '').trim();
  if (needList) {
    const rl = run('multica', ['runtime', 'list', '--output', 'json', ...profileArgs(profile)]);
    if (rl.code !== 0)
      return {
        ok: false,
        error: `\`multica runtime list\` failed: ${cliError(rl, 'non-zero exit')}`,
        agents: results
      };
    try {
      runtimes = parseRows(rl.stdout, 'runtimes');
    } catch {
      return { ok: false, error: '`multica runtime list` returned invalid JSON', agents: results };
    }
  }
  const runtime = pickRuntime(runtimes, {
    runtimeId: opts.runtimeId,
    provider: opts.provider,
    env,
    workspaceId
  });
  if (!runtime.ok) return { ok: false, error: runtime.error, agents: results };
  const runtimeLabel = `${runtime.name ? `${runtime.name} ` : ''}${runtime.id} (${runtime.source})`;

  for (const w of missing) {
    if (dry) {
      results.push({
        god: w.god,
        agent: w.agent,
        status: 'would-create',
        detail: `would create on runtime ${runtimeLabel}, model ${model}, open to the workspace`
      });
      continue;
    }
    results.push({
      god: w.god,
      agent: w.agent,
      ...createOne(run, w, { workspaceId, profile, runtime, model })
    });
  }

  // Report in pantheon.gods.yaml order.
  const order = new Map(wanted.map((w, i) => [w.agent, i]));
  results.sort((a, b) => order.get(a.agent) - order.get(b.agent));
  return {
    ok: results.every(
      (r) => r.status === 'present' || r.status === 'created' || r.status === 'would-create'
    ),
    runtime: runtimeLabel,
    model,
    agents: results
  };
}

function createOne(run, w, { workspaceId, profile, runtime, model }) {
  const create = run('multica', [
    'agent',
    'create',
    ...workspaceIdArgs(workspaceId),
    '--name',
    w.agent,
    '--runtime-id',
    runtime.id,
    '--description',
    godAgentDescription(w),
    '--instructions',
    godAgentInstructions(w),
    '--permission-mode',
    'public_to',
    '--public-to-workspace',
    '--model',
    model,
    '--output',
    'json',
    ...profileArgs(profile)
  ]);
  if (create.code !== 0) {
    return {
      status: 'failed',
      detail: `\`multica agent create\` failed: ${cliError(create, 'non-zero exit')}`
    };
  }
  let id;
  try {
    const created = JSON.parse(String(create.stdout || '').trim());
    if (typeof created?.id === 'string' && created.id.trim()) id = created.id.trim();
  } catch {
    // no id in the output: found through the list below
  }
  if (!id) {
    const again = run('multica', [
      'agent',
      'list',
      ...workspaceIdArgs(workspaceId),
      '--output',
      'json',
      ...profileArgs(profile)
    ]);
    try {
      const row =
        again.code === 0 &&
        parseRows(again.stdout, 'agents').find((a) => a && a.name === w.agent && !a.archived_at);
      if (row && typeof row.id === 'string') id = row.id;
    } catch {
      // handled below
    }
  }
  if (!id) {
    return {
      status: 'failed',
      detail: `created ${w.agent}, but could not find its id to read it back (create returned none, \`multica agent list\` has no match)`
    };
  }
  // A step is ok only after the result was read back (PANT-3788).
  const got = run('multica', [
    'agent',
    'get',
    id,
    '--output',
    'json',
    ...workspaceIdArgs(workspaceId),
    ...profileArgs(profile)
  ]);
  let agent = null;
  try {
    agent = got.code === 0 ? JSON.parse(String(got.stdout || '').trim()) : null;
  } catch {
    agent = null;
  }
  const problems =
    got.code === 0
      ? dispatchAgentProblems(agent)
      : [`\`multica agent get ${id}\` failed: ${cliError(got, 'non-zero exit')}`];
  if (problems.length) {
    return {
      status: 'failed',
      id,
      detail:
        `created ${w.agent} (${id}), but the router cannot start it: ${problems.join('; ')}. Fix: ` +
        `\`multica agent update ${id} --permission-mode public_to --public-to-workspace --model ${model}\``
    };
  }
  return {
    status: 'created',
    id,
    detail: `created on runtime ${runtime.id}, model ${agent.model}, open to the workspace`
  };
}

/**
 * The CLI entry: find pantheon.gods.yaml (opts.godsYaml, else
 * <pantheon-v2 checkout>/pantheon.gods.yaml under opts.pantheonHome), check
 * the profile, resolve opts.workspace to an id, then provisionAgents().
 * Returns provisionAgents()'s report plus { gods_yaml }.
 */
export function runAgentsProvision(run, opts = {}) {
  let file = opts.godsYaml;
  if (!file && opts.pantheonHome) {
    file = path.join(pantheonV2CheckoutPath(opts.pantheonHome), GODS_YAML_RELPATH);
  }
  if (!file) {
    return {
      ok: false,
      error:
        'agents provision needs --gods-yaml <path> or --pantheon-home <path> (or VULCAN_PANTHEON_HOME)',
      agents: []
    };
  }
  if (!fs.existsSync(file))
    return { ok: false, error: `${file} not found`, gods_yaml: file, agents: [] };
  try {
    assertMulticaProfile(opts.profile, { multicaHome: opts.multicaHome });
  } catch (e) {
    return { ok: false, error: e.message, gods_yaml: file, agents: [] };
  }
  const ws = resolveWorkspaceId(run, opts.workspace, opts.profile);
  if (!ws.ok) return { ok: false, error: ws.error, gods_yaml: file, agents: [] };
  const rep = provisionAgents(run, {
    ...opts,
    godsYamlText: fs.readFileSync(file, 'utf8'),
    workspaceId: ws.id
  });
  return { gods_yaml: file, ...rep };
}
