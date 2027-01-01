#!/usr/bin/env node
// Vulcan CLI — the Pantheon Builder god's entrypoint.
//
//   vulcan provision <owner/repo>   stand up repo + workspace so build stories land
//   vulcan verify    <owner/repo>   smoke-test that an agent build can land (branch+push+PR)
//   vulcan status    <owner/repo>   show observed provisioning state
//   vulcan maintain  <owner/repo>   report branch-policy/gate drift (--fix reapplies)
//   vulcan fleet                    baseline + maintain for every repo, one row each
//   vulcan workflows [owner/repo..] classify GitHub Actions workflows (report only)
//   vulcan skill install <dir>      install a Claude Code skill into a target
//   vulcan skill list               list installed skills
//   vulcan mcp add <name> <cmd..>   add an MCP server (opt-in driver)
//   vulcan workspace create|list|add-project|status   manage workspaces.yaml
//   vulcan agents provision         create the agents pantheon.gods.yaml maps
//   vulcan metrics                  summarize the local run log (TTR, success rate)
//   vulcan settings show|get <layer> read the owner settings (read-only)
//   vulcan settings set <layer> ...  change one layer (validated, history, weaken confirm)
//   vulcan settings accept-deviation <owner/repo> <layer>  accept a required-layer deviation
//   vulcan settings init [--set ours|plain]  first-run walk over the 16 layers, one atomic write
//   vulcan settings differences [owner/repo ...]  each repo's merged override vs the owner settings
//   vulcan reap [--remote]          report merged worktrees and branches (--apply removes them)
//   vulcan branches                 list never-merged branches; tickets; delete only on checked verdicts
//   vulcan lookalikes               report scripts that look alike across repos and scratch (report-only)
//   vulcan installed [owner/repo..] each product against the seven "installed" points, by evidence
//   vulcan app install|start|stop|update|record <product>  a product on this computer, from its releases
//
// Provisioning shells out to gh / git / multica; all of it is idempotent.
import {
  provision,
  probeState,
  verify,
  localPathFor,
  parseSlug,
  resolvePaths,
  sshUrl,
  kickoffStoryTickets,
  hiveWiringOutcome
} from '../lib/provision.mjs';
import { run as defaultRun } from '../lib/exec.mjs';
import { parseArgs, ArgsError, VALUE_FLAGS } from '../lib/cli-args.mjs';
import { installSkill, listSkills, addMcp } from '../lib/capabilities.mjs';
import { checkProvisionDrift, verifyProvisionBindings } from '../lib/bindings.mjs';
import { runKickoff } from '../lib/kickoff.mjs';
import { checkDecisions } from '../lib/decisions.mjs';
import { releaseGuard } from '../lib/release-guard.mjs';
import { maintain, formatMaintainReport } from '../lib/maintain.mjs';
import { resolveWorkingBranch, wireWaysOfWorking } from '../lib/ways-of-working.mjs';
import { removeWorkflowsPr, reportWorkflows, formatWorkflowsReport } from '../lib/workflows.mjs';
import {
  baselineGodsYamlPath,
  resolveBaselineRepos,
  runFleetBaseline,
  formatFleetReport
} from '../lib/fleet-baseline.mjs';
import {
  createWorkspace,
  listWorkspaces,
  getWorkspace,
  addProjectToWorkspace,
  computeWorkspaceChecklist,
  setWorkspaceChecklistField
} from '../lib/workspace.mjs';
import {
  resolveFleetRepos,
  runFleetCheck,
  fleetStatePath,
  readFleetState,
  writeFleetState,
  fileDriftTickets,
  formatFleetCheckReport
} from '../lib/fleet-check.mjs';
import { resolveProfile, resolveWorkspaceId } from '../lib/multica-workspace.mjs';
import { syncWorkspaceProjects } from '../lib/workspace-sync.mjs';
import { withRunLog, readRuns, summarizeRuns, formatSummary, runLogPath } from '../lib/runlog.mjs';
import { oneShotResult } from '../lib/one-shot.mjs';
import { GOD_PHASES, GOD_SHAPES } from '../lib/gods-yaml.mjs';
import { runAgentsProvision } from '../lib/agent-provision.mjs';
import { planReap, applyReap, formatReapReport, DEFAULTS as REAP_DEFAULTS } from '../lib/reap.mjs';
import { planRemoteReap, applyRemoteReap, formatRemoteReap } from '../lib/reap-remote.mjs';
import {
  planBranches,
  fileBranchTickets,
  noteOwnTickets,
  readVerdicts,
  applyVerdicts,
  formatBranches
} from '../lib/branches.mjs';
import { planLookalikes, formatLookalikes } from '../lib/lookalikes.mjs';
import {
  runInstalledCheck,
  formatInstalled,
  formatInstalledTable,
  fileInstalledGapIssues
} from '../lib/installed.mjs';
import { runApp, formatAppResult } from '../lib/app.mjs';
import {
  runSettingsSet,
  runAcceptDeviation,
  readMergedOverride,
  withRepoOverride,
  lastHistoryEntry,
  formatHistoryEntry
} from '../lib/settings-write.mjs';
import { runSettingsInit, lineAsker } from '../lib/settings-walk.mjs';
import {
  loadSettings,
  provenance,
  LAYER_IDS,
  layerRow,
  formatSettingsShow,
  formatSettingsGet,
  formatDifferences
} from '../lib/settings.mjs';
import { settingsDifferences } from '../lib/working-branch.mjs';
import { placePath, placeValue, usesMultica } from '../lib/layer-records.mjs';
import readline from 'node:readline/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);
let parsed;
try {
  parsed = parseArgs(rest);
} catch (e) {
  if (!(e instanceof ArgsError)) throw e;
  // PANT-3791: never fall back to a default (the whole fleet) on a bad flag.
  console.error(`vulcan: ${e.message}`);
  process.exit(2);
}
const { flags, pos, flagVal, flagVals } = parsed;
// vs-03: these commands load settings once per run (loadSettings(), the only
// settings reader) and pass the loaded object down as `settings`; every
// result and run-log record they write carries its provenance.
const SETTINGS_COMMANDS = new Set([
  'provision',
  'import',
  'maintain',
  'nurse',
  'baseline',
  'fleet',
  'kickoff'
]);
// vs-10 (S-30): the runs that change something. With no owner file they refuse
// before their first gh, git or multica call unless VULCAN_SETTINGS_SET or
// --settings-set names a shipped set (S-31). Report-only runs and --dry keep
// running on shipped "ours", labelled `shipped:ours (no owner file)`.
function isMutatingRun() {
  switch (cmd) {
    case 'provision':
      return !flags.has('--dry');
    case 'import':
      return !flags.has('--verify-only');
    case 'kickoff':
      return true;
    case 'baseline':
      return flags.has('--apply');
    case 'maintain':
      return flags.has('--fix');
    case 'nurse':
      return !flags.has('--dry');
    case 'fleet':
      // fleet --apply runs maintain --fix and nurse's PR on each repo.
      return flags.has('--apply');
    default:
      return false;
  }
}
let loadedSettings;
function runSettings() {
  if (loadedSettings === undefined) {
    try {
      loadedSettings = loadSettings({
        codeRoot: flagVal('--code-root') || process.env.VULCAN_CODE_ROOT || undefined,
        mutating: isMutatingRun(),
        settingsSet: flagVal('--settings-set')
      });
    } catch (e) {
      loadedSettings = null;
      die(e.message);
    }
  }
  return loadedSettings;
}
const settingsProv = (rep) =>
  loadedSettings ? provenance(loadedSettings, { overrides: repoOverrides(rep) }) : undefined;
// vs-08: the repo overrides a result used, for its settings provenance (AC1):
// a top-level `override` (maintain, provision) and each fleet row's.
function repoOverrides(rep) {
  const found = [];
  const add = (slug, o) => {
    if (o && o.sha256 && !o.refused) found.push({ repo: o.repo || slug, ...o });
  };
  add(rep?.slug, rep?.override);
  for (const row of rep?.results || []) add(row.slug, row.override);
  return found;
}
// --code-root/--meta-repo (or VULCAN_CODE_ROOT/VULCAN_META_REPO, then the
// settings' places.code_root/meta_repo): where local checkouts and the meta
// repo live, so import reuses an existing checkout.
const paths = () => {
  const settings = SETTINGS_COMMANDS.has(cmd) ? runSettings() : null;
  const codeRoot =
    flagVal('--code-root') ||
    process.env.VULCAN_CODE_ROOT ||
    (settings && placePath(settings, 'code_root')) ||
    undefined;
  let metaRepo = flagVal('--meta-repo') || process.env.VULCAN_META_REPO;
  const metaPlace = settings && !metaRepo ? placeValue(settings, 'meta_repo') : null;
  if (typeof metaPlace === 'string' && metaPlace.trim()) {
    // A bare name lives under the code root; a path is used as it is.
    metaRepo = /^(~|\/)/.test(metaPlace)
      ? placePath(settings, 'meta_repo')
      : path.join(resolvePaths({ codeRoot }).codeRoot, metaPlace);
  }
  const resolved = resolvePaths({ codeRoot, metaRepo });
  // vs-09: an empty places.meta_repo means no meta repo at all.
  return settings && !metaRepo ? { ...resolved, metaRepo: null } : resolved;
};
// vs-09: Multica is listed and spawned only when the tickets layer is multica.
const multicaOn = () =>
  !flags.has('--no-multica') && (!SETTINGS_COMMANDS.has(cmd) || usesMultica(runSettings()));
