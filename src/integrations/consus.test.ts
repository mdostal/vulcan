import { describe, expect, it, vi } from 'vitest';

import {
  ConsusApiError,
  ConsusClient,
  type ConsusFetch,
  type ConsusHttpResponse
} from '../../src/integrations/consus';

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): ConsusHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => JSON.stringify(body)
  };
}

describe('ConsusClient', () => {
  it('registers an entity in the Consus knowledge graph', async () => {
    const entity = {
      id: 'entity-123',
      type: 'god',
      name: 'vulcan',
      attributes: {
        repo: 'mdostal/vulcan',
        domain: 'provisioning'
      }
    };
    const fetch = vi.fn<ConsusFetch>().mockResolvedValue(jsonResponse(entity));
    const client = new ConsusClient({
      apiKey: 'test-consus-key',
      baseUrl: 'https://consus.example.test/',
      fetch
    });

    await expect(
      client.createEntity({
        type: 'god',
        name: 'vulcan',
        attributes: {
          repo: 'mdostal/vulcan',
          domain: 'provisioning'
        }
      })
    ).resolves.toEqual(entity);

    expect(fetch).toHaveBeenCalledOnce();

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://consus.example.test/knowledge-graph/entities');
    expect(init).toEqual({
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: 'Bearer test-consus-key',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        type: 'god',
        name: 'vulcan',
        attributes: {
          repo: 'mdostal/vulcan',
          domain: 'provisioning'
        }
      })
    });
  });

  it('removes an entity from the Consus knowledge graph', async () => {
    const fetch = vi.fn<ConsusFetch>().mockResolvedValue(jsonResponse(null, 204, 'No Content'));
    const client = new ConsusClient({
      apiKey: 'test-consus-key',
      baseUrl: 'https://consus.example.test',
      fetch
    });

    await expect(client.deleteEntity('entity-123')).resolves.toBeUndefined();

    expect(fetch).toHaveBeenCalledWith(
      'https://consus.example.test/knowledge-graph/entities/entity-123',
      {
        method: 'DELETE',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer test-consus-key'
        }
      }
    );
  });

  it('requires a Consus API key', async () => {
    const fetch = vi.fn<ConsusFetch>();
    const client = new ConsusClient({
      apiKey: '',
      baseUrl: 'https://consus.example.test',
      fetch
    });

    await expect(client.createEntity({ type: 'god', name: 'vulcan' })).rejects.toThrow(
      'CONSUS_API_KEY is required'
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('redacts the API key from request errors', async () => {
    const fetch = vi
      .fn<ConsusFetch>()
      .mockResolvedValue(jsonResponse({ error: 'bad key test-consus-key' }, 401, 'Unauthorized'));
    const client = new ConsusClient({
      apiKey: 'test-consus-key',
      baseUrl: 'https://consus.example.test',
      fetch
    });

    await expect(client.createEntity({ type: 'god', name: 'vulcan' })).rejects.toMatchObject({
      name: 'ConsusApiError',
      status: 401,
      method: 'POST',
      path: '/knowledge-graph/entities'
    });

    try {
      await client.createEntity({ type: 'god', name: 'vulcan' });
    } catch (error) {
      expect(error).toBeInstanceOf(ConsusApiError);
      expect((error as Error).message).not.toContain('test-consus-key');
      expect((error as Error).message).toContain('[REDACTED]');
    }
  });
});
