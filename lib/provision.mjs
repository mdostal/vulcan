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
import { dispatchAndDefer } from './dispatch.mjs';
import { readMetaEntry, writeMetaEntry, itemStatus } from './meta-manifest.mjs';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

export const DEFAULT_CODE_ROOT = path.join(os.homedir(), 'Documents/work/dostal/code');
export const DEFAULT_META_REPO = path.join(DEFAULT_CODE_ROOT, 'Dostal-Pantheon-Hive-v1');

// This repo's own .github/workflows/ is the canonical Pantheon CI pattern
// (ci.yml + promote.yml). configure-branch-policy scaffolds copies of these
// two files into a TARGET repo's checkout when missing — never reads or
// writes anywhere else, and never touches this path as a destination.
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const CANONICAL_WORKFLOWS_DIR = path.join(THIS_DIR, '..', '.github', 'workflows');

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
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  });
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
  // either, so there's nothing to branch dev from — skip it too. No opt-out
  // flag of its own yet (that's p-15's import-mode story); it always runs
  // when the gap exists, same as seed-default-branch today.
  if (!state.hasDevBranch && (state.hasDefaultBranch || !opts.noSeed)) {
    plan.push({ step: 'seed-dev-branch', why: 'dev integration branch not yet created off main' });
  }
  if (!state.hasLocalCheckout)
    plan.push({ step: 'clone-local', why: 'no local checkout at code root' });
  else plan.push({ step: 'fetch-local', why: 'refresh existing local checkout' });
  // configure-branch-policy is planned after clone-local/fetch-local (not
  // before): its executor scaffolds CI workflow files into state.local, so a
  // local checkout must already exist by the time it runs. It sets the real
  // merge-button settings (dev-integration, merge-commits-not-rebase) via
  // GitHub's repos/:slug PATCH endpoint — idempotent against probeState's
  // hasBranchPolicy check, same pattern as the other gap-filling steps here.
  if (!state.hasBranchPolicy) {
    plan.push({
      step: 'configure-branch-policy',
      why: 'merge-button settings not yet enforced (dev/main convention)'
    });
  }
  if (!state.inMulticaRegistry)
    plan.push({ step: 'register-multica', why: 'not in workspace repo registry' });
  if (!state.inMeta)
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
  if (!opts.noBrand && !state?.hasBranding) {
    plan.push({ step: 'setup-branding', why: 'brand identity not yet established' });
  }
  // setup-vision scaffolds an EMPTY project-profile.yaml (structure only —
  // a pending north_star block) into the local checkout, once a checkout
  // exists — already there, or about to be created by clone-local earlier
  // in this same plan — and no scaffold is present yet. Real content (the
  // actual north_star answers) is filled in later by a separate, later
  // `vulcan kickoff` command — never authored by Vulcan itself here.
  const willHaveLocalCheckout = state.hasLocalCheckout || plan.some((p) => p.step === 'clone-local');
  if (willHaveLocalCheckout && !state.hasVisionScaffold) {
    plan.push({
      step: 'setup-vision',
      why: 'no project-profile.yaml scaffold yet (structure only — real content via `vulcan kickoff`)'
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
  if (opts.kickoff) plan.push({ step: 'hive-wiring', why: 'kickoff + multica-init requested' });
  return plan;
}

// ---------------------------------------------------------------------------
// Side-effectful executor
// ---------------------------------------------------------------------------

/** Observe current GitHub / local / registry / meta state for a slug. */
export function probeState(
  slug,
  {
    run = defaultRun,
    codeRoot = DEFAULT_CODE_ROOT,
    metaRepo = DEFAULT_META_REPO,
    profile = 'dostal',
    pantheonHome = undefined,
    pantheonReposDir = undefined
  } = {}
) {
  const { repo } = parseSlug(slug);
  const local = localPathFor(repo, codeRoot);

  const repoExists = run('gh', ['repo', 'view', slug, '--json', 'name']).code === 0;
  let hasDefaultBranch = false;
  let hasDevBranch = false;
  let hasBranchPolicy = false;
  if (repoExists) {
    // Same `gh api .../branches` call answers both checks: hasDefaultBranch
    // just needs "any branches at all" (an empty repo has none), hasDevBranch
    // needs to actually look at the names for one called 'dev'.
    const br = run('gh', ['api', `repos/${slug}/branches`]);
    hasDefaultBranch = br.code === 0 && br.stdout.trim() !== '[]' && br.stdout.trim() !== '';
    if (br.code === 0) {
      try {
        const names = JSON.parse(br.stdout || '[]').map((b) => b.name);
        hasDevBranch = names.includes('dev');
      } catch {
        /* unparsable branches payload — treat as no dev branch */
      }
    }

    // Real merge-button settings live directly on the repo object (not the
    // separate branch-protection-rules API) — a plain GET of the same four
    // fields the PATCH step below writes. true only when ALL four already
    // match DESIRED_BRANCH_POLICY.
    const settings = run('gh', [
      'api',
      `repos/${slug}`,
      '--jq',
      '{allow_rebase_merge,allow_squash_merge,allow_merge_commit,delete_branch_on_merge}'
    ]);
    if (settings.code === 0) {
      try {
        const s = JSON.parse(settings.stdout || '{}');
        hasBranchPolicy = Object.entries(DESIRED_BRANCH_POLICY).every(([k, v]) => s[k] === v);
      } catch {
        /* unparsable settings payload — treat as not-yet-matching */
      }
    }
  }
  const hasLocalCheckout = fs.existsSync(path.join(local, '.git'));
  // Plain fs check against the local checkout — no gh/multica call needed,
  // unlike every other probe above.
  let hasVisionScaffold = fs.existsSync(path.join(local, VISION_SCAFFOLD_RELPATH));

  const reg = run('multica', ['--profile', profile, 'repo', 'list', '--output', 'json']);
  const inMulticaRegistry =
    reg.code === 0 && normalizeSlug(reg.stdout).includes(normalizeSlug(slug));

  const metaFile = path.join(metaRepo, 'repos.yaml');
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
  try {
    const metaText = fs.readFileSync(metaFile, 'utf8');
    inMeta = metaHasRepo(metaText, slug);
    metaEntry = readMetaEntry(metaText, slug);
  } catch {
    /* no meta file / unreadable meta repo path */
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

  return {
    slug,
    repo,
    local,
    metaFile,
    repoExists,
    hasDefaultBranch,
    hasDevBranch,
    hasBranchPolicy,
    hasLocalCheckout,
    hasVisionScaffold,
    inMulticaRegistry,
    inMeta,
    metaEntry,
    hasBranding,
    brandingStatus,
    pantheonLinkPath,
    hasPantheonLink,
    hasPantheonLinkConflict
  };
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
  if (!items || Object.keys(items).length === 0) return null;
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

/** Single-item convenience wrapper around recordItemStatuses(). */
function recordItemStatus(metaFile, slug, itemId, status) {
  return recordItemStatuses(metaFile, slug, { [itemId]: status });
}

/**
 * Provision a repo end-to-end. Idempotent: re-running only fills gaps.
 * Returns { slug, local, url, plan, results[] } — a machine-readable record.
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
  const metaRepo = opts.metaRepo || DEFAULT_META_REPO;
  const profile = opts.profile || 'dostal';
  const visibility = opts.public ? '--public' : '--private';
  const description = opts.description || '';
  const dry = !!opts.dry;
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
    state = probeState(slug, { run, codeRoot, metaRepo, profile, pantheonHome, pantheonReposDir });
  }

  const plan = planProvision(state, { ...opts, resolvedSlug: slug || undefined });
  const results = [];
  const record = (step, ok, detail) => results.push({ step, ok, detail });

  if (dry) return { slug, local, url, dry: true, state, plan };

  for (const { step } of plan) {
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
        const dispatched = await dispatchAndDefer({ taskBrief, decisionSpec, run, runHttp });
        record(
          step,
          dispatched.ok,
          dispatched.ok
            ? { decisionId: dispatched.decisionId, decisionUrl: dispatched.decisionUrl, taskId: dispatched.taskId }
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
        const dispatched = await dispatchAndDefer({ taskBrief, decisionSpec, run, runHttp });
        let detail = dispatched.ok
          ? { decisionId: dispatched.decisionId, decisionUrl: dispatched.decisionUrl, taskId: dispatched.taskId }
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
        const readme = `# ${repo}\n\n_Provisioned by Vulcan (the Pantheon Builder god)._\n`;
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
          } catch {}
        }
        record(step, ok, detail);
        break;
      }
      case 'seed-dev-branch': {
        // Same clone->branch->push shape as seed-default-branch, one branch
        // over: main stays the release branch, dev is branched off it as the
        // day-to-day integration branch. Self-contained temp clone (not a
        // reuse of seed-default-branch's tmp — that step already tears its
        // own down in its own finally block).
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-seed-dev-${repo}-`));
        let ok = false,
          detail = '';
        try {
          run('git', ['clone', '--depth', '1', url, tmp]);
          run('git', ['-C', tmp, 'fetch', 'origin', 'main']);
          run('git', ['-C', tmp, 'checkout', '-B', 'dev', 'origin/main']);
          const push = run('git', ['-C', tmp, 'push', '-u', 'origin', 'dev']);
          ok = push.code === 0;
          detail = ok ? 'seeded dev off main' : (push.stderr || push.stdout).trim().slice(0, 300);
        } catch (e) {
          detail = String(e.message);
        } finally {
          try {
            fs.rmSync(tmp, { recursive: true, force: true });
          } catch {}
        }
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
      case 'configure-branch-policy': {
        // Real, enforced merge-button settings — same repos/:slug PATCH
        // surface create-github-repo's GET counterpart in probeState()
        // reads. NOT branch-protection rules: this sets the default/allowed
        // merge behavior, not a hard block.
        const patch = run('gh', [
          'api',
          `repos/${slug}`,
          '-X',
          'PATCH',
          '-f',
          'allow_rebase_merge=false',
          '-f',
          'allow_squash_merge=false',
          '-f',
          'allow_merge_commit=true',
          '-f',
          'delete_branch_on_merge=false'
        ]);
        if (patch.code !== 0) {
          const raw = (patch.stderr || patch.stdout || '').trim();
          // Surface a clear, named-permission error rather than a raw gh
          // stderr blob — but never swallow the real detail, just prefix it.
          const isPermissionIssue =
            patch.code === 403 || /\b403\b|forbidden|scope|permission/i.test(raw);
          const detail = isPermissionIssue
            ? `configure-branch-policy: PATCH repos/${slug} was refused — likely missing repo admin permission ` +
              `(the "Administration" write scope on the GitHub token/app) needed to change merge-button settings. ` +
              `Raw gh error: ${raw.slice(0, 300)}`
            : raw.slice(0, 300);
          record(step, false, detail);
          break;
        }

        // Settings PATCH succeeded. Also scaffold the canonical Pantheon CI
        // workflow files into the TARGET repo's local checkout (state.local)
        // if the convention isn't already recorded there as code — this repo
        // (vulcan)'s own .github/workflows/ is only ever read from, never
        // written to, here.
        let scaffoldDetail = 'settings updated (ci.yml/promote.yml already present)';
        try {
          const workflowsDir = path.join(state.local, '.github', 'workflows');
          const ciDst = path.join(workflowsDir, 'ci.yml');
          const promoteDst = path.join(workflowsDir, 'promote.yml');
          const needsScaffold =
            !fs.existsSync(workflowsDir) || !fs.existsSync(ciDst) || !fs.existsSync(promoteDst);

          if (needsScaffold) {
            fs.mkdirSync(workflowsDir, { recursive: true });
            fs.copyFileSync(path.join(CANONICAL_WORKFLOWS_DIR, 'ci.yml'), ciDst);
            fs.copyFileSync(path.join(CANONICAL_WORKFLOWS_DIR, 'promote.yml'), promoteDst);
            run('git', [
              '-C',
              state.local,
              'add',
              '.github/workflows/ci.yml',
              '.github/workflows/promote.yml'
            ]);
            const commit = run('git', [
              '-C',
              state.local,
              'commit',
              '-m',
              'chore: scaffold CI workflows (Vulcan configure-branch-policy)'
            ]);
            const push = run('git', ['-C', state.local, 'push']);
            scaffoldDetail =
              commit.code === 0 && push.code === 0
                ? 'settings updated; scaffolded ci.yml/promote.yml into target checkout'
                : `settings updated; workflow scaffold commit/push failed: ${(push.stderr || commit.stderr || '').trim().slice(0, 200)}`;
          }
        } catch (e) {
          scaffoldDetail = `settings updated; workflow scaffold failed: ${String(e.message)}`;
        }
        // p-09: real, verifiable action — probeState's own hasBranchPolicy
        // GET check already covers this; recording 'done' here is a
        // resilience fallback for when that live check is briefly
        // unavailable, not the primary signal.
        const policyWarn = recordItemStatus(state.metaFile, slug, 'configure-branch-policy', 'done');
        if (policyWarn) scaffoldDetail = `${scaffoldDetail} (${policyWarn})`;
        record(step, true, scaffoldDetail);
        break;
      }
      case 'register-multica': {
        const args = ['--profile', profile, 'repo', 'add', url];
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
            fs.appendFileSync(state.metaFile, metaEntryYaml(slug, { description }));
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
      case 'hive-wiring': {
        // kickoff + multica-init are interactive Hive skills. The MVP records the
        // intent; the operator (or an agent shell) runs /hive:kickoff & multica-init
        // in the fresh checkout. See README "Hive wiring" for the exact commands.
        record(step, true, 'deferred to /hive:kickoff + /hive:multica-init (see README)');
        break;
      }
      default:
        record(step, false, 'unknown step');
    }
  }

  return { slug, local, url, plan, results, state };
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
  const step = (name, r) => {
    steps.push({
      name,
      ok: r.code === 0,
      detail: (r.stderr || r.stdout || '').trim().slice(0, 160)
    });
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
    } catch {}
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
