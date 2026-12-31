// Story tickets (vulcan#70, PANT-3789): the stories a repo already planned in
// .pHive/epics become Multica tickets, with their dependencies, and the first
// story that is ready to start goes to the repo's build agent.
//
//   - Each ticket carries metadata `vulcan_story = <repo>/<story-id>`; a story
//     that already has a ticket (open, done or cancelled) is never filed again,
//     so a second run makes no second ticket.
//   - A story marked done needs no ticket. A draft epic is not planned yet:
//     its stories are skipped with a finding.
//   - depends_on becomes --blocked-by on the dependency's ticket (a done
//     dependency blocks nothing).
//   - The first story whose dependencies are all done is created `todo` and
//     assigned to `<repo>-build` (which starts it). Every other story is
//     `backlog`, unassigned: the review loop promotes them as work lands.
//     When a ticket for the repo is already assigned to the build agent and
//     open, nothing new is assigned.
import { profileArgs, workspaceIdArgs } from './multica-workspace.mjs';

export const STORY_METADATA_KEY = 'vulcan_story';

const errText = (r, fallback) => (r.stderr || r.stdout || fallback).trim().slice(0, 300);

export const storyKey = (repo, id) => `${repo}/${id}`;

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(String(text || '').trim() || 'null') };
  } catch {
    return { ok: false };
  }
}

/** The ticket already filed for a story, or null. Returns { ok, issue } | { ok: false, error }. */
export function findStoryTicket(run, key, { workspaceId, profile } = {}) {
  const r = run('multica', [
    'issue',
    'list',
    ...workspaceIdArgs(workspaceId),
    '--metadata',
    `${STORY_METADATA_KEY}=${key}`,
    '--include-closed',
    '--limit',
    '5',
    '--output',
    'json',
    '--fields',
    'id,identifier,status,status_category,assignee_id,metadata',
    ...profileArgs(profile)
  ]);
  if (r.code !== 0)
    return { ok: false, error: `multica issue list failed: ${errText(r, 'non-zero exit')}` };
  const parsed = parseJson(r.stdout);
  if (!parsed.ok) return { ok: false, error: 'multica issue list returned invalid JSON' };
  const rows = Array.isArray(parsed.value) ? parsed.value : parsed.value?.issues || [];
  // The server filter is the contract; re-check client-side so a looser server never matches wrong.
  const hit = rows.find((i) => i && i.metadata?.[STORY_METADATA_KEY] === key) || null;
  return { ok: true, issue: hit };
}

/**
 * Order stories so every dependency comes before its dependents (stable:
 * epic order otherwise). A cycle is a finding; its stories keep their order.
 */
export function orderStories(stories) {
  const byId = new Map(stories.map((s) => [s.id, s]));
  const out = [];
  const state = new Map(); // id -> 'visiting' | 'done'
  const cycles = [];
  const visit = (s, chain) => {
    const st = state.get(s.id);
    if (st === 'done') return;
    if (st === 'visiting') {
      cycles.push([...chain, s.id].join(' -> '));
      return;
    }
    state.set(s.id, 'visiting');
    for (const dep of s.depends_on || []) {
      const d = byId.get(dep);
      if (d) visit(d, [...chain, s.id]);
    }
    state.set(s.id, 'done');
    out.push(s);
  };
  for (const s of stories) visit(s, []);
  return { ordered: out, cycles };
}

function ticketTitle(story) {
  return `[${story.epic}] ${story.id}: ${story.title}`;
}

function ticketDescription(repo, story) {
  const lines = [`target_repo: ${repo}`, `story: ${story.path || `${story.epic}/${story.id}`}`, ''];
  if (story.description) lines.push(story.description.trim(), '');
  if (story.acceptance_criteria?.length) {
    lines.push('## Acceptance criteria', '', ...story.acceptance_criteria.map((c) => `- ${c}`), '');
  }
  if (story.depends_on?.length) lines.push(`Depends on: ${story.depends_on.join(', ')}`, '');
  lines.push("Filed by Vulcan kickoff from the repo's own .pHive story.");
  return lines.join('\n');
}

const isDoneStatus = (s) =>
  /^(done|complete|completed|closed|shipped|merged)$/i.test(String(s || ''));
const isClosedTicket = (i) =>
  i &&
  (['done', 'cancelled'].includes(i.status) ||
    ['done', 'closed', 'cancelled'].includes(i.status_category));

/**
 * File a ticket for every story that lacks one.
 *
 * @param {Function} run injectable runner
 * @param {{ repo: string, slug?: string, epics: object[], projectId?: string,
 *   workspaceId?: string, profile?: string, agentId?: string, agentName?: string }} opts
 *   `epics` is readEpics() output. `agentId` is the build agent's id
 *   (resolved by the caller); without it the ready story is filed unassigned
 *   with a finding.
 * @returns {{ ok: boolean, created: object[], existing: object[], skipped: object[],
 *   assigned: object|null, findings: object[], error?: string }}
 */
