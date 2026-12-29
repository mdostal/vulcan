// vs-13: the settings screen against a faked fetch, so the real api.ts client
// runs and the requests (If-Match, confirm_weaken) can be read back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Settings } from './Settings';
import {
  setSettingsToken,
  type DifferencesCheck,
  type LastDifferences,
  type SettingsDifferenceRepo,
  type SettingsDifferenceRow,
  type SettingsDifferences,
  type SettingsLayer,
  type SettingsLayerOptions,
  type Strictness
} from '../api';
import { checkPoll } from '../differences';

const ALL: Strictness[] = ['required', 'preferred', 'allowed', 'off'];

const IDS: Array<[string, string]> = [
  ['way_of_working', 'Way of working'],
  ['tickets', 'Tickets'],
  ['main_language', 'Main language'],
  ['when_python', 'When Python is right'],
  ['programs_talk', 'How programs talk'],
  ['interface', 'Interface'],
  ['ui_framework', 'UI framework'],
  ['local_store', 'Local store'],
  ['tests', 'Tests'],
  ['merge_gate', 'Merge gate'],
  ['git', 'Git'],
  ['look_and_motion', 'Look and motion'],
  ['models_keys', 'Models and keys'],
  ['memory', 'Memory'],
  ['updates', 'Updates'],
  ['licence', 'Licence']
];

function row(layer: string, title: string, over: Partial<SettingsLayer> = {}): SettingsLayer {
  return {
    layer,
    title,
    open: false,
    choice: `${layer}-choice`,
    strictness: 'preferred',
    why: `Why ${title}`,
    details: null,
    source: 'shipped:ours',
    ...over
  };
}

function opts(layer: string, title: string, over: Partial<SettingsLayerOptions> = {}): SettingsLayerOptions {
  return { layer, title, keyless: false, choices: [`${layer}-choice`, `${layer}-other`], sources: null, strictness: ALL, details: null, ...over };
}

function body(extra: Array<[string, string]> = [], rowOver: Record<string, Partial<SettingsLayer>> = {}) {
  const ids = [...IDS, ...extra];
  const layers = ids.map(([id, title]) => {
    if (id === 'git')
      return row(id, title, {
        choice: 'dev-then-main-merge',
        strictness: 'required',
        details: { default_pr_base: 'dev', branch_strategy: 'per-story' },
        ...rowOver[id]
      });
    if (id === 'when_python' || id === 'licence')
      return row(id, title, {
        open: true,
        choice: null,
        strictness: null,
        why: null,
        ...rowOver[id]
      });
    if (id === 'updates') return row(id, title, { strictness: 'off', ...rowOver[id] });
    return row(id, title, rowOver[id]);
  });
  const options = ids.map(([id, title]) =>
    id === 'git'
      ? opts(id, title, {
          choices: ['dev-then-main-merge', 'trunk'],
          details: {
            default_pr_base: { type: 'enum', values: ['dev', 'development', 'develop', 'main'], repo_may_override: true },
            branch_strategy: { type: 'enum', values: ['per-story', 'per-epic'], repo_may_override: false }
          }
        })
      : opts(id, title)
  );
  return {
    path: '/home/me/.vulcan/settings.yaml',
    exists: true,
    writable: true,
    source: 'owner:/home/me/.vulcan/settings.yaml',
    base: 'ours',
    schema_version: 1,
    sha256: 'abc',
    layers,
    options,
    counts: { layers: layers.length, chosen: 0, open: 0, by_strictness: { required: 0, preferred: 0, allowed: 0, off: 0 } }
  };
}

function json(status: number, data: unknown, etag?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (etag) headers.set('ETag', etag);
  return new Response(JSON.stringify(data), { status, headers });
}

let fetchMock: ReturnType<typeof vi.fn>;
// GET /settings/differences (PANT-4054) is answered on the side, so the
// GET-then-PATCH sequences below still line up with fetchMock.
let live: SettingsDifferences;

/**
 * The differences reads (PANT-4057) are answered here, so the queued answers
 * in fetchMock stay for /settings. `checks` is read one answer per poll; the
 * last one repeats.
 */
