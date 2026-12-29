// vs-15: the repo differences screen against a faked fetch, so the real
// api.ts client runs and every request it makes can be read back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SettingsDifferences } from './SettingsDifferences';
import type { SettingsDifferences as Body, SettingsDifferenceRepo } from '../api';

const SHA = '7d0e4b1aa2b3c4d5e6f708192a3b4c5d6e7f8091';

function report(repos: SettingsDifferenceRepo[]): Body {
  return { ok: true, repos, counts: {} };
}

const FULL: SettingsDifferenceRepo[] = [
  {
    slug: 'example/shop',
    ref: 'dev',
    commit_sha: SHA,
    rows: [
      { layer: 'merge_gate', owner: 'scripts-verify', repo: 'own-ci', strictness: 'required', reason: null, status: 'deviation (blocking), reason missing (advisory)' },
      { layer: 'tests', owner: 'vitest', repo: 'vitest', strictness: 'preferred', reason: 'same', status: 'same as owner' }
    ],
    findings: []
  },
  {
    slug: 'example/site',
    ref: 'dev',
    commit_sha: '03fb77c0000000000000000000000000000000aa',
    rows: [{ layer: 'git', owner: 'dev-then-main-merge', repo: 'trunk', strictness: 'required', reason: 'One page, one author.', status: 'deviation, accepted (advisory)' }]
  },
  {
    slug: 'example/planner',
    ref: 'main',
    commit_sha: 'a41c9e2000000000000000000000000000000bbb',
    rows: [{ layer: 'main_language', owner: 'node', repo: 'python', strictness: 'preferred', reason: 'Needs Python ML libraries.', status: 'applied' }]
  },
  {
    slug: 'example/tools',
    ref: 'dev',
    commit_sha: '5b8840d000000000000000000000000000000ccc',
    rows: [{ layer: 'tickets', owner: 'multica', repo: 'github-issues', strictness: 'allowed', reason: 'Outside helpers see GitHub.', status: 'applied' }]
  },
  { slug: 'example/follows', ref: 'dev', commit_sha: 'aaaaaaa000000000000000000000000000000ddd', rows: [] }
];

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

let fetchMock: ReturnType<typeof vi.fn>;

function serve(diff: Body | (() => Response)) {
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/settings/differences')) return typeof diff === 'function' ? diff() : json(200, diff);
    if (String(url).endsWith('/settings'))
      return json(200, {
        layers: [
          { layer: 'merge_gate', title: 'Merge gate' },
          { layer: 'git', title: 'Git' },
          { layer: 'main_language', title: 'Main language' },
          { layer: 'tickets', title: 'Tickets' }
        ],
        sha256: null
      });
    return json(404, { error: 'not found' });
  });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderAt(path = '/settings/differences') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SettingsDifferences />
    </MemoryRouter>
  );
}

