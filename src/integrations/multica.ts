export type MulticaJsonPrimitive = string | number | boolean | null;
export type MulticaJsonValue = MulticaJsonPrimitive | MulticaJsonObject | MulticaJsonValue[];
export interface MulticaJsonObject {
  [key: string]: MulticaJsonValue;
}

export interface CreateMulticaAgentInput {
  name: string;
  domain: string;
  description?: string;
  instructions?: string;
  runtimeId?: string;
  runtimeConfig?: MulticaJsonObject;
  customArgs?: string[];
  customEnv?: Record<string, string>;
  model?: string;
  thinkingLevel?: string;
  visibility?: 'private' | 'workspace';
  maxConcurrentTasks?: number;
  mcpConfig?: MulticaJsonObject;
}

export interface MulticaAgent {
  id: string;
  name: string;
  description?: string;
  instructions?: string;
  domain?: string;
  runtimeId?: string;
  status?: string;
}

export interface MulticaHttpResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  text: () => Promise<string>;
}

export interface MulticaFetchInit {
  method: 'GET' | 'POST' | 'DELETE';
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type MulticaFetch = (url: string, init: MulticaFetchInit) => Promise<MulticaHttpResponse>;

export interface MulticaClientOptions {
  apiKey?: string;
  baseUrl?: string;
  runtimeId?: string;
  fetch?: MulticaFetch;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

export class MulticaApiError extends Error {
  readonly status?: number;
  readonly method: MulticaFetchInit['method'];
  readonly path: string;
  readonly operation: string;
  readonly attempts: number;

  constructor(
    message: string,
    options: {
      status?: number;
      method: MulticaFetchInit['method'];
      path: string;
      operation: string;
      attempts: number;
    }
  ) {
    super(message);
    this.name = 'MulticaApiError';
    this.status = options.status;
    this.method = options.method;
    this.path = options.path;
    this.operation = options.operation;
    this.attempts = options.attempts;
  }
}

export class MulticaDeleteUnsupportedError extends MulticaApiError {
  constructor(options: {
    status: number;
    method: MulticaFetchInit['method'];
    path: string;
    operation: string;
  }) {
    super(
      `Multica agent deletion is unsupported by this deployment: ${options.method} ${options.path} returned ${options.status}.`,
      {
        ...options,
        attempts: 1
      }
    );
    this.name = 'MulticaDeleteUnsupportedError';
  }
}

export class MulticaClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly runtimeId: string;
  private readonly fetch: MulticaFetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;

  constructor(options: MulticaClientOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.MULTICA_API_KEY ?? '';
    this.baseUrl = normalizeBaseUrl(
      options.baseUrl ?? process.env.MULTICA_API_URL ?? 'http://localhost:8080'
    );
    this.runtimeId = options.runtimeId ?? process.env.MULTICA_RUNTIME_ID ?? '';
    this.fetch = options.fetch ?? defaultFetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? 1;
    this.retryDelayMs = options.retryDelayMs ?? 0;
    this.timeoutMs = options.timeoutMs ?? 10000;
  }

  async createAgent(input: CreateMulticaAgentInput): Promise<MulticaAgent> {
    this.assertConfigured();
    const name = normalizeRequiredString(input.name, 'Multica agent name is required.');
    const domain = normalizeRequiredString(input.domain, 'Multica agent domain is required.');
    const runtimeId = normalizeRequiredString(
      input.runtimeId ?? this.runtimeId,
      'MULTICA_RUNTIME_ID is required to create Multica agents.'
    );

    const body: MulticaJsonObject = {
      name,
      description: input.description ?? `${name} agent for ${domain}`,
      instructions: input.instructions ?? `Operate in the ${domain} domain.`,
      runtime_id: runtimeId
    };

    addOptional(body, 'runtime_config', input.runtimeConfig);
    addOptional(body, 'custom_args', input.customArgs);
    addOptional(body, 'custom_env', input.customEnv);
    addOptional(body, 'model', input.model);
    addOptional(body, 'thinking_level', input.thinkingLevel);
    addOptional(body, 'visibility', input.visibility);
    addOptional(body, 'max_concurrent_tasks', input.maxConcurrentTasks);
    addOptional(body, 'mcp_config', input.mcpConfig);

    const response = await this.request('POST', '/api/agents', 'createAgent', body);

    return parseAgentResponse(response, 'createAgent', domain);
  }

  async deleteAgent(id: string): Promise<void> {
    this.assertConfigured();
    const agentId = normalizeRequiredString(id, 'Multica agent ID is required.');
    const path = `/api/agents/${encodeURIComponent(agentId)}`;

    const response = await this.request('DELETE', path, 'deleteAgent', undefined, {
      rawStatuses: [404, 405, 501]
    });

    if ([404, 405, 501].includes(response.status)) {
      throw new MulticaDeleteUnsupportedError({
        status: response.status,
        method: 'DELETE',
        path,
        operation: 'deleteAgent'
      });
    }
  }

  async listAgents(): Promise<MulticaAgent[]> {
    this.assertConfigured();
    const response = await this.request('GET', '/api/agents', 'listAgents');
    const data = await parseJson(response, 'listAgents');
    const agents = getAgentArray(data, 'listAgents');

    return agents.map((agent) => parseAgentRecord(agent, 'listAgents'));
  }

