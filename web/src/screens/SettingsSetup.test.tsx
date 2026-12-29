// vs-14: the setup screen against a faked fetch, so the real api.ts client
// runs and the one POST /settings/init can be read back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { SettingsSetup } from './SettingsSetup';
import { setSettingsToken, type SettingsLayerOptions, type SettingsSet, type Strictness } from '../api';

const ALL: Strictness[] = ['required', 'preferred', 'allowed', 'off'];

const OPTIONS: SettingsLayerOptions[] = [
  { layer: 'way_of_working', title: 'Way of working', keyless: false, choices: ['hive', 'none'], sources: null, strictness: ALL, details: null },
  { layer: 'tickets', title: 'Tickets', keyless: false, choices: ['multica', 'github-issues'], sources: null, strictness: ALL, details: null },
  { layer: 'models_keys', title: 'Models and keys', keyless: true, choices: null, sources: ['portunus', 'env'], strictness: ALL, details: null },
  { layer: 'licence', title: 'Licence', keyless: false, choices: ['mit', 'proprietary'], sources: null, strictness: ALL, details: null }
];

const SETS: SettingsSet[] = [
  {
    name: 'ours',
    description: 'The way we make our own repos.',
    counts: { layers: 4, chosen: 4, open: 0 },
    steps: [
      { layer: 'way_of_working', title: 'Way of working', open: false, record: { choice: 'hive', strictness: 'required', why: 'Ours loop.', details: { metrics: true } } },
      { layer: 'tickets', title: 'Tickets', open: false, record: { choice: 'multica', strictness: 'preferred', why: 'Ours tickets.' } },
      { layer: 'models_keys', title: 'Models and keys', open: false, record: { source: 'portunus', strictness: 'required', why: 'Ours keys.' } },
      { layer: 'licence', title: 'Licence', open: false, record: { choice: 'proprietary', strictness: 'preferred', why: 'Ours licence.' } }
    ]
  },
  {
    name: 'plain',
    description: 'For anyone without a Pantheon.',
    counts: { layers: 4, chosen: 2, open: 2 },
    steps: [
      { layer: 'way_of_working', title: 'Way of working', open: false, record: { choice: 'hive', strictness: 'preferred', why: 'Plain loop.' } },
      { layer: 'tickets', title: 'Tickets', open: true, record: { not_chosen: true } },
      { layer: 'models_keys', title: 'Models and keys', open: false, record: { source: 'env', strictness: 'preferred', why: 'Plain keys.' } },
      { layer: 'licence', title: 'Licence', open: true, record: { not_chosen: true } }
    ]
  }
];

function settingsBody(exists = false) {
  return {
    path: '/home/me/.vulcan/settings.yaml',
    exists,
    writable: true,
    source: exists ? 'owner:/home/me/.vulcan/settings.yaml' : 'shipped:ours',
    base: exists ? 'ours' : null,
    schema_version: 1,
    sha256: exists ? 'abc' : null,
    layers: [],
    options,
    counts: { layers: 4, chosen: 4, open: 0, by_strictness: { required: 0, preferred: 0, allowed: 0, off: 0 } }
  };
}

function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

let fetchMock: ReturnType<typeof vi.fn>;
let initAnswers: Response[];
let options: SettingsLayerOptions[] = OPTIONS;

function route(exists = false, differences: Response | (() => Response) = () => json(404, { error: 'no route' })) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url.endsWith('/settings/sets')) return json(200, { sets: SETS });
    if (url.endsWith('/settings/differences')) return typeof differences === 'function' ? differences() : differences;
    if (url.endsWith('/settings/init') && method === 'POST') {
      return initAnswers.shift() ?? json(201, { path: '/home/me/.vulcan/settings.yaml', base: 'plain', sha256: 'x', layers: [] });
    }
    if (url.endsWith('/settings')) return json(200, settingsBody(exists));
    return json(404, { error: 'no route' });
  });
}

