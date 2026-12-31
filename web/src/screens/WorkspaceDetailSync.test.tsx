// Component tests for WorkspaceDetail's adapter sync UI (d-07), split out
// from WorkspaceDetail.test.tsx (d-04) to keep each file focused — this one
// covers only the SyncSection: adapter selection, the sync button, and the
// per-project result display it drives via api.ts's syncWorkspace(). Same
// vi.mock('../api') + MemoryRouter render harness as WorkspaceDetail.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { WorkspaceDetail } from './WorkspaceDetail';
import * as api from '../api';
import type { Workspace, Checklist, SyncResult } from '../api';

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

/** A promise the test controls the resolution of, plus the resolve/reject
 *  functions to drive it manually — matches ProjectMap.test.tsx's own
 *  `deferred()` helper, used here to control exactly when syncWorkspace()'s
 *  promise settles so a double-click can be fired before it resolves. */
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
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderReady() {
  mockedApi.getWorkspace.mockResolvedValue(makeWorkspace());
  mockedApi.getWorkspaceStatus.mockResolvedValue(makeChecklist());
  renderDetail();
  await screen.findByText('Acme');
}

describe('WorkspaceDetail adapter sync', () => {
  it('offers the 4 built-in adapters in the selector', async () => {
    await renderReady();

    const select = screen.getByTestId('sync-adapter') as HTMLSelectElement;
    const optionValues = Array.from(select.options).map((o) => o.value);
    expect(optionValues).toEqual(['multica', 'pantheon', 'linear', 'jira']);
  });

  it('happy path: selecting an adapter and clicking sync calls syncWorkspace with the right args and renders each project result individually', async () => {
    await renderReady();
    const results: SyncResult[] = [
      { repoSlug: 'acme/repo1', ok: true, result: { pushed: true } },
      { repoSlug: 'acme/repo2', ok: true, result: { pushed: true } }
    ];
    mockedApi.syncWorkspace.mockResolvedValue(results);

    const user = userEvent.setup();
    await user.selectOptions(screen.getByTestId('sync-adapter'), 'linear');
    await user.type(screen.getByTestId('sync-pantheon-home'), '/home/pantheon');
    await user.type(screen.getByTestId('sync-workspace'), 'my-multica-ws');
    await user.click(screen.getByTestId('sync-button'));

    expect(mockedApi.syncWorkspace).toHaveBeenCalledTimes(1);
    expect(mockedApi.syncWorkspace).toHaveBeenCalledWith('acme', 'linear', {
      pantheonHome: '/home/pantheon',
      workspace: 'my-multica-ws'
    });

    expect(await screen.findByTestId('sync-result-acme/repo1')).toHaveTextContent('OK');
    expect(screen.getByTestId('sync-result-acme/repo2')).toHaveTextContent('OK');
  });

  it('partial-failure results: each project shows its own status individually, not a collapsed summary', async () => {
    await renderReady();
    const results: SyncResult[] = [
      { repoSlug: 'acme/repo1', ok: true, result: { pushed: true } },
      { repoSlug: 'acme/repo2', ok: false, error: 'remote rejected push' }
    ];
    mockedApi.syncWorkspace.mockResolvedValue(results);

    const user = userEvent.setup();
    await user.click(screen.getByTestId('sync-button'));

    const repo1 = await screen.findByTestId('sync-result-acme/repo1');
    const repo2 = screen.getByTestId('sync-result-acme/repo2');

    expect(repo1).toHaveTextContent('OK');
    expect(repo1).not.toHaveTextContent('Failed');

    expect(repo2).toHaveTextContent('Failed');
    expect(repo2).toHaveTextContent('remote rejected push');

    // No collapsed whole-sync pass/fail banner — only the per-project list.
    expect(screen.queryByText(/sync (failed|succeeded) overall/i)).not.toBeInTheDocument();
  });

  it('shows a top-level error on a genuine request-level failure (the POST itself throwing), not a per-project result', async () => {
    await renderReady();
    mockedApi.syncWorkspace.mockRejectedValue(new TypeError('Failed to fetch'));

    const user = userEvent.setup();
    await user.click(screen.getByTestId('sync-button'));

    const syncError = await screen.findByTestId('sync-error');
    expect(syncError).toHaveTextContent(/not added to your ticket tool/i);
    expect(syncError).toHaveTextContent(/vulcan’s server is not answering/i);
    expect(syncError).not.toHaveTextContent(/network error|failed to fetch/i);
    expect(screen.queryByTestId('sync-results')).not.toBeInTheDocument();
  });

  it('re-enables the button and clears the in-progress indicator once a sync completes', async () => {
    await renderReady();
    const { promise, resolve } = deferred<SyncResult[]>();
    mockedApi.syncWorkspace.mockReturnValue(promise);

    const user = userEvent.setup();
    const button = screen.getByTestId('sync-button') as HTMLButtonElement;
    await user.click(button);

    expect(button).toBeDisabled();
    expect(screen.getByTestId('sync-in-progress')).toBeInTheDocument();

    resolve([{ repoSlug: 'acme/repo1', ok: true, result: {} }]);
    await screen.findByTestId('sync-result-acme/repo1');

    expect(button).not.toBeDisabled();
    expect(screen.queryByTestId('sync-in-progress')).not.toBeInTheDocument();
  });

  it('double-click prevention: clicking sync twice before the first request resolves calls syncWorkspace only once', async () => {
    await renderReady();
    const { promise, resolve } = deferred<SyncResult[]>();
    mockedApi.syncWorkspace.mockReturnValue(promise);

    const button = screen.getByTestId('sync-button') as HTMLButtonElement;

    // Fire two click events back-to-back, synchronously, WITHOUT awaiting
    // between them and before the mocked promise resolves — the functional
    // proof that the in-flight guard (not just the DOM `disabled`
    // attribute) actually stops a second concurrent request. Using
    // fireEvent (not userEvent, which serializes with awaited ticks between
    // interactions) is what makes both clicks land before React has a
    // chance to re-render `disabled` into the DOM.
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(button);
    fireEvent.click(button);

    expect(mockedApi.syncWorkspace).toHaveBeenCalledTimes(1);

    resolve([{ repoSlug: 'acme/repo1', ok: true, result: {} }]);
    await screen.findByTestId('sync-result-acme/repo1');

    // Still only one call after the in-flight sync settles.
    expect(mockedApi.syncWorkspace).toHaveBeenCalledTimes(1);
  });
});
