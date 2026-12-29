// Unit tests for api.ts's fetch wrappers, one per server/index.mjs route.
// Fetch-faking convention mirrors this project's own established pattern in
// test/exec.test.mjs (lib/exec.mjs's runHttp tests): stash the real
// globalThis.fetch, install a fake for the duration of one test, restore it in
// a finally/afterEach — never a persistent mock across tests.
import { afterEach, describe, expect, it } from 'vitest';
import {
  createWorkspace,
  getConfig,
  getProjectStatus,
  getWorkspace,
  getWorkspaceStatus,
  listWorkspaces,
  patchConfig,
  patchWorkspace,
  syncWorkspace,
  type Checklist,
  type HiveConfig,
  type ProjectStatus,
  type SyncResult,
  type Workspace
} from './api';

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

function fakeFetchResolving(status: number, body: unknown, ok = status >= 200 && status < 300) {
  return async () =>
    ({
      status,
      ok,
      json: async () => body
    }) as Response;
}

const WORKSPACE: Workspace = {
  id: 'acme',
  name: 'Acme',
  metadata: { description: 'desc', created_at: '2026-01-01T00:00:00.000Z' },
  branding: { logo_ref: null, primary_color: null },
  vision: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' },
  projects: ['acme/repo'],
  checklist: { has_metadata: 'done', has_branding: 'missing', has_vision: 'missing', has_adapters: 'missing' }
};

describe('listWorkspaces', () => {
  it('fetches GET /workspaces from the configured base URL and returns typed results', async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { status: 200, ok: true, json: async () => [WORKSPACE] } as Response;
    }) as typeof fetch;

    const result = await listWorkspaces();

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces');
    expect(capturedInit).toBeUndefined();
    expect(result).toEqual([WORKSPACE]);
  });

  it('throws with the server error message on a non-2xx response', async () => {
    globalThis.fetch = fakeFetchResolving(500, { error: 'internal error' });
    await expect(listWorkspaces()).rejects.toThrow('internal error');
  });
});

describe('createWorkspace', () => {
  it('POSTs to /workspaces with a JSON body and Content-Type header', async () => {
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { status: 201, ok: true, json: async () => WORKSPACE } as Response;
    }) as typeof fetch;

    const result = await createWorkspace('acme', 'Acme', 'desc');

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces');
    expect(capturedInit?.method).toBe('POST');
    expect((capturedInit?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(capturedInit?.body).toBe(JSON.stringify({ id: 'acme', name: 'Acme', description: 'desc' }));
    expect(result).toEqual(WORKSPACE);
  });

  it('omits description from the request body when not provided', async () => {
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedInit = init;
      return { status: 201, ok: true, json: async () => WORKSPACE } as Response;
    }) as typeof fetch;

    await createWorkspace('acme', 'Acme');

    expect(capturedInit?.body).toBe(JSON.stringify({ id: 'acme', name: 'Acme' }));
  });

  it('throws with the server error message on a 400 response', async () => {
    globalThis.fetch = fakeFetchResolving(400, { error: 'POST /workspaces requires a string "id"' });
    await expect(createWorkspace('', 'Acme')).rejects.toThrow('POST /workspaces requires a string "id"');
  });
});

describe('getWorkspace', () => {
  it('fetches GET /workspaces/:id and returns the typed workspace', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return { status: 200, ok: true, json: async () => WORKSPACE } as Response;
    }) as typeof fetch;

    const result = await getWorkspace('acme');

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/acme');
    expect(result).toEqual(WORKSPACE);
  });

  it('returns null on a 404 response rather than throwing', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: 'no workspace with id "missing"' });
    const result = await getWorkspace('missing');
    expect(result).toBeNull();
  });

  it('URL-encodes the workspace id', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return { status: 200, ok: true, json: async () => WORKSPACE } as Response;
    }) as typeof fetch;

    await getWorkspace('a/b');

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/a%2Fb');
  });

  it('still throws on a non-404 non-2xx response', async () => {
    globalThis.fetch = fakeFetchResolving(500, { error: 'internal error' });
    await expect(getWorkspace('acme')).rejects.toThrow('internal error');
  });
});

describe('getWorkspaceStatus', () => {
  it('fetches GET /workspaces/:id/status and returns the typed checklist', async () => {
    const checklist: Checklist = {
      has_metadata: 'done',
      has_branding: 'missing',
      has_vision: 'pending-decision',
      has_adapters: 'missing'
    };
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return { status: 200, ok: true, json: async () => checklist } as Response;
    }) as typeof fetch;

    const result = await getWorkspaceStatus('acme');

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/acme/status');
    expect(result).toEqual(checklist);
  });

  it('throws with the server error message on a 404 response', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: 'no workspace with id "missing"' });
    await expect(getWorkspaceStatus('missing')).rejects.toThrow('no workspace with id "missing"');
  });
});

