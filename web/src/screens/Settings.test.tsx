// vs-13: the settings screen against a faked fetch, so the real api.ts client
// runs and the requests (If-Match, confirm_weaken) can be read back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { Settings } from './Settings';
import { setSettingsToken, type SettingsLayer, type SettingsLayerOptions, type Strictness } from '../api';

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
      return row(id, title, { open: true, choice: null, strictness: null, why: null, ...rowOver[id] });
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

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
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
    expect(await within(await gitRow()).findByText(/Branch strategy: per-epic/)).toBeInTheDocument();
    expect(screen.getByText('Saved Git.')).toBeInTheDocument();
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
    fetchMock
      .mockResolvedValueOnce(json(200, body(), '"abc"'))
      .mockResolvedValueOnce(
        json(422, { errors: [{ path: 'layers.git.why', rule: 'secret-value', message: 'looks like a secret' }] })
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

    const dialog = await screen.findByRole('dialog', { name: /lower git/i });
    expect(calls('PATCH')).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: 'Keep Required' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Lower to Preferred' }));

    const [patch] = calls('PATCH');
    expect(JSON.parse(patch[1].body)).toEqual({ strictness: 'preferred', confirm_weaken: 'git' });
    expect(await within(await gitRow()).findByText('Preferred', { selector: '.ls .bw' })).toBeInTheDocument();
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

  it('vs-14: the no-file empty state links to setup', async () => {
    fetchMock.mockResolvedValue(json(200, { ...body(), exists: false, sha256: null }));
    renderSettings();
    expect(await screen.findByText('No settings file yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set up settings' })).toHaveAttribute('href', '/settings/setup');
    // vs-20: plain words, no raw source id, and the band does not name a file that is not there.
    expect(screen.queryByText(/shipped:/)).toBeNull();
    expect(screen.getByText('File').nextElementSibling).toHaveTextContent('None yet');
  });

  it('vs-14: an existing owner file shows no setup link', async () => {
    fetchMock.mockResolvedValue(json(200, body(), '"abc"'));
    renderSettings();
    await screen.findAllByTestId('layer-row');
    expect(screen.queryByRole('link', { name: 'Set up settings' })).toBeNull();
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