const NEVER: DifferencesCheck = {
  running: false,
  total: null,
  done: null,
  current: null,
  checked_at: null,
  error: null
};
let differences: { last: LastDifferences; checks: DifferencesCheck[]; finally?: LastDifferences };

function repo(slug: string, layer: string, status: string): SettingsDifferenceRepo {
  return {
    slug,
    rows: [{ layer, owner: 'a', repo: 'b', strictness: 'required', reason: null, status }]
  };
}

function answerDifferences(url: string): Response {
  if (url.endsWith('/settings/differences/last')) return json(200, differences.last);
  const next = differences.checks.length > 1 ? differences.checks.shift()! : differences.checks[0];
  if (!next.running && differences.finally) differences.last = differences.finally;
  return json(200, next);
}

beforeEach(() => {
  checkPoll.ms = 5;
  differences = { last: { checked_at: null, report: null }, checks: [NEVER] };
  fetchMock = vi.fn();
  live = { ok: true, repos: [], counts: {} };
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    String(url).endsWith('/settings/differences')
      ? Promise.resolve(json(200, live))
      : String(url).includes('/settings/differences')
        ? Promise.resolve(answerDifferences(String(url)))
        : fetchMock(url, init)
  );
  setSettingsToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderSettings() {
  return render(
    <MemoryRouter>
      <Settings />
    </MemoryRouter>
  );
}

function calls(method: string) {
  return fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);
}

async function gitRow() {
  const rows = await screen.findAllByTestId('layer-row');
  return rows.find((r) => r.id === 'git')!;
}

