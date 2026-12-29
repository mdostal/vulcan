// vs-13: the main menu is Workspaces | Settings | Repo config, and /settings
// is a route that marks Settings as the current page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { App } from './App';

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ errors: [] }), { status: 503, headers: { 'Content-Type': 'application/json' } }))
  );
}

describe('App menu', () => {
  it('lists Workspaces, Settings and Repo config, in that order', () => {
    stubFetch();
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Workspaces', 'Settings', 'Repo config']);
    expect(within(nav).getByRole('link', { name: 'Repo config' })).toHaveAttribute('href', '/config');
  });

  it('routes /settings to the settings screen and marks Settings current', async () => {
    stubFetch();
    window.history.pushState({}, '', '/settings');
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Workspaces' })).not.toHaveAttribute('aria-current');
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('routes /settings/differences to the repo differences screen, with Settings current', async () => {
    stubFetch();
    window.history.pushState({}, '', '/settings/differences');
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByRole('heading', { level: 1, name: 'Repo differences' })).toBeInTheDocument();
  });
});
