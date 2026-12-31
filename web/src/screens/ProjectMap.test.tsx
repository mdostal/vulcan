// Component tests for ProjectMap (d-06), using React Testing Library
// against web's jsdom vitest environment (see vitest.config.ts). api.ts is
// mocked wholesale via vi.mock, matching WorkspaceDetail.test.tsx's own
// convention. @xyflow/react renders each node with a stable
// `data-testid="rf__node-<id>"` on its DOM wrapper (its own convention,
// where <id> is exactly the node id we pass in — here, the project's
// "owner/repo" slug) — tests click nodes via that testid rather than by
// visible text, since the slug also appears in the node's own label.
//
// jsdom has no ResizeObserver implementation, which @xyflow/react's
// container-measuring code depends on unconditionally; a minimal stub is
// installed below (this file only) so ReactFlow can mount at all under
// vitest's jsdom environment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ProjectMap } from './ProjectMap';
import * as api from '../api';
import type { ProjectStatus, Workspace } from '../api';

vi.mock('../api');

const mockedApi = vi.mocked(api);

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'acme',
    name: 'Acme',
    metadata: { description: 'desc', created_at: '2026-01-01T00:00:00.000Z' },
    branding: { logo_ref: null, primary_color: null },
    vision: { goal: '', audience: '', expected_scale: '', pain_points: '' },
    projects: ['acme/repo1', 'acme/repo2'],
    checklist: { has_metadata: 'done', has_branding: 'missing', has_vision: 'missing', has_adapters: 'missing' },
    ...overrides
  };
}

function makeStatus(overrides: Partial<ProjectStatus> = {}): ProjectStatus {
  return {
    slug: 'acme/repo1',
    repo: 'repo1',
    local: '/local/repo1',
    metaFile: 'meta.yaml',
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: false,
    hasLocalCheckout: true,
    hasVisionScaffold: false,
    inMulticaRegistry: true,
    inMeta: true,
    metaEntry: {},
    hasBranding: false,
    brandingStatus: 'missing',
    pantheonLinkPath: null,
    hasPantheonLink: false,
    hasPantheonLinkConflict: false,
    hasGodsYamlEntry: true,
    hasMulticaProject: true,
    hasDispatchAgent: false,
    hasMnemosyneScope: false,
    ...overrides
  };
}

function renderMap(id = 'acme') {
  return render(
    <MemoryRouter initialEntries={[`/workspaces/${id}/map`]}>
      <Routes>
        <Route path="/workspaces/:id/map" element={<ProjectMap />} />
      </Routes>
    </MemoryRouter>
  );
}