describe('Settings', () => {
  it('draws one row per layer the server sends: 16 gives 16', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    expect(await screen.findAllByTestId('layer-row')).toHaveLength(16);
    expect(screen.getByText('16 layers: 13 chosen, 1 off, 2 not chosen.')).toBeInTheDocument();
  });

  it('names the base set and each row\'s source in plain words (vs-20)', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    const git = await gitRow();
    expect(within(git).getByText('From the shipped set Ours')).toBeInTheDocument();
    expect(within(git).queryByText(/shipped:/)).toBeNull();
    expect(screen.getByText('Based on').nextElementSibling).toHaveTextContent('Ours');
  });

  it('and 17 gives 17: there is no layer list in the app', async () => {
    fetchMock.mockResolvedValue(json(200, body([['brand_new', 'Brand new layer']]), '"abc"'));
    renderSettings();
    expect(await screen.findAllByTestId('layer-row')).toHaveLength(17);
    expect(screen.getByRole('heading', { name: 'Brand new layer' })).toBeInTheDocument();
  });

  it('shows an open layer as Not chosen, never as no, none, off or blank', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    const rows = await screen.findAllByTestId('layer-row');
    const licence = rows.find((r) => r.id === 'licence')!;
    const read = licence.querySelector('.lb')!.textContent! + licence.querySelector('.ls')!.textContent!;
    expect(within(licence).getByText('Not chosen')).toBeInTheDocument();
    expect(read).not.toMatch(/\b(no|none|off)\b/i);
    expect(licence.querySelector('.ch')!.textContent!.trim()).not.toBe('');
    expect(within(licence).getByRole('button', { name: /choose licence/i })).toBeInTheDocument();
  });

  it('every strictness is a word and a shape, never colour alone', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    const rows = await screen.findAllByTestId('layer-row');
    for (const r of rows) {
      const badge = r.querySelector('.ls .badge')!;
      expect(badge.querySelector('.bw')!.textContent).toMatch(/^(Required|Preferred|Allowed|Off|Not chosen)$/);
      expect(badge.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    }
  });

  it('edits git branch_strategy, saves with If-Match, and the row shows the new value', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    fetchMock.mockResolvedValueOnce(
      json(
        200,
        {
          layer: 'git',
          changed: true,
          row: row('git', 'Git', {
            choice: 'dev-then-main-merge',
            strictness: 'required',
            why: 'Why Git',
            details: { default_pr_base: 'dev', branch_strategy: 'per-epic' },
            source: 'owner:/home/me/.vulcan/settings.yaml'
          })
        },
        '"def"'
      )
    );
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.selectOptions(within(g).getByLabelText('Branch strategy'), 'per-epic');
    await user.click(within(g).getByRole('button', { name: /save layer/i }));

    const [patch] = calls('PATCH');
    expect(patch[0]).toMatch(/\/settings\/layers\/git$/);
    expect(new Headers(patch[1].headers).get('If-Match')).toBe('"abc"');
    expect(JSON.parse(patch[1].body)).toEqual({ details: { branch_strategy: 'per-epic' } });
    expect(
      await within(await gitRow()).findByText(/Branch strategy: per-epic/, { selector: '.why' })
    ).toBeInTheDocument();
    expect(screen.getByText('Saved Git.')).toBeInTheDocument();
    expect(within(await gitRow()).getByTestId('saved-now')).toHaveTextContent('Saved now: Branch strategy: per-epic.');
  });

  it('a saved layer keeps its form open with Saved and a Saved now line until the next change (8-states)', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"')).mockResolvedValueOnce(
      json(
        200,
        {
          layer: 'main_language',
          changed: true,
          row: row('main_language', 'Main language', {
            choice: 'main_language-other',
            why: 'One set of tools for all repos.'
          })
        },
        '"def"'
      )
    );
    renderSettings();
    const rows = await screen.findAllByTestId('layer-row');
    const ml = rows.find((r) => r.id === 'main_language')!;
    await user.click(within(ml).getByRole('button', { name: /edit main language/i }));
    await user.selectOptions(within(ml).getByLabelText('Choice'), 'main_language-other');
    await user.clear(within(ml).getByLabelText('Why'));
    await user.type(within(ml).getByLabelText('Why'), 'One set of tools for all repos.');
    await user.click(within(ml).getByRole('button', { name: /save layer/i }));

    expect(await within(ml).findByTestId('saved-now')).toHaveTextContent(
      'Saved now: main_language-other, “One set of tools for all repos.”.'
    );
    expect(within(ml).getByText('Saved. The next run uses this.')).toBeInTheDocument();
    expect(within(ml).getByRole('form', { name: 'Edit Main language' })).toBeVisible();
    expect(within(ml).getByRole('button', { name: /save layer/i })).toBeDisabled();
    expect(within(ml).getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.type(within(ml).getByLabelText('Why'), '!');
    expect(within(ml).queryByTestId('saved-now')).toBeNull();
    expect(within(ml).getByText('Changed, not saved')).toBeInTheDocument();
  });

  it('PANT-4053: shows the choice label and the layer line, keeping the id as a hint', async () => {
    const user = userEvent.setup();
    const b = body();
    b.options = b.options.map((o) =>
      o.layer === 'git'
        ? {
            ...o,
            about: 'Where finished work lands, and how branches are cut.',
            labels: {
              'dev-then-main-merge': { label: 'Into dev first, then main', about: 'Releases promote dev to main.' },
              trunk: { label: 'Straight into main' }
            },
            details: {
              default_pr_base: { ...o.details!.default_pr_base, label: 'Pull requests go to' },
              branch_strategy: {
                ...o.details!.branch_strategy,
                label: 'Branches',
                labels: { 'per-story': { label: 'One for each story' }, 'per-epic': { label: 'One for each epic' } }
              }
            }
          }
        : o
    );
    fetchMock.mockResolvedValueOnce(json(200, b, '"abc"'));
    renderSettings();
    const g = await gitRow();
    expect(within(g).getByText('Where finished work lands, and how branches are cut.')).toBeInTheDocument();
    const shown = g.querySelector('.ch [data-choice-id]')!;
    expect(shown).toHaveTextContent('Into dev first, then main');
    expect(shown).toHaveAttribute('title', 'dev-then-main-merge');
    expect(within(g).queryByText('dev-then-main-merge')).toBeNull();
    expect(within(g).getByText(/Branches: One for each story/)).toBeInTheDocument();

    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    const option = within(g).getByRole('option', { name: 'Straight into main' }) as HTMLOptionElement;
    expect(option.value).toBe('trunk');
    expect(option).toHaveAttribute('title', 'trunk');
    expect(g.querySelector('#git-choice-a')).toHaveTextContent('Releases promote dev to main.');
    expect(within(g).getByLabelText('Branches')).toBeInTheDocument();
  });

  it('a 412 reads the file again and tells the owner it changed', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(json(200, body(), '"abc"'))
      .mockResolvedValueOnce(json(412, { errors: [{ path: '', rule: 'changed-on-disk', message: 'changed on disk' }] }))
      .mockResolvedValueOnce(json(200, body([], { git: { why: 'Changed elsewhere' } }), '"xyz"'));
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.type(within(g).getByLabelText('Why'), '!');
    await user.click(within(g).getByRole('button', { name: /save layer/i }));

    expect(await screen.findByText(/changed outside this screen/i)).toBeInTheDocument();
    expect(calls('GET')).toHaveLength(2);
    expect(within(await gitRow()).getByText('Why: Changed elsewhere')).toBeInTheDocument();
  });

  it('a 422 shows the path and the rule', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"')).mockResolvedValueOnce(
      json(422, {
        errors: [{ path: 'layers.git.why', rule: 'secret-value', message: 'looks like a secret' }]
      })
    );
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.type(within(g).getByLabelText('Why'), ' ghp_x');
    await user.click(within(g).getByRole('button', { name: /save layer/i }));

    const alert = await within(g).findByRole('alert');
    expect(alert).toHaveTextContent('layers.git.why');
    expect(alert).toHaveTextContent('secret-value');
    expect(within(g).getByLabelText('Why')).toHaveValue('Why Git ghp_x');
  });

  it('lowering a required layer asks first, then sends confirm_weaken', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(json(200, body(), '"abc"'))
      .mockResolvedValueOnce(
        json(200, { layer: 'git', changed: true, weakened_required: true, row: row('git', 'Git', { strictness: 'preferred' }) }, '"def"')
      );
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.click(within(g).getByRole('radio', { name: /preferred/i }));
    await user.click(within(g).getByRole('button', { name: /save layer/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Lower Git to Preferred?' });
    expect(calls('PATCH')).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: 'Keep Required' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Lower to Preferred' }));

    const [patch] = calls('PATCH');
    expect(JSON.parse(patch[1].body)).toEqual({ strictness: 'preferred', confirm_weaken: 'git' });
    expect(await within(await gitRow()).findByText('Preferred', { selector: '.ls .bw' })).toBeInTheDocument();
  });

  it('the lowering question names the repos the last check found (8-states)', async () => {
    differences.last = {
      checked_at: '2026-12-29T10:14:00.000Z',
      report: {
        ok: false,
        counts: {},
        repos: [
          repo('example/site', 'git', 'deviation, accepted (advisory)'),
          repo('example/shop', 'merge_gate', 'deviation (blocking)')
        ]
      }
    };
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.click(within(g).getByRole('radio', { name: /preferred/i }));
    await user.click(within(g).getByRole('button', { name: /save layer/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Lower Git to Preferred?' });
    expect(dialog).toHaveTextContent(
      'A repo that differs will no longer block. example/site differs today and is already accepted, so nothing changes there. The next run writes the new rule into every repo.'
    );
    expect(within(dialog).getByText('example/site')).toHaveClass('mono');
  });

  it('the lowering question names a repo that blocks, and says when nothing was checked', async () => {
    differences.last = {
      checked_at: '2026-12-29T10:14:00.000Z',
      report: {
        ok: false,
        counts: {},
        repos: [repo('example/shop', 'git', 'deviation (blocking)')]
      }
    };
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    const { unmount } = renderSettings();
    let g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.click(within(g).getByRole('radio', { name: /off/i }));
    await user.click(within(g).getByRole('button', { name: /save layer/i }));
    expect(await screen.findByRole('dialog', { name: 'Lower Git to Off?' })).toHaveTextContent(
      'A repo that differs will no longer block. example/shop blocks today and will not after this. The next run writes the new rule into every repo.'
    );
    unmount();

    differences.last = { checked_at: null, report: null };
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.click(within(g).getByRole('radio', { name: /off/i }));
    await user.click(within(g).getByRole('button', { name: /save layer/i }));
    expect(await screen.findByRole('dialog', { name: 'Lower Git to Off?' })).toHaveTextContent(
      'Vulcan has not checked the repos yet, so it can’t say which ones differ today.'
    );
  });

  it('a check that ends while the screen is open brings a notice that stays until closed (8-states)', async () => {
    differences.checks = [
      { running: true, total: 3, done: 1, current: 'example/b', checked_at: null, error: null },
      {
        running: false,
        total: null,
        done: null,
        current: null,
        checked_at: '2026-12-29T10:14:00.000Z',
        error: null
      }
    ];
    differences.finally = {
      checked_at: '2026-12-29T10:14:00.000Z',
      report: {
        ok: false,
        counts: {},
        repos: [
          repo('example/a', 'git', 'deviation (blocking)'),
          repo('example/b', 'git', 'deviation, accepted (advisory)'),
          repo('example/c', 'git', 'same as owner')
        ]
      }
    };
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    const notice = await screen.findByTestId('check-done');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('The check of 3 repos is done. 2 differ, 1 of them blocks. See repo differences');
    expect(within(notice).getByRole('link', { name: 'See repo differences' })).toHaveAttribute(
      'href',
      '/settings/differences'
    );
    // The finished check's report also feeds the summary: example/a now blocks.
    expect(within(screen.getByTestId('blocking')).getByRole('link', { name: /example\/a/ })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId('check-done')).toBeInTheDocument();
    await userEvent.setup().click(within(notice).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('check-done')).toBeNull();
  });

  it('no notice for a check that ended before the screen opened', async () => {
    differences.last = {
      checked_at: '2026-12-29T10:14:00.000Z',
      report: { ok: true, counts: {}, repos: [] }
    };
    differences.checks = [{ ...NEVER, checked_at: '2026-12-29T10:14:00.000Z' }];
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    await screen.findAllByTestId('layer-row');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('check-done')).toBeNull();
  });

  it('Keep Required sends nothing', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.click(within(g).getByRole('radio', { name: /off/i }));
    await user.click(within(g).getByRole('button', { name: /save layer/i }));
    await user.click(await screen.findByRole('button', { name: 'Keep Required' }));
    expect(calls('PATCH')).toHaveLength(0);
  });

  it('shows why text with <script> or Markdown as text', async () => {
    const evil = '<script>alert(1)</script> **bold** [x](javascript:alert(1))';
    fetchMock.mockResolvedValue(json(200, body([], { tests: { why: evil, choice: '<img src=x onerror=alert(1)>' } }), '"abc"'));
    const { container } = renderSettings();
    expect(await screen.findByText(`Why: ${evil}`)).toBeInTheDocument();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    // The only pictures are the icon picker's own (vs-21); the why text adds none.
    expect(Array.from(container.querySelectorAll('img')).every((img) => img.closest('.ipp'))).toBe(true);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector('strong, a[href^="javascript"]')).toBeNull();
  });

  it('a 401 asks for the server token and saves with it, keeping it out of storage', async () => {
    const user = userEvent.setup();
    fetchMock
      .mockResolvedValueOnce(json(200, body(), '"abc"'))
      .mockResolvedValueOnce(json(401, { errors: [{ path: '', rule: 'token', message: 'Paste the token from /home/me/.vulcan/server-token.' }] }))
      .mockResolvedValueOnce(json(200, { layer: 'git', changed: true, row: row('git', 'Git', { strictness: 'required', why: 'Why Git!' }) }, '"def"'));
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    await user.type(within(g).getByLabelText('Why'), '!');
    await user.click(within(g).getByRole('button', { name: /save layer/i }));
    expect(await within(g).findByText(/server-token/)).toBeInTheDocument();
    await user.type(within(g).getByLabelText('Server token'), 'tok-123');
    await user.click(within(g).getByRole('button', { name: /use token and save/i }));

    const second = calls('PATCH')[1];
    expect(new Headers(second[1].headers).get('Authorization')).toBe('Bearer tok-123');
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('every form control has a label, and the row reads in DOM order', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    const g = await gitRow();
    await user.click(within(g).getByRole('button', { name: /edit git/i }));
    for (const el of within(g).getAllByRole('combobox')) expect(el).toHaveAccessibleName();
    for (const el of within(g).getAllByRole('textbox')) expect(el).toHaveAccessibleName();
    for (const el of within(g).getAllByRole('radio')) expect(el).toHaveAccessibleName();
    expect(within(g).getByRole('group', { name: 'How strict' })).toBeInTheDocument();
    const order = Array.from(g.children).map((c) => c.className.split(' ')[0]);
    expect(order.slice(0, 4)).toEqual(['ln', 'lb', 'ls', 'btn']);
    expect(within(g).getByRole('button', { name: /edit git/i })).toHaveAttribute('aria-expanded', 'true');
  });

  it('a missing owner file shows the layers without Edit and says how to make one', async () => {
    fetchMock.mockResolvedValue(json(200, { ...body(), exists: false, sha256: null }));
    renderSettings();
    expect(await screen.findAllByTestId('layer-row')).toHaveLength(16);
    expect(screen.getByText('vulcan settings init')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
  });

  it('vs-14: the no-file empty state links to setup, beside Use Ours as is and Use Plain as is', async () => {
    fetchMock.mockResolvedValue(json(200, { ...body(), exists: false, sha256: null }));
    renderSettings();
    expect(await screen.findByText('No settings file yet.')).toBeInTheDocument();
    const none = screen.getByTestId('settings-none');
    expect(within(none).getByRole('link', { name: 'Set up settings' })).toHaveAttribute('href', '/settings/setup');
    // vs-20: plain words, no raw source id, and the band does not name a file that is not there.
    expect(screen.queryByText(/shipped:/)).toBeNull();
    expect(screen.getByText('File').nextElementSibling).toHaveTextContent('None yet');
    const acts = Array.from(none.querySelector('.acts')!.children).map((el) => el.textContent);
    expect(acts).toEqual(['Set up settings', 'Use Ours as is', 'Use Plain as is']);
  });

  it('Use Ours as is writes the set with every layer’s own record, then says so', async () => {
    const sets = [
      {
        name: 'ours',
        description: 'd',
        counts: { layers: 2, chosen: 1, open: 1 },
        steps: [
          {
            layer: 'git',
            title: 'Git',
            open: false,
            record: { choice: 'dev-then-main-merge', strictness: 'required', why: 'w' }
          },
          { layer: 'licence', title: 'Licence', open: true, record: { not_chosen: true } }
        ]
      },
      { name: 'plain', description: 'p', counts: { layers: 0, chosen: 0, open: 0 }, steps: [] }
    ];
    fetchMock
      .mockResolvedValueOnce(json(200, { ...body(), exists: false, sha256: null }))
      .mockResolvedValueOnce(json(200, { sets }))
      .mockResolvedValueOnce(
        json(201, {
          path: '/home/me/.vulcan/settings.yaml',
          base: 'ours',
          sha256: 'abc',
          layers: []
        })
      )
      .mockResolvedValueOnce(json(200, body(), '"abc"'));
    renderSettings();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Use Ours as is' }));
    expect(await screen.findByText('Saved. Your settings are Ours as is.')).toBeInTheDocument();
    expect(screen.getAllByTestId('layer-row')).toHaveLength(16);
    const [post] = calls('POST');
    expect(post[0]).toMatch(/\/settings\/init$/);
    expect(JSON.parse(post[1].body)).toEqual({
      set: 'ours',
      layers: {
        git: { choice: 'dev-then-main-merge', strictness: 'required', why: 'w' },
        licence: { not_chosen: true }
      }
    });
    expect(screen.getByText('Saved. Your settings are Ours as is.')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-none')).toBeNull();
  });

  it('Use Plain as is asks for the server token on a 401 and writes with it', async () => {
    const sets = [
      {
        name: 'plain',
        description: 'p',
        counts: { layers: 1, chosen: 0, open: 1 },
        steps: [{ layer: 'git', title: 'Git', open: true, record: { not_chosen: true } }]
      }
    ];
    fetchMock
      .mockResolvedValueOnce(json(200, { ...body(), exists: false, sha256: null }))
      .mockResolvedValueOnce(json(200, { sets }))
      .mockResolvedValueOnce(
        json(401, {
          errors: [
            {
              path: '',
              rule: 'token',
              message: 'Paste the token from /home/me/.vulcan/server-token.'
            }
          ]
        })
      )
      .mockResolvedValueOnce(json(200, { sets }))
      .mockResolvedValueOnce(
        json(201, {
          path: '/home/me/.vulcan/settings.yaml',
          base: 'plain',
          sha256: 'abc',
          layers: []
        })
      )
      .mockResolvedValueOnce(json(200, body(), '"abc"'));
    const user = userEvent.setup();
    renderSettings();
    await user.click(await screen.findByRole('button', { name: 'Use Plain as is' }));
    expect(await screen.findByText(/server-token/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Server token'), 'tok-9');
    await user.click(screen.getByRole('button', { name: 'Use token and save' }));
    expect(await screen.findByText('Saved. Your settings are Plain as is.')).toBeInTheDocument();
    expect(screen.getAllByTestId('layer-row')).toHaveLength(16);
    const posts = calls('POST');
    expect(posts).toHaveLength(2);
    expect(new Headers(posts[1][1].headers).get('Authorization')).toBe('Bearer tok-9');
    expect(JSON.parse(posts[1][1].body).set).toBe('plain');
  });

  it('vs-14: an existing owner file shows no setup link', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    await screen.findAllByTestId('layer-row');
    expect(screen.queryByRole('link', { name: 'Set up settings' })).toBeNull();
  });
});

function drow(layer: string | null, status: string, over: Partial<SettingsDifferenceRow> = {}): SettingsDifferenceRow {
  return { layer, owner: 'a', repo: 'b', strictness: 'required', reason: null, status, ...over };
}

describe('PANT-4054: the rack and what needs you', () => {
  it('draws one rack cell per layer, filled by strictness: 16 gives 16, 17 gives 17', async () => {
    fetchMock.mockResolvedValue(json(200, body([['brand_new', 'Brand new layer']]), '"abc"'));
    renderSettings();
    const rack = await screen.findByTestId('rack');
    const cells = rack.querySelectorAll('a.cell');
    expect(cells).toHaveLength(17);
    expect(rack.querySelector('[data-cell="git"]')).toHaveClass('s-required');
    expect(rack.querySelector('[data-cell="updates"]')).toHaveClass('s-off');
    expect(rack.querySelector('[data-cell="licence"]')).toHaveClass('s-not');
    expect(rack.querySelector('[data-cell="licence"]')).toHaveAttribute('href', '#licence');
    // The narrow picture says the same, hidden from screen readers.
    expect(rack.querySelector('.mini')).toHaveAttribute('aria-hidden', 'true');
    expect(rack.querySelectorAll('[data-mini]')).toHaveLength(17);
    // The rack is the body's first child, so the band tucks under it as drawn.
    expect(rack.parentElement!.firstElementChild).toBe(rack);
  });

  it('Blocking and Not chosen appear only when they have rows', async () => {
    fetchMock.mockResolvedValue(
      json(200, body([], { when_python: { open: false, choice: 'x', strictness: 'allowed', why: 'w' }, licence: { open: false, choice: 'mit', strictness: 'required', why: 'w' } }), '"abc"')
    );
    renderSettings();
    await screen.findByTestId('summary');
    expect(screen.queryByTestId('blocking')).toBeNull();
    expect(screen.queryByTestId('not-chosen')).toBeNull();
    expect(screen.getByTestId('differ')).toHaveTextContent('No repo differs from these settings.');
  });

  it('lists the blocking repos and the open layers first', async () => {
    live = {
      ok: true,
      repos: [
        { slug: 'acme/api', rows: [drow('git', 'deviation (blocking)')] },
        { slug: 'acme/web', rows: [drow(null, 'refused: unknown key')] }
      ],
      counts: { git: 1 }
    };
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    const blk = await screen.findByTestId('blocking');
    expect(blk).toHaveTextContent('Blocking 2 repos');
    expect(blk).toHaveTextContent('acme/api blocks: Git, its reason waits for your yes');
    expect(blk).toHaveTextContent('acme/web blocks: Settings file, its settings file was refused');
    expect(within(blk).getByRole('link', { name: /acme\/api/ })).toHaveAttribute('href', '/settings/differences?layer=git');
    const opn = screen.getByTestId('not-chosen');
    expect(opn).toHaveTextContent('2 layers are not chosen');
    expect(within(opn).getByRole('link', { name: 'Licence' })).toHaveAttribute('href', '#licence');
    expect(screen.getByTestId('differ')).toHaveTextContent('No other repo differs.');
  });

  it('"N other repos differ" counts the differences and links there', async () => {
    live = {
      ok: true,
      repos: [
        { slug: 'acme/api', rows: [drow('git', 'deviation (blocking)')] },
        { slug: 'acme/a', rows: [drow('tests', 'applied', { strictness: 'preferred', reason: 'r' })] },
        { slug: 'acme/b', rows: [drow('tests', 'applied, reason missing (advisory)', { strictness: 'preferred' })] },
        { slug: 'acme/c', rows: [drow('memory', 'applied', { strictness: 'allowed' })] },
        { slug: 'acme/d', rows: [drow('memory', 'same as owner', { strictness: 'allowed' })] }
      ],
      counts: { git: 1, tests: 2, memory: 1 }
    };
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    const strip = await screen.findByTestId('differ');
    await within(strip).findByText(/other repos differ/);
    expect(strip).toHaveTextContent('3 other repos differ:');
    expect(within(strip).getByText('Advisory').parentElement).toHaveTextContent('Advisory 2');
    expect(within(strip).getByText('Information').parentElement).toHaveTextContent('Information 1');
    expect(within(strip).getByRole('link', { name: 'See all repo differences' })).toHaveAttribute('href', '/settings/differences');
  });

  it('marks the rows and cells that differ or block', async () => {
    live = {
      ok: true,
      repos: [
        { slug: 'acme/api', rows: [drow('git', 'deviation (blocking)')] },
        { slug: 'acme/b', rows: [drow('tests', 'applied, reason missing (advisory)', { strictness: 'preferred' })] },
        { slug: 'acme/c', rows: [drow('memory', 'applied', { strictness: 'allowed' })] },
        { slug: 'acme/e', rows: [drow('memory', 'applied', { strictness: 'allowed' })] }
      ],
      counts: { git: 1, tests: 1, memory: 2 }
    };
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    await screen.findByTestId('blocking');
    const rows = screen.getAllByTestId('layer-row');
    const flag = (id: string) => rows.find((r) => r.id === id)!.querySelector('[data-flag]');
    expect(flag('git')).toHaveTextContent('Blocking1 repo, waits for your yes');
    expect(flag('git')).toHaveAttribute('href', '/settings/differences?layer=git');
    expect(flag('tests')).toHaveTextContent('Advisory1 repo, no reason written');
    expect(flag('memory')).toHaveTextContent('Information2 repos differ');
    expect(flag('tickets')).toBeNull();
    const rack = screen.getByTestId('rack');
    expect(rack.querySelector('[data-cell="git"] [data-flag="blocking"]')).not.toBeNull();
    expect(rack.querySelector('[data-cell="tests"] [data-flag="advisory"]')).not.toBeNull();
    expect(rack.querySelector('[data-cell="memory"] [data-flag]')).toBeNull();
  });

  it('the layers still show when the differences cannot be read', async () => {
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      String(url).endsWith('/settings/differences')
        ? Promise.resolve(json(500, { error: 'boom' }))
        : String(url).includes('/settings/differences')
          ? Promise.resolve(answerDifferences(String(url)))
          : fetchMock(url, init)
    );
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    expect(await screen.findAllByTestId('layer-row')).toHaveLength(16);
    expect(screen.queryByTestId('blocking')).toBeNull();
    expect(screen.getByRole('link', { name: 'See all repo differences' })).toBeInTheDocument();
  });
});

describe('S-27: server text is never HTML', () => {
  it('no source file in web/src uses dangerouslySetInnerHTML', () => {
    const sources = import.meta.glob(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], {
      query: '?raw',
      import: 'default',
      eager: true
    }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    const bad = Object.entries(sources).filter(([, text]) => text.includes('dangerouslySetInner' + 'HTML'));
    expect(bad.map(([file]) => file)).toEqual([]);
  });
});
