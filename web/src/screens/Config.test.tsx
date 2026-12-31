// Component tests for Config (d-05), using React Testing Library against
// web's jsdom vitest environment. api.ts is mocked wholesale via vi.mock,
// matching WorkspaceDetail.test.tsx's own convention.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Config } from './Config';
import * as api from '../api';
import type { HiveConfig } from '../api';

vi.mock('../api');

const mockedApi = vi.mocked(api);

function makeConfig(overrides: Partial<HiveConfig> = {}): HiveConfig {
  return {
    metrics: { enabled: true },
    execution: { default_methodology: 'classic' },
    developer: {
      pr_style: 'single-commit',
      commit_granularity: 'medium',
      review_depth: 'standard',
      notes: null
    },
    planning: { collaborative_review: false },
    paths: { state_dir: '.pHive' },
    ...overrides
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockedApi.getConfigSource.mockResolvedValue({
    repo: 'example/planner',
    path: '/home/me/code/planner/hive.config.yaml',
    exists: true
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Config', () => {
  it('shows a loading state before the initial fetch resolves', () => {
    mockedApi.getConfig.mockReturnValue(new Promise<HiveConfig | null>(() => {}));

    render(<Config />, { wrapper: MemoryRouter });

    expect(screen.getByText(/loading config/i)).toBeInTheDocument();
  });

  it('renders fetched config values into the form', async () => {
    mockedApi.getConfig.mockResolvedValue(makeConfig());

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByLabelText(/enabled/i)).toBeChecked();
    expect(screen.getByLabelText(/default methodology/i)).toHaveValue('classic');
    expect(screen.getByLabelText(/pr style/i)).toHaveValue('single-commit');
    expect(screen.getByLabelText(/commit granularity/i)).toHaveValue('medium');
    expect(screen.getByLabelText(/review depth/i)).toHaveValue('standard');
    expect(screen.getByLabelText(/notes/i)).toHaveValue('');
    expect(screen.getByLabelText(/collaborative review/i)).not.toBeChecked();
  });

  it('shows an error state when the initial fetch fails', async () => {
    mockedApi.getConfig.mockRejectedValue(new Error('internal error'));

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByText(/could not load the repo config/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/something went wrong inside vulcan’s server/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/try again/i);
    expect(screen.queryByText(/internal error/)).not.toBeInTheDocument();
  });

  it('names the repo and the path of its file in the head, both from the server', async () => {
    mockedApi.getConfig.mockResolvedValue(makeConfig());

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByTestId('config-path')).toHaveTextContent('/home/me/code/planner/hive.config.yaml');
    expect(screen.getByTestId('config-repo')).toHaveTextContent('What the hive does in example/planner, and only there.');
  });

  it('shows the short path under the home folder when the server sends one (vs-20)', async () => {
    mockedApi.getConfigSource.mockResolvedValue({
      repo: 'example/planner',
      path: '/home/me/code/planner/hive.config.yaml',
      shown_path: '~/code/planner/hive.config.yaml',
      exists: true
    });
    mockedApi.getConfig.mockResolvedValue(makeConfig());

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByTestId('config-path')).toHaveTextContent(/^~\/code\/planner\/hive\.config\.yaml$/);
  });

  it('names the file alone when the server cannot say which repo it is', async () => {
    mockedApi.getConfigSource.mockRejectedValue(new Error('network error'));
    mockedApi.getConfig.mockResolvedValue(makeConfig());

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByLabelText(/pr style/i)).toBeInTheDocument();
    expect(screen.getByTestId('config-path')).toHaveTextContent(/^hive\.config\.yaml$/);
    expect(screen.getByTestId('config-repo')).toHaveTextContent('What the hive does in this repo, and only there.');
  });

  it('shows a clear "not configured yet" state when hive.config.yaml is missing (404)', async () => {
    mockedApi.getConfig.mockResolvedValue(null);

    render(<Config />, { wrapper: MemoryRouter });

    expect(await screen.findByText(/not configured yet/i)).toBeInTheDocument();
    // No form fields should render alongside the empty state.
    expect(screen.queryByLabelText(/default methodology/i)).not.toBeInTheDocument();
  });

  it('saves an edited top-level boolean field and sends only that key', async () => {
    const initial = makeConfig();
    mockedApi.getConfig.mockResolvedValue(initial);
    const updated = { ...initial, metrics: { enabled: true } };
    mockedApi.patchConfig.mockResolvedValue(updated);

    const user = userEvent.setup();
    render(<Config />, { wrapper: MemoryRouter });

    const checkbox = await screen.findByLabelText(/enabled/i);
    expect(checkbox).toBeChecked();

    await user.click(checkbox);
    expect(checkbox).not.toBeChecked();

    const fieldContainer = checkbox.closest('div') as HTMLElement;
    await user.click(within(fieldContainer).getByRole('button', { name: /save/i }));

    expect(mockedApi.patchConfig).toHaveBeenCalledTimes(1);
    expect(mockedApi.patchConfig).toHaveBeenCalledWith({ metrics: { enabled: false } });
    // Only the `metrics` top-level key was sent — no execution/developer/
    // planning/paths alongside it.
    const [updates] = mockedApi.patchConfig.mock.calls[0];
    expect(Object.keys(updates)).toEqual(['metrics']);
  });

  it('saves an edited nested developer.* field by sending the WHOLE developer object, not a partial patch', async () => {
    const initial = makeConfig({
      developer: {
        pr_style: 'single-commit',
        commit_granularity: 'medium',
        review_depth: 'standard',
        notes: null
      }
    });
    mockedApi.getConfig.mockResolvedValue(initial);
    const updated = {
      ...initial,
      developer: { ...initial.developer!, pr_style: 'multi-commit' }
    };
    mockedApi.patchConfig.mockResolvedValue(updated);

    const user = userEvent.setup();
    render(<Config />, { wrapper: MemoryRouter });

    const prStyleInput = await screen.findByLabelText(/pr style/i);
    await user.clear(prStyleInput);
    await user.type(prStyleInput, 'multi-commit');

    const fieldContainer = prStyleInput.closest('div') as HTMLElement;
    await user.click(within(fieldContainer).getByRole('button', { name: /save/i }));

    expect(mockedApi.patchConfig).toHaveBeenCalledTimes(1);
    // The whole `developer` object must be sent — the three untouched
    // sibling fields carried forward at their current values, alongside the
    // one changed field — because PATCH /config replaces `developer`
    // wholesale (shallow top-level merge), not field-by-field. A patch of
    // just `{developer: {pr_style: 'multi-commit'}}` would silently wipe
    // commit_granularity/review_depth/notes from hive.config.yaml.
    expect(mockedApi.patchConfig).toHaveBeenCalledWith({
      developer: {
        pr_style: 'multi-commit',
        commit_granularity: 'medium',
        review_depth: 'standard',
        notes: null
      }
    });
    const [updates] = mockedApi.patchConfig.mock.calls[0];
    expect(Object.keys(updates)).toEqual(['developer']);
  });
});