/** A promise the test controls the resolution of, plus the resolve/reject
 *  functions to drive it manually — used for the click-race test below,
 *  where fetches for two different nodes must resolve in a specific,
 *  test-chosen order regardless of click order. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockedApi.getProjectSummary.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ProjectMap', () => {
  it('renders one node per project in the workspace', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());

    renderMap();

    expect(await screen.findByTestId('rf__node-acme/repo1')).toBeInTheDocument();
    expect(screen.getByTestId('rf__node-acme/repo2')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^rf__node-/)).toHaveLength(2);
  });

  it('shows a clear empty state for a workspace with zero projects, not a blank canvas', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace({ projects: [] }));

    renderMap();

    expect(await screen.findByText(/no projects yet/i)).toBeInTheDocument();
    expect(screen.queryByTestId('project-map-canvas')).not.toBeInTheDocument();
  });

  it('clicking a node fetches and displays that project status', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectStatus.mockResolvedValue(makeStatus({ repoExists: true, hasBranchPolicy: false }));

    renderMap();

    const node = await screen.findByTestId('rf__node-acme/repo1');
    fireEvent.click(node);

    expect(mockedApi.getProjectStatus).toHaveBeenCalledWith('acme', 'acme', 'repo1');
    expect(await screen.findByTestId('project-status-repoExists')).toHaveTextContent('In place');
    expect(screen.getByTestId('project-status-hasBranchPolicy')).toHaveTextContent('Missing');
  });

  it('shows a loading indicator while the clicked node status fetch is in flight', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    const { promise } = deferred<ProjectStatus>();
    mockedApi.getProjectStatus.mockReturnValue(promise);

    renderMap();

    const node = await screen.findByTestId('rf__node-acme/repo1');
    fireEvent.click(node);

    expect(await screen.findByTestId('project-map-panel-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('project-status-repoExists')).not.toBeInTheDocument();
  });

  it('never shows stale data from an earlier-clicked node after a later click, even if the earlier fetch resolves last', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());

    const repo1Fetch = deferred<ProjectStatus>();
    const repo2Fetch = deferred<ProjectStatus>();
    mockedApi.getProjectStatus.mockImplementation((_workspaceId, _owner, repo) =>
      repo === 'repo1' ? repo1Fetch.promise : repo2Fetch.promise
    );

    renderMap();

    const nodeA = await screen.findByTestId('rf__node-acme/repo1');
    const nodeB = await screen.findByTestId('rf__node-acme/repo2');

    // Click node A (repo1); its fetch is deliberately left unresolved.
    fireEvent.click(nodeA);
    expect(await screen.findByTestId('project-map-panel-loading')).toBeInTheDocument();

    // Click node B (repo2) before A's fetch resolves.
    fireEvent.click(nodeB);
    expect(await screen.findByTestId('project-map-panel-loading')).toBeInTheDocument();

    // Now resolve A's (stale) fetch first, then B's.
    repo1Fetch.resolve(makeStatus({ slug: 'acme/repo1', repoExists: true, hasDevBranch: false }));
    repo2Fetch.resolve(makeStatus({ slug: 'acme/repo2', repoExists: false, hasDevBranch: true }));

    // The panel must reflect node B's data — never node A's stale result.
    const panel = screen.getByTestId('project-map-panel');
    expect(await within(panel).findByTestId('project-status-repoExists')).toHaveTextContent('Missing');
    expect(within(panel).getByTestId('project-status-hasDevBranch')).toHaveTextContent('In place');
    expect(within(panel).getByText('acme/repo2')).toBeInTheDocument();
  });

  it('discards a stale result even when the later click resolves first', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());

    const repo1Fetch = deferred<ProjectStatus>();
    const repo2Fetch = deferred<ProjectStatus>();
    mockedApi.getProjectStatus.mockImplementation((_workspaceId, _owner, repo) =>
      repo === 'repo1' ? repo1Fetch.promise : repo2Fetch.promise
    );

    renderMap();

    const nodeA = await screen.findByTestId('rf__node-acme/repo1');
    const nodeB = await screen.findByTestId('rf__node-acme/repo2');

    fireEvent.click(nodeA);
    fireEvent.click(nodeB);

    // B's fetch resolves first (the currently-selected node) ...
    const panel = screen.getByTestId('project-map-panel');
    repo2Fetch.resolve(makeStatus({ slug: 'acme/repo2', repoExists: false }));
    expect(await within(panel).findByTestId('project-status-repoExists')).toHaveTextContent('Missing');

    // ... then A's stale fetch resolves after — must NOT overwrite B's data.
    repo1Fetch.resolve(makeStatus({ slug: 'acme/repo1', repoExists: true }));
    expect(within(panel).getByTestId('project-status-repoExists')).toHaveTextContent('Missing');
    expect(within(panel).getByText('acme/repo2')).toBeInTheDocument();
  });

  it('reads each point as In place or Missing, never true or false, and the conflict as No link conflict', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectStatus.mockResolvedValue(
      makeStatus({ inMeta: true, hasGodsYamlEntry: false, hasPantheonLinkConflict: false })
    );

    renderMap();
    fireEvent.click(await screen.findByTestId('rf__node-acme/repo1'));

    const panel = screen.getByTestId('project-map-panel');
    const conflict = await within(panel).findByTestId('project-status-hasPantheonLinkConflict');
    expect(conflict).toHaveTextContent('No link conflict');
    expect(within(panel).getByTestId('project-status-inMeta')).toHaveTextContent(/listed in vulcan’s list of repos\s*in place/i);
    expect(within(panel).getByTestId('project-status-hasGodsYamlEntry')).toHaveTextContent(/listed in the product registry\s*missing/i);
    expect(panel).not.toHaveTextContent(/\b(true|false)\b/);
    expect(panel).not.toHaveTextContent(/in meta|gods\.yaml/i);
  });

  it('reads a link conflict as Link conflict, and counts it as not in place', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectStatus.mockResolvedValue(makeStatus({ hasPantheonLinkConflict: true }));

    renderMap();
    fireEvent.click(await screen.findByTestId('rf__node-acme/repo1'));

    const conflict = await screen.findByTestId('project-status-hasPantheonLinkConflict');
    expect(conflict).toHaveTextContent(/^Pantheon link conflict\s*Link conflict$/);
    expect(conflict).toHaveClass('open');
  });

  it('shows on every node how many points are in place, without picking it first', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectSummary.mockResolvedValue([
      { slug: 'acme/repo1', inPlace: 12, total: 15 },
      { slug: 'acme/repo2', inPlace: 3, total: 15 }
    ]);

    renderMap();

    expect(await screen.findByTestId('project-count-acme/repo1')).toHaveTextContent('12 of 15 in place');
    expect(screen.getByTestId('rf__node-acme/repo2')).toHaveTextContent('3 of 15 in place');
    expect(mockedApi.getProjectSummary).toHaveBeenCalledWith('acme');
    expect(mockedApi.getProjectStatus).not.toHaveBeenCalled();
  });

  it('still shows the nodes, without counts, when the counts cannot be loaded', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectSummary.mockResolvedValue([{ slug: 'acme/repo1', error: 'no such repo' }]);

    renderMap();

    expect(await screen.findByTestId('rf__node-acme/repo1')).toHaveTextContent('acme/repo1');
    expect(screen.queryByTestId('project-count-acme/repo1')).not.toBeInTheDocument();
  });

  it('says what did not work and what to do when a repo cannot be loaded', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getProjectStatus.mockRejectedValue(new Error('internal error'));

    renderMap();
    fireEvent.click(await screen.findByTestId('rf__node-acme/repo1'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not load what is in place for this repo/i);
    expect(alert).toHaveTextContent(/try again/i);
    expect(alert).not.toHaveTextContent(/internal error|network error/i);
  });

  it('says the server is not answering when the workspace cannot be loaded', async () => {
    mockedApi.getWorkspace.mockRejectedValue(new TypeError('Failed to fetch'));

    renderMap();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/could not load the workspace/i);
    expect(alert).toHaveTextContent(/vulcan’s server is not answering/i);
    expect(alert).not.toHaveTextContent(/failed to fetch|network error/i);
  });
});