export function fileStoryTickets(
  run,
  { repo, slug, epics = [], projectId, workspaceId, profile, agentId, agentName } = {}
) {
  const repoRef = slug || repo;
  const created = [];
  const existing = [];
  const skipped = [];
  const findings = [];
  let assigned = null;

  const stories = [];
  for (const epic of epics) {
    if (/^draft$/i.test(epic.status)) {
      if (epic.stories.some((s) => !isDoneStatus(s.status))) {
        findings.push({
          check: 'story-tickets',
          detail: `epic ${epic.id} is a draft: its ${epic.stories.length} stories get tickets once it is not`
        });
      }
      for (const s of epic.stories) skipped.push({ story: s.id, reason: 'draft epic' });
      continue;
    }
    stories.push(...epic.stories);
  }
  if (stories.length === 0) return { ok: true, created, existing, skipped, assigned, findings };

  const { ordered, cycles } = orderStories(stories);
  for (const c of cycles)
    findings.push({ check: 'story-tickets', detail: `dependency cycle: ${c}` });
  const byId = new Map(stories.map((s) => [s.id, s]));
  const ticketOf = new Map(); // story id -> { id, identifier, closed }

  // Look every story up first, so the build agent is only given work when it has none.
  for (const s of ordered) {
    const found = findStoryTicket(run, storyKey(repo, s.id), { workspaceId, profile });
    if (!found.ok)
      return { ok: false, created, existing, skipped, assigned, findings, error: found.error };
    if (found.issue) {
      ticketOf.set(s.id, { ...found.issue, closed: isClosedTicket(found.issue) });
      existing.push({ story: s.id, id: found.issue.id, identifier: found.issue.identifier });
    }
  }
  const agentBusy =
    !!agentId && [...ticketOf.values()].some((t) => !t.closed && t.assignee_id === agentId);

  for (const s of ordered) {
    if (ticketOf.has(s.id)) continue;
    if (isDoneStatus(s.status)) {
      skipped.push({ story: s.id, reason: 'done' });
      continue;
    }
    const blockers = [];
    let ready = true;
    for (const dep of s.depends_on || []) {
      const d = byId.get(dep);
      if (!d) {
        findings.push({
          check: 'story-tickets',
          detail: `${s.id} depends on ${dep}, which no epic lists`
        });
        ready = false;
        continue;
      }
      if (isDoneStatus(d.status)) continue;
      const t = ticketOf.get(dep);
      if (t?.closed && t.status === 'done') continue;
      ready = false;
      if (t) blockers.push(t.id);
    }
    const assign = ready && !assigned && !agentBusy && !!agentId;
    if (ready && !assigned && !agentBusy && !agentId) {
      findings.push({
        check: 'story-tickets',
        detail:
          `${s.id} is ready to start but no build agent (${agentName || `${repo}-build`}) was found; ` +
          'it was filed unassigned'
      });
    }
    const args = [
      'issue',
      'create',
      ...workspaceIdArgs(workspaceId),
      '--title',
      ticketTitle(s),
      '--description',
      ticketDescription(repoRef, s),
      '--status',
      assign ? 'todo' : 'backlog',
      ...(projectId ? ['--project', projectId] : []),
      ...blockers.flatMap((b) => ['--blocked-by', b]),
      ...(assign ? ['--assignee-id', agentId] : []),
      '--output',
      'json',
      ...profileArgs(profile)
    ];
    const r = run('multica', args);
    if (r.code !== 0) {
      return {
        ok: false,
        created,
        existing,
        skipped,
        assigned,
        findings,
        error: `multica issue create for ${s.id} failed: ${errText(r, 'non-zero exit')}`
      };
    }
    const parsed = parseJson(r.stdout);
    const issue = parsed.ok ? parsed.value?.issue || parsed.value : null;
    if (!issue?.id) {
      return {
        ok: false,
        created,
        existing,
        skipped,
        assigned,
        findings,
        error: `multica issue create for ${s.id} returned no issue id`
      };
    }
    const meta = run('multica', [
      'issue',
      'metadata',
      'set',
      issue.id,
      ...workspaceIdArgs(workspaceId),
      '--key',
      STORY_METADATA_KEY,
      '--value',
      storyKey(repo, s.id),
      '--type',
      'string',
      ...profileArgs(profile)
    ]);
    if (meta.code !== 0) {
      // Without the key a later run cannot see this ticket; stop rather than risk a duplicate.
      return {
        ok: false,
        created: [...created, { story: s.id, id: issue.id, identifier: issue.identifier }],
        existing,
        skipped,
        assigned,
        findings,
        error:
          `filed ${issue.identifier || issue.id} for ${s.id} but could not tag it ` +
          `(${STORY_METADATA_KEY}): ${errText(meta, 'non-zero exit')}; tag it before re-running`
      };
    }
    const row = {
      story: s.id,
      id: issue.id,
      identifier: issue.identifier,
      status: assign ? 'todo' : 'backlog'
    };
    created.push(row);
    ticketOf.set(s.id, {
      id: issue.id,
      identifier: issue.identifier,
      status: row.status,
      closed: false
    });
    if (assign) assigned = { ...row, agent: agentName || agentId };
  }
  return { ok: true, created, existing, skipped, assigned, findings };
}
