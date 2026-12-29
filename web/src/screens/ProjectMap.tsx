// d-06: project map graph view, routed at "/workspaces/:id/map" (App.tsx).
// On mount, fetches the workspace record (getWorkspace(id), same call
// WorkspaceDetail makes) purely to read its `projects` array (a flat list
// of "owner/repo" strings — Vulcan's workspace/project model has no
// inter-project dependency concept today) and renders one @xyflow/react
// node per project.
//
// Layout (vs-19): nodes sit in rows that fit the canvas width, like the
// grid in .pHive/design/app-look/6-map.html (columns of at least 188px, two
// columns at phone width). The canvas is exactly as high as its rows, the
// status panel sits under it, and the zoom stays at 1 so the node text never
// shrinks. No real dependency-edge logic exists to draw (see above), so
// nodes render with no edges at all — the flat list itself is the whole
// "graph"; a fan of trivial "belongs to this workspace" edges from a center
// node would only add visual noise for zero informational gain here.
//
// Every node also shows how many of the 15 points are in place, without being
// picked (vs-22): one getProjectSummary(id) call on mount, counted on the
// server with lib/project-checklist.mjs. If that call fails, the nodes show
// just their names and picking still works.
//
// Each node is a focusable toggle (role=button, aria-pressed): Enter or
// Space on a focused node selects it like a click does.
//
// Clicking a node fetches getProjectStatus(workspaceId, owner, repo) (the
// node's id, split on '/') and shows the 15-item provisioning checklist in
// a side panel. Race-condition guard: `selectedRef` (a ref, not state) is
// stamped with the clicked slug SYNCHRONOUSLY inside the click handler,
// before the fetch even starts. When a fetch's `.then`/`.catch` runs, it
// compares `selectedRef.current` against the slug IT was fetched for — if
// they no longer match (the operator clicked a different node in the
// meantime), the result is silently discarded rather than applied to
// state. This makes the last click always win regardless of which
// fetch resolves first, without needing to cancel/abort the earlier
// fetch itself.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ReactFlow, Background, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  getWorkspace,
  getProjectStatus,
  getProjectSummary,
  type ProjectStatus,
  type ProjectSummary,
  type Workspace
} from '../api';
import { Band, Icon, Waiting, plainError } from '../parts';

/** Splits a "owner/repo" project slug into its two parts. Projects are
 *  always stored this way (see api.ts's Workspace.projects and
 *  server/index.mjs's GET /workspaces/:id/projects/:owner/:repo/status
 *  route, which this screen's click handler feeds). */
function splitSlug(slug: string): { owner: string; repo: string } {
  const idx = slug.indexOf('/');
  if (idx === -1) return { owner: slug, repo: '' };
  return { owner: slug.slice(0, idx), repo: slug.slice(idx + 1) };
}

// The grid of the drawing: columns of at least 188px with 24px gaps and
// 24px padding; at 760px wide or less two columns, 12px gaps, 16px padding.
const NODE_MIN_WIDTH = 188;
// Room for a name over two lines and the count line under it.
const NODE_HEIGHT = 84;
const PHONE_WIDTH = 760;
const FALLBACK_WIDTH = 1152;
const CANVAS_BORDER = 2;

type Grid = { width: number; pad: number; gap: number; columns: number; nodeWidth: number; rows: number; height: number };

function layoutGrid(width: number, count: number, phone: boolean): Grid {
  const pad = phone ? 16 : 24;
  const gap = phone ? 12 : 24;
  const inner = Math.max(width - 2 * pad, NODE_MIN_WIDTH);
  // Like the drawing's auto-fit grid: fewer nodes than columns share the whole width.
  const fit = Math.max(1, Math.floor((inner + gap) / (NODE_MIN_WIDTH + gap)));
  const columns = phone ? 2 : Math.max(1, Math.min(fit, count));
  const nodeWidth = (inner - (columns - 1) * gap) / columns;
  const rows = Math.max(1, Math.ceil(count / columns));
  const height = 2 * pad + rows * NODE_HEIGHT + (rows - 1) * gap + 2 * CANVAS_BORDER;
  return { width, pad, gap, columns, nodeWidth, rows, height };
}

/** "12 of 15 in place", or null when the summary has no count for the repo. */
function countText(summary: ProjectSummary | undefined): string | null {
  if (!summary || typeof summary.inPlace !== 'number' || typeof summary.total !== 'number') return null;
  return `${summary.inPlace} of ${summary.total} in place`;
}

function buildNodes(
  projects: string[],
  grid: Grid,
  picked: string | null,
  summaries: Map<string, ProjectSummary>
): Node[] {
  return projects.map((slug, index) => {
    const isPicked = slug === picked;
    return {
      id: slug,
      position: {
        x: grid.pad + (index % grid.columns) * (grid.nodeWidth + grid.gap),
        y: grid.pad + Math.floor(index / grid.columns) * (NODE_HEIGHT + grid.gap)
      },
      data: { label: slug, count: countText(summaries.get(slug)) },
      // A node with no handles: no edges are drawn (see header comment).
      type: 'project',
      className: isPicked ? 'node picked' : 'node',
      style: { width: grid.nodeWidth, height: NODE_HEIGHT },
      ariaRole: 'button',
      domAttributes: { 'aria-pressed': isPicked, 'aria-roledescription': undefined }
    };
  });
}

