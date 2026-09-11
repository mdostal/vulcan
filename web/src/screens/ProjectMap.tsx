// d-06: project map graph view, routed at "/workspaces/:id/map" (App.tsx).
// On mount, fetches the workspace record (getWorkspace(id), same call
// WorkspaceDetail makes) purely to read its `projects` array (a flat list
// of "owner/repo" strings — Vulcan's workspace/project model has no
// inter-project dependency concept today) and renders one @xyflow/react
// node per project.
//
// Layout: a simple auto-laid-out horizontal row (each node's `position.x`
// is its index * a fixed spacing, `position.y` is constant). No real
// dependency-edge logic exists to draw (see above), so nodes render with no
// edges at all — the flat list itself is the whole "graph"; a fan of
// trivial "belongs to this workspace" edges from a center node would only
// add visual noise for zero informational gain here.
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
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ReactFlow, Background, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { getWorkspace, getProjectStatus, type ProjectStatus, type Workspace } from '../api';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Splits a "owner/repo" project slug into its two parts. Projects are
 *  always stored this way (see api.ts's Workspace.projects and
 *  server/index.mjs's GET /workspaces/:id/projects/:owner/:repo/status
 *  route, which this screen's click handler feeds). */
function splitSlug(slug: string): { owner: string; repo: string } {
  const idx = slug.indexOf('/');
  if (idx === -1) return { owner: slug, repo: '' };
  return { owner: slug.slice(0, idx), repo: slug.slice(idx + 1) };
}

const NODE_SPACING_X = 220;
const NODE_Y = 80;

function buildNodes(projects: string[]): Node[] {
  return projects.map((slug, index) => ({
    id: slug,
    position: { x: index * NODE_SPACING_X, y: NODE_Y },
    data: { label: slug },
    // No edges are drawn (see header comment) so node type doesn't matter
    // for connection semantics; 'default' renders both handles, which is
    // harmless with nothing connected to them.
    type: 'default'
  }));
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
  { key: 'inMeta', label: 'In meta' },
  { key: 'hasBranding', label: 'Has branding' },
  { key: 'hasPantheonLink', label: 'Has Pantheon link' },
  { key: 'hasPantheonLinkConflict', label: 'Has Pantheon link conflict' },
  { key: 'hasGodsYamlEntry', label: 'Has gods.yaml entry' },
  { key: 'hasMulticaProject', label: 'Has Multica project' },
  { key: 'hasDispatchAgent', label: 'Has dispatch agent' },
  { key: 'hasMnemosyneScope', label: 'Has Mnemosyne scope' }
];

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
      <aside className="project-map-panel" data-testid="project-map-panel">
        <p>Click a project node to see its status.</p>
      </aside>
    );
  }

  return (
    <aside className="project-map-panel" data-testid="project-map-panel">
      <h2>{slug}</h2>
      {loading && <p data-testid="project-map-panel-loading">Loading status…</p>}
      {!loading && error && <p role="alert">Failed to load status: {error}</p>}
      {!loading && !error && status && (
        <ul>
          {STATUS_CHECKLIST_FIELDS.map(({ key, label }) => (
            <li key={String(key)} data-testid={`project-status-${String(key)}`}>
              <strong>{label}</strong>: {String(status[key])}
            </li>
          ))}
        </ul>
      )}
    </aside>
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

  // Tracks the slug the operator most recently clicked, synchronously —
  // used to discard a stale fetch's result if a different node was clicked
  // before it resolved. See header comment.
  const selectedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getWorkspace(id)
      .then((fetched) => {
        if (cancelled) return;
        setWorkspace(fetched);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorText(err));
      });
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
        setStatusError(errorText(err));
        setStatusLoading(false);
      });
  }

  return (
    <section>
      <style>{`
        .project-map-layout { display: flex; gap: 1rem; align-items: flex-start; }
        .project-map-canvas { width: 100%; height: 480px; border: 1px solid #d0d5dd; }
        .project-map-panel { min-width: 280px; border: 1px solid #d0d5dd; padding: 0.75rem 1rem; }
      `}</style>
      <p>
        <Link to={`/workspaces/${workspaceId}`}>&larr; Back to workspace</Link>
      </p>

      {loadError && <p role="alert">Failed to load workspace: {loadError}</p>}
      {!loadError && workspace === null && <p>Loading workspace…</p>}

      {!loadError && workspace !== null && (
        <>
          <h1>{workspace.name}: Project Map</h1>

          {workspace.projects.length === 0 ? (
            <p>No projects yet</p>
          ) : (
            <div className="project-map-layout">
              <div className="project-map-canvas" data-testid="project-map-canvas">
                <ReactFlow
                  nodes={buildNodes(workspace.projects)}
                  edges={[]}
                  onNodeClick={(_event, node) => selectProject(node.id)}
                  onNodeMouseEnter={(_event, node) => selectProject(node.id)}
                  fitView
                >
                  <Background />
                </ReactFlow>
              </div>
              <StatusPanel slug={selectedSlug} loading={statusLoading} error={statusError} status={status} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