describe('SettingsDifferences', () => {
  it('shows, per row, repo, layer, owner value, repo value, strictness, reason, commit and status', async () => {
    serve(report(FULL));
    renderAt();
    const rows = await screen.findAllByTestId('difference-row');
    // "same as owner" doesn't differ; the server's counts skip it as well.
    expect(rows).toHaveLength(4);
    const shop = rows[0];
    const cell = (name: string) => within(shop).getByText(name);
    expect(within(shop).getByRole('rowheader')).toHaveTextContent('example/shop');
    expect(within(shop).getByRole('rowheader')).toHaveTextContent('at 7d0e4b1 on dev');
    expect(within(shop).getByRole('link', { name: 'example/shop' })).toHaveAttribute(
      'href',
      `https://github.com/example/shop/blob/${SHA}/.vulcan/settings.yaml`
    );
    expect(await within(shop).findByText('Merge gate')).toBeInTheDocument();
    expect(cell('scripts-verify')).toBeInTheDocument();
    expect(cell('own-ci')).toBeInTheDocument();
    expect(cell('Required')).toBeInTheDocument();
    expect(cell('No reason written.')).toBeInTheDocument();
    expect(within(shop).getByTestId('server-status')).toHaveTextContent('deviation (blocking), reason missing (advisory)');
    expect(screen.getByText('5 repos checked: 1 follows every layer, 4 differ, 1 of those blocks.')).toBeInTheDocument();
  });

  it('labels each status with a word: blocking deviation, accepted, advisory, information', async () => {
    serve(report(FULL));
    renderAt();
    const rows = await screen.findAllByTestId('difference-row');
    expect(rows.map((r) => r.dataset.kind)).toEqual(['blocking', 'advisory', 'advisory', 'information']);
    expect(within(rows[0]).getByText('Blocking')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Advisory')).toBeInTheDocument();
    expect(within(rows[1]).getByTestId('server-status')).toHaveTextContent('deviation, accepted (advisory)');
    expect(within(rows[2]).getByText('Advisory')).toBeInTheDocument();
    expect(within(rows[3]).getByText('Information')).toBeInTheDocument();
  });

  it('renders a reason with HTML, Markdown or an @mention as plain text (S-6, S-27)', async () => {
    const reason = '<img src=x onerror="alert(1)"> **bold** [link](http://evil.test) @owner <script>x()</script>';
    serve(
      report([
        {
          slug: 'example/evil',
          ref: 'dev',
          commit_sha: SHA,
          rows: [{ layer: 'git', owner: 'a', repo: 'b', strictness: 'allowed', reason, status: 'applied' }]
        }
      ])
    );
    const { container } = renderAt();
    const p = await screen.findByTestId('reason');
    expect(p.textContent).toBe(`“${reason}”`);
    expect(p.children).toHaveLength(0);
    expect(container.querySelector('img, script, strong, a[href^="http://evil"]')).toBeNull();
  });

  it('has no control that writes; the hint shows the accept-deviation command', async () => {
    serve(report(FULL));
    renderAt();
    await screen.findAllByTestId('difference-row');
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Check again']);
    expect(screen.queryByRole('button', { name: /accept|overwrite|save|apply/i })).toBeNull();
    expect(screen.getAllByText('vulcan settings accept-deviation example/shop merge_gate').length).toBeGreaterThan(0);
    expect(screen.getByText('vulcan settings accept-deviation <repo> <layer>')).toBeInTheDocument();

    // Use every control: only GETs go out.
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Layer'), 'git');
    await user.click(screen.getByLabelText('Required only'));
    await user.click(screen.getByLabelText('No reason'));
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findAllByText(/Last checked/);
    const methods = fetchMock.mock.calls.map(([, init]) => (init?.method ?? 'GET') as string);
    expect(methods.every((m) => m === 'GET')).toBe(true);
  });

  it('filters by layer from ?layer= and by reason or strictness', async () => {
    serve(report(FULL));
    renderAt('/settings/differences?layer=git');
    let rows = await screen.findAllByTestId('difference-row');
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('rowheader')).toHaveTextContent('example/site');
    expect(screen.getByText('1 difference shown.')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Layer'), '');
    await user.click(screen.getByLabelText('No reason'));
    rows = screen.getAllByTestId('difference-row');
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole('rowheader')).toHaveTextContent('example/shop');

    await user.click(screen.getByLabelText('Required only'));
    expect(screen.getAllByTestId('difference-row')).toHaveLength(2);
    expect(screen.getByText('2 differences shown.')).toBeInTheDocument();
  });

  it('says every repo follows the owner settings when nothing differs', async () => {
    serve(report([FULL[4], { ...FULL[0], rows: [FULL[0].rows[1]] }]));
    renderAt();
    const empty = await screen.findByTestId('differences-empty');
    expect(empty).toHaveTextContent('Every repo follows the owner settings.');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('uses table markup with a caption and column headers, and status words not colour alone (B15)', async () => {
    serve(report(FULL));
    renderAt();
    const table = await screen.findByRole('table');
    expect(table.tagName).toBe('TABLE');
    expect(table.querySelector('caption')).toHaveTextContent('Repos that differ from your settings');
    const headers = within(table).getAllByRole('columnheader');
    expect(headers.map((h) => h.textContent)).toEqual([
      'Status',
      'Repo and commit',
      'Layer',
      'The repo has',
      'Your setting and strictness',
      'Reason'
    ]);
    headers.forEach((h) => expect(h).toHaveAttribute('scope', 'col'));
    for (const row of within(table).getAllByTestId('difference-row')) {
      expect(within(row).getByRole('rowheader')).toHaveAttribute('scope', 'row');
      expect(row.querySelector('.badge[data-kind]')?.textContent).toMatch(/^(Blocking|Advisory|Information)$/);
    }
    expect(screen.getByRole('heading', { level: 1, name: 'Repo differences' })).toBeInTheDocument();
  });

  it('lists repos that could not be read, apart from the table', async () => {
    serve(report([...FULL.slice(0, 1), { slug: 'example/gone', error: 'no working branch (dev)', rows: [] }]));
    renderAt();
    const unread = await screen.findByTestId('unread-repo');
    expect(unread).toHaveTextContent('example/gone: no working branch (dev)');
    expect(screen.getByText(/2 repos checked: 0 follow every layer, 1 differs, 1 of those blocks, 1 could not be read\./)).toBeInTheDocument();
  });

  it('shows a refused override file as blocking', async () => {
    serve(
      report([
        { slug: 'example/bad', ref: 'dev', commit_sha: SHA, rows: [{ layer: null, owner: null, repo: null, strictness: null, reason: null, status: 'refused: overrides[0].layer [unknown-layer]' }] }
      ])
    );
    renderAt();
    const [row] = await screen.findAllByTestId('difference-row');
    expect(row.dataset.kind).toBe('blocking');
    expect(within(row).getByText('Settings file')).toBeInTheDocument();
    expect(within(row).getByTestId('server-status')).toHaveTextContent('refused: overrides[0].layer [unknown-layer]');
  });

  it('says so when the differences cannot be read, and reads again on Check again', async () => {
    let n = 0;
    serve(() => (n++ === 0 ? json(500, { error: 'internal error' }) : json(200, report(FULL))));
    renderAt();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Repo differences could not be read.');
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Check again' }));
    expect(await screen.findAllByTestId('difference-row')).toHaveLength(4);
  });

  it('PANT-4053: shows choice labels for the owner and repo values, keeping the id as a hint', async () => {
    serve(report(FULL));
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/settings')) return base(url, init);
      return json(200, {
        layers: [{ layer: 'git', title: 'Git' }],
        options: [
          {
            layer: 'git',
            title: 'Git',
            keyless: false,
            choices: ['dev-then-main-merge', 'trunk'],
            sources: null,
            strictness: ['required'],
            details: null,
            labels: { 'dev-then-main-merge': { label: 'Into dev first, then main' }, trunk: { label: 'Straight into main' } }
          }
        ],
        sha256: null
      });
    });
    renderAt();
    const rows = await screen.findAllByTestId('difference-row');
    const site = rows.find((r) => within(r).queryByText('example/site'))!;
    expect(await within(site).findByText('Straight into main')).toHaveAttribute('title', 'trunk');
    expect(within(site).getByText('Into dev first, then main')).toHaveAttribute('title', 'dev-then-main-merge');
    expect(within(site).queryByText('trunk')).toBeNull();
  });
});