beforeEach(() => {
  fetchMock = vi.fn();
  initAnswers = [];
  options = OPTIONS;
  vi.stubGlobal('fetch', fetchMock);
  setSettingsToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSetup() {
  return render(
    <MemoryRouter initialEntries={['/settings/setup']}>
      <nav>
        <Link to="/">Workspaces</Link>
      </nav>
      <Routes>
        <Route path="/settings/setup" element={<SettingsSetup />} />
        <Route path="/settings" element={<p>Settings screen</p>} />
        <Route path="/" element={<p>Workspaces screen</p>} />
      </Routes>
    </MemoryRouter>
  );
}

function posts() {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
}

function postBody(i = 0) {
  return JSON.parse(posts()[i][1].body as string);
}

async function start(user: ReturnType<typeof userEvent.setup>, set: 'ours' | 'plain') {
  renderSetup();
  await user.click(await screen.findByRole('radio', { name: new RegExp(`^${set}`, 'i') }));
  await user.click(screen.getByRole('button', { name: new RegExp(`continue with ${set}`, 'i') }));
}

const keep = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Keep and continue' }));
const skip = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Skip this layer' }));

describe('SettingsSetup: fleet hint (PANT-4056)', () => {
  const fleet = (choice_counts: Record<string, Record<string, number>>) => () =>
    json(200, { ok: true, repos: [], counts: {}, choice_counts });

  it('shows "Seen in N repos" under the picked choice when N > 0', async () => {
    const user = userEvent.setup();
    route(false, fleet({ way_of_working: { hive: 3 }, models_keys: { portunus: 1 } }));
    await start(user, 'ours');
    expect(await screen.findByTestId('fleet-hint')).toHaveTextContent(
      'Good to know. Seen in 3 repos: hive. This is only what Vulcan found. It changes nothing.'
    );
    await keep(user);
    await keep(user);
    expect(screen.getByTestId('fleet-hint')).toHaveTextContent('Seen in 1 repo: portunus.');
  });

  it('hides the hint when N is 0', async () => {
    const user = userEvent.setup();
    route(false, fleet({ way_of_working: { hive: 3, none: 0 }, tickets: {} }));
    await start(user, 'ours');
    await screen.findByTestId('fleet-hint');
    await user.selectOptions(screen.getByLabelText('Choice'), 'none');
    expect(screen.queryByTestId('fleet-hint')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Choice'), 'hive');
    expect(screen.getByTestId('fleet-hint')).toHaveTextContent('Seen in 3 repos: hive.');
    await keep(user);
    expect(screen.getByRole('heading', { level: 2, name: 'Step 2 of 4: Tickets' })).toBeVisible();
    expect(screen.queryByTestId('fleet-hint')).not.toBeInTheDocument();
  });

  it('hides the hint when the count is unknown', async () => {
    const user = userEvent.setup();
    route(false, () => json(500, { errors: [{ path: '', rule: 'x', message: 'offline' }] }));
    await start(user, 'ours');
    expect(screen.getByText('Step 1 of 4')).toBeVisible();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/settings/differences'))).toBe(true));
    expect(screen.queryByTestId('fleet-hint')).not.toBeInTheDocument();
    // A layer the counts leave out is unknown too.
    await keep(user);
    expect(screen.queryByTestId('fleet-hint')).not.toBeInTheDocument();
  });
});

describe('SettingsSetup: set picker', () => {
  it('shows each set with the server’s description and counts', async () => {
    route();
    renderSetup();
    const ours = await screen.findByRole('radio', { name: /^ours/i });
    expect(ours).toHaveAccessibleDescription('The way we make our own repos. 4 layers chosen, 0 not chosen');
    expect(screen.getByRole('radio', { name: /^plain/i })).toHaveAccessibleDescription('For anyone without a Pantheon. 2 layers chosen, 2 not chosen');
    expect(screen.getByRole('group', { name: 'Start from a set' })).toBeInTheDocument();
  });

  it('picking plain prefills the walk with plain’s choices', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'plain');
    expect(screen.getByText('Step 1 of 4')).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Step 1 of 4: Way of working' })).toHaveFocus();
    expect(screen.getByLabelText('Choice')).toHaveValue('hive');
    expect(screen.getByLabelText('Why')).toHaveValue('Plain loop.');
    expect(screen.getByRole('radio', { name: /preferred/i })).toBeChecked();
    await keep(user);
    await skip(user);
    expect(screen.getByLabelText('Source')).toHaveValue('env');
  });

  it('compares the two sets layer by layer, an open layer reading Not chosen (vs-20)', async () => {
    const user = userEvent.setup();
    route();
    renderSetup();
    await user.click(await screen.findByText('Compare the two sets'));
    const rows = screen.getAllByTestId('compare-row');
    expect(rows).toHaveLength(4);
    const tickets = within(rows[1]).getAllByRole('cell');
    expect(tickets[0]).toHaveTextContent('multica');
    expect(tickets[0]).toHaveTextContent('Preferred');
    expect(tickets[1]).toHaveTextContent('Not chosen');
    expect(within(rows[2]).getAllByRole('cell')[1]).toHaveTextContent('source env');
  });

  it('Review all 4 now opens the review with every layer as the set has it, saving nothing yet (vs-20)', async () => {
    const user = userEvent.setup();
    route();
    renderSetup();
    await user.click(await screen.findByRole('radio', { name: /^plain/i }));
    await user.click(screen.getByRole('button', { name: 'Review all 4 now' }));
    expect(screen.getByText('Based on Plain: 2 kept, 0 changed, 2 not chosen.')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings screen');
    expect(postBody().set).toBe('plain');
    expect(postBody().layers.tickets).toEqual({ not_chosen: true });
  });

  it('mid-walk, Review all keeps the answers given and the rest as the set has them (vs-20)', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'ours');
    expect(screen.getByText('Our choice is filled in. Keep it, change it or skip it.')).toBeInTheDocument();
    await skip(user);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Skip' }));
    await user.click(screen.getByRole('button', { name: 'Review all 4 now' }));
    expect(screen.getByText('Based on Ours: 3 kept, 0 changed, 1 not chosen.')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    // The skipped layer comes first under its own heading; the kept ones fold open below.
    const changed = screen.getByRole('heading', { level: 2, name: 'Changed or not chosen' });
    expect(changed.nextElementSibling?.querySelectorAll('[data-testid="review-row"]')).toHaveLength(1);
    const fold = screen.getByText('3 kept from Ours').closest('details');
    expect(fold).toHaveAttribute('open');
    expect(fold?.querySelectorAll('[data-testid="review-row"]')).toHaveLength(3);
  });

  it('PANT-4054: the review opens with the rack, one cell per layer, jumping to its row', async () => {
    const user = userEvent.setup();
    route();
    renderSetup();
    await user.click(await screen.findByRole('radio', { name: /^plain/i }));
    await user.click(screen.getByRole('button', { name: 'Review all 4 now' }));
    const rack = screen.getByTestId('rack');
    expect(rack.parentElement!.firstElementChild).toBe(rack);
    const cells = rack.querySelectorAll('a.cell');
    expect(cells).toHaveLength(4);
    expect(rack.querySelector('[data-cell="tickets"]')).toHaveClass('s-not');
    for (const c of Array.from(cells)) {
      const id = c.getAttribute('href')!.slice(1);
      expect(id).toMatch(/^r-/);
      expect(document.getElementById(id)).toHaveAttribute('data-testid', 'review-row');
    }
  });

  it('an existing owner file shows a note with a link to Settings, not the picker', async () => {
    route(true);
    renderSetup();
    expect(await screen.findByText(/you already have a settings file/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Settings' })).toHaveAttribute('href', '/settings');
    expect(screen.queryByRole('radio')).toBeNull();
  });
});

describe('SettingsSetup: walk', () => {
  it('a layer the set leaves open shows nothing prefilled; a layer it answers is prefilled', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'plain');
    expect(screen.getByLabelText('Choice')).toHaveValue('hive');
    await keep(user);
    expect(screen.getByRole('heading', { level: 2, name: 'Step 2 of 4: Tickets' })).toBeInTheDocument();
    expect(screen.getByText(/we haven’t chosen this yet/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Choice')).toHaveValue('');
    expect(screen.getByLabelText('Why')).toHaveValue('');
    for (const r of screen.getAllByRole('radio')) expect(r).not.toBeChecked();
  });

  it('skip saves {not_chosen: true}; a layer with a value asks first', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'ours');
    await skip(user);
    const dialog = screen.getByRole('dialog', { name: 'Skip Way of working?' });
    expect(dialog).toHaveTextContent('Skip clears your choice for this layer and records Not chosen.');
    await user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('heading', { level: 2, name: /Way of working/ })).toBeInTheDocument();
    await skip(user);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Skip' }));
    await keep(user);
    await keep(user);
    await keep(user);
    expect(screen.getByText('Based on Ours: 3 kept, 0 changed, 1 not chosen.')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings screen')).toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    const sent = postBody();
    expect(sent.set).toBe('ours');
    expect(sent.layers.way_of_working).toEqual({ not_chosen: true });
    expect(sent.layers.tickets).toEqual(SETS[0].steps[1].record);
    expect(Object.keys(sent.layers)).toEqual(['way_of_working', 'tickets', 'models_keys', 'licence']);
  });

  it('a changed choice reads "Save choice and continue" and is sent; the set’s details go only with its own choice', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'ours');
    await keep(user);
    await user.selectOptions(screen.getByLabelText('Choice'), 'github-issues');
    await user.click(screen.getByRole('button', { name: 'Save choice and continue' }));
    await keep(user);
    await keep(user);
    expect(screen.getByText('Based on Ours: 3 kept, 1 changed, 0 not chosen.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings screen');
    const sent = postBody();
    expect(sent.layers.tickets).toEqual({ choice: 'github-issues', strictness: 'preferred', why: 'Ours tickets.' });
    expect(sent.layers.way_of_working.details).toEqual({ metrics: true });
  });

  it('an open layer needs a choice and a strictness, or a skip', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'plain');
    await keep(user);
    await user.click(screen.getByRole('button', { name: 'Save choice and continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick a choice and how strict, or skip this layer.');
    await user.selectOptions(screen.getByLabelText('Choice'), 'multica');
    await user.click(screen.getByRole('radio', { name: /allowed/i }));
    await user.click(screen.getByRole('button', { name: 'Save choice and continue' }));
    expect(screen.getByRole('heading', { level: 2, name: /Models and keys/ })).toBeInTheDocument();
  });

  it('Back keeps later answers; visited steps can be jumped to from the step list', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'ours');
    await keep(user);
    await user.selectOptions(screen.getByLabelText('Choice'), 'github-issues');
    await user.click(screen.getByRole('button', { name: 'Save choice and continue' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByLabelText('Choice')).toHaveValue('github-issues');
    const steps = screen.getByRole('navigation', { name: 'Steps' });
    expect(within(steps).getByText('You are here').closest('[aria-current]')).toHaveAttribute('aria-current', 'step');
    expect(within(steps).getByText('Kept')).toBeInTheDocument();
    await user.click(within(steps).getByRole('button', { name: /Way of working/ }));
    expect(screen.getByRole('heading', { level: 2, name: 'Step 1 of 4: Way of working' })).toBeInTheDocument();
    expect(within(steps).queryByRole('button', { name: /Licence/ })).toBeNull();
  });

  it('works from the keyboard: focus lands on the step heading and Enter in a field continues', async () => {
    const user = userEvent.setup();
    route();
    renderSetup();
    await screen.findByRole('radio', { name: /^ours/i });
    await user.tab();
    await user.tab();
    expect(screen.getByRole('radio', { name: /^ours/i })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: /^plain/i })).toBeChecked();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Continue with Plain' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 2, name: 'Step 1 of 4: Way of working' })).toHaveFocus();
    expect(screen.getByText('Step 1 of 4')).toBeVisible();
    await user.click(screen.getByLabelText('Why'));
    await user.keyboard('{Enter}');
    expect(screen.getByRole('heading', { level: 2, name: 'Step 2 of 4: Tickets' })).toHaveFocus();
    expect(screen.getByText('Step 2 of 4')).toBeVisible();
    for (const el of screen.getAllByRole('combobox')) expect(el).toHaveAccessibleName();
    for (const el of screen.getAllByRole('textbox')) expect(el).toHaveAccessibleName();
  });
});