function ProjectNode({ data }: NodeProps) {
  return (
    <span className="node-text">
      <span>{String(data.label)}</span>
      {typeof data.count === 'string' && (
        <span className="node-count" data-testid={`project-count-${String(data.label)}`}>
          {data.count}
        </span>
      )}
    </span>
  );
}

const NODE_TYPES = { project: ProjectNode };

/** Measures the canvas width; falls back to the page width where ResizeObserver reports nothing. */
function useWidth(ref: React.RefObject<HTMLElement>, active: boolean): number {
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.clientWidth > 0) setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next) setWidth(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, active]);
  return width;
}

function isPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(`(max-width: ${PHONE_WIDTH}px)`).matches
    : false;
}

/** The 15-item provisioning checklist fields, in a stable display order —
 *  ProjectStatus's own fields minus the identifying ones (slug/repo/local/
 *  metaFile/metaEntry/pantheonLinkPath/brandingStatus), which the panel
 *  shows separately above the list. */
const STATUS_CHECKLIST_FIELDS: Array<{ key: keyof ProjectStatus; label: string }> = [
  { key: 'repoExists', label: 'Repo exists' },
  { key: 'hasDefaultBranch', label: 'Has default branch' },
  { key: 'hasDevBranch', label: 'Has dev branch' },
  { key: 'hasBranchPolicy', label: 'Has branch policy' },
  { key: 'hasLocalCheckout', label: 'Has local checkout' },
  { key: 'hasVisionScaffold', label: 'Has vision scaffold' },
  { key: 'inMulticaRegistry', label: 'In Multica registry' },
  { key: 'inMeta', label: 'Listed in Vulcan’s list of repos' },
  { key: 'hasBranding', label: 'Has branding' },
  { key: 'hasPantheonLink', label: 'Has Pantheon link' },
  { key: 'hasPantheonLinkConflict', label: 'Pantheon link conflict' },
  { key: 'hasGodsYamlEntry', label: 'Listed in the product registry' },
  { key: 'hasMulticaProject', label: 'Has Multica project' },
  { key: 'hasDispatchAgent', label: 'Has dispatch agent' },
  { key: 'hasMnemosyneScope', label: 'Has Mnemosyne scope' }
];

/** In place or Missing, never true or false. The conflict reads as a conflict. */
function valueText(key: keyof ProjectStatus, value: unknown): string {
  if (key === 'hasPantheonLinkConflict') {
    if (value === false) return 'No link conflict';
    if (value === true) return 'Link conflict';
    return 'Not known';
  }
  return value === true ? 'In place' : 'Missing';
}

function StatusRow({ field, value, good }: { field: (typeof STATUS_CHECKLIST_FIELDS)[number]; value: unknown; good: boolean }) {
  return (
    <li className={good ? 'good' : 'open'} data-testid={`project-status-${String(field.key)}`}>
      <Icon name={good ? 'tick' : 'circle'} />
      <strong>{field.label}</strong>
      <span>{valueText(field.key, value)}</span>
    </li>
  );
}

