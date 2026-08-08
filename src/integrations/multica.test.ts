import { describe, expect, it, vi } from 'vitest';

import {
  MulticaApiError,
  MulticaClient,
  type MulticaFetch,
  type MulticaHttpResponse
} from './multica';

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): MulticaHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => JSON.stringify(body)
  };
}

function emptyResponse(status = 204, statusText = 'No Content'): MulticaHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => ''
  };
}

function timeoutError(apiKey: string): Error & { name: string } {
  const error = new Error(`network timeout for Bearer ${apiKey}`) as Error & { name: string };
  error.name = 'AbortError';

  return error;
}

describe('MulticaClient', () => {
  it('registers an agent in Multica', async () => {
    const agent = {
      id: 'agent-123',
      name: 'apollo-build',
      description: 'Apollo build agent',
      runtime_id: 'runtime-123',
      status: 'active'
    };
    const fetch = vi.fn<MulticaFetch>().mockResolvedValue(jsonResponse(agent));
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      baseUrl: 'https://multica.example.test/',
      runtimeId: 'runtime-123',
      fetch
    });

    await expect(
      client.createAgent({
        name: 'apollo-build',
        domain: 'build',
        description: 'Apollo build agent',
        instructions: 'Build scoped implementation stories.',
        model: 'openai/gpt-5'
      })
    ).resolves.toEqual({
      id: 'agent-123',
      name: 'apollo-build',
      description: 'Apollo build agent',
      domain: 'build',
      runtimeId: 'runtime-123',
      status: 'active'
    });

    expect(fetch).toHaveBeenCalledOnce();

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://multica.example.test/api/agents');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      accept: 'application/json',
      authorization: 'Bearer test-multica-key',
      'content-type': 'application/json'
    });
    expect(JSON.parse(init.body ?? '')).toEqual({
      name: 'apollo-build',
      description: 'Apollo build agent',
      instructions: 'Build scoped implementation stories.',
      runtime_id: 'runtime-123',
      model: 'openai/gpt-5'
    });
  });

  it('lists agents returned by the Multica API', async () => {
    const fetch = vi.fn<MulticaFetch>().mockResolvedValue(
      jsonResponse({
        agents: [
          {
            id: 'agent-123',
            name: 'apollo-build',
            runtime_id: 'runtime-123'
          }
        ]
      })
    );
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      baseUrl: 'https://multica.example.test',
      fetch
    });

    await expect(client.listAgents()).resolves.toEqual([
      {
        id: 'agent-123',
        name: 'apollo-build',
        runtimeId: 'runtime-123'
      }
    ]);

    expect(fetch).toHaveBeenCalledWith(
      'https://multica.example.test/api/agents',
      expect.objectContaining({
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer test-multica-key'
        }
      })
    );
  });

  it('removes an agent when DELETE is supported', async () => {
    const fetch = vi.fn<MulticaFetch>().mockResolvedValue(emptyResponse());
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      baseUrl: 'https://multica.example.test',
      fetch
    });

    await expect(client.deleteAgent('agent-123')).resolves.toBeUndefined();

    expect(fetch).toHaveBeenCalledWith(
      'https://multica.example.test/api/agents/agent-123',
      expect.objectContaining({
        method: 'DELETE',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer test-multica-key'
        }
      })
    );
  });

  it('returns a clear unsupported error when DELETE is not available', async () => {
    const fetch = vi
      .fn<MulticaFetch>()
      .mockResolvedValue(jsonResponse({ error: 'method not allowed' }, 405, 'Method Not Allowed'));
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      baseUrl: 'https://multica.example.test',
      fetch
    });

    await expect(client.deleteAgent('agent-123')).rejects.toMatchObject({
      name: 'MulticaDeleteUnsupportedError',
      status: 405,
      method: 'DELETE',
      path: '/api/agents/agent-123'
    });
  });

  it('retries a network timeout once and reports a redacted failure after the second attempt', async () => {
    const fetch = vi
      .fn<MulticaFetch>()
      .mockRejectedValueOnce(timeoutError('test-multica-key'))
      .mockRejectedValueOnce(timeoutError('test-multica-key'));
    const sleep = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      runtimeId: 'runtime-123',
      fetch,
      sleep
    });

    let caughtError: unknown;

    try {
      await client.createAgent({ name: 'apollo-build', domain: 'build' });
    } catch (error) {
      caughtError = error;
    }

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
    expect(caughtError).toBeInstanceOf(MulticaApiError);
    expect((caughtError as MulticaApiError).attempts).toBe(2);
    expect((caughtError as Error).message).toContain('after 2 attempts');
    expect((caughtError as Error).message).not.toContain('test-multica-key');
    expect((caughtError as Error).message).toContain('Bearer [REDACTED]');
  });

  it('requires a Multica API key before making API calls', async () => {
    const fetch = vi.fn<MulticaFetch>();
    const client = new MulticaClient({
      apiKey: '',
      runtimeId: 'runtime-123',
      fetch
    });

    await expect(client.createAgent({ name: 'apollo-build', domain: 'build' })).rejects.toThrow(
      'MULTICA_API_KEY is required to call Multica.'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires a runtime id to create agents', async () => {
    const fetch = vi.fn<MulticaFetch>();
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      runtimeId: '',
      fetch
    });

    await expect(client.createAgent({ name: 'apollo-build', domain: 'build' })).rejects.toThrow(
      'MULTICA_RUNTIME_ID is required to create Multica agents.'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('validates the create response schema', async () => {
    const fetch = vi.fn<MulticaFetch>().mockResolvedValue(jsonResponse({ id: 'agent-123' }));
    const client = new MulticaClient({
      apiKey: 'test-multica-key',
      runtimeId: 'runtime-123',
      fetch
    });

    await expect(client.createAgent({ name: 'apollo-build', domain: 'build' })).rejects.toThrow(
      'did not match expected agent schema'
    );
  });
});
