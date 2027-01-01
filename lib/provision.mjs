// Vulcan — the Builder god's provisioning core.
//
// Pure, testable logic lives at the top (parse/plan). The side-effectful
// executor (probeState + provision) is at the bottom and funnels every mutation
// through an injectable `run` so it can be exercised without real git/gh/multica.
//
// The KEY outcome of a provision is a repo whose build stories actually land:
//   * a real GitHub repo exists (created if missing)
//   * it has a default branch (seeded if empty) so agent PRs have a base
//   * a local checkout exists at the canonical code root
//   * it is registered in the Multica workspace repo registry (target_repo works)
//   * it is recorded in the meta manifest (Dostal-Pantheon-Hive-v1/repos.yaml)
import { run as defaultRun, runHttp as defaultRunHttp } from './exec.mjs';
import {
  resolveWorkspaceId,
  workspaceIdArgs,
  profileArgs,
  resolveProfile,
  assertMulticaProfile
} from './multica-workspace.mjs';
import { dispatchAndDefer } from './dispatch.mjs';
import { CORE_API_ROUTES, coreApiUrl, redact, resolveCoreApiConfig } from './core-api.mjs';
import { readMetaEntry, writeMetaEntry, itemStatus } from './meta-manifest.mjs';
import {
  needsUiPlan,
  parseProfile,
  productStandardScaffold,
  readProductStandard,
  uiPlanTicket
} from './product-standard.mjs';
import { installedScaffold } from './installed.mjs';
import {
  readGodsYaml,
  findGodEntry,
  buildGodEntry,
  appendGodEntryText,
  addGateStepsText,
  validGateSteps,
  ROLE_PLACEHOLDER,
  DEFAULT_GATE_STEP,
  DEFAULT_GATE_SCRIPT
} from './gods-yaml.mjs';
import { wireWaysOfWorking } from './ways-of-working.mjs';
import { fileStoryTickets } from './story-tickets.mjs';
import { probeWorkingBranch } from './working-branch.mjs';
import {
  desiredBranchPolicy,
  legacyWorkingBranch,
  metaRepoName,
  placeValue,
  usesBranding,
  usesMnemosyne,
  usesMultica,
  usesPantheonGate
} from './layer-records.mjs';
import {
  findUntrackedIssues,
  importOpenIssues,
  installIssuesWebhook,
  probeIssuesWebhook,
  resolveWebhookUrl
} from './webhook.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { probeUpdateContract, scaffoldUpdateContract, guardStep } from './update-contract.mjs';
import os from 'node:os';
import yaml from 'js-yaml';
import { proposeSuiteMapFromDir } from './test-policy.mjs';
import {
  LOCAL_NAMES_SERVER_RELPATH,
  localNameForRepo,
  localNamesServerTemplate
} from './local-names/scaffold.mjs';

export const DEFAULT_CODE_ROOT = path.join(os.homedir(), 'code');
export const META_REPO_NAME = 'Dostal-Pantheon-Hive-v1';
export const DEFAULT_META_REPO = path.join(DEFAULT_CODE_ROOT, META_REPO_NAME);

/**
 * vs-09: the meta repo a run records into. An explicit path wins; null is
 * "off" (the CLI passes it when places.meta_repo is empty); otherwise the
 * default, unless the settings leave places.meta_repo empty.
 */
export function metaRepoFor(metaRepo, settings) {
  if (metaRepo === null) return null;
  if (metaRepo) return metaRepo;
  return metaRepoName(settings) ? DEFAULT_META_REPO : null;
}

export const WORKSPACES_FILE_NAME = 'workspaces.yaml';

/**
 * Resolve the code root (parent of every local checkout), the meta repo and
 * the workspaces manifest. Precedence: explicit value (CLI flag / buildServer
 * opt) > env var > default. The meta repo defaults to
 * `<codeRoot>/Dostal-Pantheon-Hive-v1`, so moving the code root moves it too
 * unless VULCAN_META_REPO / --meta-repo says otherwise; the workspaces file
 * likewise defaults to `<metaRepo>/workspaces.yaml` unless
 * VULCAN_WORKSPACES_FILE says otherwise.
 */
export function resolvePaths({ codeRoot, metaRepo, workspacesFile, env = process.env } = {}) {
  const root = path.resolve(codeRoot || env.VULCAN_CODE_ROOT || DEFAULT_CODE_ROOT);
  const meta = path.resolve(metaRepo || env.VULCAN_META_REPO || path.join(root, META_REPO_NAME));
  const workspaces = path.resolve(
    workspacesFile || env.VULCAN_WORKSPACES_FILE || path.join(meta, WORKSPACES_FILE_NAME)
  );
  return { codeRoot: root, metaRepo: meta, workspacesFile: workspaces };
}

// PANTHEON_REPOS_DIR convention: pantheon-v2 mounts a single shared repos
// directory into every containerized god (see this epic's research brief).
// By default this is `<pantheonHome>/pantheon-repos` — override the whole
// resolved directory via opts.pantheonReposDir for a pantheon-v2 checkout
// that puts its shared repos dir somewhere else. Gated strictly on
// opts.pantheonHome being set (see planProvision()/probeState() below):
// opts.pantheonReposDir alone, without --pantheon-home, does nothing — the
// single --pantheon-home flag is the one opt-in switch for this whole
// Pantheon-integration layer.
export const PANTHEON_REPOS_SUBDIR = 'pantheon-repos';

/** Where link-pantheon-repos expects/creates this repo's symlink. */
export function pantheonRepoLinkPath(repo, { pantheonHome, pantheonReposDir } = {}) {
  const reposDir = pantheonReposDir || path.join(pantheonHome, PANTHEON_REPOS_SUBDIR);
  return path.join(reposDir, repo);
}

// create-dispatch-agent's dispatch-agent naming convention: DOCUMENTED
// ASSUMPTION -- this epic's own research brief confirms the 7 real, live
// build/review Multica agents (auriga-build, consus-dev, etc.) as the only
// existing precedent in this codebase, and the primary *build* agent per god
// follows a `<repo>-build` shape. No other, stronger dispatch-agent naming
// convention exists anywhere else here, so `<repo>-build` is adopted as
// Vulcan's own fixed convention for the agent it creates. Unlike the
// *reference* agent (configurable via opts.referenceAgent), the new agent's
// own name is never itself configurable -- every repo Vulcan provisions gets
// exactly this shape, so probeState()'s idempotency check and the executor's
// create call always agree on the same name.
export function dispatchAgentName(repo) {
  return `${repo}-build`;
}

/** The Multica project title for a god repo: the god name with its first
 * letter upper-cased (`fama` -> `Fama`). PANT-2110: this mirrors pantheon-v2's
 * core/plugins/god-project-reconciler.ts (title = name.charAt(0).toUpperCase()
 * + name.slice(1), then reuse on p.title.toLowerCase() === title.toLowerCase())
 * so Vulcan and the reconciler always agree on the SAME project — both check
 * before they create (PANT-899 Q1, option c), which only works if both build
 * and match the same title. This helper is the single place that naming rule
 * lives; probeState()'s hasMulticaProject probe and the create-multica-project
 * executor step both go through it. */