// --profile (or VULCAN_MULTICA_PROFILE): the multica CLI profile every Multica
// call targets; with neither, the CLI's default config (PANT-1312). The env
// fallback itself lives in lib/multica-workspace.mjs's resolveProfile().
const multicaProfile = () => resolveProfile(flagVal('--profile'));
// --json on provision/import: the one-shot runner contract (PANT-2113). stdout
// carries exactly one JSON document (lib/one-shot.mjs) and the exit code is
// its `ok`; every error path below prints that document too.
const jsonMode = (cmd === 'provision' || cmd === 'import') && flags.has('--json');

function out(obj) {
  console.log(JSON.stringify(obj, null, 2));
}
function die(msg) {
  console.error(`vulcan: ${msg}`);
  if (jsonMode) {
    const settings = settingsProv();
    console.log(
      JSON.stringify({
        ok: false,
        command: cmd,
        error: msg,
        run_log: runLogPath(),
        ...(settings ? { settings } : {})
      })
    );
  }
  process.exit(1);
}
// Print a provision/import report: the full record by default, the one-shot
// document under --json (exit code 1 when any step failed).
function report(rep) {
  if (!jsonMode) return out({ ...rep, settings: settingsProv(rep) });
  const doc = oneShotResult(cmd, rep, { runLog: runLogPath(), settings: settingsProv(rep) });
  console.log(JSON.stringify(doc));
  if (!doc.ok) process.exitCode = 1;
}
// --phase/--shape: the pantheon.gods.yaml entry register-gods-yaml writes
// (defaults building/service, applied in lib/gods-yaml.mjs). Checked here so
// a typo fails before any step runs rather than at the cross-repo PR step.
function godEntryFlags() {
  const godPhase = flagVal('--phase');
  const godShape = flagVal('--shape');
  if (godPhase !== undefined && !GOD_PHASES.includes(godPhase)) {
    die(`--phase must be one of: ${GOD_PHASES.join(', ')}`);
  }
  if (godShape !== undefined && !GOD_SHAPES.includes(godShape)) {
    die(`--shape must be one of: ${GOD_SHAPES.join(', ')}`);
  }
  return { godPhase, godShape, gateSteps: gateStepFlags() };
}
// --gate-step <step>=<command> (repeatable, PANT-2260): the repo's declared
// Pantheon gate steps, registered as its gods.yaml gate_steps. Without any,
// Vulcan registers `verify` -> scripts/verify when the repo has that script.
// PANT-3801: maintain's promotion thresholds; each flag is a whole number.
function promotionThresholdFlags() {
  const out = {};
  for (const [flag, key] of [
    ['--main-lag-commits', 'lagCommits'],
    ['--main-lag-days', 'lagDays'],
    ['--promo-stale-days', 'staleDays']
  ]) {
    const v = flagVal(flag);
    if (v === undefined) continue;
    if (!/^\d+$/.test(v)) die(`${flag} must be a whole number, got: ${v}`);
    out[key] = Number(v);
  }
  return out;
}
function gateStepFlags() {
  const steps = flagVals('--gate-step').map((v) => {
    const eq = v.indexOf('=');
    const step = eq > 0 ? v.slice(0, eq).trim() : '';
    const command = eq > 0 ? v.slice(eq + 1).trim() : '';
    if (!step || !command || /[|\r\n]/.test(step)) {
      die(`--gate-step must be <step>=<command> (step without '|'), got: ${v}`);
    }
    return { step, command };
  });
  return steps.length ? steps : undefined;
}
const pantheonHomeFlag = () => flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME;