describe('syncWorkspace', () => {
  it('POSTs to /workspaces/:id/sync with adapter + extra params and returns typed results', async () => {
    const results: SyncResult[] = [
      { repoSlug: 'acme/repo', ok: true, result: { id: 'p1' } },
      { repoSlug: 'acme/repo2', ok: false, error: 'boom' }
    ];
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { status: 200, ok: true, json: async () => results } as Response;
    }) as typeof fetch;

    const result = await syncWorkspace('acme', 'jira', { pantheonHome: '/home/p', workspace: 'ws1' });

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/acme/sync');
    expect(capturedInit?.method).toBe('POST');
    expect((capturedInit?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(capturedInit?.body).toBe(
      JSON.stringify({ adapter: 'jira', pantheonHome: '/home/p', workspace: 'ws1' })
    );
    expect(result).toEqual(results);
  });

  it('sends just the adapter when no extra params are given', async () => {
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedInit = init;
      return { status: 200, ok: true, json: async () => [] } as Response;
    }) as typeof fetch;

    await syncWorkspace('acme', 'jira');

    expect(capturedInit?.body).toBe(JSON.stringify({ adapter: 'jira' }));
  });

  it('throws with the server error message on a 400 response (unknown adapter)', async () => {
    globalThis.fetch = fakeFetchResolving(400, { error: 'unknown adapter "bogus"' });
    await expect(syncWorkspace('acme', 'bogus')).rejects.toThrow('unknown adapter "bogus"');
  });
});

describe('patchWorkspace', () => {
  it('PATCHes /workspaces/:id with only the given updates and returns the updated Workspace', async () => {
    const updated: Workspace = { ...WORKSPACE, metadata: { ...WORKSPACE.metadata, description: 'new desc' } };
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { status: 200, ok: true, json: async () => updated } as Response;
    }) as typeof fetch;

    const result = await patchWorkspace('acme', { metadata: { description: 'new desc' } });

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/acme');
    expect(capturedInit?.method).toBe('PATCH');
    expect((capturedInit?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(capturedInit?.body).toBe(JSON.stringify({ metadata: { description: 'new desc' } }));
    expect(result).toEqual(updated);
  });

  it('throws with the server error message on a 404 response (unknown id)', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: 'no workspace with id "bogus"' });
    await expect(patchWorkspace('bogus', { metadata: { description: 'x' } })).rejects.toThrow(
      'no workspace with id "bogus"'
    );
  });
});

describe('getProjectStatus', () => {
  it('fetches GET /workspaces/:id/projects/:owner/:repo/status and returns the typed status', async () => {
    const status: ProjectStatus = {
      slug: 'acme/repo',
      repo: 'repo',
      local: '/code/repo',
      metaFile: '/meta/repos.yaml',
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: false,
      hasBranchPolicy: false,
      hasLocalCheckout: true,
      hasVisionScaffold: false,
      inMulticaRegistry: false,
      inMeta: false,
      metaEntry: null,
      hasBranding: false,
      brandingStatus: 'missing',
      pantheonLinkPath: null,
      hasPantheonLink: false,
      hasPantheonLinkConflict: false,
      hasGodsYamlEntry: false,
      hasMulticaProject: false,
      hasDispatchAgent: false,
      hasMnemosyneScope: false
    };
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return { status: 200, ok: true, json: async () => status } as Response;
    }) as typeof fetch;

    const result = await getProjectStatus('acme', 'acme', 'repo');

    expect(capturedUrl).toBe('http://127.0.0.1:4200/workspaces/acme/projects/acme/repo/status');
    expect(result).toEqual(status);
  });

  it('throws with the server error message when the project is not in the workspace', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: '"acme/repo" is not a project in workspace "acme"' });
    await expect(getProjectStatus('acme', 'acme', 'repo')).rejects.toThrow(
      '"acme/repo" is not a project in workspace "acme"'
    );
  });
});

const HIVE_CONFIG: HiveConfig = {
  metrics: { enabled: true },
  execution: { default_methodology: 'classic' },
  developer: {
    pr_style: 'single-commit',
    commit_granularity: 'medium',
    review_depth: 'standard',
    notes: null
  },
  planning: { collaborative_review: false },
  paths: { state_dir: '.pHive' }
};

describe('getConfig', () => {
  it('fetches GET /config and returns the typed config', async () => {
    let capturedUrl: string | undefined;
    globalThis.fetch = (async (url: string) => {
      capturedUrl = url;
      return { status: 200, ok: true, json: async () => HIVE_CONFIG } as Response;
    }) as typeof fetch;

    const result = await getConfig();

    expect(capturedUrl).toBe('http://127.0.0.1:4200/config');
    expect(result).toEqual(HIVE_CONFIG);
  });

  it('returns null on a 404 response (no hive.config.yaml) rather than throwing', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: 'no config file at "hive.config.yaml"' });
    const result = await getConfig();
    expect(result).toBeNull();
  });

  it('throws with the server error message on a non-404 error response', async () => {
    globalThis.fetch = fakeFetchResolving(500, { error: 'boom' });
    await expect(getConfig()).rejects.toThrow('boom');
  });
});

describe('patchConfig', () => {
  it('PATCHes /config with only the given updates and returns the updated config', async () => {
    const updated: HiveConfig = { ...HIVE_CONFIG, metrics: { enabled: false } };
    let capturedUrl: string | undefined;
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { status: 200, ok: true, json: async () => updated } as Response;
    }) as typeof fetch;

    const result = await patchConfig({ metrics: { enabled: false } });

    expect(capturedUrl).toBe('http://127.0.0.1:4200/config');
    expect(capturedInit?.method).toBe('PATCH');
    expect((capturedInit?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(capturedInit?.body).toBe(JSON.stringify({ metrics: { enabled: false } }));
    expect(result).toEqual(updated);
  });

  it('throws with the server error message on a 404 response (no hive.config.yaml)', async () => {
    globalThis.fetch = fakeFetchResolving(404, { error: 'no config file at "hive.config.yaml"' });
    await expect(patchConfig({ metrics: { enabled: false } })).rejects.toThrow(
      'no config file at "hive.config.yaml"'
    );
  });
});
