// vs-21: the icon picker on the settings screen, and the shell that follows
// app.icon: the bar's tile, the browser tab and (in the desktop app) the
// running window, all at once and without a reload.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from './App';
import { setSettingsToken } from './api';
import { APP_ICON_FILES } from './appIcon';
import { INSTALLED_ICON_LINE } from './components/IconPicker';

type Icon = 'maker' | 'furnace';

function json(status: number, data: unknown, etag?: string): Response {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (etag) headers.set('ETag', etag);
  return new Response(JSON.stringify(data), { status, headers });
}

function settingsBody(icon?: Icon) {
  return {
    path: '/home/me/.vulcan/settings.yaml',
    exists: true,
    writable: true,
    source: 'owner:/home/me/.vulcan/settings.yaml',
    base: 'ours',
    schema_version: 1,
    sha256: 'abc',
    layers: [],
    options: [],
    counts: { layers: 0, chosen: 0, open: 0, by_strictness: { required: 0, preferred: 0, allowed: 0, off: 0 } },
    ...(icon ? { app: { icon, icons: ['maker', 'furnace'] } } : {})
  };
}

/** A fake server: GET /settings, GET /settings/app, PATCH /settings/app. */
function server(start: Icon | undefined) {
  let icon: Icon | undefined = start;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url.endsWith('/settings/app') && method === 'PATCH') {
      icon = JSON.parse(String(init!.body)).icon;
      return json(200, { changed: true, icon, icons: ['maker', 'furnace'], sha256: 'def' }, '"def"');
    }
    if (url.endsWith('/settings/app')) return json(200, { icon: icon ?? 'maker', icons: ['maker', 'furnace'] });
    if (url.endsWith('/settings')) return json(200, settingsBody(icon), '"abc"');
    return json(503, { errors: [] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function barTile() {
  return screen.getByRole('banner').querySelector('.brand img') as HTMLImageElement;
}

function favicon() {
  const links = document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]');
  expect(links).toHaveLength(1);
  return links[0].getAttribute('href');
}

beforeEach(() => {
  setSettingsToken(null);
  document.head.querySelectorAll('link[rel~="icon"]').forEach((l) => l.remove());
  const link = document.createElement('link');
  link.rel = 'icon';
  link.href = '/favicon.svg';
  document.head.appendChild(link);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  window.history.pushState({}, '', '/');
});

describe('vs-21 app icon', () => {
  it('AC1: with no app.icon the bar and tab show the maker, and nothing is written', async () => {
    const fetchMock = server(undefined);
    window.history.pushState({}, '', '/settings');
    render(<App />);
    await screen.findByRole('heading', { name: 'App icon' });
    expect(barTile()).toHaveAttribute('src', APP_ICON_FILES.maker.tile);
    expect(barTile()).toHaveAttribute('data-icon', 'maker');
    expect(favicon()).toBe(APP_ICON_FILES.maker.favicon);
    expect(fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET')).toEqual([]);
  });

  it('AC2: both icons are pictures with names in a radio group; the one in use is marked in words and a tick', async () => {
    server(undefined);
    window.history.pushState({}, '', '/settings');
    render(<App />);
    const group = await screen.findByRole('group', { name: 'App icon' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual(['maker', 'furnace']);
    expect(within(group).getByRole('radio', { name: /The maker/ })).toBeChecked();
    expect(within(group).getByRole('radio', { name: /The furnace/ })).not.toBeChecked();
    // Pictures: a light and a dark file for each icon.
    const cards = group.querySelectorAll('.ipc');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector('.ip-lt')).toHaveAttribute('src', APP_ICON_FILES.maker.light);
    expect(cards[0].querySelector('.ip-dk')).toHaveAttribute('src', APP_ICON_FILES.maker.dark);
    expect(cards[1].querySelector('.ip-lt')).toHaveAttribute('src', APP_ICON_FILES.furnace.light);
    expect(cards[1].querySelector('.ip-dk')).toHaveAttribute('src', APP_ICON_FILES.furnace.dark);
    // More than colour: the words "In use" and a tick, tied to the radio.
    const inUse = within(cards[0] as HTMLElement).getByText('In use');
    expect(inUse.querySelector('svg')).not.toBeNull();
    expect(within(group).getByRole('radio', { name: /The maker/ })).toHaveAccessibleDescription('In use');
    expect(within(cards[1] as HTMLElement).queryByText('In use')).toBeNull();
    expect(screen.getByText(INSTALLED_ICON_LINE)).toBeInTheDocument();
  });

  it('AC2: the arrow keys move through the group (native radios)', async () => {
    const user = userEvent.setup();
    server(undefined);
    window.history.pushState({}, '', '/settings');
    render(<App />);
    const group = await screen.findByRole('group', { name: 'App icon' });
    const maker = within(group).getByRole('radio', { name: /The maker/ });
    const furnace = within(group).getByRole('radio', { name: /The furnace/ });
    expect(maker).toHaveAttribute('name', furnace.getAttribute('name'));
    maker.focus();
    await user.keyboard('{ArrowDown}');
    expect(furnace).toBeChecked();
    expect(furnace).toHaveFocus();
  });

  it('AC3/AC4: picking the furnace and saving changes the bar, the tab and the window at once, with If-Match', async () => {
    const user = userEvent.setup();
    const invoke = vi.fn(async () => undefined);
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke };
    const fetchMock = server(undefined);
    window.history.pushState({}, '', '/settings');
    render(<App />);
    const group = await screen.findByRole('group', { name: 'App icon' });
    expect(screen.getByRole('button', { name: 'Save icon' })).toBeDisabled();
    await user.click(within(group).getByRole('radio', { name: /The furnace/ }));
    await user.click(screen.getByRole('button', { name: 'Save icon' }));

    expect(await screen.findByText('Saved. The app icon is now the furnace.')).toBeInTheDocument();
    const patches = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0][0]).toMatch(/\/settings\/app$/);
    expect(new Headers(patches[0][1]!.headers).get('If-Match')).toBe('"abc"');
    expect(JSON.parse(String(patches[0][1]!.body))).toEqual({ icon: 'furnace' });

    expect(barTile()).toHaveAttribute('src', APP_ICON_FILES.furnace.tile);
    expect(favicon()).toBe(APP_ICON_FILES.furnace.favicon);
    expect(invoke).toHaveBeenLastCalledWith('set_app_icon', { icon: 'furnace' });
    const cards = group.querySelectorAll('.ipc');
    expect(within(cards[1] as HTMLElement).getByText('In use')).toBeInTheDocument();
  });

  it('AC3: a chosen furnace is what the shell shows on the next start', async () => {
    const invoke = vi.fn(async () => undefined);
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke };
    server('furnace');
    render(<App />);
    await vi.waitFor(() => expect(barTile()).toHaveAttribute('src', APP_ICON_FILES.furnace.tile));
    expect(favicon()).toBe(APP_ICON_FILES.furnace.favicon);
    expect(invoke).toHaveBeenLastCalledWith('set_app_icon', { icon: 'furnace' });
  });

  it('AC7: the bar shows the tile, never the colour logo', async () => {
    server('furnace');
    render(<App />);
    await vi.waitFor(() => expect(barTile()).toHaveAttribute('data-icon', 'furnace'));
    expect(barTile().getAttribute('src')).toBe(APP_ICON_FILES.furnace.tile);
    expect(barTile().getAttribute('src')).not.toBe(APP_ICON_FILES.furnace.light);
    expect(APP_ICON_FILES.furnace.tile).toMatch(/app-icon/);
  });
});
