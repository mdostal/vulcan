// Component tests for WorkspaceList (d-02), using React Testing Library
// against web's jsdom vitest environment (see vitest.config.ts). api.ts is
// mocked wholesale via vi.mock — these tests exercise WorkspaceList's own
// rendering/state logic, not api.ts's fetch wrappers (already covered by
// api.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { WorkspaceList } from './WorkspaceList';
import * as api from '../api';
import type { Workspace } from '../api';

vi.mock('../api');

const mockedApi = vi.mocked(api);

// WorkspaceList's entries now link to /workspaces/:id (d-04) — a <Link>
// outside a Router throws, so every render needs one. MemoryRouter (not
// BrowserRouter) since these tests don't touch real browser history.
function renderList() {
  return render(
    <MemoryRouter>
      <WorkspaceList />
    </MemoryRouter>
  );
}

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'acme',
    name: 'Acme',
    metadata: { description: 'desc', created_at: '2026-01-01T00:00:00.000Z' },
    branding: { logo_ref: null, primary_color: null },
    vision: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' },
    projects: [],
    checklist: { has_metadata: 'done', has_branding: 'missing', has_vision: 'missing', has_adapters: 'missing' },
    ...overrides
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WorkspaceList', () => {
  it('shows a loading state before the initial fetch resolves', () => {
    mockedApi.listWorkspaces.mockReturnValue(new Promise<Workspace[]>(() => {}));

    renderList();

    expect(screen.getByText(/loading workspaces/i)).toBeInTheDocument();
  });

  it('renders fetched workspace data', async () => {
    mockedApi.listWorkspaces.mockResolvedValue([
      makeWorkspace({ id: 'acme', name: 'Acme' }),
      makeWorkspace({ id: 'globex', name: 'Globex' })
    ]);

    renderList();

    expect(await screen.findByText(/Acme/)).toBeInTheDocument();
    expect(screen.getByText(/Globex/)).toBeInTheDocument();
    expect(screen.getByText(/\(acme\)/)).toBeInTheDocument();
    expect(screen.getByText(/\(globex\)/)).toBeInTheDocument();
  });

  it('shows the empty state when there are no workspaces', async () => {
    mockedApi.listWorkspaces.mockResolvedValue([]);

    renderList();

    expect(await screen.findByText(/no workspaces yet/i)).toBeInTheDocument();
  });

  it('shows an error state when the initial fetch fails', async () => {
    mockedApi.listWorkspaces.mockRejectedValue(new Error('internal error'));

    renderList();

    expect(await screen.findByText(/could not load the workspaces/i)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/something went wrong inside vulcan’s server/i);
    expect(alert).toHaveTextContent(/try again/i);
    expect(alert).toHaveTextContent(/still on this computer/i);
    expect(screen.queryByText(/internal error/)).not.toBeInTheDocument();
  });

  it('says the server is not answering, and what to do, when the request never arrives', async () => {
    mockedApi.listWorkspaces.mockRejectedValue(new TypeError('Failed to fetch'));

    renderList();

    expect(await screen.findByText(/could not load the workspaces/i)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/vulcan’s server is not answering/i);
    expect(alert).toHaveTextContent(/then try again/i);
    expect(alert).not.toHaveTextContent(/failed to fetch|network error/i);
  });

  it('creates a workspace on submit and shows it in the list without a reload', async () => {
    mockedApi.listWorkspaces.mockResolvedValue([]);
    const created = makeWorkspace({ id: 'newco', name: 'New Co' });
    mockedApi.createWorkspace.mockResolvedValue(created);

    const user = userEvent.setup();
    renderList();

    await screen.findByText(/no workspaces yet/i);

    await user.type(screen.getByLabelText(/^id$/i), 'newco');
    await user.type(screen.getByLabelText(/^name$/i), 'New Co');
    await user.click(screen.getByRole('button', { name: /create workspace/i }));

    expect(await screen.findByText(/New Co/)).toBeInTheDocument();
    expect(mockedApi.createWorkspace).toHaveBeenCalledWith('newco', 'New Co', undefined);
    // Form clears after a successful create.
    expect(screen.getByLabelText(/^id$/i)).toHaveValue('');
    expect(screen.getByLabelText(/^name$/i)).toHaveValue('');
  });

  it('passes the description through to createWorkspace when provided', async () => {
    mockedApi.listWorkspaces.mockResolvedValue([]);
    mockedApi.createWorkspace.mockResolvedValue(makeWorkspace({ id: 'newco', name: 'New Co' }));

    const user = userEvent.setup();
    renderList();

    await screen.findByText(/no workspaces yet/i);

    await user.type(screen.getByLabelText(/^id$/i), 'newco');
    await user.type(screen.getByLabelText(/^name$/i), 'New Co');
    await user.type(screen.getByLabelText(/description/i), 'A new workspace');
    await user.click(screen.getByRole('button', { name: /create workspace/i }));

    await screen.findByText(/New Co/);
    expect(mockedApi.createWorkspace).toHaveBeenCalledWith('newco', 'New Co', 'A new workspace');
  });

  it('shows an inline error on a duplicate-id (400) response and keeps the form filled in', async () => {
    mockedApi.listWorkspaces.mockResolvedValue([]);
    mockedApi.createWorkspace.mockRejectedValue(new Error('workspace "acme" already exists'));

    const user = userEvent.setup();
    renderList();

    await screen.findByText(/no workspaces yet/i);

    await user.type(screen.getByLabelText(/^id$/i), 'acme');
    await user.type(screen.getByLabelText(/^name$/i), 'Acme');
    await user.click(screen.getByRole('button', { name: /create workspace/i }));

    expect(await screen.findByText(/already exists/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Workspace not created. Workspace "acme" already exists. Change the ID or the name, then create it again.'
    );
    // The operator shouldn't have to retype everything after a failed
    // submit — the form fields stay exactly as they typed them.
    expect(screen.getByLabelText(/^id$/i)).toHaveValue('acme');
    expect(screen.getByLabelText(/^name$/i)).toHaveValue('Acme');
    // And the failed create must not have been appended to the list.
    expect(screen.getByText(/no workspaces yet/i)).toBeInTheDocument();
  });
});