  private async request(
    method: MulticaFetchInit['method'],
    path: string,
    operation: string,
    body?: MulticaJsonObject,
    options: { rawStatuses?: number[] } = {}
  ): Promise<MulticaHttpResponse> {
    const maxAttempts = this.maxRetries + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const headers: Record<string, string> = {
          accept: 'application/json',
          authorization: `Bearer ${this.apiKey}`
        };

        const init: MulticaFetchInit = {
          method,
          headers,
          signal: controller.signal
        };

        if (body !== undefined) {
          headers['content-type'] = 'application/json';
          init.body = JSON.stringify(body);
        }

        const response = await this.fetch(`${this.baseUrl}${path}`, init);

        if (!response.ok && !options.rawStatuses?.includes(response.status)) {
          throw await this.toHttpError(response, method, path, operation, attempt);
        }

        return response;
      } catch (error) {
        if (error instanceof MulticaApiError) {
          throw error;
        }

        if (!isRetryableNetworkError(error) || attempt >= maxAttempts) {
          throw this.toNetworkError(error, method, path, operation, attempt);
        }

        await this.sleep(this.retryDelayMs);
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error('Unreachable Multica request retry state.');
  }

  private async toHttpError(
    response: MulticaHttpResponse,
    method: MulticaFetchInit['method'],
    path: string,
    operation: string,
    attempts: number
  ): Promise<MulticaApiError> {
    const responseBody = await readResponseBody(response);
    const statusText = response.statusText ? ` ${response.statusText}` : '';
    const detail = responseBody.length > 0 ? `: ${redactSecret(responseBody, this.apiKey)}` : '';

    return new MulticaApiError(
      `Multica API request failed during ${operation}: ${method} ${path} returned ${response.status}${statusText}${detail}`,
      {
        status: response.status,
        method,
        path,
        operation,
        attempts
      }
    );
  }

  private toNetworkError(
    error: unknown,
    method: MulticaFetchInit['method'],
    path: string,
    operation: string,
    attempts: number
  ): MulticaApiError {
    const detail = getSafeErrorDetail(error, this.apiKey);

    return new MulticaApiError(
      `Multica API request failed during ${operation} after ${attempts} attempts: ${method} ${path}: ${detail}`,
      {
        method,
        path,
        operation,
        attempts
      }
    );
  }

  private assertConfigured(): void {
    if (this.apiKey.trim().length === 0) {
      throw new Error('MULTICA_API_KEY is required to call Multica.');
    }
  }
}

async function defaultFetch(url: string, init: MulticaFetchInit): Promise<MulticaHttpResponse> {
  if (typeof fetch !== 'function') {
    throw new Error('No fetch implementation is available for Multica requests.');
  }

  return fetch(url, init);
}

async function parseAgentResponse(
  response: MulticaHttpResponse,
  operation: string,
  domain?: string
): Promise<MulticaAgent> {
  const data = await parseJson(response, operation);
  const record = isRecord(data) && isRecord(data.agent) ? data.agent : data;

  return parseAgentRecord(record, operation, domain);
}

function parseAgentRecord(data: unknown, operation: string, domain?: string): MulticaAgent {
  if (!isRecord(data)) {
    throw new Error(`Multica response for ${operation} did not include an agent object.`);
  }

  if (typeof data.id !== 'string' || typeof data.name !== 'string') {
    throw new Error(`Multica response for ${operation} did not match expected agent schema.`);
  }

  const runtimeId = getOptionalString(data, 'runtime_id') ?? getOptionalString(data, 'runtimeId');

  return {
    id: data.id,
    name: data.name,
    description: getOptionalString(data, 'description'),
    instructions: getOptionalString(data, 'instructions'),
    domain: getOptionalString(data, 'domain') ?? domain,
    runtimeId,
    status: getOptionalString(data, 'status')
  };
}

function getAgentArray(data: unknown, operation: string): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }

  if (isRecord(data) && Array.isArray(data.agents)) {
    return data.agents;
  }

  throw new Error(`Multica response for ${operation} did not include an agents array.`);
}

async function parseJson(response: MulticaHttpResponse, operation: string): Promise<unknown> {
  const text = await readResponseBody(response);

  if (text.length === 0) {
    throw new Error(`Multica response for ${operation} did not include a JSON body.`);
  }

  return JSON.parse(text);
}

async function readResponseBody(response: MulticaHttpResponse): Promise<string> {
  return response.text();
}

function addOptional(
  body: MulticaJsonObject,
  key: string,
  value: MulticaJsonValue | string[] | Record<string, string> | undefined
): void {
  if (value !== undefined) {
    body[key] = value;
  }
}

function getOptionalString(data: Record<string, unknown>, key: string): string | undefined {
  return typeof data[key] === 'string' ? data[key] : undefined;
}

function normalizeRequiredString(value: string, message: string): string {
  const trimmed = value.trim();

  if (trimmed.length === 0) {
    throw new Error(message);
  }

  return trimmed;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '');
}

function isRetryableNetworkError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }

  return (
    error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    error.name === 'FetchError' ||
    error.name === 'TypeError'
  );
}

function getSafeErrorDetail(error: unknown, apiKey: string): string {
  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return redactSecret(error.message, apiKey);
  }

  return 'Unknown Multica network error.';
}

function redactSecret(value: string, apiKey: string): string {
  let redacted = value;

  if (apiKey.length > 0) {
    redacted = redacted.split(apiKey).join('[REDACTED]');
  }

  return redacted.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