function usage() {
  console.log(`vulcan — Pantheon Builder god

Usage:
  vulcan local-names list [--json] [--health] | front-door start|stop|status
  vulcan provision [<owner/repo>] [--name <owner/repo>] [--public] [--no-seed] [--kickoff] [--no-brand] [--description "..."] [--pantheon-home <path>] [--phase <phase>] [--shape <shape>] [--gate-step <step>=<command>] [--workspace <name>] [--runtime-id <id>] [--reference-agent <name-or-id>] [--dry]
                   (with neither <owner/repo> nor --name, dispatches a naming decision instead of provisioning)
                   (--pantheon-home <path>, or VULCAN_PANTHEON_HOME, opts into the Pantheon-integration
                    layer: link-pantheon-repos symlinks the checkout into <path>/pantheon-repos/<repo>)
                   (--phase <concept|spec|building|engine-proven|built|live> and --shape <service|runner|host>
                    set the pantheon.gods.yaml entry register-gods-yaml adds; defaults building/service)
                   (--gate-step <step>=<command>, repeatable, declares the repo's Pantheon gate steps that
                    register-gods-yaml / register-gate-steps write as the entry's gate_steps; default
                    verify=scripts/verify when the repo has scripts/verify on dev. No GitHub Actions
                    workflows are written: configure-branch-policy sets merge-button settings only)
                   (--workspace <name> overrides the profile's default workspace for Multica calls,
                    e.g. create-multica-project's per-god project; falls back to it when absent)
                   (--runtime-id <id>, or VULCAN_RUNTIME_ID, sets create-dispatch-agent's Multica runtime;
                    defaults to the reference agent's runtime, and the step fails if none resolves)
                   (--reference-agent <name-or-id> picks the Multica agent whose instructions
                    create-dispatch-agent copies; default auriga-build. A name is resolved to an id
                    with \`multica agent list\`. The new agent's identity line and Pantheon-Agent
                    trailer are rewritten to its own name and id after it is created)
                   (--json: one-shot mode for the container runner. Prints exactly one compact JSON
                    document { ok, command, slug, dry, steps, failed, run_log, ... } on stdout and
                    exits 0 when ok, 1 otherwise -- errors included. Also accepted by import)
  Multica option (provision/import/status/workspace sync):
                   --profile <name>   (or VULCAN_MULTICA_PROFILE) multica CLI profile for every Multica call.
                                      Default: the CLI's own default config (no --profile passed).
                                      A named profile with no ~/.multica/profiles/<name>/config.json fails loudly.
  Path options (provision/import/status/kickoff):
                   --code-root <dir>  (or VULCAN_CODE_ROOT) parent dir of local checkouts; an existing
                                      <dir>/<repo> checkout is reused, never re-cloned.
                                      Default ~/code
                   --meta-repo <dir>  (or VULCAN_META_REPO) meta manifest repo; default <code-root>/Dostal-Pantheon-Hive-v1
  vulcan import    <owner/repo> [--seed] [--seed-dev] [--verify-only] [--report-path <path>] [...same flags as provision]
                   brings an ALREADY-EXISTING repo up to the same end state as provision, reusing
                   the identical gap-detection (probeState/planProvision) -- with these import-only
                   safety defaults:
                     * --update-contract opts into the self-update PR and release guard (off by default).
                     * seeding is OFF by default (--no-seed/--no-seed-dev, opt back in via --seed/--seed-dev)
                       since a real, already-existing repo already has real branches/history.
                     * --verify-only computes the plan (what's missing/misconfigured) and writes it to a
                       JSON report file (default vulcan-import-report-<repo>-<timestamp>.json in the cwd,
                       or --report-path <path>) WITHOUT executing a single step -- zero mutation.
  vulcan status    <owner/repo>
  vulcan maintain  <owner/repo> [--decision-input <stories-or-tickets>] [--json] [--fix] [--pantheon-home <path>] [--gate-step <step>=<command>]
                   [--main-lag-commits <n>] [--main-lag-days <n>] [--promo-stale-days <n>]
                   one-shot drift check against what provisioning applies: the working branch
                   (registry working_branch, else dev / development / develop, probed by name), the
                   merge-button policy, no .github/workflows (GitHub Actions is not used), an
                   executable scripts/verify and .githooks/pre-push on the working branch, branch
                   protection on main and the working branch, and, with --pantheon-home, the repo's Pantheon gate_steps in
                   pantheon-v2 gods.yaml, its working branch -> main promotion (registered
                   working branch, promo/ PR coverage and staleness, superseded promote.yml PRs,
                   main lag; defaults 50 commits / 14 days / 7 days; see docs/promotion.md), its
                   Pantheon issues webhook (missing, or last delivery not answered 2xx) and open
                   issues with no ticket. Report-only by default; exit 0 = no drift, 1 = drift.
                   Protection the GitHub plan refuses (private repos) and promotion state (lag,
                   stale or missing promo/ PR, superseded PRs) are advisory findings, not drift.
                   --fix reapplies only the drifted steps (seed-dev-branch,
                   configure-branch-policy, protect-branches, register-gate-steps PR,
                   install-issues-webhook, import-open-issues), then re-checks. Each workflow is
                   classified (gate, promotion, deploy, release, other) and reported, never
                   removed here; scripts/verify, the hook and workflow removal are nurse's PRs.
                   The webhook fix reads PANTHEON_WEBHOOK_URL and the Portunus secret reference
                   github-webhook (PANTHEON_WEBHOOK_SECRET_REF); the import calls core-api
                   (PANTHEON_API_URL + caller token).
                   Local names (docs/local-names.md section 7) are reported per product, advisory:
                   fixed default port, no name, and not on the list (a running install on this
                   computer with no live entry). Exempt libraries and tools are not reported.
  vulcan nurse    <owner/repo> [--json] [--dry] [--no-fix] [--pantheon-home <path>] [--base <branch>] [--kickoff] [--workspace <name>] [--profile <name>]
                   reconciles branch policy/protection/gate drift (via maintain --fix unless --no-fix)
                   and opens one idempotent PR on the working branch (or --base) wiring Pantheon
                   Ways of Working (.claude/rules/, hive.config.yaml Multica adapter, CLAUDE.md
                   pointer) and local verification (scripts/verify from the repo's stack when it
                   has tests, .githooks/pre-push). Existing files are never overwritten; an open PR
                   gets what it lacks. A repo with no detectable tests gets a finding, not a script.
                   --kickoff sets the product up completely in that same PR: hive.config.yaml's
                   shared defaults (missing keys only), .pHive/project-profile.yaml from a repo
                   scan (an answered profile is never rewritten), CONTEXT.md, cross-cutting
                   concerns, a team file and scripts/gate-summary; then files every story in
                   .pHive/epics as a Multica ticket with its blocked-by links (tagged
                   vulcan_story, so a re-run files nothing new) and assigns the first ready one
                   to <repo>-build. provision/import --kickoff do the same.
                   With --pantheon-home, a second PR into the same branch removes gate and
                   promotion workflows whose replacement is registered (gate_steps; working_branch
                   for promotion) and drops their README/docs badges. Deploy, release and other
                   workflows are never removed: they need a documented replacement or a
                   workflow_exceptions entry.
  vulcan release-guard <previous/release.json> <candidate/release.json> [--extract] [--json]
                   check release compatibility, optionally reading candidate from scripts/release-surface
  vulcan workflows [<owner/repo>...] [--json] [--pantheon-home <path>] [--repos <a/b,c/d>] [--gods-yaml <path>]
                   report only: classifies every .github/workflows file on each repo's working
                   branch (or default branch) and says what happens to it (remove, blocked,
                   excepted, manual). With no repos, audits the same fleet as baseline.
  vulcan check-decisions <story-dir|story.yaml|tickets.json|-> ...   report UAT approval waits and blocked tickets without a decision kind
  vulcan baseline  [--apply] [--json] [--gods-yaml <path>] [--pantheon-home <path>] [--repos <a/b,c/d>] [--no-multica]
                   audits every active Pantheon/product repo against the full Hive loop baseline
                   (the rule file rendered from the owner settings, .claude/rules/pantheon-ways-of-working.md
                   under "ours"; hive.config.yaml Multica adapter; CLAUDE.md pointer). Report-only by default; --apply opens idempotent PRs on
                   every drifted repo's working branch without touching local checkouts.
                   --repos audits only those repos. --gods-yaml must exist. --pantheon-home is
                   the same directory maintain/provision take (pantheon-v2's parent or the
                   checkout itself). Auditing 0 repos fails (exit 1).
  vulcan fleet     [--repos <a/b,c/d>] [--apply [--fleet-wide]] [--json] [--pantheon-home <path>] [--gods-yaml <path>]
                   [--audit-only <a/b,..>] [--exclude <a/b,..>] [--state <path> | --no-state] [--no-multica]
                   [--file-tickets [--workspace <name>] [--project <id>] [--ticket-status backlog|todo]] [--profile <name>]
                   one fleet-wide check of the full process baseline: baseline's Ways of Working
                   files and maintain's branch policy, workflows, local verification, branch
                   protection and (with --pantheon-home) gate_steps and promotion, one row per repo.
                   Repos come from gods.yaml (+ pantheon.client-repos.yaml next to it) and Multica,
                   or --repos. Each repo's mode is its registry fleet: key: managed (default),
                   audit-only (default for client repos; checked, never changed or ticketed) or
                   exclude (not checked); --audit-only/--exclude override. Report-only by default;
                   --apply runs maintain --fix and nurse's idempotent PR on managed repos only, and
                   needs --repos or --fleet-wide. Each run diffs against the state file (default
                   $VULCAN_HOME/fleet-state.json, else ~/.vulcan/fleet-state.json) and reports new drift.
                   --file-tickets files one Multica ticket per drifted managed repo (tagged
                   vulcan_fleet_drift; re-runs add only new drift as a comment). Exit 0 = no drift.
  vulcan agents provision [--gods-yaml <path> | --pantheon-home <path>] [--workspace <name>] [--model <id>]
                   [--runtime-id <id>] [--provider <name>] [--dry] [--profile <name>]
                   creates one Multica agent per god that pantheon.gods.yaml maps to a multica_agent
                   and the workspace lacks (a fresh workspace has none). Each is open to the workspace,
                   has a model (--model or VULCAN_AGENT_MODEL, required) and is read back before it
                   counts. Runtime: --runtime-id / VULCAN_RUNTIME_ID, else the first online runtime of
                   --provider / VULCAN_AGENT_PROVIDER (default claude), else any online runtime.
                   Existing agents are reported, never changed. --dry creates nothing. Exit 1 unless
                   every mapped agent exists afterwards.
  vulcan installed [<owner/repo> ...] [--repos a/b,c/d] [--gods-yaml <path>] [--pantheon-home <path>] [--json | --table]
                   report-only: each repo against the seven points of docs/installed.md, by evidence
                   (latest release packages, .pHive/install-tests/ records on the working branch).
                   Each point is proven, declared (not checked), missing, exempt or unknown.
                   With no repos named, the fleet (same list as baseline). --table prints markdown.
                   --issues-dry lists the gap issue each product would get; --file-issues files them
                   on GitHub, one per repo, skipping a repo with an open "Install gaps:" issue.
  vulcan app install|start|stop|update <owner/repo | name> [--name <local name>] [--json]
                   a product on THIS computer, from its own GitHub releases (docs/app.md).
                   install: the newest AppImage (else .deb) on Linux or .dmg on macOS, with a
                   desktop entry / in /Applications ([--dest <dir>] on macOS). start/stop: through
                   the system (gtk-launch / open -a; TERM / quit), no port assumed: it opens at
                   http://<name>.localhost. update: the newest release over the installed one,
                   the data folder untouched; [--data-dir <dir>] checksums it before and after.
                   [--wait <ms>] how long start/stop wait to see it run or stop (default 5000).
                   Each action appends a line to \${VULCAN_HOME:-~/.vulcan}/apps/<name>/evidence.jsonl.
  vulcan app record <owner/repo | name> [--clean-system] [--tester <who>]
                   prints a draft install-test record (templates/install-test/record.yaml) from
                   that evidence; steps no action checked stay empty for the tester.
  vulcan reap      [--code-root <dir>] [--scratch-root <dir>] [--apply] [--json] [--log <file>]
                   [--keep <branch,..>] [--grace-days N] [--scratch-days N] [--cache-days N]
                   lists the linked worktrees and local branches under <code-root> whose PR is
                   merged (or closed for --grace-days, default 7) or whose commits are all in the
                   main line, with nothing unpushed, no tracked changes and nothing using them, and
                   stale scratch under --scratch-root. Everything kept is listed with its reason.
                   Changes nothing without --apply, which removes the worktrees and branches, never
                   scratch. Exit 1 when the code root's filesystem is at or above 85%.
  vulcan reap --remote [--repos <a/b,c/d>] [--apply [--fleet-wide]] [--json] [--log <file>]
                   [--keep <branch,..>] [--merged-days N] [--audit-only <a/b,..>] [--exclude <a/b,..>]
                   [--no-registry]
                   the same for branches on GitHub, over the fleet of \`vulcan fleet\`. Deletes only
                   the exact head of a merged PR, or a branch whose commits are all in the main
                   line; --log holds the command that restores each one.
  vulcan branches  [--repos <a/b,c/d>] [--min-days N] [--keep <branch,..>] [--json]
                   [--file-tickets [--workspace <name>] [--project <id>] [--ticket-status backlog|todo]]
                   [--note-tickets [--note-days N]] [--apply --verdicts <file> [--log <file>]]
                   [--audit-only <a/b,..>] [--exclude <a/b,..>] [--no-registry]
                   every branch on GitHub older than --min-days (default 7) with no open pull
                   request, over the fleet of \`vulcan fleet\`: size, ticket, and the share of its
                   added lines the main line already has. --file-tickets keeps one Multica ticket
                   per repo with that list; --note-tickets names each ticket-named branch on its
                   own ticket once. --apply deletes only the branches in --verdicts whose proof
                   checks out again, after an archive/<branch> tag is read back; never on its own.
  vulcan lookalikes [--code-root <dir>] [--scratch-root <dir>] [--json] [--top N] [--min-places N]
                   [--exclude <a/b,c/d>]
                   REPORT-ONLY: groups scripts that look alike across the repos under <code-root> and
                   the task dirs under --scratch-root (or VULCAN_SCRATCH_ROOT; skipped without one),
                   most places first: candidates for the shared tool set. --top (default 20) groups
                   are shown; a group spans --min-places (default 2) or more. Files copied
                   together count once; --exclude leaves repos out (mirrors, archives). Always exit 0.
  vulcan kickoff   <owner/repo> [--all]  interactively fill in north_star (goal/audience/scale/pain_points):
                   asks only what is still unknown and never rewrites an answer; --all re-asks every field
  vulcan verify    <god>                 confirm provisioned god bindings
  vulcan verify    <owner/repo>          smoke-test buildability (branch + commit + push + PR, then clean up)
  vulcan drift-check <god>               report binding drift from the Vulcan manifest
  vulcan workspace create <id> --name <name> [--description "..."]
                   create a new workspace entry in workspaces.yaml
  vulcan workspace list                  list all workspace entries
  vulcan workspace add-project <workspace-id> <repo-slug>
                   add a repo to a workspace's projects list (idempotent)
  vulcan workspace status <workspace-id> show the workspace's onboarding checklist
  vulcan workspace sync   <workspace-id> --adapter <name> [--pantheon-home <path>] [--workspace <multica-workspace-name>]
                   syncs every project in the workspace to the named adapter (built-in name,
                   e.g. multica/pantheon/linear/jira, or a filesystem path to a custom module)
                   via that adapter's syncProject method, one call per project; a per-project
                   failure is caught and reported without stopping the rest. On at least one
                   success, marks the workspace's checklist.has_adapters as 'done'.
  vulcan skill install <src-dir> [--user] [--name X]
  vulcan skill list [--user]
  vulcan mcp add <name> <command> [args...] [--scope project|user]
  vulcan metrics [--since <iso>] [--json]
                   summarize the local run log (\${VULCAN_HOME:-~/.vulcan}/runs.jsonl) that every
                   provision/import/verify/skill install run appends to: run count, success rate,
                   p50/p95 Time-To-Ready of successful provisions, per-step failure counts.
  vulcan settings show [--json] [--repo <owner/repo>] [--code-root <dir>]
  vulcan settings get <layer> [--json]
                   read-only view of the owner settings: VULCAN_SETTINGS, else
                   \${VULCAN_HOME:-~/.vulcan}/settings.yaml, else the shipped "ours" set.
                   show prints all 16 layers with choice, strictness, why and source
                   (shipped, owner, or override@sha with --repo) and the last history
                   entry; open layers print "open (not chosen yet)". get prints one layer.
                   Changing commands (provision, import, kickoff, baseline --apply,
                   maintain --fix, nurse, fleet --apply) refuse when no owner file exists,
                   unless VULCAN_SETTINGS_SET=ours|plain or --settings-set ours|plain names
                   a shipped set on purpose; settings.source records which.
  vulcan settings set <layer> [--choice X] [--strictness Y] [--why "..."] [--detail k=v]...
                   [--source S] [--ref R]... [--yes]
                   change one layer of the owner file: the whole result is validated, the
                   file is written atomically (0600) only if nobody changed it meanwhile,
                   and one line goes to settings-history.jsonl. Lowering a required layer
                   asks for confirmation (or --yes). Refused inside the container
                   (VULCAN_CONTAINER=1) and on a read-only file.
  vulcan settings init [--set ours|plain] [--yes] [--force]
                   first-run walk: one step per layer with the set's choice, strictness and
                   why filled in. Enter keeps it, typing changes it, s skips (records not
                   chosen). A layer the set leaves open starts empty. Validated, then written
                   once (0600) with base recorded; an interrupt writes nothing. --yes writes
                   the set unchanged. Refuses an existing owner file (use settings set, or
                   --force to replace it) and inside the container (VULCAN_CONTAINER=1).
  vulcan settings accept-deviation <owner/repo> <layer> [--branch <b>] [--code-root <dir>]
                   accept a repo's override of a required layer: records the hash of the
                   reason in its merged .vulcan/settings.yaml (origin/<working branch>).
                   See docs/settings.md.
  vulcan settings differences [owner/repo ...] [--repos a,b] [--gods-yaml <f>] [--no-multica] [--json]
                   each repo's .vulcan/settings.yaml, read through the GitHub API at its
                   merged working branch's head commit (never a working tree or PR branch):
                   repo, layer, owner value, repo value, strictness, reason and finding
                   status. Exit 1 on an unread repo, a refused file or a blocking deviation.
                   Without repos, the same list vulcan baseline uses.

Provision makes a repo whose build stories LAND: repo exists, has a default
branch, has a local checkout, is in the Multica registry, and is in the meta manifest.`);
}