describe('SettingsSetup: saving and leaving', () => {
  it('leaving before the last step writes nothing; links ask first while answers are held', async () => {
    const user = userEvent.setup();
    route();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await start(user, 'plain');
    await keep(user);
    await user.click(screen.getByRole('link', { name: 'Workspaces' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { level: 2, name: /Tickets/ })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Workspaces' }));
    expect(await screen.findByText('Workspaces screen')).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it('closing the tab mid-walk is asked about (beforeunload)', async () => {
    const user = userEvent.setup();
    route();
    await start(user, 'ours');
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it('a refusal for one layer goes back to that step with the server’s message', async () => {
    const user = userEvent.setup();
    route();
    initAnswers.push(
      json(422, { errors: [{ path: 'layers.models_keys.source', rule: 'bad-source', message: 'source must be one of portunus, env' }] })
    );
    await start(user, 'ours');
    for (let i = 0; i < 4; i += 1) await keep(user);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Step 3 of 4: Models and keys' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('source must be one of portunus, env');
    expect(screen.queryByText('Settings screen')).toBeNull();
  });

  it('asks for the server token on 401 and sends it on the retry', async () => {
    const user = userEvent.setup();
    route();
    initAnswers.push(json(401, { errors: [{ path: '', rule: 'token', message: 'Writes need the server token.' }] }));
    await start(user, 'ours');
    for (let i = 0; i < 4; i += 1) await keep(user);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await user.type(await screen.findByLabelText('Server token'), 'sekret');
    await user.click(screen.getByRole('button', { name: 'Use token and save' }));
    expect(await screen.findByText('Settings screen')).toBeInTheDocument();
    expect(posts()).toHaveLength(2);
    expect((posts()[1][1].headers as Record<string, string>).Authorization).toBe('Bearer sekret');
  });

  it('a 409 (a file appeared meanwhile) is shown on the review and nothing navigates', async () => {
    const user = userEvent.setup();
    route();
    initAnswers.push(json(409, { errors: [{ path: '', rule: 'owner-file-exists', message: 'an owner settings file already exists' }] }));
    await start(user, 'ours');
    for (let i = 0; i < 4; i += 1) await keep(user);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('an owner settings file already exists');
    expect(screen.getByText(/Saves one file/)).toHaveTextContent('Saves one file, /home/me/.vulcan/settings.yaml. No repo changes until the next run.');
  });
});

describe('SettingsSetup: words (PANT-4053)', () => {
  const words: Record<string, Partial<SettingsLayerOptions>> = {
    way_of_working: {
      about: 'How work is planned, built and checked.',
      labels: { hive: { label: 'Hive plugin, skills by name', about: 'Plan, review, test and verify before every merge.' }, none: { label: 'No set way' } }
    },
    tickets: { about: 'Where the work is tracked.', labels: { multica: { label: 'Multica' }, 'github-issues': { label: 'GitHub issues' } } },
    models_keys: { about: 'Where model keys come from.', labels: { portunus: { label: 'Keys from Portunus' }, env: { label: 'Keys from the environment' } } },
    licence: { about: 'The licence a new repo gets.', labels: { mit: { label: 'MIT' }, proprietary: { label: 'Proprietary, all rights kept' } } }
  };

  it('the walk shows the layer line and choice labels; the review shows labels, never a raw id', async () => {
    const user = userEvent.setup();
    options = OPTIONS.map((o) => ({ ...o, ...words[o.layer] }));
    route(false, () => json(200, { ok: true, repos: [], counts: {}, choice_counts: { way_of_working: { hive: 3 } } }));
    await start(user, 'ours');
    expect(await screen.findByTestId('fleet-hint')).toHaveTextContent('Seen in 3 repos: Hive plugin, skills by name.');
    expect(within(screen.getByTestId('fleet-hint')).getByText('Hive plugin, skills by name')).toHaveAttribute('title', 'hive');
    expect(screen.getByText('How work is planned, built and checked.')).toHaveClass('lead');
    const hive = screen.getByRole('option', { name: 'Hive plugin, skills by name' }) as HTMLOptionElement;
    expect(hive.value).toBe('hive');
    expect(hive).toHaveAttribute('title', 'hive');
    expect(screen.getByLabelText('Choice')).toHaveAccessibleDescription('Plan, review, test and verify before every merge.');
    await keep(user);
    await keep(user);
    expect(screen.getByRole('option', { name: 'Keys from Portunus' })).toHaveValue('portunus');
    await keep(user);
    await keep(user);

    const rows = screen.getAllByTestId('review-row');
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      const shown = r.querySelector('[data-choice-id]')!;
      expect(shown).not.toBeNull();
      expect(shown.firstChild?.textContent).not.toBe(shown.getAttribute('data-choice-id'));
    }
    expect(within(rows[0]).getByText('How work is planned, built and checked.')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Keys from Portunus')).toHaveAttribute('title', 'portunus');
    expect(within(rows[3]).getByText('Proprietary, all rights kept')).toHaveAttribute('title', 'proprietary');
  });
});