export function multicaProjectTitle(repo) {
  const name = String(repo || '');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Parse `multica project list --output json` stdout into an array of project
 * entries. Never throws: unparsable/non-array JSON degrades to an empty list
 * (the caller treats that as "no live answer" and falls back to the
 * meta-manifest item-status map). Same tolerant shape as
 * lib/adapters/multica.mjs's parseProjectList(). */
export function parseMulticaProjectList(stdout = '') {
  try {
    const parsed = JSON.parse(String(stdout || '').trim());
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Find the existing Multica project whose TITLE equals multicaProjectTitle(repo)
 * ignoring case — whole-title equality only, never a substring of the raw
 * stdout (PANT-2110: the old normalizeSlug(stdout).includes(repo) probe matched
 * `fama` inside `fama-build`). Mirrors god-project-reconciler.ts's reuse rule,
 * including oldest-created_at-wins when several titles match. Returns the
 * matching entry or null. */
export function findMulticaProjectByTitle(projects, repo) {
  const wanted = multicaProjectTitle(repo).toLowerCase();
  if (!wanted) return null;
  const hits = (Array.isArray(projects) ? projects : []).filter(
    (p) => p && typeof p.title === 'string' && p.title.toLowerCase() === wanted
  );
  hits.sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return hits[0] ?? null;
}

// The real, existing reference agent this epic's docs point at (research
// brief Finding 4, design-discussion.md) -- confirmed live and already
// carrying the mandatory Mnemosyne recall/remember mandate this story exists
// to inherit automatically. Override via opts.referenceAgent for any other
// real reference agent.
export const DEFAULT_REFERENCE_AGENT = 'auriga-build';

// create-dispatch-agent's runtime: `multica agent create` requires
// --runtime-id. Resolution order (first hit wins): opts.runtimeId (the
// `--runtime-id` CLI flag), then the VULCAN_RUNTIME_ID env var, then the
// reference agent's own `runtime_id` from the `multica agent get` the step
// already runs. No match is a hard, actionable failure -- never an agent
// create call without --runtime-id.
export const RUNTIME_ID_ENV = 'VULCAN_RUNTIME_ID';

/** Pull a runtime id out of `multica agent get` stdout (real shape:
 * `runtime_id`), or undefined when the output isn't JSON / has none. */
export function extractReferenceRuntimeId(stdout = '') {
  try {
    const parsed = JSON.parse(String(stdout || '').trim());
    const id = parsed && (parsed.runtime_id ?? parsed.runtimeId);
    return typeof id === 'string' && id.trim() ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

// `multica agent get` takes an agent ID, never a name (PANT-1313: `multica
// agent get auriga-build` -> "Invalid request: invalid agent id"). A reference
// agent given by name is resolved through `multica agent list` first; a value
// already shaped like an id is used as-is.
const AGENT_ID_SHAPE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const cliError = (r, fallback) => (r.stderr || r.stdout || fallback).trim().slice(0, 300);

/** Resolve a reference agent (name or id) to its id. Returns { ok, id, name }
 * (name undefined when an id was given) or { ok: false, error }. Archived
 * agents are never a match; two live agents sharing the name is an error
 * rather than a guess. */
export function resolveReferenceAgentId(run, referenceAgent, { workspaceId, profile } = {}) {
  const wanted = String(referenceAgent || '').trim();
  if (AGENT_ID_SHAPE.test(wanted)) return { ok: true, id: wanted, name: undefined };
  const list = run('multica', [
    'agent',
    'list',
    ...workspaceIdArgs(workspaceId),
    '--output',
    'json',
    ...profileArgs(profile)
  ]);
  if (list.code !== 0) {
    return {
      ok: false,
      error:
        `\`multica agent list\` failed while resolving reference agent "${wanted}" to an id: ` +
        cliError(list, 'non-zero exit')
    };
  }
  let rows;
  try {
    const parsed = JSON.parse(String(list.stdout || '').trim() || '[]');
    rows = Array.isArray(parsed) ? parsed : parsed?.agents || parsed?.items || [];
  } catch {
    return {
      ok: false,
      error: `\`multica agent list\` returned invalid JSON while resolving reference agent "${wanted}"`
    };
  }
  const live = rows.filter(
    (a) => a && typeof a.name === 'string' && typeof a.id === 'string' && !a.archived_at
  );
  const matches = live.filter((a) => a.name === wanted);
  if (matches.length === 1) return { ok: true, id: matches[0].id, name: matches[0].name };
  if (matches.length > 1) {
    return {
      ok: false,
      error:
        `${matches.length} agents are named "${wanted}" (${matches.map((a) => a.id).join(', ')}); ` +
        `pass one id with --reference-agent <id>`
    };
  }
  const known = live.map((a) => a.name).sort();
  return {
    ok: false,
    error:
      `reference agent "${wanted}" not found in \`multica agent list\` ` +
      `(${known.length ? `agents: ${known.join(', ')}` : 'no agents listed'}); ` +
      `pass another with --reference-agent <name-or-id>`
  };
}

/** Resolve the reference agent, then read it with `multica agent get <id>`.
 * Returns { ok, id, name, stdout } or { ok: false, error }. `name` is the
 * agent's own name (from `agent get`, else the list row, else undefined). */
export function fetchReferenceAgent(run, referenceAgent, { workspaceId, profile } = {}) {
  const resolved = resolveReferenceAgentId(run, referenceAgent, { workspaceId, profile });
  if (!resolved.ok) return resolved;
  const get = run('multica', [
    'agent',
    'get',
    resolved.id,
    ...workspaceIdArgs(workspaceId),
    ...profileArgs(profile)
  ]);
  if (get.code !== 0) {
    return {
      ok: false,
      error: `\`multica agent get ${resolved.id}\` (${referenceAgent}) failed: ${cliError(get, 'non-zero exit')}`
    };
  }
  let name = resolved.name;
  try {
    const parsed = JSON.parse(String(get.stdout || '').trim());
    if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
  } catch {
    // raw-text reference output: keep the name the list gave us, if any
  }
  return { ok: true, id: resolved.id, name, stdout: get.stdout };
}

/**
 * The model a new dispatch agent runs on (PANT-3788): the reference agent's
 * own `model`, else VULCAN_AGENT_MODEL. '' when neither says.
 */
export function resolveDispatchAgentModel(referenceStdout, env = process.env) {
  try {
    const parsed = JSON.parse(String(referenceStdout || '').trim());
    if (parsed && typeof parsed.model === 'string' && parsed.model.trim())
      return parsed.model.trim();
  } catch {
    // raw-text reference output: no model field to read
  }
  return String((env && env.VULCAN_AGENT_MODEL) || '').trim();
}

/** The description the other build agents carry, for this repo. */
export function dispatchAgentDescription(repo, slug) {
  return `${multicaProjectTitle(repo)} build lane for ${slug} (plugin-hive execute/review/test).`;
}

/**
 * What stops the router from starting this agent, read from
 * `multica agent get` JSON (PANT-3788). [] when it is ready: open to the
 * workspace (permission_mode public_to with a workspace invocation target)
 * and a model set.
 */
export function dispatchAgentProblems(agent) {
  if (!agent || typeof agent !== 'object') return ['`multica agent get` returned no agent JSON'];
  const problems = [];
  const targets = Array.isArray(agent.invocation_targets) ? agent.invocation_targets : [];
  if (agent.permission_mode !== 'public_to') {
    problems.push(
      `permission_mode is ${JSON.stringify(agent.permission_mode ?? null)}, not "public_to"`
    );
  }
  if (!targets.some((t) => t && t.target_type === 'workspace')) {
    problems.push('no workspace invocation target');
  }
  if (!(typeof agent.model === 'string' && agent.model.trim())) problems.push('no model');
  return problems;
}

// A new agent's id exists only after `multica agent create`, so the create
// call carries this marker wherever the reference agent's id stood, and
// `multica agent update` swaps in the real id right after. A failed update
// then leaves an obviously unfinished identity, never another agent's id.
export const PENDING_AGENT_ID = 'id-pending-vulcan-create-dispatch-agent';

/**
 * Point a reference agent's identity at another agent: every occurrence of
 * `referenceId` becomes `id`, and the name written next to that id -- the
 * identity line (`agent "<name>" (id <id>)`) and the commit trailer
 * (`Pantheon-Agent: <name> (<id>)`) -- becomes `name`. Keyed on the id, so
 * it holds whatever the reference agent is called (a `consus-dev` reference
 * still yields `<repo>-build`).
 */
export function rewriteAgentIdentity(text, { referenceId, name, id } = {}) {
  if (!text || !referenceId || !id) return text;
  const swapped = String(text).replace(new RegExp(escapeRegExp(referenceId), 'gi'), () => id);
  if (!name) return swapped;
  const idRe = escapeRegExp(id);
  return swapped
    .replace(
      new RegExp(`(Pantheon-Agent:[ \\t]*)[^\\s()"]+([ \\t]*\\(${idRe}\\))`, 'g'),
      (_m, pre, post) => `${pre}${name}${post}`
    )
    .replace(
      new RegExp(`(agent[ \\t]+")[^"\\n]*("[ \\t]*\\(id[ \\t]+${idRe}\\))`, 'g'),
      (_m, pre, post) => `${pre}${name}${post}`
    );
}

/** Resolve create-dispatch-agent's runtime id. Returns { ok, id, source }
 * (source: 'flag' | 'env' | 'reference-agent') or { ok: false, error }. */
export function resolveDispatchRuntimeId({
  runtimeId,
  env = process.env,
  referenceAgent = DEFAULT_REFERENCE_AGENT,
  referenceStdout,
  referenceError
} = {}) {
  const flag = typeof runtimeId === 'string' ? runtimeId.trim() : '';
  if (flag) return { ok: true, id: flag, source: 'flag' };
  const fromEnv = String(env?.[RUNTIME_ID_ENV] || '').trim();
  if (fromEnv) return { ok: true, id: fromEnv, source: 'env' };
  const fromRef = extractReferenceRuntimeId(referenceStdout);
  if (fromRef) return { ok: true, id: fromRef, source: 'reference-agent' };
  return {
    ok: false,
    error:
      `create-dispatch-agent: no Multica runtime id resolved -- \`multica agent create\` ` +
      `requires --runtime-id. Pass \`--runtime-id <id>\` or set ${RUNTIME_ID_ENV} ` +
      `(${
        referenceError
          ? `reference agent ${referenceAgent} could not be read: ${referenceError}`
          : `reference agent ${referenceAgent} carried no runtime_id`
      }; see \`multica runtime list\`).`
  };
}

// register-gods-yaml's cross-repo target. opts.pantheonHome is normally the
// parent directory holding every pantheon repo as a sibling checkout, so
// pantheon-v2's own checkout lives at `<pantheonHome>/pantheon-v2` (not
// under PANTHEON_REPOS_SUBDIR, which holds OTHER repos' symlinks).
// PANT-3439: the pantheon-v2 checkout itself is accepted too. Passing it used
// to resolve to `.../pantheon-v2/pantheon-v2` and fail with a confusing
// "not found". The parent form wins when both could apply.
export function pantheonV2CheckoutPath(pantheonHome) {
  const nested = path.join(pantheonHome, 'pantheon-v2');
  if (fs.existsSync(path.join(nested, '.git'))) return nested;
  if (
    fs.existsSync(path.join(pantheonHome, '.git')) &&
    (path.basename(path.resolve(pantheonHome)) === 'pantheon-v2' ||
      fs.existsSync(path.join(pantheonHome, 'pantheon.gods.yaml')))
  ) {
    return pantheonHome;
  }
  return nested;
}

/** The gods.yaml path, relative to pantheon-v2's checkout root. */
export const GODS_YAML_RELPATH = 'pantheon.gods.yaml';

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Word-boundary-aware replace of every occurrence of `referenceRepo` in
 * `text` with `repo` -- deliberately NOT a blind global string replace (see
 * create-dispatch-agent's case in provision() below): `referenceRepo` could
 * appear as a substring of an unrelated word (e.g. "auriga" inside
 * "auriganaut") that must be left untouched. `\b...\b` handles this
 * correctly even around a hyphen (e.g. the reference agent's own name,
 * "auriga-build") since "-" is a non-word character in JS regex, so it
 * already counts as a boundary.
 *
 * Also substitutes the Title-Case form (e.g. "Auriga" -> "Newrepo") since
 * the real reference agents' own instructions template refers to the repo
 * both ways -- a plain slug occurrence like "mdostal/auriga" AND a
 * capitalized sentence-leading mention like "You are an Auriga build
 * agent..." (this epic's research brief, Finding 4).
 */
export function substituteRepoName(text, referenceRepo, repo) {
  if (!referenceRepo || !text) return text;
  let result = text.replace(new RegExp(`\\b${escapeRegExp(referenceRepo)}\\b`, 'g'), repo);
  const titleRef = referenceRepo[0].toUpperCase() + referenceRepo.slice(1);
  if (titleRef !== referenceRepo) {
    const titleNew = repo[0].toUpperCase() + repo.slice(1);
    result = result.replace(new RegExp(`\\b${escapeRegExp(titleRef)}\\b`, 'g'), titleNew);
  }
  return result;
}

/** The client-repos registry path, relative to pantheon-v2's checkout root. */
export const CLIENT_REPOS_YAML_RELPATH = 'pantheon.client-repos.yaml';

/**
 * Branches a registration PR never targets (PANT-3793): `main` is
 * release-only in every repo, so a resolver that lands on it has read a
 * stale or guessed default branch, not pantheon-v2's working branch.
 */
export const RELEASE_ONLY_BRANCHES = ['main', 'master'];

/** pantheon-v2's GitHub `owner/name`, from its checkout's origin remote, or null. */
function pantheonV2RemoteSlug(run, pantheonV2Path) {
  const r = run('git', ['-C', pantheonV2Path, 'remote', 'get-url', 'origin']);
  const slug = r.code === 0 ? normalizeSlug(String(r.stdout || '')) : '';
  // A non-GitHub origin (a local path, another host) has no GitHub answers.
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug) ? slug : null;
}

/**
 * Resolve pantheon-v2's default branch: `{ branch, source }`, or null.
 *
 * PANT-3793: the local `refs/remotes/origin/HEAD` is set once at clone time
 * and never refreshed, so on a long-lived shared checkout it can still say
 * `origin/main` after GitHub's default moved to `dev`. Live answers come
 * first: GitHub's `default_branch`, then the remote's own HEAD
 * (`git ls-remote --symref`). The local symbolic ref and a main/master guess
 * are last resorts, and their `source` says so.
 */
function resolvePantheonV2DefaultBranch(run, pantheonV2Path, p2Slug) {
  if (p2Slug) {
    const r = run('gh', ['api', `repos/${p2Slug}`, '--jq', '.default_branch']);
    const branch = r.code === 0 ? String(r.stdout || '').trim() : '';
    if (branch) return { branch, source: 'github' };
  }
  const ls = run('git', ['-C', pantheonV2Path, 'ls-remote', '--symref', 'origin', 'HEAD']);
  const m = ls.code === 0 && /^ref:\s+refs\/heads\/(\S+)\s+HEAD/m.exec(String(ls.stdout || ''));
  if (m) return { branch: m[1], source: 'remote HEAD' };
  const symref = run('git', [
    '-C',
    pantheonV2Path,
    'symbolic-ref',
    '--short',
    'refs/remotes/origin/HEAD'
  ]);
  if (symref.code === 0) {
    const branch = symref.stdout.trim().replace(/^origin\//, '');
    if (branch) return { branch, source: 'local origin/HEAD' };
  }
  for (const candidate of ['main', 'master']) {
    const r = run('git', ['-C', pantheonV2Path, 'rev-parse', '--verify', `origin/${candidate}`]);
    if (r.code === 0) return { branch: candidate, source: 'guess' };
  }
  return null;
}

/**
 * Read `relPath` off pantheon-v2's `branch`: the text, '' when the file is
 * not on that branch, or null when it could not be read. A branch this run
 * fetched is read with `git show` (no working tree or index touched); one
 * whose fetch failed is read through the GitHub contents API first, so a
 * stale remote-tracking ref is not taken for the branch's current state.
 */
function readPantheonV2File(run, pantheonV2Path, p2Slug, branch, relPath, fetched) {
  if (!fetched && p2Slug) {
    const r = run('gh', [
      'api',
      `repos/${p2Slug}/contents/${relPath}?ref=${encodeURIComponent(branch)}`,
      '--jq',
      '.content'
    ]);
    if (r.code === 0) return Buffer.from(String(r.stdout || ''), 'base64').toString('utf8');
    if (/\b404\b|not found/i.test(r.stderr || r.stdout || '')) return '';
  }
  const show = run('git', ['-C', pantheonV2Path, 'show', `origin/${branch}:${relPath}`]);
  return show.code === 0 ? show.stdout : null;
}

/** Working-branch names tried when gods.yaml's host entry names none. */
const PANTHEON_V2_WORKING_BRANCH_CANDIDATES = ['dev', 'development', 'develop'];

/**
 * Resolve the pantheon-v2 branch Vulcan reads its registries from and opens
 * its PRs against (PANT-3439). pantheon-v2 work lands on its working branch,
 * and a god registered there is not on the default branch until the next
 * release, so reading the default branch reported "no entry" for it.
 *
 * Order: the `host.working_branch` that pantheon-v2's own gods.yaml (on the
 * default branch) declares; else the first of dev/development/develop that
 * exists; else the default branch. A branch exists when
 * `git fetch origin <branch>` succeeds (which also refreshes its
 * remote-tracking ref) or, failing that, when GitHub reports it
 * (PANT-3793). Returns `{ branch, source, fetched }`.
 */
function resolvePantheonV2WorkingBranch(run, pantheonV2Path, defaultBranch, p2Slug) {
  const fetchedBranches = new Set();
  const exists = (branch) => {
    if (run('git', ['-C', pantheonV2Path, 'fetch', 'origin', branch]).code === 0) {
      fetchedBranches.add(branch);
      return true;
    }
    if (!p2Slug) return false;
    return (
      run('gh', ['api', `repos/${p2Slug}/branches/${encodeURIComponent(branch)}`, '--jq', '.name'])
        .code === 0
    );
  };
  const result = (branch, source) => ({ branch, source, fetched: fetchedBranches.has(branch) });
  const defaultExists = exists(defaultBranch);
  const text = readPantheonV2File(
    run,
    pantheonV2Path,
    p2Slug,
    defaultBranch,
    GODS_YAML_RELPATH,
    fetchedBranches.has(defaultBranch)
  );
  let declared = null;
  if (text) {
    try {
      const wb = readGodsYaml(text).host?.working_branch;
      if (typeof wb === 'string' && wb.trim()) declared = wb.trim();
    } catch {
      /* unparsable gods.yaml on the default branch: fall back to probing */
    }
  }
  if (declared) {
    if (declared === defaultBranch) return result(defaultBranch, 'host.working_branch');
    if (exists(declared)) return result(declared, 'host.working_branch');
  }
  for (const candidate of PANTHEON_V2_WORKING_BRANCH_CANDIDATES) {
    if (candidate === declared || candidate === defaultBranch) continue;
    if (exists(candidate)) return result(candidate, 'probe');
  }
  return result(defaultBranch, defaultExists ? 'default' : 'default (unverified)');
}

/**
 * This repo's entry in pantheon.client-repos.yaml (`clients: { <tenant>:
 * [ { name, source, branch, gate_steps, ... } ] }`), matched on `source`
 * (an entry without one matches on `name`). Returns `{ tenant, entry }` or
 * undefined.
 */
export function findClientRepoEntry(parsed, repo, slug) {
  const clients = parsed && typeof parsed === 'object' ? parsed.clients : null;
  if (!clients || typeof clients !== 'object') return undefined;
  const want = String(slug || '').toLowerCase();
  for (const [tenant, list] of Object.entries(clients)) {
    if (!Array.isArray(list)) continue;
    const entry = list.find((e) =>
      e && e.source ? normalizeSlug(e.source).toLowerCase() === want : e?.name === repo
    );
    if (entry) return { tenant, entry };
  }
  return undefined;
}

/**
 * Read pantheon-v2's registries off its WORKING branch (PANT-3439; see
 * resolvePantheonV2WorkingBranch) and check whether `repo` is registered.
 * A repo counts as registered as a god (`gods:` in pantheon.gods.yaml), as
 * the host (its `host:` entry), or as a client repo
 * (pantheon.client-repos.yaml) (PANT-3793).
 *
 * Returns `{ ok: true, hasEntry, registeredIn, entry, hostEntry,
 * clientEntry, clientTenant, gateSteps, hasGateSteps, baseBranch,
 * baseSource, defaultBranch, defaultSource }` on a successful live check:
 * `registeredIn` is 'gods' | 'host' | 'client-repos' | null, `entry` the god
 * entry only, `gateSteps` the registered entry's gate_steps, `baseBranch`
 * the branch read and the base of any PR opened from this check.
 * `{ ok: false, error }` when the check itself can't run at all: the
 * pantheon-v2 checkout is missing, or no default branch is resolvable. A
 * registry file missing from the branch is not an error: it reads as "no
 * entries yet", matching readGodsYaml()'s own empty-text handling.
 */
export function checkGodsYamlRegistered(run, pantheonV2Path, repo, slug) {
  if (!fs.existsSync(path.join(pantheonV2Path, '.git'))) {
    return {
      ok: false,
      error:
        `register-gods-yaml: pantheon-v2 checkout not found at expected path ` +
        `${pantheonV2Path} (--pantheon-home/VULCAN_PANTHEON_HOME must be the pantheon-v2 ` +
        `checkout or its parent directory — see pantheonV2CheckoutPath()). Clone ` +
        `pantheon-v2 there, or point --pantheon-home at it, then re-run.`
    };
  }
  const p2Slug = pantheonV2RemoteSlug(run, pantheonV2Path);
  const resolvedDefault = resolvePantheonV2DefaultBranch(run, pantheonV2Path, p2Slug);
  if (!resolvedDefault) {
    return {
      ok: false,
      error:
        `register-gods-yaml: could not resolve pantheon-v2's default branch at ` +
        `${pantheonV2Path} (checked GitHub, the remote's HEAD, origin/HEAD, origin/main, origin/master).`
    };
  }
  const { branch: defaultBranch, source: defaultSource } = resolvedDefault;
  // The resolver fetches the branch first so this reads pantheon-v2's TRUE
  // current state, not whatever this checkout cached from an earlier fetch.
  // A failed fetch reads through GitHub instead, then the cached ref, rather
  // than failing the idempotency gate over a transient network hiccup.
  const {
    branch: baseBranch,
    source: baseSource,
    fetched
  } = resolvePantheonV2WorkingBranch(run, pantheonV2Path, defaultBranch, p2Slug);
  const read = (rel) => readPantheonV2File(run, pantheonV2Path, p2Slug, baseBranch, rel, fetched);
  const parsed = readGodsYaml(read(GODS_YAML_RELPATH) ?? '');
  const entry = findGodEntry(parsed, repo, slug);
  // The host repo (pantheon-v2) has its own top-level entry, not a gods one.
  const hostEntry = parsed.host && parsed.host.repo === slug ? parsed.host : undefined;
  let client;
  if (!entry && !hostEntry) {
    try {
      client = findClientRepoEntry(
        yaml.load(read(CLIENT_REPOS_YAML_RELPATH) || '') ?? {},
        repo,
        slug
      );
    } catch {
      /* unparsable client-repos.yaml: it registers nothing */
    }
  }
  const registeredIn = entry ? 'gods' : hostEntry ? 'host' : client ? 'client-repos' : null;
  const registered = entry ?? hostEntry ?? client?.entry;
  return {
    ok: true,
    hasEntry: registeredIn !== null,
    registeredIn,
    entry,
    hostEntry,
    clientEntry: client?.entry,
    clientTenant: client?.tenant,
    gateSteps: registered?.gate_steps,
    hasGateSteps: Boolean(registered && validGateSteps(registered.gate_steps)),
    baseBranch,
    baseSource,
    defaultBranch,
    defaultSource
  };
}

/**
 * The working branch the registry records for the repo, or null: a god or
 * host entry's `working_branch`, a client repo's `branch`.
 */
export function registeredWorkingBranch(check) {
  if (!check?.ok) return null;
  const wb =
    check.entry?.working_branch ?? check.hostEntry?.working_branch ?? check.clientEntry?.branch;
  return typeof wb === 'string' && wb.trim() ? wb.trim() : null;
}

/** Where a checkGodsYamlRegistered() result found the repo, for messages. */
export function registrationWhere(check) {
  const at = check.baseBranch ? `${check.baseBranch}:` : '';
  if (check.registeredIn === 'host') return `${at}${GODS_YAML_RELPATH} (host entry)`;
  if (check.registeredIn === 'client-repos') {
    return `${at}${CLIENT_REPOS_YAML_RELPATH} (client ${check.clientTenant})`;
  }
  return `${at}${GODS_YAML_RELPATH}`;
}

/**
 * Why a registration PR may not be opened against `check.baseBranch`, or ''
 * when it may. Never `main` (PANT-3793): that base means the working branch
 * was not resolved and the PR would go to a release-only branch.
 */
export function registrationBaseRefusal(check, label) {
  if (!RELEASE_ONLY_BRANCHES.includes(check.baseBranch)) return '';
  return (
    `${label}: refusing to open a PR against pantheon-v2 ${check.baseBranch} ` +
    `(release-only). The working branch resolved to it from ${check.baseSource}; ` +
    `pantheon-v2's default branch came from ${check.defaultSource}. Set host.working_branch ` +
    `in pantheon.gods.yaml or check that this checkout can reach GitHub, then re-run.`
  );
}

/**
 * The repo-relative script a gate command runs, or '' when it runs a tool
 * on PATH (`npm test`, `make check`). Only the first word counts; a path
 * is relative and has a `/` in it (`scripts/verify`, `./bin/check`).
 */
export function repoScriptPath(command) {
  const first =
    String(command || '')
      .trim()
      .split(/\s+/)[0] || '';
  if (
    !first.includes('/') ||
    first.startsWith('/') ||
    first.startsWith('~') ||
    first.includes('$')
  ) {
    return '';
  }
  const rel = first.replace(/^(\.\/)+/, '');
  if (!rel || rel.startsWith('../')) return '';
  return rel;
}

/** One contents probe: `{ exists }`, `{ missing }` on a 404, or `{ error }`. */
function probeRepoPath(run, slug, relPath, ref) {
  const r = run('gh', ['api', `repos/${slug}/contents/${relPath}?ref=${ref}`, '--jq', '.path']);
  if (r.code === 0) return { exists: true };
  const err = (r.stderr || r.stdout || '').trim().slice(0, 200);
  if (/\b404\b|not found/i.test(err)) return { missing: true };
  return { error: err };
}

/**
 * The gate steps to register for `slug` (PANT-2260). GitHub Actions is not
 * used: the merge gate is the tenant registry's `gate_steps`, which the build
 * lane runs and reports in the PR body. Steps the operator declared
 * (`--gate-step <step>=<command>`) win; otherwise the repo's own
 * `scripts/verify` on `ref`, when it exists, as step `verify`.
 *
 * Returns `{ ok: true, steps, detail }` (`steps` may be empty: nothing
 * declared and no scripts/verify) or `{ ok: false, detail }` when the
 * contents probe itself failed. Never throws.
 */
export function resolveGateSteps(run, slug, { declared, ref = 'dev' } = {}) {
  if (validGateSteps(declared)) {
    // PANT-3788 (gap 6): a declared step that runs a script in the repo
    // (`scripts/verify`, `./bin/check --fast`) is registered only when that
    // script is on `ref`. Registering a gate whose script nothing created
    // made every PR's gate fail (vulcan#59 is the ticket that creates it).
    const kept = [];
    const missing = [];
    for (const s of declared) {
      const script = repoScriptPath(s.command);
      if (!script) {
        kept.push(s);
        continue;
      }
      const probe = probeRepoPath(run, slug, script, ref);
      if (probe.exists) kept.push(s);
      else if (probe.missing) missing.push(`${s.step} (${script})`);
      else
        return { ok: false, detail: `could not read ${slug}:${script} on ${ref}: ${probe.error}` };
    }
    if (missing.length === 0) {
      return { ok: true, steps: declared, detail: 'declared with --gate-step' };
    }
    return {
      ok: true,
      steps: kept,
      missing,
      detail:
        `not registering gate step(s) ${missing.join(', ')}: the script is not on ${slug}@${ref}. ` +
        `Add it to the repo (see vulcan#59), then re-run provision so register-gate-steps adds it`
    };
  }
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/${DEFAULT_GATE_SCRIPT}?ref=${ref}`,
    '--jq',
    '.path'
  ]);
  if (r.code === 0) {
    return {
      ok: true,
      steps: [{ ...DEFAULT_GATE_STEP }],
      detail: `${DEFAULT_GATE_SCRIPT} on ${ref}`
    };
  }
  const err = (r.stderr || r.stdout || '').trim().slice(0, 200);
  if (/\b404\b|not found/i.test(err)) {
    return {
      ok: true,
      steps: [],
      detail: `no ${DEFAULT_GATE_SCRIPT} on ${ref} and no --gate-step declared`
    };
  }
  return { ok: false, detail: `could not read ${slug}:${DEFAULT_GATE_SCRIPT} on ${ref}: ${err}` };
}

/**
 * The full register-gods-yaml cross-repo flow: the checkGodsYamlRegistered
 * idempotency (re-)check, the adopt-if-exists open-PR check, and (only if
 * neither of those short-circuits) the branch/patch/push/`gh pr create`
 * sequence itself. Extracted verbatim from provision()'s own
 * 'register-gods-yaml' switch case (this function's behavior — every
 * command run, every error message — is unchanged from that case's prior
 * inline form; only the meta-manifest bookkeeping (recordItemStatus) and the
 * `record(step, ...)` framing stayed behind in provision(), since those are
 * that command's own concern, not this shared flow's) so that
 * lib/adapters/pantheon.mjs can reuse the EXACT SAME cross-repo PR flow
 * (createWorkspace/syncProject) rather than reimplementing it — see that
 * adapter's own module header for why. provision()'s switch case now just
 * calls this and layers its own step/meta-manifest bookkeeping on top.
 *
 * Never throws: every failure mode (missing checkout, unresolved default
 * branch, a failed git/gh command, an unexpected exception mid-flow)
 * resolves to `{ ok: false, detail }` with the same specific, never-generic
 * message text the original inline case always produced.
 *
 * @param {typeof defaultRun} run
 * The entry follows pantheon.gods.yaml's registry schema (see
 * lib/gods-yaml.mjs buildGodEntry()) and is spliced in as text, so the
 * file's comments and formatting are untouched (PANT-1310). `phase`
 * defaults to `building`, `shape` to `service`; `url` is accepted for
 * callers' convenience but is not a registry field and is not written.
 *
 * @param {{pantheonV2Path: string, repo: string, slug: string, url?: string, phase?: string, shape?: string}} params
 * @returns {{ok: boolean, detail: string, alreadyRegistered?: boolean, adopted?: boolean, prUrl?: string}}
 */
export function registerGodsYaml(
  run,
  { pantheonV2Path, repo, slug, phase, shape, gateSteps, role, multicaProject, multicaAgent }
) {
  const branchName = `vulcan/register-${repo}`;

  let entry;
  try {
    entry = buildGodEntry({
      slug,
      repo,
      phase,
      shape,
      gateSteps,
      role,
      multicaProject,
      multicaAgent
    });
  } catch (e) {
    return { ok: false, detail: `register-gods-yaml: ${e.message}` };
  }

  const check = checkGodsYamlRegistered(run, pantheonV2Path, repo, slug);
  if (!check.ok) {
    return { ok: false, detail: check.error };
  }
  if (check.hasEntry) {
    return {
      ok: true,
      detail: `already registered in pantheon-v2 ${registrationWhere(check)} — skipped`,
      alreadyRegistered: true
    };
  }
  const refusal = registrationBaseRefusal(check, 'register-gods-yaml');
  if (refusal) return { ok: false, detail: refusal };

  return openGodsYamlPr(run, {
    pantheonV2Path,
    baseBranch: check.baseBranch,
    branchName,
    label: 'register-gods-yaml',
    patch: (text) => appendGodEntryText(text, entry),
    // PANT-3788: ok only once the pushed branch holds the entry as written.
    verify: (text) => verifyPushedGodEntry(text, entry, repo, slug),
    commitMessage: `chore: register ${repo} in pantheon.gods.yaml (Vulcan)`,
    title: `Register ${repo} in pantheon.gods.yaml`,
    body: `Automated registration opened by \`vulcan provision\` for ${slug}.`
  });
}

/**
 * Compare the entry read back from the pushed pantheon.gods.yaml with the
 * one Vulcan meant to write. Returns '' when they agree, else what differs.
 */
export function verifyPushedGodEntry(text, expected, repo, slug) {
  let got;
  try {
    got = findGodEntry(readGodsYaml(text), repo, slug);
  } catch (e) {
    return `the pushed pantheon.gods.yaml does not parse: ${e.message}`;
  }
  if (!got) return `the pushed pantheon.gods.yaml has no entry for ${repo}`;
  const diffs = [];
  for (const key of ['role', 'human_merge', 'multica_project', 'multica_agent']) {
    const want = expected[key] ?? null;
    const have = got[key] ?? null;
    if (want !== have)
      diffs.push(`${key} is ${JSON.stringify(have)}, expected ${JSON.stringify(want)}`);
  }
  return diffs.length ? `the pushed entry differs: ${diffs.join('; ')}` : '';
}

/**
 * register-gate-steps (PANT-2260): add `gate_steps` to this god's existing
 * pantheon.gods.yaml entry through the same cross-repo PR flow as
 * registerGodsYaml(). pantheon-v2 seeds the tenant registry's `gate_steps`
 * from it. Keeps existing steps, adding only a missing release guard; fails when there is
 * no entry yet (register-gods-yaml adds the entry with its gate steps) or
 * `gateSteps` is empty. Never throws.
 */
export function registerGateSteps(run, { pantheonV2Path, repo, slug, gateSteps }) {
  if (!validGateSteps(gateSteps)) {
    return {
      ok: false,
      detail:
        `register-gate-steps: no gate to register for ${slug} — add ${DEFAULT_GATE_SCRIPT} ` +
        'to its working branch or pass --gate-step <step>=<command>'
    };
  }
  const check = checkGodsYamlRegistered(run, pantheonV2Path, repo, slug);
  if (!check.ok)
    return { ok: false, detail: check.error.replace(/^register-gods-yaml/, 'register-gate-steps') };
  if (!check.hasEntry) {
    return {
      ok: false,
      detail: `register-gate-steps: ${slug} has no pantheon-v2 gods.yaml entry yet (register-gods-yaml adds it)`
    };
  }
  const appendGuard =
    check.hasGateSteps &&
    gateSteps.some((g) => g.step === guardStep.step) &&
    !check.gateSteps.some((g) => g.step === guardStep.step);
  if (appendGuard) gateSteps = gateSteps.filter((g) => g.step === guardStep.step);
  if (check.hasGateSteps && !appendGuard) {
    return {
      ok: true,
      detail: `gate_steps already registered in pantheon-v2 ${registrationWhere(check)} — skipped`,
      alreadyRegistered: true
    };
  }
  // Only a gods: entry is patched here (PANT-3793): the host entry and
  // client-repos.yaml are edited by hand in a pantheon-v2 PR.
  if (check.registeredIn !== 'gods') {
    return {
      ok: false,
      detail: `register-gate-steps: ${slug} is registered in pantheon-v2 ${registrationWhere(check)}; add its gate_steps there by hand`
    };
  }
  const refusal = registrationBaseRefusal(check, 'register-gate-steps');
  if (refusal) return { ok: false, detail: refusal };
  const steps = gateSteps.map((g) => g.step).join(', ');
  return openGodsYamlPr(run, {
    pantheonV2Path,
    baseBranch: check.baseBranch,
    branchName: `vulcan/gate-steps-${repo}`,
    label: 'register-gate-steps',
    patch: (text) => addGateStepsText(text, repo, slug, gateSteps, { append: appendGuard }),
    commitMessage: `chore: register ${repo}'s Pantheon gate steps in pantheon.gods.yaml (Vulcan)`,
    title: `Register ${repo}'s gate steps (${steps}) in pantheon.gods.yaml`,
    body:
      `Adds \`gate_steps\` to ${slug}'s entry, opened by Vulcan. GitHub Actions is not used: ` +
      'the build lane runs these steps and reports them in the PR body, and the review closer ' +
      'merges only on a fresh GATE-PASS (docs/build-lane-pr-contract.md section 8).'
  });
}

/**
 * The cross-repo PR flow shared by register-gods-yaml and register-gate-steps:
 * adopt an open PR from `branchName` if there is one, else branch off
 * pantheon-v2's `baseBranch` (its working branch, PANT-3439), rewrite gods.yaml with `patch(text)`,
 * commit, push and open the PR. Every failure says whether a local commit or
 * a pushed branch was left behind (never deleted). Never throws.
 */
function openGodsYamlPr(
  run,
  { pantheonV2Path, baseBranch, branchName, label, patch, verify, commitMessage, title, body }
) {
  // pantheon-v2's own GitHub slug, read from its checkout's own origin
  // remote rather than hardcoded/guessed — this repo (vulcan) has no
  // fixed opinion on which GitHub owner pantheon-v2 lives under.
  const remote = run('git', ['-C', pantheonV2Path, 'remote', 'get-url', 'origin']);
  if (remote.code !== 0 || !remote.stdout.trim()) {
    return {
      ok: false,
      detail:
        `${label}: could not read pantheon-v2's origin remote at ${pantheonV2Path}: ` +
        `${(remote.stderr || remote.stdout || '').trim().slice(0, 200)}`
    };
  }
  const pantheonV2Slug = normalizeSlug(remote.stdout);

  // Adopt-if-exists: check before create, aimed at pantheon-v2 via --repo —
  // never open a second PR for a branch that already has one.
  const existing = run('gh', [
    'pr',
    'list',
    '--repo',
    pantheonV2Slug,
    '--head',
    branchName,
    '--state',
    'open',
    '--json',
    'url,number'
  ]);
  let adoptedUrl = null;
  if (existing.code === 0) {
    try {
      const rows = JSON.parse(existing.stdout || '[]');
      if (rows.length > 0) adoptedUrl = rows[0].url || `${pantheonV2Slug}#${rows[0].number}`;
    } catch {
      /* unparsable pr-list payload — treat as "no existing PR found",
         fall through to creating a fresh one below */
    }
  }
  if (adoptedUrl) {
    return {
      ok: true,
      detail: `adopted existing open PR ${adoptedUrl} (not duplicated)`,
      adopted: true,
      prUrl: adoptedUrl
    };
  }

  // Fresh registration: clone pantheon-v2's working branch into a throwaway
  // directory, patch gods.yaml there, commit, push, open the PR.
  // PANT-3788: this used to run `git checkout -B` in the operator's own
  // pantheon-v2 checkout and leave it on the Vulcan branch. The shared
  // checkout is now only read (remote URL, identity), never switched or
  // written. Any failure from here on says plainly whether a commit was
  // made or a branch pushed; nothing pushed is ever deleted.
  const originUrl = remote.stdout.trim();
  let tmp;
  let committed = false;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-gods-${label}-`));
    const clone = run('git', [
      'clone',
      '--quiet',
      '--depth',
      '1',
      '--branch',
      baseBranch,
      originUrl,
      tmp
    ]);
    if (clone.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: git clone --branch ${baseBranch} of pantheon-v2 (${originUrl}) failed: ` +
          `${(clone.stderr || clone.stdout || '').trim().slice(0, 300)}`
      };
    }
    // Commit as whoever the shared checkout commits as, when it sets its own
    // identity; otherwise the clone uses the global one, as before.
    for (const key of ['user.name', 'user.email']) {
      const v = run('git', ['-C', pantheonV2Path, 'config', '--local', '--get', key]);
      const value = v.code === 0 ? String(v.stdout || '').trim() : '';
      if (value) run('git', ['-C', tmp, 'config', key, value]);
    }
    const checkout = run('git', ['-C', tmp, 'checkout', '-b', branchName]);
    if (checkout.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: git checkout -b ${branchName} failed in a fresh pantheon-v2 clone: ` +
          `${(checkout.stderr || checkout.stdout || '').trim().slice(0, 300)}`
      };
    }

    const godsYamlPath = path.join(tmp, GODS_YAML_RELPATH);
    let currentText = '';
    try {
      currentText = fs.readFileSync(godsYamlPath, 'utf8');
    } catch {
      /* gods.yaml doesn't exist on the branch yet -- start empty, same as
         checkGodsYamlRegistered()'s own git-show fallback. */
    }
    // Splice the change in as text: never re-dump the whole file, which would
    // strip every comment in it (PANT-1310). The patch helpers throw if the
    // result would not parse back to the original plus this change; the
    // surrounding catch reports that as this step's failure.
    fs.writeFileSync(godsYamlPath, patch(currentText));

    const add = run('git', ['-C', tmp, 'add', GODS_YAML_RELPATH]);
    if (add.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: git add ${GODS_YAML_RELPATH} failed in a fresh pantheon-v2 clone: ` +
          `${(add.stderr || add.stdout || '').trim().slice(0, 300)}`
      };
    }
    const commit = run('git', ['-C', tmp, 'commit', '-m', commitMessage]);
    if (commit.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: git commit failed in a fresh pantheon-v2 clone: ` +
          `${(commit.stderr || commit.stdout || '').trim().slice(0, 300)}`
      };
    }
    committed = true;

    const push = run('git', ['-C', tmp, 'push', '-u', 'origin', branchName]);
    if (push.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: committed on '${branchName}' but the PUSH FAILED, so nothing reached ` +
          `pantheon-v2 and the throwaway clone was removed; re-run provision to retry. Raw error: ` +
          `${(push.stderr || push.stdout || '').trim().slice(0, 300)}`
      };
    }

    // PANT-3788: read the file back from the pushed branch on origin, not
    // from the clone's working tree, before calling this step ok.
    if (verify) {
      const fetched = run('git', [
        '-C',
        tmp,
        'fetch',
        '--quiet',
        '--depth',
        '1',
        'origin',
        branchName
      ]);
      const shown =
        fetched.code === 0
          ? run('git', ['-C', tmp, 'show', `FETCH_HEAD:${GODS_YAML_RELPATH}`])
          : fetched;
      if (shown.code !== 0) {
        return {
          ok: false,
          detail:
            `${label}: pushed '${branchName}' but could not read ${GODS_YAML_RELPATH} back from ` +
            `origin (no PR opened; re-run provision to retry): ` +
            `${(shown.stderr || shown.stdout || '').trim().slice(0, 300)}`
        };
      }
      const problem = verify(shown.stdout);
      if (problem) {
        return {
          ok: false,
          detail: `${label}: pushed '${branchName}' but ${problem} (no PR opened)`
        };
      }
    }

    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      pantheonV2Slug,
      '--base',
      baseBranch,
      '--head',
      branchName,
      '--title',
      title,
      '--body',
      body
    ]);
    if (pr.code !== 0) {
      return {
        ok: false,
        detail:
          `${label}: branch '${branchName}' was pushed to pantheon-v2 origin, but ` +
          `'gh pr create' FAILED — the pushed branch was left in place (not deleted) so you ` +
          `can retry PR creation manually or re-run provision. Raw error: ` +
          `${(pr.stderr || pr.stdout || '').trim().slice(0, 300)}`
      };
    }
    const prUrl = (pr.stdout || '').trim().split('\n').pop();
    return { ok: true, detail: `opened PR ${prUrl}`, prUrl };
  } catch (e) {
    return {
      ok: false,
      detail: committed
        ? `${label}: committed on '${branchName}' but it was NOT pushed due to an unexpected ` +
          `error; re-run provision to retry. ${String(e.message)}`
        : `${label}: ${String(e.message)}`
    };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * GET ${PANTHEON_API_URL}/api/memory/scopes through core-api. Returns
 * `{ scopes }` (Mnemosyne's scope map) or `{ scopes: null, error }` when the
 * call failed or the body is not a scope map. Never throws.
 */
export async function fetchMnemosyneScopes(runHttp, coreApi) {
  const res = await runHttp('GET', coreApiUrl(coreApi.baseUrl, CORE_API_ROUTES.MEMORY_SCOPES), {
    headers: coreApi.headers
  });
  if (res.code !== 200) {
    return {
      scopes: null,
      error: redact(res.stderr || res.stdout || `HTTP ${res.code}`, coreApi.token).slice(0, 200)
    };
  }
  try {
    const body = JSON.parse(res.stdout || '');
    if (body && body.scopes && typeof body.scopes === 'object' && !Array.isArray(body.scopes)) {
      return { scopes: body.scopes };
    }
  } catch {
    // falls through: not a scope map
  }
  return { scopes: null, error: 'response is not a {scopes: {...}} map' };
}

/** The desired merge-button convention: PR into dev with merge commits (not
 * rebase/squash); dev->main PRs are the release gate. Real, enforced repo
 * settings via the repos/:slug PATCH endpoint — NOT branch-protection rules
 * (a separate, heavier API) — so this only changes the default/allowed
 * merge-button behavior, not a hard technical block. */
export const DESIRED_BRANCH_POLICY = {
  allow_rebase_merge: false,
  allow_squash_merge: false,
  allow_merge_commit: true,
  delete_branch_on_merge: false
};

/**
 * Live branch probe, shared by probeState() and `vulcan maintain`.
 * hasDefaultBranch just needs "any branches at all" (an empty repo has none),
 * so the first page of `gh api .../branches` answers it. The working branch is
 * never read off that page (it holds 30 branches, PANT-3792): it comes from
 * the shared resolver, which probes by name, `registered` (the registry's
 * `working_branch`) first. `hasDevBranch` is kept as the old name for
 * hasWorkingBranch. `ok` is false when a call itself failed, so a caller can
 * tell "no working branch" from "couldn't look".
 */
export function probeBranches(run, slug, { registered = null } = {}) {
  const failed = (error) => ({
    ok: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasWorkingBranch: false,
    workingBranch: null,
    error
  });
  const br = run('gh', ['api', `repos/${slug}/branches`]);
  if (br.code !== 0) {
    return failed((br.stderr || br.stdout || 'gh api branches failed').trim().slice(0, 300));
  }
  const hasDefaultBranch = br.stdout.trim() !== '[]' && br.stdout.trim() !== '';
  if (!hasDefaultBranch) {
    return {
      ok: true,
      hasDefaultBranch,
      hasDevBranch: false,
      hasWorkingBranch: false,
      workingBranch: registered || 'dev',
      workingBranchSource: registered ? 'registry' : 'default'
    };
  }
  const wb = probeWorkingBranch(run, slug, { registered });
  if (!wb.ok) return failed(wb.error);
  return {
    ok: true,
    hasDefaultBranch,
    hasDevBranch: wb.exists,
    hasWorkingBranch: wb.exists,
    workingBranch: wb.branch,
    workingBranchSource: wb.source
  };
}

/**
 * Live merge-button settings probe, shared by probeState() and `vulcan
 * maintain`. The settings live directly on the repo object (not the separate
 * branch-protection-rules API): a plain GET of the same four fields
 * configure-branch-policy's PATCH writes. `matches` is true only when ALL
 * four already equal `policy` (places.branch_policy, vs-03; defaults to
 * DESIRED_BRANCH_POLICY); `settings` is what GitHub reported (null when the
 * call failed or its payload didn't parse).
 */
export function probeBranchPolicy(run, slug, { policy = DESIRED_BRANCH_POLICY } = {}) {
  const r = run('gh', ['api', `repos/${slug}`, '--jq', `{${Object.keys(policy).join(',')}}`]);
  if (r.code !== 0) {
    return {
      ok: false,
      matches: false,
      settings: null,
      error: (r.stderr || r.stdout || 'gh api repo failed').trim().slice(0, 300)
    };
  }
  try {
    const settings = JSON.parse(r.stdout || '{}');
    const matches = Object.entries(policy).every(([k, v]) => settings[k] === v);
    return { ok: true, matches, settings };
  } catch {
    return { ok: false, matches: false, settings: null, error: 'unparsable repo settings payload' };
  }
}

/**
 * The configure-branch-policy settings write: PATCH repos/:slug with `policy`
 * (places.branch_policy, vs-03; defaults to DESIRED_BRANCH_POLICY).
 * Idempotent. Shared by provision() and `vulcan
 * maintain --fix`. Never throws.
 *
 * @returns {{ok: boolean, detail: string}}
 */
export function applyBranchPolicy(run, slug, { policy = DESIRED_BRANCH_POLICY } = {}) {
  const patch = run('gh', [
    'api',
    `repos/${slug}`,
    '-X',
    'PATCH',
    ...Object.entries(policy).flatMap(([k, v]) => ['-f', `${k}=${v}`])
  ]);
  if (patch.code === 0) return { ok: true, detail: 'settings updated' };
  const raw = (patch.stderr || patch.stdout || '').trim();
  // Surface a clear, named-permission error rather than a raw gh stderr blob,
  // but never swallow the real detail, just prefix it.
  const isPermissionIssue = patch.code === 403 || /\b403\b|forbidden|scope|permission/i.test(raw);
  return {
    ok: false,
    detail: isPermissionIssue
      ? `configure-branch-policy: PATCH repos/${slug} was refused — likely missing repo admin permission ` +
        `(the "Administration" write scope on the GitHub token/app) needed to change merge-button settings. ` +
        `Raw gh error: ${raw.slice(0, 300)}`
      : raw.slice(0, 300)
  };
}

/**
 * The seed-dev-branch action: branch `dev` off `main` in a throwaway clone and
 * push it. Shared by provision() and `vulcan maintain --fix`. Never throws.
 *
 * @returns {{ok: boolean, detail: string}}
 */
export function seedDevBranch(run, { url, repo }) {
  // Same clone->branch->push shape as seed-default-branch, one branch over:
  // main stays the release branch, dev is branched off it as the day-to-day
  // integration branch.
  //
  // PANT-3792: refuse when the remote already has a dev. The caller's probe
  // can be wrong (it once read a 30-branch page), and pushing main onto an
  // existing dev that is behind it fast-forwards dev to main. A failed check
  // refuses too: "couldn't look" is not "absent".
  const remote = run('git', ['ls-remote', '--heads', url, 'refs/heads/dev']);
  if (remote.code !== 0) {
    return {
      ok: false,
      detail: `not seeding dev: could not list ${url} heads: ${(remote.stderr || remote.stdout || '').trim().slice(0, 200)}`
    };
  }
  if ((remote.stdout || '').trim()) {
    return { ok: false, detail: 'not seeding dev: the remote already has a dev branch' };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-seed-dev-${repo}-`));
  try {
    run('git', ['clone', '--depth', '1', url, tmp]);
    run('git', ['-C', tmp, 'fetch', 'origin', 'main']);
    run('git', ['-C', tmp, 'checkout', '-B', 'dev', 'origin/main']);
    const push = run('git', ['-C', tmp, 'push', '-u', 'origin', 'dev']);
    return push.code === 0
      ? { ok: true, detail: 'seeded dev off main' }
      : { ok: false, detail: (push.stderr || push.stdout).trim().slice(0, 300) };
  } catch (e) {
    return { ok: false, detail: String(e.message) };
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // best-effort temp-dir cleanup; a leftover dir must not fail the step
    }
  }
}

/** Normalize any repo reference to a bare `owner/repo` slug. */
export function normalizeSlug(input = '') {
  let s = String(input).trim();
  s = s.replace(/^git@github\.com:/, '').replace(/^https?:\/\/github\.com\//, '');
  s = s.replace(/\.git$/, '').replace(/\/+$/, '');
  return s;
}

/** Parse `owner/repo` (or a git URL) into structured parts. Throws on garbage. */
export function parseSlug(input = '') {
  const slug = normalizeSlug(input);
  const m = slug.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!m) throw new Error(`invalid repo slug: "${input}" (want owner/repo)`);
  return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` };
}

export function sshUrl(slug) {
  return `git@github.com:${normalizeSlug(slug)}.git`;
}
export function localPathFor(repo, codeRoot = DEFAULT_CODE_ROOT) {
  return path.join(codeRoot, repo);
}

/** The meta-manifest YAML block Vulcan appends for a newly provisioned repo. */
export function metaEntryYaml(slug, { branch = 'main', description = '' } = {}) {
  const { repo } = parseSlug(slug);
  const lines = [
    `  - name: ${repo}`,
    `    url: ${sshUrl(slug)}`,
    `    branch: ${branch}`,
    `    work_in: true${description ? `   # ${description}` : ''}`
  ];
  return lines.join('\n') + '\n';
}

/** True if the meta manifest text already lists this repo. */
export function metaHasRepo(manifestText = '', slug = '') {
  const { repo } = parseSlug(slug);
  return new RegExp(`^\\s*-\\s*name:\\s*${repo}\\s*$`, 'm').test(manifestText);
}

/** The relative path (under a repo's local checkout) of the vision scaffold
 * setup-vision writes and probeState()/the executor both check for. */
export const VISION_SCAFFOLD_RELPATH = path.join('.pHive', 'project-profile.yaml');

/** The empty, pending-content project-profile.yaml scaffold `setup-vision`
 * writes: structure only, matching the real kickoff schema's north_star
 * shape with every field 'unknown'. Vulcan never authors real content here —
 * that's a separate, later `vulcan kickoff` command's job. */
export function visionScaffoldYaml(repo) {
  return yaml.dump({
    project_name: repo,
    type: 'greenfield',
    // PANT-3799: product | library | tool; see docs/product-standard.md.
    kind: 'product',
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    },
    product_standard: productStandardScaffold(),
    // PANT-4427: the seven points of docs/installed.md, proven by install tests.
    installed: installedScaffold(),
    local_names: {
      name: localNameForRepo(repo),
      // PANT-4789: docs/local-names.md section 9. The switch itself is off by default.
      tailnet: 'identity'
    }
  });
}

/** What provision takes from wireWaysOfWorking's kickoff result: the epics
 * it read (for story-tickets; null when it read none) and the step's detail,
 * which carries every finding (a repo with no tests gets no scripts/verify,
 * and says so). */
export function hiveWiringOutcome(res) {
  const findings = [...(res.localVerify?.findings ?? []), ...(res.kickoff?.findings ?? [])];
  return {
    epics: res.kickoff?.epics ?? null,
    detail: [res.detail, ...findings.map((f) => f.detail)].join('; ')
  };
}

/** One line for the story-tickets step: what was filed, assigned, found. */
export function storyTicketsDetail(res) {
  if (!res.ok) return res.error;
  const parts = [`${res.created.length} ticket(s) filed, ${res.existing.length} already filed`];
  if (res.assigned) {
    const { identifier, id, story, agent } = res.assigned;
    parts.push(`${identifier || id} (${story}) assigned to ${agent}`);
  }
  for (const f of res.findings) parts.push(f.detail);
  return parts.join('; ');
}

/**
 * File a repo's .pHive stories as Multica tickets (PANT-3789), resolving
 * what the caller doesn't already know: the workspace id, the repo's
 * Multica project (by title) and its `<repo>-build` agent. No project or
 * agent is not a failure: tickets are filed outside a project, and the
 * ready story stays unassigned with a finding.
 *
 * @returns {{ ok: boolean, detail: string, result: object }}
 */
export function kickoffStoryTickets(run, opts) {
  const { slug, repo, epics, profile } = opts;
  let { workspaceId, projectId } = opts;
  if (workspaceId === undefined && opts.workspace !== undefined) {
    const ws = resolveWorkspaceId(run, opts.workspace, profile);
    if (!ws.ok) {
      const error = `could not resolve Multica workspace: ${ws.error}`;
      return { ok: false, detail: error, result: { ok: false, error } };
    }
    workspaceId = ws.id;
  }
  if (projectId === undefined) {
    const proj = run('multica', [
      'project',
      'list',
      ...workspaceIdArgs(workspaceId),
      '--output',
      'json',
      ...profileArgs(profile)
    ]);
    const found =
      proj.code === 0
        ? findMulticaProjectByTitle(parseMulticaProjectList(proj.stdout), repo)
        : null;
    projectId = found ? (found.id ?? found.projectId ?? found.project_id) : undefined;
  }
  const agentName = dispatchAgentName(repo);
  const agent = resolveReferenceAgentId(run, agentName, { workspaceId, profile });
  const result = fileStoryTickets(run, {
    repo,
    slug,
    epics,
    projectId: projectId || undefined,
    workspaceId,
    profile,
    agentId: agent.ok ? agent.id : undefined,
    agentName
  });
  return { ok: result.ok, detail: storyTicketsDetail(result), result };
}

// The private updater and Pantheon schema must never leak into plain projects.
function wantsUpdates(opts) {
  return opts.settings?.base !== 'plain' && opts.updateContract !== false;
}

/**
 * Pure planner: given observed state, return the ordered list of actions Vulcan
 * will take. Each action is { step, why }. This is what the tests assert on.
 */
export function planProvision(state, opts = {}) {
  // No name to plan against yet: the operator didn't pass --name (or a usable
  // owner/repo), and there is no already-resolved slug (`state` only ever gets
  // computed by provision() once a name resolves). Dispatch a naming decision
  // and stop — planning create-github-repo/etc. against a nonexistent slug
  // would be nonsensical. This branch never fires for the existing direct
  // planProvision(state, ...) call sites in this test suite, since those always
  // pass a real, already-probed `state`.
  if (!opts.name && !opts.resolvedSlug && !state) {
    return [{ step: 'resolve-name', why: 'no --name supplied — dispatching a naming decision' }];
  }

  const plan = [];
  if (!state.repoExists) plan.push({ step: 'create-github-repo', why: 'repo missing on GitHub' });
  if (!state.hasDefaultBranch && !opts.noSeed) {
    plan.push({ step: 'seed-default-branch', why: 'repo empty — agent PRs need a base branch' });
  }
  // dev is the day-to-day integration branch, branched off main. It's planned
  // whenever it's missing and main either already exists or is about to be
  // seeded in this same run (ordered right after seed-default-branch above,
  // since dev can't branch off a main that isn't there yet). If main is
  // missing AND --no-seed is set, main won't exist by the end of this run
  // either, so there's nothing to branch dev from — skip it too.
  //
  // p-15 (import-mode): --no-seed-dev (opts.noSeedDev) is its own opt-out,
  // same flag-naming/threading convention as --no-seed above (a plain
  // opts.<flag> boolean, gating this one `if`, threaded straight from the CLI
  // layer with no other plumbing). Importing an ALREADY-EXISTING repo makes
  // seed-dev-branch actively wrong by default (real branches/history already
  // exist) unless the operator opts back in — see `vulcan import`'s own
  // default in bin/vulcan.mjs.
  // PANT-3792: only a repo whose working branch is dev gets one seeded; a
  // repo registered on `development` is never given a stray dev.
  if (
    !state.hasDevBranch &&
    (state.workingBranch ?? 'dev') === 'dev' &&
    !opts.noSeedDev &&
    (state.hasDefaultBranch || !opts.noSeed)
  ) {
    plan.push({ step: 'seed-dev-branch', why: 'dev integration branch not yet created off main' });
  }
  if (!state.hasLocalCheckout)
    plan.push({ step: 'clone-local', why: 'no local checkout at code root' });
  else plan.push({ step: 'fetch-local', why: 'refresh existing local checkout' });
  const scaffold =
    wantsUpdates(opts) &&
    !state.hasUpdateContract &&
    ((!state.hasDefaultBranch && !opts.noSeed && !opts.noSeedDev) ||
      state.hasUpdateContract === false ||
      opts.updateContract === true);
  if (scaffold) {
    plan.push({
      step: 'scaffold-update-contract',
      why: 'propose self-update files on the working branch'
    });
  }
  // configure-branch-policy sets only the real merge-button settings
  // (dev-integration, merge-commits-not-rebase) via GitHub's repos/:slug
  // PATCH endpoint; it writes nothing under .github/workflows (PANT-2260) — idempotent against probeState's
  // hasBranchPolicy check, same pattern as the other gap-filling steps here.
  if (!state.hasBranchPolicy) {
    plan.push({
      step: 'configure-branch-policy',
      why: 'merge-button settings not yet enforced (dev/main convention)'
    });
  }
  // vs-09: the plain gating table (design §5 Stage 4). Shipped ours (the
  // default without settings) chooses every system, so it plans as before.
  const multica = usesMultica(opts.settings);
  if (multica && !state.inMulticaRegistry)
    plan.push({ step: 'register-multica', why: 'not in workspace repo registry' });
  if (metaRepoFor(opts.metaRepo, opts.settings) && !state.inMeta)
    plan.push({ step: 'record-meta', why: 'not in Dostal-Pantheon-Hive-v1/repos.yaml' });
  // setup-branding needs a real resolved repo to describe/brand — unlike
  // resolve-name it never runs in the no-name case, and is only planned once
  // `state` (i.e. a resolved slug) exists. --no-brand fully omits it (not
  // attempted-then-skipped).
  //
  // p-09: setup-branding's dispatch is fire-and-forget (no polling loop) —
  // there is no live "is this repo branded?" check anywhere (unlike
  // hasDevBranch/hasBranchPolicy/hasVisionScaffold, which all have a real
  // gh/fs probe). The meta-manifest's item-status map is therefore the ONLY
  // source of truth for this item: state.hasBranding is true once
  // probeState() has read either 'done' OR 'pending-decision' out of the
  // manifest — 'pending-decision' still counts as "don't re-plan", because a
  // Consus decision is already open and re-dispatching would file a
  // duplicate one on every rerun (the exact "future import-mode
  // double-registering something" risk this story exists to prevent).
  if (usesBranding(opts.settings) && !opts.noBrand && !state?.hasBranding) {
    plan.push({ step: 'setup-branding', why: 'brand identity not yet established' });
  }
  // setup-vision scaffolds an EMPTY project-profile.yaml (structure only —
  // a pending north_star block) into the local checkout, once a checkout
  // exists — already there, or about to be created by clone-local earlier
  // in this same plan — and no scaffold is present yet. Real content (the
  // actual north_star answers) is filled in later by a separate, later
  // `vulcan kickoff` command — never authored by Vulcan itself here.
  const willHaveLocalCheckout =
    state.hasLocalCheckout || plan.some((p) => p.step === 'clone-local');
  if (willHaveLocalCheckout && !state.hasVisionScaffold) {
    plan.push({
      step: 'setup-vision',
      why: 'no project-profile.yaml scaffold yet (structure only — real content via `vulcan kickoff`)'
    });
  }
  // plan-product-ui (PANT-3799): a new product (its repo or its profile is
  // created by this plan) whose profile does not declare a UI gets a
  // planning ticket, not generated code. state.hasUiPlan is true once the
  // profile declares the UI (met or planned), the repo is an exempt
  // library/tool, or the manifest records the ticket as already filed.
  const isNewProduct = !state.repoExists || plan.some((p) => p.step === 'setup-vision');
  if (multica && !opts.noUiPlan && willHaveLocalCheckout && isNewProduct && !state.hasUiPlan) {
    plan.push({
      step: 'plan-product-ui',
      why: 'new product with no declared UI: file a UI planning ticket, not code'
    });
  }
  // link-pantheon-repos is the first step of the Pantheon-integration layer:
  // it NEVER joins the default plan on its own — only when the operator
  // opts in via --pantheon-home (opts.pantheonHome). The conflict case
  // (state.hasPantheonLinkConflict — a stale real file/dir already sitting
  // at the expected symlink path) is deliberately NOT auto-planned here: a
  // human needs to notice and resolve it, rather than this tool silently
  // skipping the step or, worse, force-overwriting what's there. It still
  // surfaces loudly — as an execution-time error — if the step is ever
  // force-run anyway (defensive re-check in provision()'s switch case).
  if (opts.pantheonHome && !state.hasPantheonLink && !state.hasPantheonLinkConflict) {
    plan.push({
      step: 'link-pantheon-repos',
      why: 'local checkout not yet symlinked into pantheon-v2 shared repos dir'
    });
  }
  // create-multica-project (Pantheon-integration layer, --pantheon-home-gated,
  // same shape as link-pantheon-repos/register-gods-yaml above): a real,
  // per-god Multica *project* — a different, more specific concept than the
  // generic repo-registry entry register-multica already handles above (that
  // one just makes target_repo work; this one makes the repo a first-class
  // god in a Multica workspace). state.hasMulticaProject is the idempotency
  // signal — a real live `multica project list` title check in probeState()
  // (PANT-2110: whole-title, case-insensitive match against
  // multicaProjectTitle(repo), the reconciler's own naming rule),
  // falling back to the meta-manifest item-status map when that live check
  // itself can't run, same fallback pattern as register-gods-yaml's
  // hasGodsYamlEntry above.
  if (multica && opts.pantheonHome && !state.hasMulticaProject) {
    plan.push({
      step: 'create-multica-project',
      why: 'no per-god Multica project yet (distinct from the generic repo registry)'
    });
  }
  // register-mnemosyne-scope (Pantheon-integration layer, --pantheon-home-gated,
  // same shape as link-pantheon-repos/register-gods-yaml/create-multica-project
  // above): registers this repo as a Mnemosyne "lane" (scope) via a real HTTP
  // POST /lanes call -- Mnemosyne has no CLI at all (see lib/exec.mjs's
  // runHttp()), unlike every sibling step above which shells out via `run`.
  // state.hasMnemosyneScope is the idempotency signal -- a real live GET
  // /scopes check in probeState(), falling back to the meta-manifest
  // item-status map when that live check itself can't run/is ambiguous, same
  // fallback pattern hasGodsYamlEntry/hasMulticaProject established above.
  if (usesMnemosyne(opts.settings) && opts.pantheonHome && !state.hasMnemosyneScope) {
    plan.push({
      step: 'register-mnemosyne-scope',
      why: 'repo not yet registered as a Mnemosyne scope (POST /lanes)'
    });
  }
  // create-dispatch-agent (Pantheon-integration layer, --pantheon-home-gated,
  // LAST step of this layer): a real, dispatchable Multica build agent for
  // this repo via `multica agent create`, with instructions DERIVED from a
  // live reference agent (`multica agent get <opts.referenceAgent>`) rather
  // than a hardcoded template -- see this epic's grill record Finding 3 for
  // why a reference-agent GET failure is a real, surfaced error at execution
  // time rather than a silent hardcoded-template fallback (nothing for
  // planProvision() itself to gate on there -- that failure mode only
  // surfaces once the step actually runs).
  //
  // Depends on a Multica *project* already existing (create-multica-project
  // above): either already present (state.hasMulticaProject), or itself
  // being planned earlier in this SAME run -- create-multica-project is
  // always ordered before this step in the plan array built above, so
  // checking `plan.some(...)` here is safe. Same "willHave..." shape
  // planProvision() already uses for setup-vision's own dependency on
  // clone-local (willHaveLocalCheckout above).
  const willHaveMulticaProject =
    state.hasMulticaProject || plan.some((p) => p.step === 'create-multica-project');
  if (multica && opts.pantheonHome && willHaveMulticaProject && !state.hasDispatchAgent) {
    plan.push({
      step: 'create-dispatch-agent',
      why: 'no dispatchable Multica build agent yet for this repo'
    });
  }
  // PANT-3788: the gods.yaml steps come after the Multica project and the
  // dispatch agent, so the new entry carries both (multica_project,
  // multica_agent) instead of nulls a person has to fill in later.
  // register-gods-yaml: same --pantheon-home gate as link-pantheon-repos,
  // and likewise planned regardless of link-pantheon-repos's own outcome —
  // gods.yaml registration and the shared-repos-dir symlink are independent
  // facts about the repo, not sequenced steps of each other. state.hasGodsYamlEntry
  // is the idempotency signal (a real live check in probeState(), falling
  // back to the meta-manifest when that live check itself can't run — see
  // probeState()'s comment). Depends on a resolved repo name existing
  // already (true by construction here: planProvision() is never called
  // with a real `state` unless resolve-name already ran to completion in an
  // earlier invocation — see the no-name branch above).
  if (opts.pantheonHome && !state.hasGodsYamlEntry) {
    plan.push({
      step: 'register-gods-yaml',
      why: 'repo not yet registered in pantheon-v2 gods.yaml (opens a cross-repo PR)'
    });
  }
  // register-gate-steps (PANT-2260): the repo's merge gate is its tenant
  // registry `gate_steps`, seeded from its gods.yaml entry (GitHub Actions is
  // not used). A new entry gets its gate steps from register-gods-yaml, so
  // an existing entry can also need the new guard alongside its current steps.
  const needsGuard =
    wantsUpdates(opts) && (scaffold || state.hasUpdateContract) && !state.hasReleaseGuard;
  if (opts.pantheonHome && state.hasGodsYamlEntry && (!state.hasGateSteps || needsGuard)) {
    plan.push({
      step: 'register-gate-steps',
      why: state.hasGateSteps
        ? 'add release-guard to the existing gate'
        : 'pantheon-v2 gods.yaml entry has no gate_steps (Pantheon merge gate; opens a cross-repo PR)'
    });
  }
  // install-issues-webhook / import-open-issues (PANT-3790): connect the
  // repo's GitHub issues to the board. Planned once PANTHEON_WEBHOOK_URL
  // names core-api's public receiver (probeState() reports when it is unset).
  // The hook goes in first so no issue opened during the backfill is missed;
  // the backfill is idempotent (core-api only links issues that have a ticket).
  if (opts.pantheonHome && state.issuesWebhook?.checked) {
    if (!state.issuesWebhook.ok) {
      plan.push({
        step: 'install-issues-webhook',
        why: `Pantheon issues webhook ${state.issuesWebhook.state || 'missing'} (GitHub issues never become tickets)`
      });
    }
    if (!state.issuesWebhook.ok || state.issuesWebhook.untracked !== 0) {
      plan.push({
        step: 'import-open-issues',
        why: 'open GitHub issues without a ticket (core-api import-open)'
      });
    }
  }
  if (multica && opts.kickoff) {
    plan.push({ step: 'hive-wiring', why: 'kickoff + multica-init requested' });
    // PANT-3789: the repo's planned stories (.pHive/epics) become tickets;
    // idempotent by each ticket's vulcan_story metadata.
    plan.push({ step: 'story-tickets', why: 'kickoff: file .pHive stories as Multica tickets' });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Side-effectful executor
// ---------------------------------------------------------------------------

/** Observe current GitHub / local / registry / meta state for a slug.
 *
 * Async (unlike every other probe in this function, which shells out via the
 * synchronous injectable `run`): register-mnemosyne-scope's idempotency
 * check is a real HTTP GET (Mnemosyne has no CLI at all -- see
 * lib/exec.mjs's runHttp()), so this is the first probe that genuinely has
 * to await something. Every existing call site (provision() below, and
 * every direct test caller) must `await probeState(...)`. */
export async function probeState(
  slug,
  {
    run = defaultRun,
    runHttp = defaultRunHttp,
    codeRoot = DEFAULT_CODE_ROOT,
    metaRepo: metaRepoOpt = undefined,
    profile: profileOpt = undefined,
    multicaHome = undefined,
    env = process.env,
    workspace = undefined,
    pantheonHome = undefined,
    pantheonReposDir = undefined,
    settings = undefined,
    updateContract = false
  } = {}
) {
  const { repo } = parseSlug(slug);
  // vs-09: no Multica probe unless tickets is multica; no meta read unless
  // places.meta_repo is set.
  const multica = usesMultica(settings);
  const metaRepo = metaRepoFor(metaRepoOpt, settings);
  // PANT-1312: a missing named profile throws here rather than every multica
  // probe below failing and reading as "not registered".
  const profile = resolveProfile(profileOpt, env);
  if (multica) assertMulticaProfile(profile, { multicaHome });
  const local = localPathFor(repo, codeRoot);

  const repoExists = run('gh', ['repo', 'view', slug, '--json', 'name']).code === 0;
  // The registry entry (pantheon-v2 gods.yaml) is read once, here: its
  // working_branch is the first branch the working-branch probe tries
  // (PANT-3792), and register-gods-yaml / register-gate-steps reuse it below.
  const godsCheck = pantheonHome
    ? checkGodsYamlRegistered(run, pantheonV2CheckoutPath(pantheonHome), repo, slug)
    : null;
  let hasDefaultBranch = false;
  let hasDevBranch = false;
  // S-8: a legacy registry working_branch cannot lower a required git layer.
  const legacyBranch = legacyWorkingBranch(settings, registeredWorkingBranch(godsCheck));
  let workingBranch = legacyBranch.branch || 'dev';
  // No branch policy to enforce (git layer allowed, off or open): nothing to do.
  const branchPolicy = desiredBranchPolicy(settings);
  let hasBranchPolicy = !branchPolicy;
  if (repoExists) {
    const branches = probeBranches(run, slug, { registered: legacyBranch.branch });
    ({ hasDefaultBranch, hasDevBranch } = branches);
    if (branches.workingBranch) workingBranch = branches.workingBranch;
    if (branchPolicy)
      hasBranchPolicy = probeBranchPolicy(run, slug, { policy: branchPolicy }).matches;
  }
  const hasUpdateContract =
    updateContract && settings?.base !== 'plain' && hasDevBranch
      ? probeUpdateContract(run, slug, workingBranch)
      : undefined;
  const hasReleaseGuard = godsCheck?.gateSteps?.some?.((g) => g.step === guardStep.step);
  const hasLocalCheckout = fs.existsSync(path.join(local, '.git'));
  // Plain fs check against the local checkout — no gh/multica call needed,
  // unlike every other probe above.
  let hasVisionScaffold = fs.existsSync(path.join(local, VISION_SCAFFOLD_RELPATH));

  const reg = multica
    ? run('multica', [...profileArgs(profile), 'repo', 'list', '--output', 'json'])
    : { code: 0, stdout: '' };
  const inMulticaRegistry =
    reg.code === 0 && normalizeSlug(reg.stdout).includes(normalizeSlug(slug));
  // A failed `repo list` is not the same as "not registered": surface why.
  const multicaRegistryError =
    reg.code === 0
      ? undefined
      : (reg.stderr || reg.stdout || 'multica repo list failed').trim().slice(0, 300);

  const metaFile = metaRepo ? path.join(metaRepo, 'repos.yaml') : null;
  let inMeta = false;
  // metaEntry drives the p-09 item-status map below. readMetaEntry() itself
  // never throws (see lib/meta-manifest.mjs) — this try/catch exists only to
  // guard fs.readFileSync (missing/unreadable meta repo path). Either
  // failure mode (unreadable file, or a readable-but-garbled file) leaves
  // metaEntry === null, and itemStatus(null, x) is 'missing' for every item
  // — i.e. probeState() degrades to EXACTLY today's pre-p-09 behavior
  // (every has* flag driven only by the live gh/fs checks above) rather than
  // crashing. This is the hard "malformed manifest -> all missing" contract
  // this story requires; see test/meta-manifest.test.mjs and the dedicated
  // provision.test.mjs coverage for it.
  let metaEntry = null;
  if (metaFile) {
    try {
      const metaText = fs.readFileSync(metaFile, 'utf8');
      inMeta = metaHasRepo(metaText, slug);
      metaEntry = readMetaEntry(metaText, slug);
    } catch {
      /* no meta file / unreadable meta repo path */
    }
  }

  // p-09: fold the meta-manifest's per-item status in ALONGSIDE the live
  // checks above, not instead of them — an item recorded 'done' in a past
  // run still counts even if today's live gh call is down/rate-limited/
  // ambiguous (repoExists briefly false due to a transient API hiccup,
  // etc). This is deliberately a one-way OR: the manifest can only make a
  // flag MORE true, never override a live "yes it's there" back to false.
  // hasDefaultBranch/inMulticaRegistry/hasLocalCheckout aren't included here
  // — they have no corresponding tracked checklist item (only the 5 steps
  // this epic introduced do: seed-dev-branch, configure-branch-policy,
  // setup-vision, plus the decision-only setup-branding handled via
  // hasBranding below; resolve-name has no per-repo signal at all, since it
  // runs before any slug/state exists — see planProvision()'s comment).
  hasDevBranch = hasDevBranch || itemStatus(metaEntry, 'seed-dev-branch') === 'done';
  hasBranchPolicy = hasBranchPolicy || itemStatus(metaEntry, 'configure-branch-policy') === 'done';
  hasVisionScaffold = hasVisionScaffold || itemStatus(metaEntry, 'setup-vision') === 'done';

  // setup-branding has NO live check at all (its dispatch is fire-and-forget
  // — there's nothing on GitHub/multica to probe for "is this repo
  // branded?"). The manifest is therefore the ONLY source of truth: 'done'
  // or 'pending-decision' both mean "don't re-plan / don't re-dispatch" —
  // see planProvision()'s comment for why 'pending-decision' also counts.
  const brandingStatus = itemStatus(metaEntry, 'setup-branding');
  const hasBranding = brandingStatus !== 'missing';

  // plan-product-ui: the local profile's UI declaration (no profile reads as
  // undeclared), else the manifest's record of an already filed ticket.
  let localProfileText = null;
  try {
    localProfileText = fs.readFileSync(path.join(local, VISION_SCAFFOLD_RELPATH), 'utf8');
  } catch {
    // no local profile yet: undeclared
  }
  const hasUiPlan =
    itemStatus(metaEntry, 'plan-product-ui') !== 'missing' ||
    !needsUiPlan(readProductStandard(parseProfile(localProfileText)));

  // link-pantheon-repos (Pantheon-integration layer, --pantheon-home-gated):
  // a plain fs check, same shape as hasVisionScaffold above — no gh/multica
  // call needed. Only probed at all when the operator opted in via
  // --pantheon-home; otherwise both flags stay false and the step is never
  // planned (see planProvision()).
  let pantheonLinkPath = null;
  let hasPantheonLink = false;
  let hasPantheonLinkConflict = false;
  if (pantheonHome) {
    pantheonLinkPath = pantheonRepoLinkPath(repo, { pantheonHome, pantheonReposDir });
    try {
      const st = fs.lstatSync(pantheonLinkPath);
      if (st.isSymbolicLink()) {
        const target = fs.readlinkSync(pantheonLinkPath);
        const resolvedTarget = path.resolve(path.dirname(pantheonLinkPath), target);
        hasPantheonLink = resolvedTarget === path.resolve(local);
      } else {
        // Something real (file or directory) already sits at the expected
        // symlink path — the guard case that must error, never silently
        // proceed or get force-overwritten. See planProvision()/provision().
        hasPantheonLinkConflict = true;
      }
    } catch {
      /* nothing at pantheonLinkPath yet (ENOENT) — neither linked nor
         conflicting; link-pantheon-repos will be planned to create it. */
    }
  }

  // register-gods-yaml (Pantheon-integration layer, --pantheon-home-gated):
  // this one is trickier to "probe" live every time than link-pantheon-repos
  // above — it requires a REAL git read against a DIFFERENT repo
  // (pantheon-v2), not just a local fs check. Attempt the live check first;
  // if it itself can't run (pantheon-v2 checkout missing entirely, its git
  // commands failing), fall back to the meta-manifest's own item-status map
  // — mirroring exactly how p-09 established manifest-as-fallback for
  // setup-branding above — rather than crashing probeState() or leaving the
  // step permanently unplannable whenever pantheon-v2 is briefly
  // unreachable.
  let hasGodsYamlEntry = false;
  let hasGateSteps = false;
  if (pantheonHome) {
    const check = godsCheck;
    hasGodsYamlEntry = check.ok
      ? check.hasEntry
      : itemStatus(metaEntry, 'register-gods-yaml') === 'done';
    // register-gate-steps (PANT-2260): same live check, same fallback.
    hasGateSteps = check.ok
      ? check.hasGateSteps
      : itemStatus(metaEntry, 'register-gate-steps') === 'done';
  }

  // create-multica-project (Pantheon-integration layer, --pantheon-home-gated):
  // a real, per-god Multica *project*, distinct from the generic repo-registry
  // entry inMulticaRegistry already tracks above. --workspace future-proofs
  // for either outcome of the still-open pant-124 workspace-hierarchy
  // decision without this depending on its resolution — it's a narrow,
  // explicit override of the existing profile default, never a new hierarchy
  // concept on its own. PANT-2110: the live check parses `multica project list
  // --output json` and matches on TITLE — whole-title equality ignoring case
  // against multicaProjectTitle(repo), the same naming/reuse rule pantheon-v2's
  // god-project-reconciler.ts uses — never a substring of the raw stdout (the
  // old normalizeSlug(stdout).includes(repo) shape matched `fama` inside
  // `fama-build`). Falls back to the meta-manifest item-status map (same
  // fallback pattern hasGodsYamlEntry established above) when the live check
  // itself fails/errors.
  // REAL BUG FIXED 2026-09-12 (Firefly Events onboarding): `--workspace` is not
  // a real multica CLI flag at all (confirmed via `multica project list
  // --help`), and defaulting an unresolved override to `profile` conflated two
  // different concepts -- a profile's own stored default workspace is what the
  // CLI already falls back to when no --workspace-id is passed at all, so the
  // correct "no explicit override" behavior is to pass nothing, not the
  // profile name. See lib/multica-workspace.mjs's header comment for the full
  // story. workspaceIdArgs(undefined) is `[]` -- exactly the old behavior's
  // intent when no explicit workspace override was given.
  const workspaceIdResult = multica
    ? resolveWorkspaceId(run, workspace, profile)
    : { ok: true, id: undefined };
  const resolvedWorkspaceId = workspaceIdResult.ok ? workspaceIdResult.id : undefined;
  let hasMulticaProject = false;
  let multicaProjectId = undefined;
  if (multica && pantheonHome) {
    const proj = run('multica', [
      'project',
      'list',
      ...workspaceIdArgs(resolvedWorkspaceId),
      '--output',
      'json',
      ...profileArgs(profile)
    ]);
    if (proj.code === 0) {
      const existing = findMulticaProjectByTitle(parseMulticaProjectList(proj.stdout), repo);
      hasMulticaProject = !!existing;
      multicaProjectId = existing
        ? (existing.id ?? existing.projectId ?? existing.project_id)
        : undefined;
    } else {
      hasMulticaProject = itemStatus(metaEntry, 'create-multica-project') === 'done';
    }
  }

  // create-dispatch-agent (Pantheon-integration layer, --pantheon-home-gated,
  // LAST step of this layer): a real, dispatchable Multica build agent for
  // this repo, distinct from the generic Multica *project* above. Mirrors
  // hasMulticaProject's exact list-check shape (`multica agent list
  // --workspace <resolved> --output json`, normalizeSlug/includes against
  // this repo's own dispatch-agent name -- see dispatchAgentName()), and
  // falls back to the meta-manifest item-status map (same fallback pattern
  // every other --pantheon-home-gated step above established) when the live
  // check itself fails/errors.
  let hasDispatchAgent = false;
  if (multica && pantheonHome) {
    const agentListName = dispatchAgentName(repo);
    const agents = run('multica', [
      'agent',
      'list',
      ...workspaceIdArgs(resolvedWorkspaceId),
      '--output',
      'json',
      ...profileArgs(profile)
    ]);
    hasDispatchAgent =
      agents.code === 0
        ? normalizeSlug(agents.stdout).includes(agentListName)
        : itemStatus(metaEntry, 'create-dispatch-agent') === 'done';
  }

  // register-mnemosyne-scope (Pantheon-integration layer, --pantheon-home-gated):
  // Mnemosyne has no CLI at all, so this is the first --pantheon-home-gated
  // probe that goes over HTTP (runHttp) rather than shelling out via `run`.
  // Mnemosyne has no per-lane GET route (GET /lanes/:repo is a 404 for every
  // repo), so existence is read from GET /scopes, whose `scopes` object is
  // keyed by scope name. A 200 with a parseable `scopes` object is a LIVE,
  // authoritative answer either way (repo key present -> true, absent ->
  // false). Anything else (a network error/timeout from runHttp -- code 1,
  // see lib/exec.mjs -- a non-200 status, or a body without a `scopes`
  // object) is a live-check FAILURE, not an answer: fall back to the
  // meta-manifest's item-status map, same fallback pattern
  // hasGodsYamlEntry/hasMulticaProject established above, rather than
  // crashing probeState() or guessing.
  let hasMnemosyneScope = false;
  if (pantheonHome && usesMnemosyne(settings)) {
    const coreApi = resolveCoreApiConfig(env || process.env, { run });
    const liveScopes = coreApi.ok ? (await fetchMnemosyneScopes(runHttp, coreApi)).scopes : null;
    hasMnemosyneScope = liveScopes
      ? Object.prototype.hasOwnProperty.call(liveScopes, repo)
      : itemStatus(metaEntry, 'register-mnemosyne-scope') === 'done';
  }

  // The Pantheon issues webhook and open issues without a ticket (PANT-3790).
  // Live reads only; without PANTHEON_WEBHOOK_URL there is nothing to install
  // against, so the check is skipped and the reason recorded.
  let issuesWebhook;
  if (pantheonHome) {
    const target = resolveWebhookUrl(env || process.env);
    if (!target.ok) {
      issuesWebhook = { checked: false, reason: target.error };
    } else if (!repoExists) {
      issuesWebhook = { checked: true, ok: false, state: 'missing', untracked: null };
    } else {
      const hook = probeIssuesWebhook(run, slug, { url: target.url });
      const issues = findUntrackedIssues(run, slug);
      issuesWebhook = {
        checked: true,
        ok: hook.ok && hook.state === 'ok',
        state: hook.ok ? hook.state : 'unreadable',
        ...(hook.ok && hook.problems.length ? { problems: hook.problems } : {}),
        // null: the lookup failed, so the backfill runs (it is idempotent).
        untracked: issues.ok ? issues.untracked.length : null
      };
    }
  }

  return {
    slug,
    repo,
    local,
    metaFile,
    repoExists,
    hasDefaultBranch,
    hasDevBranch,
    workingBranch,
    hasBranchPolicy,
    hasLocalCheckout,
    hasVisionScaffold,
    inMulticaRegistry,
    ...(multicaRegistryError ? { multicaRegistryError } : {}),
    inMeta,
    metaEntry,
    hasBranding,
    brandingStatus,
    hasUiPlan,
    pantheonLinkPath,
    hasPantheonLink,
    hasPantheonLinkConflict,
    hasGodsYamlEntry,
    hasGateSteps,
    ...(hasUpdateContract !== undefined ? { hasUpdateContract } : {}),
    ...(hasReleaseGuard ? { hasReleaseGuard } : {}),
    hasMulticaProject,
    ...(multicaProjectId !== undefined ? { multicaProjectId } : {}),
    hasDispatchAgent,
    hasMnemosyneScope,
    ...(issuesWebhook ? { issuesWebhook } : {})
  };
}

/** Best-effort project id extraction from `multica project create` stdout —
 * same shape as lib/dispatch.mjs's extractTaskId(): try JSON first
 * (id/projectId/project_id), fall back to the raw trimmed stdout.
 *
 * Exported (w-04) so lib/adapters/multica.mjs can reuse this EXACT parsing
 * logic for its own createWorkspace/syncProject methods rather than
 * reimplementing it — same "no per-god Multica project id parsing lives in
 * two places" reasoning as every other shared helper in this file. */
export function extractMulticaProjectId(stdout = '') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed.id ?? parsed.projectId ?? parsed.project_id ?? undefined;
  } catch {
    return trimmed;
  }
}

/** Parse `multica agent get <name>` stdout for its instructions text: try
 * JSON first for an `instructions` string field (the expected real shape --
 * same try-JSON-then-raw-stdout order as extractMulticaProjectId() above),
 * falling back to the raw trimmed stdout AS the instructions text itself
 * when the output either isn't valid JSON at all, or IS valid JSON but
 * doesn't carry a usable `instructions` field -- some `multica` CLI
 * configurations may print plain instructions text directly rather than a
 * JSON envelope. Returns '' (never throws) when there is nothing usable
 * either way, which the create-dispatch-agent case below treats as a clear
 * ok:false error rather than creating an agent with empty instructions. */
function extractReferenceInstructions(stdout = '') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed.instructions === 'string' && parsed.instructions.trim()) {
      return parsed.instructions;
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Best-effort meta-manifest item-status recording: reads the current meta
 * file text (if any — a missing file just means "start from empty", same
 * degrade-safe fallback writeMetaEntry already provides), merges
 * `{ [itemId]: status }` into this repo's items map, and writes the result
 * back. Returns `null` on success, or a short warning string on failure.
 *
 * Deliberately never throws: a failure here (unreadable/missing meta repo
 * directory, unwritable disk, etc) must never fail the provision() run
 * itself — the calling step's own ok/detail already reflects whether the
 * REAL action (the git push, the gh PATCH, the file write...) succeeded.
 * This is purely Vulcan's own bookkeeping on top of that.
 */
function recordItemStatuses(metaFile, slug, items) {
  // vs-09: no meta repo (places.meta_repo empty) records nothing.
  if (!metaFile || !items || Object.keys(items).length === 0) return null;
  try {
    let cur = '';
    try {
      cur = fs.readFileSync(metaFile, 'utf8');
    } catch {
      /* meta file doesn't exist yet — writeMetaEntry() still degrades
         safely and creates a fresh one below */
    }
    const next = writeMetaEntry(cur, slug, { items });
    fs.writeFileSync(metaFile, next);
    return null;
  } catch (e) {
    return `meta-manifest item-status write failed (best-effort, non-fatal): ${String(e.message)}`;
  }
}

/** The meta manifest's text, or `null` when it can't be read. */
function readMetaFileText(metaFile) {
  if (!metaFile) return null;
  try {
    return fs.readFileSync(metaFile, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Commit the meta manifest (repos.yaml only, nothing else in that repo) after
 * a run changed it, so a provision never leaves the meta repo dirty without
 * saying so (PANT-1315). Local commit only: it is not pushed, and the detail
 * says so. Never throws; every way this can fail comes back as
 * `{ committed: false, detail: '... NOT committed: <why>' }` for the report.
 *
 * @returns {{committed: boolean, detail: string, sha?: string}}
 */
export function commitMetaManifest(run, { metaRepo, metaFile, slug }) {
  const file = path.basename(metaFile);
  const not = (why) => ({ committed: false, detail: `${file} is NOT committed: ${why}` });
  const err = (r) => (r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 200);
  try {
    const inside = run('git', ['-C', metaRepo, 'rev-parse', '--is-inside-work-tree']);
    if (inside.code !== 0 || (inside.stdout || '').trim() !== 'true') {
      return not(`${metaRepo} is not a git work tree`);
    }
    const status = run('git', ['-C', metaRepo, 'status', '--porcelain', '--', file]);
    if (status.code !== 0) return not(`git status failed: ${err(status)}`);
    if ((status.stdout || '').trim() === '') {
      // Clean for git: either it matches HEAD, or git doesn't track it at all
      // (ignored), which is not "committed".
      const tracked = run('git', ['-C', metaRepo, 'ls-files', '--error-unmatch', '--', file]);
      if (tracked.code !== 0) return not(`git does not track ${file} in ${metaRepo} (ignored?)`);
      return { committed: true, detail: `${file} already matches the last commit` };
    }
    const add = run('git', ['-C', metaRepo, 'add', '--', file]);
    if (add.code !== 0) return not(`git add failed: ${err(add)}`);
    const commit = run('git', [
      '-C',
      metaRepo,
      'commit',
      '-m',
      `chore(vulcan): record ${slug} in ${file}`,
      '--',
      file
    ]);
    if (commit.code !== 0) return not(`git commit failed: ${err(commit)}`);
    const head = run('git', ['-C', metaRepo, 'rev-parse', '--short', 'HEAD']);
    const sha = head.code === 0 ? (head.stdout || '').trim() : '';
    return {
      committed: true,
      sha,
      detail: `${file} committed${sha ? ` as ${sha}` : ''} in ${metaRepo} (local commit, not pushed)`
    };
  } catch (e) {
    return not(String(e.message));
  }
}

/** Single-item convenience wrapper around recordItemStatuses(). */
function recordItemStatus(metaFile, slug, itemId, status) {
  return recordItemStatuses(metaFile, slug, { [itemId]: status });
}

/**
 * Provision a repo end-to-end. Idempotent: re-running only fills gaps.
 * Returns { slug, local, url, plan, results[], meta } — a machine-readable
 * record. `meta` says whether this run changed repos.yaml and whether that
 * change is committed in the meta repo (`{ file, changed, committed, detail }`).
 *
 * `slugInput` (or `opts.name`) may be omitted entirely: when no name is
 * resolvable, there is no owner/repo to parseSlug()/probeState() against, so
 * Vulcan dispatches a naming decision (see the 'resolve-name' step below)
 * instead of throwing or guessing. Re-invoke with a resolved `--name`/slug
 * once the operator has picked one.
 */
export async function provision(slugInput, opts = {}) {
  const run = opts.run || defaultRun;
  const runHttp = opts.runHttp || defaultRunHttp;
  const codeRoot = opts.codeRoot || DEFAULT_CODE_ROOT;
  // vs-09: null when places.meta_repo is empty and no path was given.
  const metaRepo = metaRepoFor(opts.metaRepo, opts.settings);
  const multica = usesMultica(opts.settings);
  // PANT-1312: --profile / VULCAN_MULTICA_PROFILE, else the CLI's default
  // config. A named profile that doesn't exist fails before any step runs.
  const profile = resolveProfile(opts.profile, opts.env || process.env);
  if (multica) assertMulticaProfile(profile, { multicaHome: opts.multicaHome });
  // --workspace is a narrow, explicit override of the profile's own stored
  // default workspace -- pant-124 resolved to Option C (real workspace-per-
  // tenant separation) 2026-09-11/12. REAL BUG FIXED 2026-09-12: this used to
  // fall back to `profile` (a profile NAME, not a workspace identifier) and
  // pass it via a `--workspace` flag that doesn't exist on the real CLI at
  // all -- see lib/multica-workspace.mjs's header comment. Resolve to the
  // real UUID once here; every call site below splices workspaceIdArgs(...)
  // instead of a bare `--workspace <name>` pair.
  const workspaceIdResult = multica
    ? resolveWorkspaceId(run, opts.workspace, profile)
    : { ok: true, id: undefined };
  const workspaceId = workspaceIdResult.ok ? workspaceIdResult.id : undefined;
  const visibility = opts.public ? '--public' : '--private';
  const description = opts.description || '';
  // p-15 (import-mode): --verify-only (opts.verifyOnly, aliased from
  // opts.dryRun for callers that prefer that name) reuses the EXACT SAME
  // early-return-before-the-executor-loop code path opts.dry already
  // established (see the `if (dry) return ...` below) — probeState()/
  // planProvision() are pure reads either way, so there's no behavioral
  // reason to duplicate that short-circuit under a second, independent
  // branch. What's distinct is intent/semantics, not mechanism: opts.dry is
  // this file's original, generic "preview only" switch (untested, never
  // wired to any CLI flag before this story); opts.verifyOnly is `vulcan
  // import`'s dedicated safety gate — a promise to the operator that NOTHING
  // mutates. The returned record reflects both: `dry: true` whenever either
  // flag fired (it's always true that no execution happened), plus a
  // separate `verifyOnly` field so a caller can tell which switch asked for
  // that guarantee, in case that distinction ever matters later.
  const verifyOnly = !!opts.verifyOnly || !!opts.dryRun;
  const dry = !!opts.dry || verifyOnly;
  const pantheonHome = opts.pantheonHome;
  const pantheonReposDir = opts.pantheonReposDir;

  // A name is "supplied" via --name or the positional slug; --name wins if
  // both are given. Validate its shape (parseSlug's own owner/repo rules)
  // BEFORE anything else runs — in particular before any dispatch call.
  const nameCandidate = opts.name || slugInput;

  let slug = null;
  let repo, url, local, state;
  if (nameCandidate) {
    ({ slug, repo } = parseSlug(nameCandidate));
    url = sshUrl(slug);
    local = localPathFor(repo, codeRoot);
    state = await probeState(slug, {
      run,
      runHttp,
      codeRoot,
      metaRepo,
      profile,
      multicaHome: opts.multicaHome,
      env: opts.env || process.env,
      workspace: opts.workspace,
      pantheonHome,
      pantheonReposDir,
      updateContract: wantsUpdates(opts),
      settings: opts.settings
    });
  }

  const plan = planProvision(state, { ...opts, resolvedSlug: slug || undefined });
  const results = [];
  // duration_ms is wall time since the step started (or since the previous
  // record within the same step), feeding the run log's per-step timings.
  let stepMark = Date.now();
  const record = (step, ok, detail) => {
    const now = Date.now();
    results.push({ step, ok, detail, duration_ms: now - stepMark });
    stepMark = now;
  };

  // What repos.yaml held before any step ran, to tell at the end whether this
  // run changed it (and so whether there is anything to commit).
  const metaTextBefore = state ? readMetaFileText(state.metaFile) : null;

  // PANT-3788: what the gods.yaml entry records. Known up front when the
  // project/agent already exist, else filled in by this run's
  // create-multica-project / create-dispatch-agent (planned before the
  // gods.yaml steps).
  let multicaProjectId = (state && state.multicaProjectId) || null;
  let dispatchAgentReady = repo && state && state.hasDispatchAgent ? dispatchAgentName(repo) : null;
  // PANT-3789: the stories hive-wiring read from the kickoff clone, for
  // story-tickets.
  let hiveEpics = null;
  // vs-08: the repo override hive-wiring rendered under (AC1 provenance).
  let repoOverride = null;

  if (dry) {
    // Show create-dispatch-agent's resolved runtime in the plan. Only a
    // read (`multica agent list` + `agent get`) is needed, and only when
    // neither the flag nor the env var already answers it.
    const dispatchEntry = plan.find((p) => p.step === 'create-dispatch-agent');
    if (dispatchEntry) {
      const referenceAgent =
        opts.referenceAgent ||
        placeValue(opts.settings, 'reference_agent') ||
        DEFAULT_REFERENCE_AGENT;
      let resolved = resolveDispatchRuntimeId({
        runtimeId: opts.runtimeId,
        env: opts.env,
        referenceAgent
      });
      if (!resolved.ok) {
        const reference = fetchReferenceAgent(run, referenceAgent, { workspaceId, profile });
        resolved = resolveDispatchRuntimeId({
          runtimeId: opts.runtimeId,
          env: opts.env,
          referenceAgent,
          referenceStdout: reference.ok ? reference.stdout : '',
          referenceError: reference.ok ? undefined : reference.error
        });
      }
      if (resolved.ok) {
        dispatchEntry.runtimeId = resolved.id;
        dispatchEntry.runtimeSource = resolved.source;
      } else {
        dispatchEntry.runtimeError = resolved.error;
      }
    }
    const suiteMap = localSuiteMap(local);
    return {
      slug,
      local,
      url,
      dry: true,
      verifyOnly,
      state,
      plan,
      ...(suiteMap ? { suiteMap } : {})
    };
  }

  let includeGuard = wantsUpdates(opts) && state?.hasUpdateContract;
  function productGate() {
    const gate = resolveGateSteps(run, slug, {
      declared: opts.gateSteps,
      ref: state.workingBranch
    });
    if (gate.ok && includeGuard && !gate.steps.some((g) => g.step === guardStep.step)) {
      return { ...gate, steps: [...gate.steps, guardStep] };
    }
    return gate;
  }
  for (const { step } of plan) {
    stepMark = Date.now();
    switch (step) {
      case 'resolve-name': {
        // Never creates a repo — dispatches a naming-swarm task and files the
        // result as a real Consus decision for the operator to resolve. The
        // operator re-invokes `vulcan provision --name <chosen>` once decided;
        // no polling loop here (deliberately out of scope).
        //
        // p-09 note: deliberately NOT routed through recordItemStatus(). This
        // step only ever runs when there is no resolved `slug` at all (see
        // planProvision()) — the flat meta-manifest is keyed by repo name, so
        // there is no per-repo entry to attach a 'resolve-name' status to
        // yet. Once the operator picks a name and re-invokes with --name, the
        // very existence of a resolved slug IS the record of this decision
        // having been made; there's nothing further for probeState() to read
        // back for this particular item.
        const taskBrief = {
          title: 'Name for new repo',
          description:
            description ||
            'Vulcan needs a name for a newly-provisioned repository — no --name was supplied.'
        };
        const decisionSpec = { decision_type: 'choose', title: 'Name for new repo', options: [] };
        const dispatched = await dispatchAndDefer({
          taskBrief,
          decisionSpec,
          profile,
          workspaceId,
          run,
          runHttp
        });
        record(
          step,
          dispatched.ok,
          dispatched.ok
            ? {
                decisionId: dispatched.decisionId,
                decisionUrl: dispatched.decisionUrl,
                taskId: dispatched.taskId
              }
            : dispatched.error
        );
        break;
      }
      case 'setup-branding': {
        // Same dispatch-then-defer-to-Consus shape as resolve-name, but for a
        // /plugin-hive:brand-system run against the now-resolved repo. The
        // decisionSpec's `options` stand in for the brand-system skill's
        // eventual concept_directions output; since dispatch here is
        // fire-and-forget (no polling loop, same as resolve-name), it starts
        // empty and is filled in on a future re-invocation once p-09's
        // persistent memory can tell us the task resolved.
        const taskBrief = {
          title: `Branding for ${slug}`,
          description:
            description ||
            `Run /plugin-hive:brand-system for ${slug} to establish its brand identity.`
        };
        const decisionSpec = {
          decision_type: 'choose',
          title: `Branding for ${slug}`,
          options: []
        };
        const dispatched = await dispatchAndDefer({
          taskBrief,
          decisionSpec,
          profile,
          workspaceId,
          run,
          runHttp
        });
        let detail = dispatched.ok
          ? {
              decisionId: dispatched.decisionId,
              decisionUrl: dispatched.decisionUrl,
              taskId: dispatched.taskId
            }
          : dispatched.error;
        if (dispatched.ok) {
          // p-09: record 'pending-decision', not 'done' — the dispatch
          // itself only FILES a Consus decision, it doesn't resolve one.
          // 'pending-decision' is exactly what makes probeState()'s
          // hasBranding true (see there), so a rerun doesn't file a second,
          // duplicate branding decision while this one is still open.
          const warn = recordItemStatus(state.metaFile, slug, 'setup-branding', 'pending-decision');
          if (warn) detail = { ...detail, metaManifestWarning: warn };
        }
        record(step, dispatched.ok, detail);
        break;
      }
      case 'create-github-repo': {
        const args = ['repo', 'create', slug, visibility];
        if (description) args.push('--description', description);
        const r = run('gh', args);
        record(step, r.code === 0, (r.stderr || r.stdout).trim().slice(0, 300));
        break;
      }
      case 'seed-default-branch': {
        // Seed an initial commit in a clean temp clone so an empty repo gains a
        // `main` base branch. This is enabling wiring (a README), never feature code.
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-seed-${repo}-`));
        const readme = usesPantheonGate(opts.settings)
          ? `# ${repo}\n\n_Provisioned by Vulcan (the Pantheon Builder god)._\n`
          : `# ${repo}\n\n_Provisioned by Vulcan._\n`;
        let ok = false,
          detail = '';
        try {
          run('git', ['init', '-q', tmp], { cwd: tmp });
          run('git', ['-C', tmp, 'checkout', '-q', '-B', 'main']);
          fs.writeFileSync(path.join(tmp, 'README.md'), readme);
          run('git', ['-C', tmp, 'add', 'README.md']);
          run('git', ['-C', tmp, 'commit', '-q', '-m', 'chore: initial commit (Vulcan provision)']);
          run('git', ['-C', tmp, 'remote', 'add', 'origin', url]);
          const push = run('git', ['-C', tmp, 'push', '-u', 'origin', 'main']);
          ok = push.code === 0;
          detail = ok ? 'seeded main' : (push.stderr || push.stdout).trim().slice(0, 300);
        } catch (e) {
          detail = String(e.message);
        } finally {
          try {
            fs.rmSync(tmp, { recursive: true, force: true });
          } catch {
            // best-effort temp-dir cleanup; a leftover dir must not fail the step
          }
        }
        record(step, ok, detail);
        break;
      }
      case 'seed-dev-branch': {
        // Self-contained temp clone in seedDevBranch() (not a reuse of
        // seed-default-branch's tmp — that step already tears its own down).
        let { ok, detail } = seedDevBranch(run, { url, repo });
        if (ok) {
          // p-09: real, verifiable action (probeState's own hasDevBranch gh
          // check already covers this) — recording 'done' here is a
          // resilience fallback for when that live check is briefly
          // unavailable, not the primary signal.
          const warn = recordItemStatus(state.metaFile, slug, 'seed-dev-branch', 'done');
          if (warn) detail = `${detail} (${warn})`;
        }
        record(step, ok, detail);
        break;
      }
      case 'clone-local': {
        fs.mkdirSync(codeRoot, { recursive: true });
        const r = run('git', ['clone', url, local]);
        record(step, r.code === 0, (r.stderr || r.stdout).trim().slice(0, 300));
        break;
      }
      case 'fetch-local': {
        const r = run('git', ['-C', local, 'fetch', '--all', '--prune']);
        record(step, r.code === 0, r.code === 0 ? 'fetched' : (r.stderr || '').slice(0, 200));
        break;
      }
      case 'scaffold-update-contract': {
        const result = scaffoldUpdateContract(run, {
          slug,
          url,
          workingBranch: state.workingBranch
        });
        includeGuard = result.ok && !result.exempt;
        record(step, result.ok, result.detail);
        break;
      }
      case 'configure-branch-policy': {
        // Real, enforced merge-button settings — same repos/:slug PATCH
        // surface create-github-repo's GET counterpart in probeState()
        // reads. NOT branch-protection rules: this sets the default/allowed
        // merge behavior, not a hard block.
        const branchPolicy = desiredBranchPolicy(opts.settings);
        if (!branchPolicy) {
          record(step, true, 'skipped: the git layer is not written (no branch policy)');
          break;
        }
        const patch = applyBranchPolicy(run, slug, { policy: branchPolicy });
        if (!patch.ok) {
          record(step, false, patch.detail);
          break;
        }

        // Settings only (PANT-2260): no .github/workflows scaffold. GitHub
        // Actions is not used; the merge gate is the repo's tenant registry
        // gate_steps, registered by register-gods-yaml / register-gate-steps.
        let policyDetail = 'settings updated';
        // p-09: real, verifiable action — probeState's own hasBranchPolicy
        // GET check already covers this; recording 'done' here is a
        // resilience fallback for when that live check is briefly
        // unavailable, not the primary signal.
        const policyWarn = recordItemStatus(
          state.metaFile,
          slug,
          'configure-branch-policy',
          'done'
        );
        if (policyWarn) policyDetail = `${policyDetail} (${policyWarn})`;
        record(step, true, policyDetail);
        break;
      }
      case 'register-multica': {
        const args = [...profileArgs(profile), 'repo', 'add', url];
        if (description) {
          args.push('--description', description);
        }
        const r = run('multica', args);
        record(step, r.code === 0, (r.stderr || r.stdout).trim().slice(0, 200));
        break;
      }
      case 'record-meta': {
        let ok = false,
          detail = 'meta repo not found';
        try {
          const cur = fs.readFileSync(state.metaFile, 'utf8');
          if (!metaHasRepo(cur, slug)) {
            // A manifest that lost its final newline would otherwise get the
            // new entry glued onto its last line (PANT-1315).
            const sep = cur === '' || cur.endsWith('\n') ? '' : '\n';
            fs.appendFileSync(state.metaFile, sep + metaEntryYaml(slug, { description }));
          }
          ok = true;
          detail = 'recorded in repos.yaml';
        } catch (e) {
          detail = String(e.message);
        }

        // p-09: also (re-)initialize the item-status map for whichever of
        // this epic's tracked steps already succeeded EARLIER in this same
        // plan (record-meta runs after seed-dev-branch/configure-branch-policy
        // but before setup-branding/setup-vision — see planProvision()'s
        // fixed step order). Each of those steps already best-effort-records
        // its own status via recordItemStatus() at its own case above; this
        // is deliberately redundant (writeMetaEntry's merge is a no-op for an
        // unchanged key/value) rather than load-bearing on its own — purely
        // an extra safety net in case an individual step's own write attempt
        // failed transiently. Never flips `ok` false, only appends a warning.
        if (ok) {
          const doneSoFar = {};
          for (const r of results) {
            if (!r.ok) continue;
            if (r.step === 'setup-branding') doneSoFar[r.step] = 'pending-decision';
            else if (r.step === 'seed-dev-branch' || r.step === 'configure-branch-policy') {
              doneSoFar[r.step] = 'done';
            }
          }
          const warn = recordItemStatuses(state.metaFile, slug, doneSoFar);
          if (warn) detail = `${detail} (${warn})`;
        }
        record(step, ok, detail);
        break;
      }
      case 'setup-vision': {
        // Structure only — an empty, pending project-profile.yaml scaffold.
        // Never authors real content; a separate, later `vulcan kickoff`
        // command fills in the actual north_star answers.
        //
        // Defensive re-check right before writing, even though planProvision
        // already gated on !state.hasVisionScaffold: state can go stale
        // between probeState() and this step actually running (e.g. a
        // hand-edited or partially-filled-in file appears in between), and
        // this scaffold must NEVER clobber existing content, real or not.
        const profileDir = path.join(state.local, '.pHive');
        const profilePath = path.join(profileDir, 'project-profile.yaml');
        if (fs.existsSync(profilePath)) {
          // p-09: 'done' either way (freshly scaffolded, or already there) —
          // probeState's own fs.existsSync check already covers this live;
          // recording 'done' here is a resilience fallback for when that
          // live check can't reach the local checkout at all.
          const warn = recordItemStatus(state.metaFile, slug, 'setup-vision', 'done');
          record(
            step,
            true,
            warn
              ? `project-profile.yaml already exists — left untouched (never overwritten) (${warn})`
              : 'project-profile.yaml already exists — left untouched (never overwritten)'
          );
          break;
        }
        try {
          fs.mkdirSync(profileDir, { recursive: true });
          fs.writeFileSync(profilePath, visionScaffoldYaml(repo));
          const serverPath = path.join(state.local, LOCAL_NAMES_SERVER_RELPATH);
          if (!fs.existsSync(serverPath)) {
            fs.mkdirSync(path.dirname(serverPath), { recursive: true });
            fs.writeFileSync(serverPath, localNamesServerTemplate(repo));
          }
          const warn = recordItemStatus(state.metaFile, slug, 'setup-vision', 'done');
          record(
            step,
            true,
            warn
              ? `scaffolded empty project-profile.yaml (structure only; content via \`vulcan kickoff\`) (${warn})`
              : 'scaffolded empty project-profile.yaml (structure only; content via `vulcan kickoff`)'
          );
        } catch (e) {
          record(step, false, String(e.message));
        }
        break;
      }
      case 'plan-product-ui': {
        // PANT-3799: a planning ticket, never generated code. Filed once:
        // the manifest's 'done' makes probeState()'s hasUiPlan true on rerun.
        // Re-read the profile first: clone-local or setup-vision earlier in
        // this run may have brought in one that already declares the UI.
        let profileText = null;
        try {
          profileText = fs.readFileSync(path.join(state.local, VISION_SCAFFOLD_RELPATH), 'utf8');
        } catch {
          // still no profile: undeclared
        }
        if (!needsUiPlan(readProductStandard(parseProfile(profileText)))) {
          record(
            step,
            true,
            'project-profile.yaml already declares the UI (or exempts the repo); no ticket'
          );
          break;
        }
        const ticket = uiPlanTicket(slug);
        const args = [
          'issue',
          'create',
          ...workspaceIdArgs(workspaceId),
          '--title',
          ticket.title,
          '--description',
          ticket.description,
          ...(state.multicaProjectId ? ['--project', state.multicaProjectId] : []),
          ...profileArgs(profile)
        ];
        const r = run('multica', args);
        if (r.code !== 0) {
          record(
            step,
            false,
            (r.stderr || r.stdout || 'multica issue create failed').trim().slice(0, 300)
          );
          break;
        }
        const warn = recordItemStatus(state.metaFile, slug, 'plan-product-ui', 'done');
        const filed = `filed UI planning ticket: ${(r.stdout || '').trim().slice(0, 200)}`;
        record(step, true, warn ? `${filed} (${warn})` : filed);
        break;
      }
      case 'link-pantheon-repos': {
        // Pantheon-integration layer, --pantheon-home-gated: symlinks this
        // repo's local checkout into pantheon-v2's shared PANTHEON_REPOS_DIR
        // so it becomes visible to every containerized god with zero
        // redeploys.
        //
        // Defensive re-check right before touching the filesystem, same
        // pattern as setup-vision above: state can go stale between
        // probeState() and this step actually running (e.g. something else
        // creates a real file/dir at the target path in between). Never
        // fs.rmSync/overwrite a conflicting non-symlink path — surface a
        // clear, named error instead so a human notices and resolves it
        // manually.
        const linkPath =
          state.pantheonLinkPath || pantheonRepoLinkPath(repo, { pantheonHome, pantheonReposDir });
        let conflict = state.hasPantheonLinkConflict;
        try {
          const st = fs.lstatSync(linkPath);
          conflict = conflict || !st.isSymbolicLink();
        } catch {
          /* nothing at linkPath — no conflict */
        }
        if (conflict) {
          record(
            step,
            false,
            `link-pantheon-repos: refusing to touch ${linkPath} — a real file/directory ` +
              `(not a symlink) already exists there. Resolve manually (move or remove it), ` +
              `then re-run provision.`
          );
          break;
        }
        try {
          fs.mkdirSync(path.dirname(linkPath), { recursive: true });
          fs.symlinkSync(state.local, linkPath);
          const warn = recordItemStatus(state.metaFile, slug, 'link-pantheon-repos', 'done');
          record(
            step,
            true,
            warn
              ? `symlinked ${linkPath} -> ${state.local} (${warn})`
              : `symlinked ${linkPath} -> ${state.local}`
          );
        } catch (e) {
          record(step, false, String(e.message));
        }
        break;
      }
      case 'register-gods-yaml': {
        // The epic's single highest-risk step: opens a REAL pull request
        // against a SECOND, DIFFERENT repo (pantheon-v2) — never a local
        // file write, never a direct commit to pantheon-v2's default
        // branch. Per explicit operator decision this session, branch +
        // push + `gh pr create` is the intended mechanism, matching
        // pantheon-v2's own established cross-repo-change convention
        // (adopt an open PR rather than opening a second one). Same
        // --pantheon-home gating as link-pantheon-repos.
        // Defensive re-check right before doing anything — same pattern as
        // link-pantheon-repos/setup-vision above: state can go stale
        // between probeState() and this step's own turn in the switch (an
        // entry could have been registered by someone/something else in the
        // meantime), and this is also where a genuinely missing pantheon-v2
        // checkout surfaces as a clear, named error rather than a raw git
        // failure. The actual re-check + branch/patch/push/PR flow now
        // lives in registerGodsYaml() above (shared with
        // lib/adapters/pantheon.mjs, which calls the same function directly
        // rather than reimplementing this flow) — this case just layers its
        // own meta-manifest bookkeeping on top of that shared result.
        const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);
        // The entry carries the repo's gate steps when it has any (PANT-2260).
        // No gate yet (a fresh repo has no scripts/verify) is not a failure
        // here: register-gate-steps / `vulcan maintain` pick it up later.
        const gate = productGate();
        // PANT-3788: the entry's role is the operator's --description (its
        // first line), and it carries the project and agent made earlier in
        // this run, instead of a TODO role and nulls.
        const result = registerGodsYaml(run, {
          pantheonV2Path,
          repo,
          slug,
          phase: opts.godPhase,
          shape: opts.godShape,
          gateSteps: gate.ok ? gate.steps : [],
          role: description,
          multicaProject: multicaProjectId,
          multicaAgent: dispatchAgentReady
        });
        if (!result.ok) {
          record(step, false, result.detail);
          break;
        }
        const notes = [];
        if (!result.alreadyRegistered) {
          if (gate.ok && gate.steps.length)
            notes.push(`gate_steps: ${gate.steps.map((g) => g.step).join(', ')}`);
          if (!gate.ok || !gate.steps.length || gate.missing)
            notes.push(`no gate_steps (${gate.detail})`);
          if (!description.trim())
            notes.push(`role left as "${ROLE_PLACEHOLDER}" (no --description given)`);
          if (!multicaProjectId)
            notes.push('multica_project left null (no Multica project id this run)');
          if (!dispatchAgentReady)
            notes.push('multica_agent left null (no dispatch agent this run)');
        }
        const gateNote = notes.map((n) => `; ${n}`).join('');
        const warn = recordItemStatus(state.metaFile, slug, 'register-gods-yaml', 'done');
        record(step, true, `${result.detail}${gateNote}${warn ? ` (${warn})` : ''}`);
        break;
      }
      case 'register-gate-steps': {
        const gate = productGate();
        if (!gate.ok) {
          record(step, false, `register-gate-steps: ${gate.detail}`);
          break;
        }
        const result = registerGateSteps(run, {
          pantheonV2Path: pantheonV2CheckoutPath(pantheonHome),
          repo,
          slug,
          gateSteps: gate.steps
        });
        if (!result.ok) {
          record(step, false, result.detail);
          break;
        }
        const warn = recordItemStatus(state.metaFile, slug, 'register-gate-steps', 'done');
        record(step, true, warn ? `${result.detail} (${warn})` : result.detail);
        break;
      }
      case 'create-multica-project': {
        // A real, per-god Multica *project* — distinct from register-multica's
        // generic repo-registry entry above. pant-124 resolved to Option C
        // (real workspace-per-tenant separation) 2026-09-11/12 -- workspaceId
        // (resolved above, real UUID or undefined for the profile's own
        // default) targets it via the actual global --workspace-id flag;
        // --title (not a bare positional) is the real project-create flag.
        // PANT-2110: the title is multicaProjectTitle(repo) — the capitalised
        // god name, exactly what pantheon-v2's god-project-reconciler.ts
        // creates and reuses — never the lowercase repo name.
        const title = multicaProjectTitle(repo);
        // Defensive re-check right before creating — same stale-state pattern
        // as link-pantheon-repos/register-gods-yaml above: the reconciler (or
        // another Vulcan run) may have created the project between
        // probeState() and this step's turn. Reuse it and report its id
        // instead of creating a second one (PANT-899 Q1 option c).
        const listArgs = [
          'project',
          'list',
          ...workspaceIdArgs(workspaceId),
          '--output',
          'json',
          ...profileArgs(profile)
        ];
        const existingList = run('multica', listArgs);
        const existing =
          existingList.code === 0
            ? findMulticaProjectByTitle(parseMulticaProjectList(existingList.stdout), repo)
            : null;
        if (existing) {
          const existingId = existing.id ?? existing.projectId ?? existing.project_id;
          if (existingId) multicaProjectId = existingId;
          const warn = recordItemStatus(state.metaFile, slug, 'create-multica-project', 'done');
          const detail = existingId
            ? `reused existing Multica project "${existing.title}" (${existingId})`
            : `reused existing Multica project "${existing.title}"`;
          record(step, true, warn ? `${detail} (${warn})` : detail);
          break;
        }
        const args = [
          'project',
          'create',
          ...workspaceIdArgs(workspaceId),
          '--title',
          title,
          ...profileArgs(profile)
        ];
        const r = run('multica', args);
        if (r.code !== 0) {
          record(
            step,
            false,
            (r.stderr || r.stdout || 'multica project create failed').trim().slice(0, 300)
          );
          break;
        }
        let projectId = extractMulticaProjectId(r.stdout);
        // PANT-3788: ok only once the project is read back from the list.
        const readBack = run('multica', listArgs);
        const found =
          readBack.code === 0
            ? findMulticaProjectByTitle(parseMulticaProjectList(readBack.stdout), repo)
            : null;
        const foundId = found ? (found.id ?? found.projectId ?? found.project_id) : null;
        if (!foundId) {
          record(
            step,
            false,
            `multica project create reported success, but "${title}" is not in ` +
              `\`multica project list\`` +
              (readBack.code === 0
                ? ''
                : ` (list failed: ${(readBack.stderr || '').trim().slice(0, 200)})`) +
              '; re-run provision to retry'
          );
          break;
        }
        projectId = projectId || foundId;
        multicaProjectId = projectId;
        // p-12: the meta-manifest's items map only stores a plain status
        // string (see lib/meta-manifest.mjs) — no schema change forced here
        // for the project id. Record 'done' the same way every other
        // --pantheon-home-gated step does, and surface the real project id
        // (when parseable) in this step's own result detail instead.
        const warn = recordItemStatus(state.metaFile, slug, 'create-multica-project', 'done');
        const detail = projectId
          ? `created Multica project "${title}" (${projectId})`
          : `created Multica project "${title}"`;
        record(step, true, warn ? `${detail} (${warn})` : detail);
        break;
      }
      case 'register-mnemosyne-scope': {
        // Registers this repo as a Mnemosyne "lane" (scope) via Pantheon
        // core-api (PANT-2116): POST ${PANTHEON_API_URL}/api/memory/lanes with
        // the Vulcan caller token. Never calls Mnemosyne directly.
        const coreApi = resolveCoreApiConfig(opts.env || process.env, { run });
        if (!coreApi.ok) {
          record(step, false, `register-mnemosyne-scope: ${coreApi.error}`);
          break;
        }

        const lanesUrl = coreApiUrl(coreApi.baseUrl, CORE_API_ROUTES.MEMORY_LANES);
        const res = await runHttp('POST', lanesUrl, {
          headers: coreApi.headers,
          body: { name: repo, collection: repo }
        });

        // Mnemosyne's POST /lanes (proxied through core-api) is add-only: a
        // lane that is already in its config.toml answers 409. That is the end
        // state this step wants, so it's a successful no-op, not a failure --
        // this keeps re-runs idempotent even when the GET /api/memory/scopes
        // probe couldn't see the scope (e.g. a stale manifest fallback).
        if (res.code === 409) {
          const warn = recordItemStatus(state.metaFile, slug, 'register-mnemosyne-scope', 'done');
          const detail = `Mnemosyne scope ${repo} already registered (POST ${CORE_API_ROUTES.MEMORY_LANES} 409, no-op)`;
          record(step, true, warn ? `${detail} (${warn})` : detail);
          break;
        }

        if (res.code < 200 || res.code >= 300) {
          const raw = res.stderr || res.stdout || `HTTP ${res.code}`;
          record(
            step,
            false,
            redact(
              `register-mnemosyne-scope: POST ${lanesUrl} failed: ${raw}`,
              coreApi.token
            ).slice(0, 500)
          );
          break;
        }

        // dispatchAndDefer's own response-validation shape (lib/dispatch.mjs):
        // parse JSON, then require a recognizable identity field before ever
        // treating a 2xx as real success -- never silently return/record
        // success against an empty or unexpected body.
        let parsed;
        try {
          parsed = JSON.parse(res.stdout || '');
        } catch {
          record(
            step,
            false,
            'register-mnemosyne-scope: POST /lanes returned a schema mismatch: response body was not valid JSON'
          );
          break;
        }
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          (parsed.id === undefined && parsed.name === undefined)
        ) {
          record(
            step,
            false,
            'register-mnemosyne-scope: POST /lanes returned a schema mismatch: expected an id or name field in the response body'
          );
          break;
        }

        // PANT-3788: ok only once the scope is read back from GET /scopes.
        const readBack = await fetchMnemosyneScopes(runHttp, coreApi);
        if (!readBack.scopes || !Object.prototype.hasOwnProperty.call(readBack.scopes, repo)) {
          record(
            step,
            false,
            `register-mnemosyne-scope: POST /lanes answered ${res.code}, but scope ${repo} is not in ` +
              `GET ${CORE_API_ROUTES.MEMORY_SCOPES}` +
              (readBack.scopes ? '' : ` (${readBack.error})`) +
              '; re-run provision to retry'
          );
          break;
        }
        const warn = recordItemStatus(state.metaFile, slug, 'register-mnemosyne-scope', 'done');
        const detail = `registered Mnemosyne scope ${parsed.id ?? parsed.name} (read back from ${CORE_API_ROUTES.MEMORY_SCOPES})`;
        record(step, true, warn ? `${detail} (${warn})` : detail);
        break;
      }
      case 'create-dispatch-agent': {
        // The epic's other highest-risk step (alongside register-gods-yaml):
        // a real, dispatchable Multica build agent, with instructions
        // DERIVED from a live reference agent rather than a hardcoded
        // template. Per this epic's grill record (Finding 3) and the
        // resolved design discussion, a reference-agent GET failure is a
        // real, surfaced error -- NEVER a silent degrade to a stale
        // hardcoded template.
        //
        // `run()` shells out via execFileSync with an argv array (see
        // lib/exec.mjs) -- there is no shell in between, so passing the
        // full, possibly-multi-line instructions text as a single argv
        // element (`--instructions <text>`) has no quoting/length hazard
        // and needs no temp-file/`--instructions-file` indirection. This
        // matches every other multica flag in this file (--description,
        // --workspace, ...): a plain CLI argument, not a new mechanism.
        //
        // `multica agent get` takes an id, so a reference agent given by
        // name is resolved through `multica agent list` first (PANT-1313).
        const referenceAgent =
          opts.referenceAgent ||
          placeValue(opts.settings, 'reference_agent') ||
          DEFAULT_REFERENCE_AGENT;
        const reference = fetchReferenceAgent(run, referenceAgent, { workspaceId, profile });
        if (!reference.ok) {
          record(
            step,
            false,
            `create-dispatch-agent: cannot derive instructions without a real reference ` +
              `agent (no hardcoded-template fallback by design). ${reference.error}`
          );
          break;
        }
        const rawInstructions = extractReferenceInstructions(reference.stdout);
        if (!rawInstructions) {
          record(
            step,
            false,
            `create-dispatch-agent: \`multica agent get ${reference.id}\` (${referenceAgent}) returned no usable ` +
              `instructions text (empty body / no 'instructions' field and no raw stdout).`
          );
          break;
        }

        // DOCUMENTED ASSUMPTION: the reference agent's own repo name is
        // derived by stripping this codebase's own dispatchAgentName()
        // `<repo>-build` convention back off the reference agent's name --
        // e.g. "auriga-build" -> "auriga" -- rather than requiring a second,
        // separate --reference-repo flag. Falls back to the reference
        // agent's own full name when it doesn't follow that convention
        // (nothing to strip): substitution then simply finds no match and
        // is a no-op, rather than throwing.
        // The name comes from the fetched agent, so a reference given by id
        // still substitutes (and one with no readable name substitutes
        // nothing).
        const referenceName = reference.name || '';
        const referenceRepo = referenceName.replace(/-build$/, '');
        const derived = substituteRepoName(rawInstructions, referenceRepo, repo);

        const runtime = resolveDispatchRuntimeId({
          runtimeId: opts.runtimeId,
          env: opts.env,
          referenceAgent,
          referenceStdout: reference.stdout
        });
        if (!runtime.ok) {
          record(step, false, runtime.error);
          break;
        }

        const agentName = dispatchAgentName(repo);
        // The reference instructions name the reference agent itself: an
        // identity line and a "Pantheon-Agent: <name> (<id>)" commit trailer.
        // Repo-name substitution alone leaves the reference agent's id there
        // (PANT-1313), so the new agent would sign commits as another agent.
        // Its own id exists only after create: create with a pending marker,
        // then write the real identity with `multica agent update`.
        const carriesReferenceId = derived.toLowerCase().includes(reference.id.toLowerCase());
        const instructions = rewriteAgentIdentity(derived, {
          referenceId: reference.id,
          name: agentName,
          id: PENDING_AGENT_ID
        });
        // Real CLI shape: --workspace-id (resolved UUID), --name, and the
        // required --runtime-id resolved above.
        // PANT-3788: open to the workspace with a model, like the other
        // build agents; a private agent with no model is one the router
        // cannot start.
        const model = resolveDispatchAgentModel(reference.stdout, opts.env || process.env);
        if (!model) {
          record(
            step,
            false,
            `create-dispatch-agent: the reference agent ${referenceName || referenceAgent} has no ` +
              `model and VULCAN_AGENT_MODEL is unset, so ${agentName} would have no model. ` +
              `Set VULCAN_AGENT_MODEL (e.g. claude-opus-5-5) and re-run.`
          );
          break;
        }
        const create = run('multica', [
          'agent',
          'create',
          ...workspaceIdArgs(workspaceId),
          '--name',
          agentName,
          '--runtime-id',
          runtime.id,
          '--instructions',
          instructions,
          '--description',
          dispatchAgentDescription(repo, slug),
          '--permission-mode',
          'public_to',
          '--public-to-workspace',
          '--model',
          model,
          ...profileArgs(profile)
        ]);
        if (create.code !== 0) {
          record(
            step,
            false,
            (create.stderr || create.stdout || 'multica agent create failed').trim().slice(0, 300)
          );
          break;
        }
        let identityNote = '';
        let agentId;
        try {
          const created = JSON.parse(String(create.stdout || '').trim());
          if (typeof created?.id === 'string' && created.id.trim()) agentId = created.id.trim();
        } catch {
          // handled below: no id, no identity rewrite
        }
        if (carriesReferenceId) {
          const finish = (id) =>
            `Finish by hand: \`multica agent update ${id} --instructions <text>\` with ` +
            `"Pantheon-Agent: ${agentName} (${id})" as its trailer; a re-run skips this ` +
            `step because the agent now exists.`;
          if (!agentId) {
            record(
              step,
              false,
              `create-dispatch-agent: created ${agentName}, but \`multica agent create\` ` +
                `returned no agent id, so its identity line and commit trailer still hold ` +
                `the marker ${PENDING_AGENT_ID}. ${finish('<id>')}`
            );
            break;
          }
          const update = run('multica', [
            'agent',
            'update',
            agentId,
            '--instructions',
            rewriteAgentIdentity(derived, {
              referenceId: reference.id,
              name: agentName,
              id: agentId
            }),
            ...workspaceIdArgs(workspaceId),
            ...profileArgs(profile)
          ]);
          if (update.code !== 0) {
            record(
              step,
              false,
              `create-dispatch-agent: created ${agentName} (${agentId}), but writing its own ` +
                `identity failed, so its identity line and commit trailer still hold the ` +
                `marker ${PENDING_AGENT_ID}: ${cliError(update, 'multica agent update failed')}. ` +
                finish(agentId)
            );
            break;
          }
          identityNote = `, identity set to ${agentName} (${agentId})`;
        }
        // PANT-3788: ok only once the agent, read back, is one the router
        // can start.
        if (!agentId) {
          const found = resolveReferenceAgentId(run, agentName, { workspaceId, profile });
          if (found.ok) agentId = found.id;
        }
        if (!agentId) {
          record(
            step,
            false,
            `create-dispatch-agent: created ${agentName}, but could not find its id to read it ` +
              `back (\`multica agent create\` returned none and \`multica agent list\` has no match).`
          );
          break;
        }
        const got = run('multica', [
          'agent',
          'get',
          agentId,
          '--output',
          'json',
          ...workspaceIdArgs(workspaceId),
          ...profileArgs(profile)
        ]);
        let gotAgent = null;
        try {
          gotAgent = got.code === 0 ? JSON.parse(String(got.stdout || '').trim()) : null;
        } catch {
          gotAgent = null;
        }
        const problems =
          got.code === 0
            ? dispatchAgentProblems(gotAgent)
            : [`\`multica agent get ${agentId}\` failed: ${cliError(got, 'non-zero exit')}`];
        if (problems.length) {
          record(
            step,
            false,
            `create-dispatch-agent: created ${agentName} (${agentId}), but the router cannot start ` +
              `it: ${problems.join('; ')}. Fix: \`multica agent update ${agentId} --permission-mode ` +
              `public_to --public-to-workspace --model ${model}\`, then re-run.`
          );
          break;
        }
        dispatchAgentReady = agentName;
        const warn = recordItemStatus(state.metaFile, slug, 'create-dispatch-agent', 'done');
        const detail = `created dispatch agent ${agentName} (${agentId}; open to the workspace, model ${gotAgent.model}; instructions derived from ${referenceName || referenceAgent}, runtime ${runtime.id} from ${runtime.source})${identityNote}`;
        record(step, true, warn ? `${detail} (${warn})` : detail);
        break;
      }
      case 'install-issues-webhook': {
        const r = await installIssuesWebhook(run, slug, {
          env: opts.env || process.env,
          sleep: opts.sleep
        });
        record(step, r.ok, r.detail);
        break;
      }
      case 'import-open-issues': {
        const r = await importOpenIssues(slug, { env: opts.env || process.env, run, runHttp });
        record(step, r.ok, r.detail);
        break;
      }
      case 'hive-wiring': {
        // PANT-3789: kickoff writes the whole Hive file set in the one PR.
        const res = wireWaysOfWorking(run, {
          slug,
          url,
          repo,
          baseBranch: state.workingBranch || null,
          kickoff: true,
          settings: opts.settings
        });
        const outcome = hiveWiringOutcome(res);
        hiveEpics = outcome.epics;
        if (res.override) repoOverride = res.override;
        record(step, res.ok, outcome.detail);
        break;
      }
      case 'story-tickets': {
        if (!hiveEpics) {
          record(step, false, 'no .pHive epics read (hive-wiring did not run or failed)');
          break;
        }
        // The first ready story goes to the repo's build agent; no agent
        // yet is a finding, not a failure.
        const res = kickoffStoryTickets(run, {
          slug,
          repo,
          epics: hiveEpics,
          workspaceId,
          projectId: multicaProjectId || undefined,
          profile
        });
        record(step, res.ok, res.detail);
        break;
      }
      default:
        record(step, false, 'unknown step');
    }
  }

  // PANT-1315: several steps write repos.yaml (record-meta's entry, plus each
  // step's item status). Commit the file once, after the last of them, and
  // put the outcome in the report: `meta` on the record, and on the
  // record-meta step's own detail when that step ran and succeeded.
  let meta;
  if (state && state.metaFile) {
    const changed = readMetaFileText(state.metaFile) !== metaTextBefore;
    meta = changed
      ? {
          file: state.metaFile,
          changed,
          ...commitMetaManifest(run, { metaRepo, metaFile: state.metaFile, slug })
        }
      : {
          file: state.metaFile,
          changed,
          committed: false,
          detail: 'repos.yaml not changed by this run'
        };
    const recorded = results.find((r) => r.step === 'record-meta' && r.ok);
    if (recorded && changed) recorded.detail = `${recorded.detail}; ${meta.detail}`;
  }

  const finalSuiteMap = localSuiteMap(local);
  return {
    slug,
    local,
    url,
    plan,
    results,
    state,
    ...(meta ? { meta } : {}),
    ...(repoOverride ? { override: repoOverride } : {}),
    ...(finalSuiteMap ? { suiteMap: finalSuiteMap } : {})
  };
}

/**
 * The suite map proposed from the local clone (PANT-4224), or null when
 * there is no clone yet. `vulcan maintain` reports it until the repo has one;
 * a repo with no tests proposes status `no-tests`, never an empty map.
 */
export function localSuiteMap(local) {
  try {
    if (!local || !fs.statSync(local).isDirectory()) return null;
  } catch {
    return null;
  }
  return proposeSuiteMapFromDir(local);
}

/**
 * Prove a repo can accept build output the way an agent would: clone fresh into a
 * temp dir, branch, empty commit, push, open a PR, then close the PR + delete the
 * branch. If every step succeeds the repo is genuinely buildable.
 */
export function verify(slugInput, opts = {}) {
  const run = opts.run || defaultRun;
  const { slug, repo } = parseSlug(slugInput);
  const url = sshUrl(slug);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-verify-${repo}-`));
  const branch = `vulcan/verify-${opts.now || Date.now()}`;
  const steps = [];
  let stepMark = Date.now();
  const step = (name, r) => {
    const now = Date.now();
    steps.push({
      name,
      ok: r.code === 0,
      detail: (r.stderr || r.stdout || '').trim().slice(0, 160),
      duration_ms: now - stepMark
    });
    stepMark = now;
    return r.code === 0;
  };
  let prUrl = '';
  try {
    if (!step('clone', run('git', ['clone', '--depth', '1', url, tmp])))
      return { slug, ok: false, steps };
    step('branch', run('git', ['-C', tmp, 'checkout', '-B', branch]));
    fs.writeFileSync(path.join(tmp, '.vulcan-verify'), `verify ${new Date().toISOString()}\n`);
    step('add', run('git', ['-C', tmp, 'add', '.vulcan-verify']));
    step(
      'commit',
      run('git', ['-C', tmp, 'commit', '-m', 'chore: vulcan buildability smoke-test'])
    );
    if (!step('push', run('git', ['-C', tmp, 'push', '-u', 'origin', branch])))
      return { slug, ok: false, steps };
    const pr = run('gh', [
      'pr',
      'create',
      '--repo',
      slug,
      '--head',
      branch,
      '--title',
      'Vulcan buildability smoke-test',
      '--body',
      'Automated Vulcan verify. Safe to close.'
    ]);
    step('pr-create', pr);
    prUrl = (pr.stdout || '').trim().split('\n').pop();
    // cleanup — this is a smoke test, not real work
    if (prUrl) run('gh', ['pr', 'close', prUrl, '--repo', slug, '--delete-branch']);
    else run('git', ['-C', tmp, 'push', 'origin', '--delete', branch]);
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      // best-effort temp-dir cleanup; a leftover dir must not fail the smoke test
    }
  }
  const ok = steps.every((s) => s.ok);
  return {
    slug,
    ok,
    prUrl,
    steps,
    note: ok
      ? 'repo can accept agent build output (clone→branch→commit→push→PR)'
      : 'buildability check failed'
  };
}