async function main() {
  switch (cmd) {
    case 'local-names': {
      const { localNames } = await import('./local-names.mjs');
      return localNames(rest);
    }
    case 'provision': {
      // <owner/repo> is now optional: with neither a positional slug nor
      // --name, Vulcan dispatches a naming decision instead of requiring one
      // up front. Re-invoke with --name <chosen> (or the positional slug)
      // once the operator has a resolved name.
      const rep = await withRunLog(
        'provision',
        flagVal('--name') || pos[0],
        () =>
          provision(pos[0], {
            ...paths(),
            settings: runSettings(),
            profile: multicaProfile(),
            name: flagVal('--name'),
            public: flags.has('--public'),
            noSeed: flags.has('--no-seed'),
            kickoff: flags.has('--kickoff'),
            noBrand: flags.has('--no-brand'),
            dry: flags.has('--dry'),
            description: flagVal('--description') || '',
            // Pantheon-integration layer, opt-in only: --pantheon-home (falling
            // back to VULCAN_PANTHEON_HOME) is the single switch that turns on
            // link-pantheon-repos and everything downstream of it in this
            // epic. Never part of the default plan otherwise.
            pantheonHome: flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME,
            ...godEntryFlags(),
            // Narrow, explicit override of the existing --profile default (falls
            // back to it when absent) — future-proofs create-multica-project for
            // either outcome of the still-open pant-124 workspace-hierarchy
            // decision, without inventing new hierarchy semantics here.
            workspace: flagVal('--workspace'),
            // create-dispatch-agent's required Multica runtime; falls back to
            // VULCAN_RUNTIME_ID, then the reference agent's own runtime.
            runtimeId: flagVal('--runtime-id'),
            // The agent whose instructions create-dispatch-agent copies: a
            // name (looked up with `multica agent list`) or an id. Default
            // auriga-build.
            referenceAgent: flagVal('--reference-agent')
          }),
        (r) => ({
          ...provisionRecord(r),
          settings: provenance(runSettings(), { overrides: repoOverrides(r) })
        }),
        { settings: provenance(runSettings()) }
      );
      report(rep);
      break;
    }
    case 'import': {
      // Brings an ALREADY-EXISTING repo up to the same end state as
      // `provision`, reusing the exact same slug parsing / opts flow / plan
      // computation (planProvision()/probeState()) — see lib/provision.mjs.
      // Two import-specific safety defaults on top of that shared plumbing:
      const nameCandidate = flagVal('--name') || pos[0];
      if (!nameCandidate) die('import needs <owner/repo> (or --name)');
      const verifyOnly = flags.has('--verify-only');
      const rep = await withRunLog(
        'import',
        nameCandidate,
        () =>
          provision(pos[0], {
            ...paths(),
            settings: runSettings(),
            profile: multicaProfile(),
            name: flagVal('--name'),
            public: flags.has('--public'),
            // p-15: --no-seed/--no-seed-dev are the DEFAULT for import (not
            // opt-in) — an already-existing repo has real branches/history, so
            // seeding it is actively wrong unless the operator explicitly opts
            // back in via --seed/--seed-dev.
            updateContract: flags.has('--update-contract'),
            noSeed: !flags.has('--seed'),
            noSeedDev: !flags.has('--seed-dev'),
            kickoff: flags.has('--kickoff'),
            noBrand: flags.has('--no-brand'),
            verifyOnly,
            description: flagVal('--description') || '',
            pantheonHome: flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME,
            ...godEntryFlags(),
            workspace: flagVal('--workspace'),
            // create-dispatch-agent's required Multica runtime; falls back to
            // VULCAN_RUNTIME_ID, then the reference agent's own runtime.
            runtimeId: flagVal('--runtime-id'),
            // The agent whose instructions create-dispatch-agent copies: a
            // name (looked up with `multica agent list`) or an id. Default
            // auriga-build.
            referenceAgent: flagVal('--reference-agent')
          }),
        (r) => ({
          ...provisionRecord(r),
          settings: provenance(runSettings(), { overrides: repoOverrides(r) })
        }),
        { settings: provenance(runSettings()) }
      );
      if (verifyOnly) {
        // provision() already short-circuited before its executor loop (see
        // opts.verifyOnly in lib/provision.mjs) — `rep` here is just
        // { slug, local, url, dry, verifyOnly, state, plan }, never touched
        // by a single mutating step. Write it out as the report.
        const { repo } = parseSlug(nameCandidate);
        const reportPath =
          flagVal('--report-path') || `vulcan-import-report-${repo}-${Date.now()}.json`;
        fs.writeFileSync(reportPath, JSON.stringify(rep, null, 2));
        report({ ...rep, reportPath });
      } else {
        report(rep);
      }
      break;
    }
    case 'status': {
      if (!pos[0]) die('status needs <owner/repo>');
      out(await probeState(pos[0], { ...paths(), profile: multicaProfile() }));
      break;
    }
    case 'maintain': {
      if (!pos[0]) die('maintain needs <owner/repo>');
      const inputs = flagVals('--decision-input');
      const decisions = inputs.length ? checkDecisions(inputs) : null;
      const fix = flags.has('--fix');
      const settings = runSettings();
      const rep = await withRunLog(
        'maintain',
        pos[0],
        () =>
          maintain(pos[0], {
            fix,
            settings,
            // ln-05: run here, so a running install on this computer is
            // checked against the list of running apps.
            localCheck: true,
            pantheonHome: pantheonHomeFlag(),
            gateSteps: gateStepFlags(),
            promotionThresholds: promotionThresholdFlags()
          }),
        (r) => ({
          ...maintainRecord(r, { fix }),
          settings: provenance(settings, { overrides: repoOverrides(r) })
        }),
        { settings: provenance(settings) }
      );
      if (decisions) {
        rep.decisions = decisions;
        if (!flags.has('--json')) out(decisions);
      }
      if (flags.has('--json'))
        out({ ...rep, settings: provenance(settings, { overrides: repoOverrides(rep) }) });
      else console.log(`${formatMaintainReport(rep)}\n${settingsLine(settings)}`);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'nurse': {
      if (!pos[0]) die('nurse needs <owner/repo>');
      const { slug, repo } = parseSlug(pos[0]);
      const dry = flags.has('--dry');
      const runFix = !flags.has('--no-fix') && !dry;
      const settings = runSettings();
      const startedAt = Date.now();
      const maintainRep = await maintain(slug, {
        fix: runFix,
        settings,
        pantheonHome: pantheonHomeFlag(),
        gateSteps: gateStepFlags()
      });
      // --kickoff (PANT-3789): the whole Hive file set in the same PR, then
      // the repo's .pHive stories filed as Multica tickets.
      const kickoff = flags.has('--kickoff');
      // PANT-3792: the PR base is the working branch maintain resolved
      // (registry first, then probes by name), not a hard-coded dev.
      const baseBranch =
        flagVal('--base') || maintainRep.workingBranch || resolveWorkingBranch(defaultRun, slug);
      const wowRep = dry
        ? {
            ok: true,
            dry: true,
            detail: `dry-run: would open ways-of-working + local-verification${kickoff ? ' + kickoff' : ''} PR into ${baseBranch} for ${slug}`
          }
        : wireWaysOfWorking(defaultRun, {
            slug,
            url: sshUrl(slug),
            repo,
            baseBranch,
            localVerify: true,
            kickoff,
            settings
          });
      // vulcan#60: remove gate/promotion workflows whose replacement is
      // registered, in their own PR. Deploy/release/other never go here.
      const removable = (maintainRep.workflows?.items ?? []).filter((i) => i.action === 'remove');
      const wfRep = !removable.length
        ? {
            ok: true,
            removed: [],
            detail: maintainRep.gate?.known
              ? 'no workflow with a registered replacement to remove'
              : 'workflow removal skipped: pass --pantheon-home to check the registered gate'
          }
        : dry
          ? {
              ok: true,
              dry: true,
              detail: `dry-run: would open a PR into ${baseBranch} removing ${removable.map((i) => i.file).join(', ')}`
            }
          : removeWorkflowsPr(defaultRun, {
              slug,
              url: sshUrl(slug),
              repo,
              baseBranch,
              workflows: removable,
              settings
            });
      const epics = wowRep.ok ? hiveWiringOutcome(wowRep).epics : null;
      const storyTickets =
        kickoff && !dry && wowRep.ok && epics && multicaOn()
          ? kickoffStoryTickets(defaultRun, {
              slug,
              repo,
              epics,
              workspace: flagVal('--workspace'),
              profile: multicaProfile()
            })
          : undefined;
      const combined = {
        slug,
        ok: wowRep.ok && wfRep.ok && (storyTickets ? storyTickets.ok : true),
        dry,
        maintain: maintainRep,
        waysOfWorking: wowRep,
        workflows: wfRep,
        ...(storyTickets ? { storyTickets } : {}),
        settings: provenance(settings, { overrides: repoOverrides(maintainRep) })
      };
      await withRunLog(
        'nurse',
        slug,
        () => combined,
        (r) => ({
          ok: r.ok,
          dry,
          steps: [
            ...maintainRecord(maintainRep, { fix: runFix }).steps,
            { step: 'ways-of-working', ok: !!wowRep.ok, detail: wowRep.detail ?? null },
            { step: 'remove-workflows', ok: !!wfRep.ok, detail: wfRep.detail ?? null },
            ...(storyTickets ? [{ step: 'story-tickets', ok: !!storyTickets.ok }] : [])
          ]
        }),
        { settings: combined.settings, now: nurseClock(startedAt) }
      );
      out(combined);
      if (!combined.ok) process.exitCode = 1;
      break;
    }
    case 'check-decisions': {
      out(checkDecisions(pos));
      break;
    }
    case 'release-guard': {
      try {
        if (
          pos.length !== 2 ||
          rest.some((arg) => arg.startsWith('--') && !['--json', '--extract'].includes(arg))
        ) {
          throw new Error(
            'usage: vulcan release-guard <previous/release.json> <candidate/release.json> [--extract] [--json]'
          );
        }
        const report = releaseGuard(pos[0], pos[1], { extract: flags.has('--extract') });
        if (flags.has('--json')) out(report);
        else if (report.ok) console.log('release-guard passed');
        else console.error(report.errors.join('\n'));
        if (!report.ok) process.exitCode = 1;
      } catch (error) {
        if (flags.has('--json')) out({ ok: false, errors: [error.message] });
        else console.error('release-guard:', error.message);
        process.exitCode = 1;
      }
      break;
    }
    case 'workflows': {
      let slugs = pos;
      if (!slugs.length) {
        try {
          slugs = resolveBaselineRepos({
            repos: flagVal('--repos'),
            godsYaml: flagVal('--gods-yaml'),
            pantheonHome: pantheonHomeFlag() || null,
            codeRoot: paths().codeRoot,
            includeMultica: multicaOn(),
            multicaProfile: multicaProfile(),
            run: defaultRun
          }).map((r) => r.slug);
        } catch (e) {
          die(e.message);
          break;
        }
      }
      const rep = reportWorkflows(defaultRun, slugs, { pantheonHome: pantheonHomeFlag() });
      if (flags.has('--json')) out(rep);
      else console.log(formatWorkflowsReport(rep));
      break;
    }
    case 'baseline': {
      let repos;
      try {
        repos = resolveBaselineRepos({
          repos: flagVal('--repos'),
          godsYaml: flagVal('--gods-yaml'),
          pantheonHome: pantheonHomeFlag() || null,
          codeRoot: paths().codeRoot,
          includeMultica: multicaOn(),
          multicaProfile: multicaProfile(),
          run: defaultRun
        });
      } catch (e) {
        die(e.message);
        break;
      }
      const apply = flags.has('--apply');
      const settings = runSettings();
      const rep = await withRunLog(
        'baseline',
        null,
        () => runFleetBaseline({ repos, apply, settings, run: defaultRun }),
        (r) => ({
          ok: r.ok,
          dry: !apply,
          // One step per repo baseline wired (or tried to).
          steps: (r.results || [])
            .filter((row) => row.action)
            .map((row) => ({ step: row.slug, ok: !!row.action.ok, detail: row.action.detail })),
          settings: provenance(settings, { overrides: repoOverrides(r) })
        }),
        { settings: provenance(settings) }
      );
      if (flags.has('--json'))
        out({ ...rep, settings: provenance(settings, { overrides: repoOverrides(rep) }) });
      else console.log(`${formatFleetReport(rep)}\n${settingsLine(settings)}`);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'installed': {
      // PANT-4427 (vulcan#136): report-only, by evidence. No repos named: the fleet.
      let repos;
      try {
        repos = pos.length
          ? pos.map((slug) => ({ slug: parseSlug(slug).slug, workingBranch: null }))
          : resolveBaselineRepos({
              repos: flagVal('--repos'),
              godsYaml: flagVal('--gods-yaml'),
              pantheonHome: pantheonHomeFlag() || null,
              codeRoot: paths().codeRoot,
              includeMultica: multicaOn(),
              multicaProfile: multicaProfile(),
              run: defaultRun
            });
      } catch (e) {
        die(e.message);
        break;
      }
      const rep = runInstalledCheck({
        repos,
        run: defaultRun,
        resolveBranch: resolveWorkingBranch
      });
      if (flags.has('--file-issues') || flags.has('--issues-dry')) {
        // One GitHub issue per product with a gap, never twice (open title match).
        const filed = fileInstalledGapIssues(rep.rows, {
          run: defaultRun,
          dry: !flags.has('--file-issues')
        });
        if (flags.has('--json')) out({ ...rep, issues: filed });
        else
          for (const f of filed)
            console.log(
              `${f.slug}: ${f.action}${f.url ? ` ${f.url}` : ''}${f.title ? ` (${f.title})` : ''}${f.detail ? ` (${f.detail})` : ''}`
            );
        if (filed.some((f) => f.action === 'failed')) process.exitCode = 1;
        break;
      }
      if (flags.has('--json')) out(rep);
      else if (flags.has('--table')) console.log(formatInstalledTable(rep.rows));
      else
        for (const r of rep.rows)
          console.log(`${r.slug} (${r.ref}): ${formatInstalled(r.installed)}`);
      break;
    }
    case 'app': {
      // PANT-4453 (vulcan#136): install, start, stop, update a product here.
      const wait = flagVal('--wait');
      if (wait !== undefined && !/^\d+$/.test(wait)) die('--wait takes milliseconds');
      const r = runApp(pos[0], {
        product: pos[1],
        name: flagVal('--name'),
        dest: flagVal('--dest'),
        dataDir: flagVal('--data-dir'),
        waitMs: wait === undefined ? undefined : Number(wait),
        cleanSystem: flags.has('--clean-system'),
        tester: flagVal('--tester') || ''
      });
      if (flags.has('--json')) out(r);
      else console.log(formatAppResult({ action: pos[0], ...r }));
      if (!r.ok) process.exitCode = 1;
      break;
    }
    case 'reap': {
      const apply = flags.has('--apply');
      // A flag of the other mode, or a typo, must not be dropped from a command that deletes.
      const known = flags.has('--remote')
        ? '--remote --apply --json --log --keep --repos --fleet-wide --merged-days --gods-yaml --pantheon-home --no-registry --no-multica --profile --audit-only --exclude'
        : '--apply --json --log --keep --code-root --scratch-root --grace-days --scratch-days --cache-days';
      const stray = [...pos, ...[...flags].filter((f) => !known.split(' ').includes(f))];
      const valued = [...flags].find((f) => !VALUE_FLAGS.has(f) && flagVal(f) !== undefined);
      if (valued) {
        die(`${valued} takes no value: pass it, or leave it out`);
        break;
      }
      if (stray.length) {
        die(`reap${flags.has('--remote') ? ' --remote' : ''} does not take ${stray.join(' ')}`);
        break;
      }
      const keep = flagVals('--keep').flatMap((v) => v.split(',').map((k) => k.trim()));
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const logPath =
        flagVal('--log') ||
        path.join(
          process.env.VULCAN_HOME || path.join(os.homedir(), '.vulcan'),
          'reap',
          `${stamp}.jsonl`
        );
      const days = (flag) => {
        const v = flagVal(flag);
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) die(`${flag} must be a number of days, got: ${v}`);
        return n;
      };
      if (flags.has('--remote')) {
        if (apply && flagVal('--repos') === undefined && !flags.has('--fleet-wide')) {
          die(
            'reap --remote --apply needs --repos <a/b,c/d>, or --fleet-wide for every managed repo'
          );
          break;
        }
        if (flags.has('--no-registry') && flagVal('--repos') === undefined) {
          die('--no-registry needs --repos');
          break;
        }
        // The registry is what marks a repo audit-only: without it, every named repo looks managed.
        let registry;
        try {
          registry = baselineGodsYamlPath({
            godsYaml: flagVal('--gods-yaml'),
            pantheonHome: pantheonHomeFlag() || null,
            codeRoot: paths().codeRoot
          });
        } catch (e) {
          die(e.message);
          break;
        }
        if (apply && !flags.has('--no-registry') && !fs.existsSync(registry)) {
          die(
            `reap --remote --apply found no registry at ${registry}; pass --gods-yaml, or --no-registry to treat every --repos entry as yours to change`
          );
          break;
        }
        let repos;
        try {
          repos = resolveFleetRepos({
            repos: flagVal('--repos'),
            godsYaml: flagVal('--gods-yaml'),
            pantheonHome: pantheonHomeFlag() || null,
            codeRoot: paths().codeRoot,
            includeMultica: !flags.has('--no-multica'),
            multicaProfile: multicaProfile(),
            auditOnly: flagVals('--audit-only'),
            exclude: flagVals('--exclude'),
            run: defaultRun
          });
        } catch (e) {
          die(e.message);
          break;
        }
        const mergedDays = days('--merged-days');
        const remote = planRemoteReap({
          repos,
          mergedHours: mergedDays === undefined ? undefined : mergedDays * 24,
          keep
        });
        if (apply) applyRemoteReap(remote, { logPath });
        if (flags.has('--json')) out(remote);
        else console.log(formatRemoteReap(remote));
        if (remote.totals.errors || remote.applied?.failed) process.exitCode = 1;
        break;
      }
      const plan = planReap({
        codeRoot: paths().codeRoot,
        scratchRoot: flagVal('--scratch-root') || process.env.VULCAN_SCRATCH_ROOT,
        graceDays: days('--grace-days'),
        scratchDays: days('--scratch-days'),
        cacheDays: days('--cache-days'),
        alertPercent: REAP_DEFAULTS.alertPercent,
        keep
      });
      if (apply) applyReap(plan, { logPath });
      if (flags.has('--json')) out(plan);
      else console.log(formatReapReport(plan));
      if (plan.alert) process.exitCode = 1;
      break;
    }
    case 'branches': {
      const known =
        '--repos --min-days --keep --json --file-tickets --workspace --project --ticket-status --note-tickets --note-days --apply --verdicts --log --gods-yaml --pantheon-home --no-registry --no-multica --profile --audit-only --exclude';
      const stray = [...pos, ...[...flags].filter((f) => !known.split(' ').includes(f))];
      const valued = [...flags].find((f) => !VALUE_FLAGS.has(f) && flagVal(f) !== undefined);
      if (valued) {
        die(`${valued} takes no value: pass it, or leave it out`);
        break;
      }
      if (stray.length) {
        die(`branches does not take ${stray.join(' ')}`);
        break;
      }
      const apply = flags.has('--apply');
      if (apply !== (flagVal('--verdicts') !== undefined)) {
        die('--apply and --verdicts <file> go together: branches are deleted only on a verdict');
        break;
      }
      if (flags.has('--no-registry') && flagVal('--repos') === undefined) {
        die('--no-registry needs --repos');
        break;
      }
      const days = (flag) => {
        const v = flagVal(flag);
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) die(`${flag} must be a number of days, got: ${v}`);
        return n;
      };
      const ticketStatus = flagVal('--ticket-status') || 'backlog';
      if (!['backlog', 'todo'].includes(ticketStatus)) {
        die(`--ticket-status must be backlog or todo, got: ${ticketStatus}`);
        break;
      }
      let verdicts;
      if (apply) {
        try {
          verdicts = readVerdicts(flagVal('--verdicts'));
        } catch (e) {
          die(e.message);
          break;
        }
        const registry = baselineGodsYamlPath({
          godsYaml: flagVal('--gods-yaml'),
          pantheonHome: pantheonHomeFlag() || null,
          codeRoot: paths().codeRoot
        });
        if (!flags.has('--no-registry') && !fs.existsSync(registry)) {
          die(
            `branches --apply found no registry at ${registry}; pass --gods-yaml, or --no-registry with --repos`
          );
          break;
        }
      }
      let repos;
      try {
        repos = resolveFleetRepos({
          repos: flagVal('--repos'),
          godsYaml: flagVal('--gods-yaml'),
          pantheonHome: pantheonHomeFlag() || null,
          codeRoot: paths().codeRoot,
          includeMultica: !flags.has('--no-multica'),
          multicaProfile: multicaProfile(),
          auditOnly: flagVals('--audit-only'),
          exclude: flagVals('--exclude'),
          run: defaultRun
        });
      } catch (e) {
        die(e.message);
        break;
      }
      const plan = planBranches({
        repos,
        minDays: days('--min-days'),
        keep: flagVals('--keep').flatMap((v) => v.split(',').map((k) => k.trim()))
      });
      const profile = multicaProfile();
      if (flags.has('--file-tickets')) {
        const ws = resolveWorkspaceId(defaultRun, flagVal('--workspace'), profile);
        plan.tickets = ws.ok
          ? fileBranchTickets(defaultRun, plan, {
              workspaceId: ws.id,
              profile,
              projectId: flagVal('--project'),
              status: ticketStatus
            })
          : {
              ok: false,
              created: [],
              updated: [],
              errors: [{ slug: '*', error: `could not resolve Multica workspace: ${ws.error}` }]
            };
      }
      if (flags.has('--note-tickets')) {
        plan.notes = noteOwnTickets(defaultRun, plan, { profile, noteDays: days('--note-days') });
      }
      if (apply) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const logPath =
          flagVal('--log') ||
          path.join(
            process.env.VULCAN_HOME || path.join(os.homedir(), '.vulcan'),
            'branches',
            `${stamp}.jsonl`
          );
        plan.applied = applyVerdicts({ verdicts, repos, logPath });
      }
      if (flags.has('--json')) out(plan);
      else console.log(formatBranches(plan));
      if (
        plan.totals.errors ||
        plan.tickets?.ok === false ||
        plan.notes?.ok === false ||
        plan.applied?.failed
      )
        process.exitCode = 1;
      break;
    }
    case 'lookalikes': {
      const count = (flag) => {
        const v = flagVal(flag);
        if (v === undefined) return undefined;
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1) die(`${flag} must be a whole number above 0, got: ${v}`);
        return n;
      };
      const plan = planLookalikes({
        codeRoot: paths().codeRoot,
        scratchRoot: flagVal('--scratch-root') || process.env.VULCAN_SCRATCH_ROOT,
        top: count('--top'),
        minPlaces: count('--min-places'),
        exclude: (flagVal('--exclude') || '')
          .split(',')
          .map((r) => r.trim())
          .filter(Boolean)
      });
      if (flags.has('--json')) out(plan);
      else console.log(formatLookalikes(plan));
      break;
    }
    case 'fleet': {
      const apply = flags.has('--apply');
      // PANT-3795: apply touches only the repos asked for; the whole fleet only on request.
      if (apply && flagVal('--repos') === undefined && !flags.has('--fleet-wide')) {
        die(
          'fleet --apply needs --repos <a/b,c/d>, or --fleet-wide to apply to every managed repo'
        );
        break;
      }
      const ticketStatus = flagVal('--ticket-status') || 'backlog';
      if (!['backlog', 'todo'].includes(ticketStatus)) {
        die(`--ticket-status must be backlog or todo, got: ${ticketStatus}`);
        break;
      }
      const useState = !flags.has('--no-state');
      const statePath = fleetStatePath({ file: flagVal('--state') });
      let repos;
      let previous = {};
      try {
        repos = resolveFleetRepos({
          repos: flagVal('--repos'),
          godsYaml: flagVal('--gods-yaml'),
          pantheonHome: pantheonHomeFlag() || null,
          codeRoot: paths().codeRoot,
          includeMultica: multicaOn(),
          multicaProfile: multicaProfile(),
          auditOnly: flagVals('--audit-only'),
          exclude: flagVals('--exclude'),
          run: defaultRun
        });
        if (useState) previous = readFleetState(statePath);
      } catch (e) {
        die(e.message);
        break;
      }
      const settings = runSettings();
      const rep = await withRunLog(
        'fleet',
        null,
        () =>
          runFleetCheck({
            repos,
            apply,
            settings,
            pantheonHome: pantheonHomeFlag(),
            previous,
            run: defaultRun
          }),
        (r) => ({
          ok: r.ok,
          dry: !apply,
          steps: (r.results || []).map((row) => ({
            step: row.slug,
            ok: row.status !== 'error',
            detail: row.status ?? null
          })),
          settings: provenance(settings, { overrides: repoOverrides(r) })
        }),
        { settings: provenance(settings) }
      );
      if (useState) {
        writeFleetState(statePath, previous, rep);
        rep.statePath = statePath;
      }
      if (flags.has('--file-tickets')) {
        const profile = multicaProfile();
        const ws = resolveWorkspaceId(defaultRun, flagVal('--workspace'), profile);
        rep.tickets = ws.ok
          ? fileDriftTickets(defaultRun, rep, {
              workspaceId: ws.id,
              profile,
              projectId: flagVal('--project'),
              status: ticketStatus
            })
          : {
              ok: false,
              created: [],
              commented: [],
              existing: [],
              errors: [{ slug: '*', error: `could not resolve Multica workspace: ${ws.error}` }]
            };
      }
      if (flags.has('--json'))
        out({ ...rep, settings: provenance(settings, { overrides: repoOverrides(rep) }) });
      else console.log(`${formatFleetCheckReport(rep)}\n${settingsLine(settings)}`);
      if (!rep.ok || (rep.tickets && !rep.tickets.ok)) process.exitCode = 1;
      break;
    }
    case 'agents': {
      if (pos[0] !== 'provision') die('agents <provision>');
      const rep = runAgentsProvision(defaultRun, {
        godsYaml: flagVal('--gods-yaml'),
        pantheonHome: pantheonHomeFlag(),
        workspace: flagVal('--workspace'),
        profile: multicaProfile(),
        runtimeId: flagVal('--runtime-id'),
        provider: flagVal('--provider'),
        model: flagVal('--model'),
        dry: flags.has('--dry')
      });
      out(rep);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'kickoff': {
      if (!pos[0]) die('kickoff needs <owner/repo>');
      const { repo } = parseSlug(pos[0]);
      const local = localPathFor(repo, paths().codeRoot);
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const prompt = async (question, currentValue) => {
        const suffix =
          currentValue && currentValue !== 'unknown' ? ` [current: ${currentValue}]` : '';
        const answer = await rl.question(`${question.prompt}${suffix}\n> `);
        return answer.trim() === '' && currentValue !== undefined ? currentValue : answer;
      };
      try {
        // Kickoff asks the north-star questions; no layer changes them, but the
        // run still records which settings it ran under.
        const settings = runSettings();
        const profile = await withRunLog(
          'kickoff',
          pos[0],
          () => runKickoff({ local, prompt, all: flags.has('--all') }),
          () => ({ ok: true, steps: [] }),
          { settings: provenance(settings) }
        );
        out({ ...profile, settings: provenance(settings) });
      } catch (e) {
        rl.close();
        die(e.message);
        break;
      }
      rl.close();
      break;
    }
    case 'verify': {
      if (!pos[0]) die('verify needs <god|owner/repo>');
      const rep = await withRunLog(
        'verify',
        pos[0],
        () =>
          pos[0].includes('/') ? verify(pos[0]) : verifyProvisionBindings(pos[0], bindingOpts()),
        (r) => ({
          ok: r.ok,
          // repo smoke-test reports `steps`; god-binding verify reports `checks`
          steps: r.steps
            ? r.steps
            : (r.checks || []).map((c) => ({
                step: `${c.kind}:${c.id}`,
                ok: c.ok,
                detail: c.message
              }))
        })
      );
      out(rep);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'drift-check': {
      if (!pos[0]) die('drift-check needs <god>');
      const rep = checkProvisionDrift(pos[0], bindingOpts());
      out(rep);
      if (!rep.ok) process.exitCode = 1;
      break;
    }
    case 'workspace': {
      const sub = pos[0];
      if (sub === 'create') {
        const id = pos[1];
        const name = flagVal('--name');
        if (!id) die('workspace create needs <id>');
        if (!name) die('workspace create needs --name <name>');
        const current = readWorkspacesFile();
        let next;
        try {
          next = createWorkspace(current, id, name, {
            description: flagVal('--description') || ''
          });
        } catch (e) {
          die(e.message);
          break;
        }
        writeWorkspacesFile(next);
        out(getWorkspace(next, id));
      } else if (sub === 'list') {
        out(listWorkspaces(readWorkspacesFile()));
      } else if (sub === 'add-project') {
        const id = pos[1];
        const repoSlug = pos[2];
        if (!id || !repoSlug) die('workspace add-project needs <workspace-id> <repo-slug>');
        const current = readWorkspacesFile();
        let next;
        try {
          next = addProjectToWorkspace(current, id, repoSlug);
        } catch (e) {
          die(e.message);
          break;
        }
        writeWorkspacesFile(next);
        out({ ok: true, id, repoSlug, projects: getWorkspace(next, id).projects });
      } else if (sub === 'status') {
        const id = pos[1];
        if (!id) die('workspace status needs <workspace-id>');
        const current = readWorkspacesFile();
        const entry = getWorkspace(current, id);
        if (!entry) {
          die(`workspace status: no workspace with id "${id}"`);
          break;
        }
        out(computeWorkspaceChecklist(entry));
      } else if (sub === 'sync') {
        const id = pos[1];
        if (!id) die('workspace sync needs <workspace-id>');
        const adapterName = flagVal('--adapter');
        if (!adapterName) die('workspace sync needs --adapter <name>');

        const current = readWorkspacesFile();
        const entry = getWorkspace(current, id);
        if (!entry) {
          die(`workspace sync: no workspace with id "${id}"`);
          break;
        }

        // Passed through as-needed params to whichever adapter is loaded --
        // pantheon.mjs's syncProject requires pantheonHome, multica.mjs's
        // requires workspace (its own --workspace, resolving a *Multica*
        // workspace name, distinct from the <workspace-id> positional arg
        // above); an adapter that doesn't need a given param simply ignores
        // it (see each adapter's own requireParam calls).
        const pantheonHome = flagVal('--pantheon-home') || process.env.VULCAN_PANTHEON_HOME;
        const multicaWorkspace = flagVal('--workspace');
        const profile = multicaProfile();
        const extraParams = {
          ...(pantheonHome ? { pantheonHome } : {}),
          ...(multicaWorkspace ? { workspace: multicaWorkspace } : {}),
          ...(profile ? { profile } : {})
        };

        // syncWorkspaceProjects (lib/workspace-sync.mjs) owns adapter
        // resolution + the per-project dispatch loop -- shared with
        // server/index.mjs's POST /workspaces/:id/sync route so there is one
        // real implementation, not two copies of this loop. Let loadAdapter's
        // own clear AdapterError (unknown built-in name, not a filesystem
        // path either) surface via die() unwrapped -- see
        // lib/adapters/base.mjs's resolveAdapterPath for the message it
        // already produces.
        let results;
        try {
          results = await syncWorkspaceProjects(entry, id, adapterName, extraParams);
        } catch (e) {
          die(e.message);
          break;
        }

        if (results.some((r) => r.ok)) {
          const next = setWorkspaceChecklistField(current, id, 'has_adapters', 'done');
          writeWorkspacesFile(next);
        }

        out(results);
      } else {
        die('workspace <create|list|add-project|status|sync>');
      }
      break;
    }
    case 'skill': {
      const sub = pos[0];
      if (sub === 'install') {
        if (!pos[1]) die('skill install needs <src-dir>');
        const t0 = Date.now();
        out(
          await withRunLog(
            'skill-install',
            flagVal('--name') || path.basename(path.resolve(pos[1])),
            () =>
              installSkill(pos[1], {
                scope: flags.has('--user') ? 'user' : 'project',
                name: flagVal('--name')
              }),
            (r) => ({
              repo: r.name,
              ok: r.ok,
              steps: [{ step: 'install', ok: r.ok, detail: r.detail, duration_ms: Date.now() - t0 }]
            })
          )
        );
      } else if (sub === 'list') {
        out(listSkills({ scope: flags.has('--user') ? 'user' : 'project' }));
      } else die('skill <install|list>');
      break;
    }
    case 'mcp': {
      if (pos[0] === 'add') {
        const [, name, command, ...args] = pos;
        if (!name || !command) die('mcp add needs <name> <command> [args...]');
        out(addMcp({ name, command, args, scope: flagVal('--scope') || 'project' }));
      } else die('mcp add ...');
      break;
    }
    case 'metrics': {
      // Local file only -- no network, no polling.
      let summary;
      try {
        summary = summarizeRuns(readRuns(), { since: flagVal('--since') });
      } catch (e) {
        die(e.message);
        break;
      }
      if (flags.has('--json')) out(summary);
      else console.log(formatSummary(summary));
      break;
    }
    case 'settings': {
      const sub = pos[0];
      const codeRootFlag = flagVal('--code-root') || undefined;
      const readSettings = (mutating = false) => loadSettings({ codeRoot: codeRootFlag, mutating });
      const readOwner = () => readSettings(true);
      const emit = (r) => {
        for (const l of r.out) console.log(l);
        for (const l of r.err)
          console.error(l.startsWith('  ') || l.startsWith('warning') ? l : `vulcan: ${l}`);
        process.exitCode = r.status;
      };
      if (sub === 'set') {
        const layer = pos[1];
        if (!LAYER_IDS.includes(layer))
          die(`unknown layer "${layer ?? ''}" (one of: ${LAYER_IDS.join(', ')})`);
        const interactive = process.stdin.isTTY && process.stderr.isTTY;
        const confirm = interactive
          ? async (l) => {
              const { createInterface } = await import('node:readline/promises');
              const rl = createInterface({ input: process.stdin, output: process.stderr });
              try {
                const a = await rl.question(
                  `${l} is required; this lowers it. Type the layer name to confirm: `
                );
                return a.trim() === l;
              } finally {
                rl.close();
              }
            }
          : null;
        emit(
          await runSettingsSet({
            readOwner,
            layer,
            change: {
              choice: flagVal('--choice'),
              strictness: flagVal('--strictness'),
              why: flagVal('--why'),
              details: flagVals('--detail'),
              source: flagVal('--source'),
              refs: flagVals('--ref')
            },
            yes: flags.has('--yes'),
            confirm,
            codeRoot: codeRootFlag
          })
        );
        break;
      }
      if (sub === 'init') {
        const yes = flags.has('--yes');
        const asker = yes ? null : lineAsker({ input: process.stdin, output: process.stderr });
        try {
          emit(
            await runSettingsInit({
              set: flagVal('--set') || 'ours',
              yes,
              force: flags.has('--force'),
              ask: asker ? asker.ask : undefined,
              say: asker ? asker.say : undefined,
              codeRoot: codeRootFlag
            })
          );
        } finally {
          if (asker) asker.close();
        }
        break;
      }
      if (sub === 'accept-deviation') {
        emit(
          await runAcceptDeviation({
            readOwner,
            repo: pos[1],
            layer: pos[2],
            branch: flagVal('--branch'),
            codeRoot: codeRootFlag
          })
        );
        break;
      }
      if (sub === 'differences') {
        // vs-08: every repo's merged override against the owner settings.
        let loaded;
        let entries;
        try {
          loaded = readSettings();
          entries =
            pos.length > 1
              ? pos.slice(1).map((slug) => ({ slug }))
              : resolveBaselineRepos({
                  repos: flagVal('--repos'),
                  godsYaml: flagVal('--gods-yaml'),
                  pantheonHome: pantheonHomeFlag() || null,
                  codeRoot: paths().codeRoot,
                  includeMultica: !flags.has('--no-multica'),
                  multicaProfile: multicaProfile(),
                  run: defaultRun
                });
        } catch (e) {
          die(e.message);
          break;
        }
        const rep = settingsDifferences(defaultRun, entries, loaded);
        if (flags.has('--json')) out(rep);
        else console.log(formatDifferences(rep));
        if (!rep.ok) process.exitCode = 1;
        break;
      }
      if (sub !== 'show' && sub !== 'get') {
        die(
          'usage: vulcan settings show|get|set|init|accept-deviation|differences (see vulcan help)'
        );
      }
      let loaded;
      try {
        loaded = readSettings();
      } catch (e) {
        die(e.message);
        break;
      }
      if (sub === 'show') {
        const repo = flagVal('--repo');
        let view = { ...loaded, override: null, deviations: [] };
        if (repo) {
          try {
            const override = readMergedOverride(repo, {
              codeRoot: paths().codeRoot,
              branch: flagVal('--branch')
            });
            view = withRepoOverride(loaded, override);
          } catch (e) {
            die(e.message);
            break;
          }
        }
        const last = lastHistoryEntry();
        if (flags.has('--json')) {
          out({
            source: view.source,
            base: view.base,
            sha256: view.sha256,
            schema_version: view.schema_version,
            override: view.override
              ? {
                  repo: view.override.repo,
                  ref: view.override.ref,
                  commit_sha: view.override.commit_sha,
                  sha256: view.override.sha256
                }
              : null,
            deviations: view.deviations.map(
              ({ repo: r, layer, choice, effective, reason_sha256, accepted }) => ({
                repo: r,
                layer,
                choice,
                effective,
                reason_sha256,
                accepted
              })
            ),
            last_change: last,
            layers: LAYER_IDS.map((id) => layerRow(id, view.merged))
          });
        } else {
          console.log(
            formatSettingsShow(view, {
              lastChange: formatHistoryEntry(last),
              override: view.override,
              deviations: view.deviations
            })
          );
        }
        break;
      }
      const id = pos[1];
      if (!LAYER_IDS.includes(id))
        die(`unknown layer "${id ?? ''}" (one of: ${LAYER_IDS.join(', ')})`);
      if (flags.has('--json')) out(layerRow(id, loaded.merged));
      else console.log(formatSettingsGet(loaded, id));
      break;
    }
    case 'help':
    case undefined:
    case '--help':
    case '-h':
      usage();
      break;
    default:
      die(`unknown command "${cmd}" (try: vulcan help)`);
  }
}