function StatusPanel({
  slug,
  loading,
  error,
  status
}: {
  slug: string | null;
  loading: boolean;
  error: string | null;
  status: ProjectStatus | null;
}) {
  if (!slug) {
    return (
      <section className="card panel" aria-label="Project status" data-testid="project-map-panel">
        <p className="hint">Click a project node to see its status.</p>
      </section>
    );
  }

  // In place is true for every field, except the conflict: there false is good.
  const isGood = (key: keyof ProjectStatus, value: unknown) =>
    key === 'hasPantheonLinkConflict' ? value === false : value === true;
  const rows = status
    ? STATUS_CHECKLIST_FIELDS.map((field) => ({ field, value: status[field.key], good: isGood(field.key, status[field.key]) }))
    : [];
  const open = rows.filter((row) => !row.good);
  const good = rows.filter((row) => row.good);

  return (
    <section className="card panel" aria-labelledby="project-map-panel-head" data-testid="project-map-panel">
      <h2 id="project-map-panel-head" className="mono" aria-live="polite">
        {slug}
      </h2>
      {loading && <Waiting testId="project-map-panel-loading">Loading status…</Waiting>}
      {!loading && error && (
        <div className="note n-error" role="alert">
          <Icon name="cross" />
          <div>
            <p>
              <b>Could not load what is in place for this repo.</b> {error}
            </p>
          </div>
        </div>
      )}
      {!loading && !error && status && (
        <>
          <p className="hint">
            {good.length} of {rows.length} in place.
          </p>
          <div className="parts">
            <div>
              <h3>Not in place yet</h3>
              <ul role="list" className="fifteen">
                {open.map((row) => (
                  <StatusRow key={String(row.field.key)} {...row} />
                ))}
              </ul>
              {open.length === 0 && <p className="hint">Everything is in place.</p>}
            </div>
            <div>
              <h3>In place</h3>
              <ul role="list" className="fifteen">
                {good.map((row) => (
                  <StatusRow key={String(row.field.key)} {...row} />
                ))}
              </ul>
              {good.length === 0 && <p className="hint">Nothing is in place yet.</p>}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export function ProjectMap() {
  const { id } = useParams<{ id: string }>();

  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [status, setStatus] = useState<ProjectStatus | null>(null);
  const [summaries, setSummaries] = useState<Map<string, ProjectSummary>>(new Map());

  // Tracks the slug the operator most recently clicked, synchronously —
  // used to discard a stale fetch's result if a different node was clicked
  // before it resolved. See header comment.
  const selectedRef = useRef<string | null>(null);

  const canvasRef = useRef<HTMLElement>(null);
  const canvasWidth = useWidth(canvasRef, (workspace?.projects.length ?? 0) > 0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getWorkspace(id)
      .then((fetched) => {
        if (cancelled) return;
        setWorkspace(fetched);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(plainError(err, 'Go back to the workspace and open the map again.'));
      });
    // The counts are extra: without them the nodes show just their names.
    getProjectSummary(id)
      .then((fetched) => {
        if (cancelled || !Array.isArray(fetched)) return;
        setSummaries(new Map(fetched.map((summary) => [summary.slug, summary])));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (!id) {
    return null;
  }
  const workspaceId: string = id;

  function selectProject(slug: string) {
    selectedRef.current = slug;
    setSelectedSlug(slug);
    setStatus(null);
    setStatusError(null);
    setStatusLoading(true);

    const { owner, repo } = splitSlug(slug);
    getProjectStatus(workspaceId, owner, repo)
      .then((fetched) => {
        // Discard if the operator has since selected a different node.
        if (selectedRef.current !== slug) return;
        setStatus(fetched);
        setStatusLoading(false);
      })
      .catch((err: unknown) => {
        if (selectedRef.current !== slug) return;
        setStatusError(plainError(err, 'Pick the repo again.'));
        setStatusLoading(false);
      });
  }

  // Enter or Space on a focused node picks it, as a click does.
  function onCanvasKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const node = (event.target as HTMLElement).closest<HTMLElement>('.react-flow__node');
    const slug = node?.dataset.id;
    if (!slug) return;
    event.preventDefault();
    selectProject(slug);
  }

  const projects = workspace?.projects ?? [];
  const grid = layoutGrid(canvasWidth, projects.length, isPhone());

  const back = (
    <Link className="up" to={`/workspaces/${workspaceId}`}>
      <Icon name="left" />
      Back to workspace
    </Link>
  );

  if (loadError || workspace === null) {
    return (
      <>
        <Band>
          {back}
          <h1>Project Map</h1>
        </Band>
        <div className="in body">
          {loadError ? (
            <div className="note n-error over" role="alert">
              <Icon name="cross" />
              <div>
                <p>
                  <b>Could not load the workspace.</b> {loadError}
                </p>
              </div>
            </div>
          ) : (
            <div className="blank over">
              <Waiting>Loading workspace…</Waiting>
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Band>
        {back}
        <h1>{workspace.name}: Project Map</h1>
        <p className="say">Every repo shows how many of its points are in place. Pick one to see which.</p>
      </Band>
      <div className="in body">
        {projects.length === 0 ? (
          <div className="blank over">
            <p className="big">No projects yet</p>
            <p>Add a project to the workspace and it shows here.</p>
          </div>
        ) : (
          <>
            <section
              ref={canvasRef}
              className="canvas over"
              aria-label="Projects"
              data-testid="project-map-canvas"
              style={{ height: grid.height }}
              onKeyDown={onCanvasKeyDown}
            >
              <ReactFlow
                nodes={buildNodes(projects, grid, selectedSlug, summaries)}
                edges={[]}
                nodeTypes={NODE_TYPES}
                onNodeClick={(_event, node) => selectProject(node.id)}
                onNodeMouseEnter={(_event, node) => selectProject(node.id)}
                // Zoom stays at 1 and nothing moves: the rows already fit the width.
                defaultViewport={{ x: 0, y: 0, zoom: 1 }}
                minZoom={1}
                maxZoom={1}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                panOnDrag={false}
                panOnScroll={false}
                zoomOnScroll={false}
                zoomOnPinch={false}
                zoomOnDoubleClick={false}
                preventScrolling={false}
              >
                <Background gap={20} size={2.4} color="var(--v-line)" />
              </ReactFlow>
            </section>
            <StatusPanel slug={selectedSlug} loading={statusLoading} error={statusError} status={status} />
          </>
        )}
      </div>
    </>
  );
}
