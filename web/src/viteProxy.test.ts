// @vitest-environment node
// vs-13 (S-9): the dev page reaches Vulcan's server through Vite's proxy on
// its own origin, not through CORS. In `vite` (serve) api.ts's base is "/api",
// and /api is forwarded to 127.0.0.1:4200 with the prefix stripped.
import { describe, expect, it } from 'vitest';
import type { ProxyOptions, UserConfig, UserConfigFnObject } from 'vite';
import config from '../vite.config';

function resolve(command: 'serve' | 'build'): UserConfig {
  return (config as UserConfigFnObject)({ command, mode: command === 'serve' ? 'development' : 'production' });
}

describe('Vite dev proxy (S-9)', () => {
  it('serve: the API base is the same-origin /api, proxied to the local server', () => {
    const c = resolve('serve');
    expect(c.define?.['import.meta.env.VITE_API_URL']).toBe(JSON.stringify('/api'));
    const proxy = c.server?.proxy?.['/api'] as ProxyOptions;
    expect(proxy.target).toBe('http://127.0.0.1:4200');
    expect(proxy.rewrite?.('/api/settings')).toBe('/settings');
    expect(c.server?.host).toBe('127.0.0.1');
  });

  it('build: no /api define, so the app keeps its absolute default', () => {
    expect(resolve('build').define?.['import.meta.env.VITE_API_URL']).toBeUndefined();
  });
});