// Read/write helpers for workspaces.yaml, mirroring lib/provision.mjs's
// recordItemStatus pattern for repos.yaml: read the file (a missing file
// degrades to '' -- lib/workspace.mjs's functions already treat empty text
// as an empty `{ workspaces: [] }` manifest, so no duplicate empty-file
// handling belongs here), call the pure lib/workspace.mjs function, then
// write the resulting text back unconditionally (createWorkspace/
// addProjectToWorkspace are themselves degrade-safe/idempotent, including
// addProjectToWorkspace returning the input text UNCHANGED on a dedup hit).
// The file itself comes from resolvePaths() (VULCAN_WORKSPACES_FILE >
// --meta-repo/VULCAN_META_REPO > --code-root/VULCAN_CODE_ROOT), PANT-1316.
function readWorkspacesFile() {
  try {
    return fs.readFileSync(paths().workspacesFile, 'utf8');
  } catch {
    return '';
  }
}
function writeWorkspacesFile(text) {
  const file = paths().workspacesFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// Run-log record for provision/import: a dry / --verify-only run executes
// nothing, so it's flagged `dry` and excluded from metrics.
// Run-log record for maintain (and nurse's maintain half): a report-only run
// executes nothing, so it's flagged `dry`; the steps are the --fix repairs.
function maintainRecord(r, { fix }) {
  return {
    repo: r.slug,
    dry: !fix,
    ok: !!r.ok,
    steps: (r.fixes || []).map((f) => ({ step: f.step, ok: !!f.ok, detail: f.detail ?? null }))
  };
}

// nurse's run-log record starts when nurse starts, not when it is logged.
function nurseClock(startedAt) {
  let first = true;
  return () => {
    if (!first) return Date.now();
    first = false;
    return startedAt;
  };
}

// The text reports' last line: which settings the run used (S-40).
function settingsLine(settings) {
  return `settings: ${settings.source}`;
}

function provisionRecord(r) {
  const steps = r.results || [];
  return {
    repo: r.slug,
    dry: !!r.dry,
    ok: !r.dry && steps.every((s) => s.ok),
    steps
  };
}

function bindingOpts() {
  return {
    stateRoot: flagVal('--state-root'),
    manifest: flagVal('--manifest'),
    routing: flagVal('--routing'),
    metadata: flagVal('--metadata')
  };
}

main().catch((e) => die(e.message));
