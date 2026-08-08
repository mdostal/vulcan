export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export interface CreateConsusEntityInput {
  type: string;
  name: string;
  attributes?: JsonObject;
  relationships?: JsonObject;
}

export interface ConsusEntity {
  id: string;
  type: string;
  name: string;
  attributes?: JsonObject;
  relationships?: JsonObject;
}

export interface ConsusHttpResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  text: () => Promise<string>;
}

export interface ConsusFetchInit {
  method: 'POST' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
}

export type ConsusFetch = (url: string, init: ConsusFetchInit) => Promise<ConsusHttpResponse>;

export interface ConsusClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: ConsusFetch;
}

export class ConsusApiError extends Error {
  readonly status: number;
  readonly method: ConsusFetchInit['method'];
  readonly path: string;

  constructor(
    message: string,
    options: { status: number; method: ConsusFetchInit['method']; path: string }
  ) {
    super(message);
    this.name = 'ConsusApiError';
    this.status = options.status;
    this.method = options.method;
    this.path = options.path;
  }
}

export class ConsusClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetch: ConsusFetch;

  constructor(options: ConsusClientOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.CONSUS_API_KEY ?? '';
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl ?? process.env.CONSUS_API_URL ?? 'http://localhost:8080'
    );
    this.fetch = options.fetch ?? defaultFetch;
  }

  async createEntity(input: CreateConsusEntityInput): Promise<ConsusEntity> {
    assertNonEmpty(input.type, 'Consus entity type is required.');
    assertNonEmpty(input.name, 'Consus entity name is required.');

    const response = await this.request('POST', '/knowledge-graph/entities', {
      type: input.type,
      name: input.name,
      attributes: input.attributes ?? {},
      relationships: input.relationships
    });

    return parseJson<ConsusEntity>(response);
  }

  async deleteEntity(id: string): Promise<void> {
    assertNonEmpty(id, 'Consus entity ID is required.');

    await this.request('DELETE', `/knowledge-graph/entities/${encodeURIComponent(id)}`);
  }

  private async request(
    method: ConsusFetchInit['method'],
    path: string,
    body?: CreateConsusEntityInput
  ): Promise<ConsusHttpResponse> {
    this.assertConfigured();

    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.apiKey}`
    };

    const init: ConsusFetchInit = {
      method,
      headers
    };

    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const response = await this.fetch(`${this.baseUrl}${path}`, init);

    if (!response.ok) {
      const responseBody = await readResponseBody(response);
      const statusText = response.statusText ? ` ${response.statusText}` : '';
      const detail = responseBody.length > 0 ? `: ${this.redact(responseBody)}` : '';

      throw new ConsusApiError(
        `Consus request failed: ${method} ${path} returned ${response.status}${statusText}${detail}`,
        {
          status: response.status,
          method,
          path
        }
      );
    }

    return response;
  }

  private assertConfigured(): void {
    if (this.apiKey.trim().length === 0) {
      throw new Error('CONSUS_API_KEY is required to call Consus.');
    }
  }

  private redact(value: string): string {
    let redacted = value;

    if (this.apiKey.length > 0) {
      redacted = redacted.split(this.apiKey).join('[REDACTED]');
    }

    return redacted.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  }
}

async function defaultFetch(url: string, init: ConsusFetchInit): Promise<ConsusHttpResponse> {
  if (typeof fetch !== 'function') {
    throw new Error('No fetch implementation is available for Consus requests.');
  }

  return fetch(url, init);
}

async function parseJson<T>(response: ConsusHttpResponse): Promise<T> {
  const text = await readResponseBody(response);

  if (text.length === 0) {
    throw new Error('Consus response did not include a JSON body.');
  }

  return JSON.parse(text) as T;
}

async function readResponseBody(response: ConsusHttpResponse): Promise<string> {
  return response.text();
}

function assertNonEmpty(value: string, message: string): void {
  if (value.trim().length === 0) {
    throw new Error(message);
  }
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}
