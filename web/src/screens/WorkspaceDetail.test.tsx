// Component tests for WorkspaceDetail (d-04), using React Testing Library
// against web's jsdom vitest environment (see vitest.config.ts). api.ts is
// mocked wholesale via vi.mock, matching WorkspaceList.test.tsx's own
// convention — these tests exercise WorkspaceDetail's own rendering/state
// logic, not api.ts's fetch wrappers (already covered by api.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { WorkspaceDetail } from './WorkspaceDetail';
import * as api from '../api';
import type { Workspace, Checklist } from '../api';

vi.mock('../api');

const mockedApi = vi.mocked(api);

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'acme',
    name: 'Acme',
    metadata: { description: 'A workspace description', created_at: '2026-01-01T00:00:00.000Z' },
    branding: { logo_ref: 'logos/acme.png', primary_color: '#336699' },
    vision: { goal: 'goal text', audience: 'audience text', expected_scale: 'scale text', pain_points: 'pain text' },
    projects: ['acme/repo1', 'acme/repo2'],
    checklist: { has_metadata: 'done', has_branding: 'done', has_vision: 'pending-decision', has_adapters: 'missing' },
    ...overrides
  };
}

function makeChecklist(overrides: Partial<Checklist> = {}): Checklist {
  return { has_metadata: 'done', has_branding: 'done', has_vision: 'pending-decision', has_adapters: 'missing', ...overrides };
}

function renderDetail(id = 'acme') {
  return render(
    <MemoryRouter initialEntries={[`/workspaces/${id}`]}>
      <Routes>
        <Route path="/workspaces/:id" element={<WorkspaceDetail />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WorkspaceDetail', () => {
  it('shows a loading state before the initial fetch resolves', () => {
    mockedApi.getWorkspace.mockReturnValue(new Promise<Workspace | null>(() => {}));
    mockedApi.getWorkspaceStatus.mockReturnValue(new Promise<Checklist>(() => {}));

    renderDetail();

    expect(screen.getByText(/loading workspace/i)).toBeInTheDocument();
  });

  it('renders fetched metadata, branding, vision, projects, and checklist', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());

    renderDetail();

    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getByLabelText(/description/i)).toHaveValue('A workspace description');
    expect(screen.getByLabelText(/logo location/i)).toHaveValue('logos/acme.png');
    expect(screen.getByLabelText(/primary color/i)).toHaveValue('#336699');
    expect(screen.getByLabelText(/^goal$/i)).toHaveValue('goal text');
    expect(screen.getByLabelText(/^audience$/i)).toHaveValue('audience text');
    expect(screen.getByLabelText(/expected use/i)).toHaveValue('scale text');
    expect(screen.getByLabelText(/pain points/i)).toHaveValue('pain text');

    expect(screen.getByText('acme/repo1')).toBeInTheDocument();
    expect(screen.getByText('acme/repo2')).toBeInTheDocument();

    expect(screen.getByTestId('checklist-metadata')).toBeInTheDocument();
    expect(screen.getByTestId('checklist-branding')).toBeInTheDocument();
    expect(screen.getByTestId('checklist-vision')).toBeInTheDocument();
    expect(screen.getByTestId('checklist-adapters')).toBeInTheDocument();
  });

  it('shows a vision field still holding the placeholder `unknown` as empty, and the checklist links to it (vs-20)', async () => {
    mockedApi.getWorkspace.mockResolvedValue(
      makeWorkspace({ vision: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'pain text' } })
    );
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist({ has_vision: 'missing' }));

    renderDetail();

    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getByLabelText(/^goal$/i)).toHaveValue('');
    expect(screen.getByLabelText(/expected use/i)).toHaveValue('');
    expect(screen.getByLabelText(/pain points/i)).toHaveValue('pain text');
    expect(within(screen.getByTestId('checklist-vision')).getByText('Goal is empty')).toBeInTheDocument();
  });

  it('shows an error state when the initial fetch fails', async () => {
    mockedApi.getWorkspace.mockRejectedValue(new Error('internal error'));
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());

    renderDetail();

    expect(await screen.findByText(/could not load the workspace/i)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/something went wrong inside vulcan’s server/i);
    expect(alert).toHaveTextContent(/try again/i);
    expect(screen.queryByText(/internal error/)).not.toBeInTheDocument();
  });

  it('has a link back to the workspace list', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());

    renderDetail();

    await screen.findByText('Acme');
    const backLink = screen.getByRole('link', { name: /back to workspaces/i });
    expect(backLink).toHaveAttribute('href', '/');
  });

  it('renders checklist items with visually distinguishable status classes', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getWorkspaceStatus.mockResolvedValue(
      makeChecklist({ has_metadata: 'done', has_branding: 'missing', has_vision: 'pending-decision' })
    );

    renderDetail();

    await screen.findByText('Acme');

    expect(screen.getByTestId('checklist-metadata')).toHaveClass('checklist-status--done');
    expect(screen.getByTestId('checklist-branding')).toHaveClass('checklist-status--missing');
    expect(screen.getByTestId('checklist-vision')).toHaveClass('checklist-status--pending');
    expect(screen.getByTestId('checklist-adapters')).toHaveClass('checklist-status--missing');
  });

  it('saves an edited field and sends only that field in the PATCH payload', async () => {
    const initial = makeWorkspace();
    mockedApi.getWorkspace.mockResolvedValue(initial);
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());
    const updated = { ...initial, metadata: { ...initial.metadata, description: 'Updated description' } };
    mockedApi.patchWorkspace.mockResolvedValue(updated);

    const user = userEvent.setup();
    renderDetail();

    await screen.findByText('Acme');

    const descriptionInput = screen.getByLabelText(/description/i);
    await user.clear(descriptionInput);
    await user.type(descriptionInput, 'Updated description');

    const fieldContainer = descriptionInput.closest('div') as HTMLElement;
    await user.click(within(fieldContainer).getByRole('button', { name: /save/i }));

    expect(await screen.findByLabelText(/description/i)).toHaveValue('Updated description');
    expect(mockedApi.patchWorkspace).toHaveBeenCalledTimes(1);
    expect(mockedApi.patchWorkspace).toHaveBeenCalledWith('acme', {
      metadata: { description: 'Updated description' }
    });
    // Only the changed field's sub-object/key was sent — no branding/vision,
    // and no other metadata keys (e.g. created_at) alongside description.
    const [, updates] = mockedApi.patchWorkspace.mock.calls[0];
    expect(Object.keys(updates)).toEqual(['metadata']);
    expect(Object.keys(updates.metadata!)).toEqual(['description']);
  });

  it('on save failure, shows an error and preserves the unsaved edit in the input', async () => {
    mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
    mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());
    mockedApi.patchWorkspace.mockRejectedValue(new TypeError('Failed to fetch'));

    const user = userEvent.setup();
    renderDetail();

    await screen.findByText('Acme');

    const descriptionInput = screen.getByLabelText(/description/i);
    await user.clear(descriptionInput);
    await user.type(descriptionInput, 'My unsaved edit');

    const fieldContainer = descriptionInput.closest('div') as HTMLElement;
    await user.click(within(fieldContainer).getByRole('button', { name: /save/i }));

    expect(await screen.findByText(/vulcan’s server is not answering/i)).toBeInTheDocument();
    expect(screen.getByText(/not saved\./i)).toHaveTextContent(/then try again/i);
    expect(screen.queryByText(/failed to fetch|network error/i)).not.toBeInTheDocument();
    // The operator's typed edit must still be in the field, not reverted.
    expect(screen.getByLabelText(/description/i)).toHaveValue('My unsaved edit');
  });
});
