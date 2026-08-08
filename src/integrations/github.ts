import { Octokit } from '@octokit/rest';

export interface GitHubRepository {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  html_url: string;
  default_branch?: string;
}

export interface CommitFileInput {
  path: string;
  content: string | Uint8Array;
  message?: string;
  branch?: string;
}

export interface CommitFileResult {
  path: string;
  sha?: string;
  commitSha?: string;
  htmlUrl?: string;
}

export interface GitHubClientOptions {
  token?: string;
  defaultOwner?: string;
  octokit?: GitHubOctokit;
  Octokit?: GitHubOctokitConstructor;
  sleep?: (milliseconds: number) => Promise<void>;
  maxRetries?: number;
  retryBaseDelayMs?: number;
}

export interface GitHubOctokit {
  repos: {
    get: (params: { owner: string; repo: string }) => Promise<{ data: unknown }>;
    createForAuthenticatedUser: (params: {
      name: string;
      description?: string;
      private: boolean;
      auto_init: boolean;
    }) => Promise<{ data: unknown }>;
    delete: (params: { owner: string; repo: string }) => Promise<unknown>;
    getContent: (params: {
      owner: string;
      repo: string;
      path: string;
      ref?: string;
    }) => Promise<{ data: unknown }>;
    createOrUpdateFileContents: (params: {
      owner: string;
      repo: string;
      path: string;
      message: string;
      content: string;
      branch?: string;
      sha?: string;
    }) => Promise<{ data: unknown }>;
  };
}

export type GitHubOctokitConstructor = new (options: { auth: string }) => GitHubOctokit;

export class GitHubApiError extends Error {
  readonly status?: number;
  readonly operation: string;

  constructor(message: string, options: { operation: string; status?: number }) {
    super(message);
    this.name = 'GitHubApiError';
    this.operation = options.operation;
    this.status = options.status;
  }
}

export class GitHubClient {
  private readonly token: string;
  private readonly defaultOwner: string;
  private readonly octokit: GitHubOctokit;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(options: GitHubClientOptions = {}) {
    this.token = options.token ?? process.env.GITHUB_TOKEN ?? '';
    this.defaultOwner = options.defaultOwner ?? process.env.GITHUB_OWNER ?? 'mdostal';
    this.sleep = options.sleep ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;

    if (options.octokit !== undefined) {
      this.octokit = options.octokit;
    } else {
      const OctokitCtor = (options.Octokit ?? Octokit) as GitHubOctokitConstructor;
      this.octokit = new OctokitCtor({ auth: this.token });
    }
  }

  async createRepo(name: string, description?: string): Promise<GitHubRepository> {
    this.assertConfigured();
    const repo = normalizeRequiredName(name, 'GitHub repository name is required.');

    try {
      const existing = await this.request(
        () => this.octokit.repos.get({ owner: this.defaultOwner, repo }),
        'checkRepoExists',
        { rawStatuses: [404] }
      );

      return parseRepository(existing.data, 'checkRepoExists');
    } catch (error) {
      if (!isStatus(error, 404)) {
        throw this.toApiError(error, 'checkRepoExists');
      }
    }

    const response = await this.request(
      () =>
        this.octokit.repos.createForAuthenticatedUser({
          name: repo,
          description,
          private: false,
          auto_init: true
        }),
      'createRepo'
    );

    return parseRepository(response.data, 'createRepo');
  }

  async deleteRepo(owner: string, repo: string): Promise<void> {
    this.assertConfigured();
    const normalizedOwner = normalizeRequiredName(owner, 'GitHub repository owner is required.');
    const normalizedRepo = normalizeRequiredName(repo, 'GitHub repository name is required.');

    await this.request(
      () => this.octokit.repos.delete({ owner: normalizedOwner, repo: normalizedRepo }),
      'deleteRepo'
    );
  }

  async commitFiles(
    owner: string,
    repo: string,
    files: CommitFileInput[]
  ): Promise<CommitFileResult[]> {
    this.assertConfigured();
    const normalizedOwner = normalizeRequiredName(owner, 'GitHub repository owner is required.');
    const normalizedRepo = normalizeRequiredName(repo, 'GitHub repository name is required.');

    if (files.length === 0) {
      throw new Error('At least one file is required to commit to GitHub.');
    }

    const results: CommitFileResult[] = [];

    for (const file of files) {
      const path = normalizeRequiredName(file.path, 'GitHub file path is required.');
      const sha = await this.getExistingFileSha(normalizedOwner, normalizedRepo, file);
      const response = await this.request(
        () =>
          this.octokit.repos.createOrUpdateFileContents({
            owner: normalizedOwner,
            repo: normalizedRepo,
            path,
            message: file.message ?? `Update ${path}`,
            content: encodeContent(file.content),
            branch: file.branch,
            sha
          }),
        'commitFiles'
      );

      results.push(parseCommitFileResult(path, response.data));
    }

    return results;
  }

  private async getExistingFileSha(
    owner: string,
    repo: string,
    file: CommitFileInput
  ): Promise<string | undefined> {
    try {
      const response = await this.request(
        () =>
          this.octokit.repos.getContent({
            owner,
            repo,
            path: file.path,
            ref: file.branch
          }),
        'getFileContent',
        { rawStatuses: [404] }
      );

      return parseFileSha(response.data, file.path);
    } catch (error) {
      if (isStatus(error, 404)) {
        return undefined;
      }

      throw this.toApiError(error, 'getFileContent');
    }
  }

  private async request<T>(
    operation: () => Promise<T>,
    operationName: string,
    options: { rawStatuses?: number[] } = {}
  ): Promise<T> {
    let attempt = 0;

    for (;;) {
      try {
        return await operation();
      } catch (error) {
        const status = getStatus(error);

        if (status !== undefined && options.rawStatuses?.includes(status)) {
          throw error;
        }

        if (!isRetryableRateLimit(error) || attempt >= this.maxRetries) {
          throw this.toApiError(error, operationName);
        }

        await this.sleep(this.getRetryDelayMs(error, attempt));
        attempt += 1;
      }
    }
  }

  private getRetryDelayMs(error: unknown, attempt: number): number {
    const retryAfter = getHeader(error, 'retry-after');

    if (retryAfter !== undefined) {
      const seconds = Number.parseInt(retryAfter, 10);

      if (Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
      }
    }

    return this.retryBaseDelayMs * 2 ** attempt;
  }

  private assertConfigured(): void {
    if (this.token.trim().length === 0) {
      throw new Error('GITHUB_TOKEN is required to call GitHub.');
    }
  }

  private toApiError(error: unknown, operation: string): GitHubApiError {
    if (error instanceof GitHubApiError) {
      return error;
    }

    const status = getStatus(error);
    const statusText = status === undefined ? '' : ` returned ${status}`;
    const detail = getSafeErrorDetail(error, this.token, status);

    return new GitHubApiError(
      `GitHub API request failed during ${operation}${statusText}: ${detail}`,
      {
        operation,
        status
      }
    );
  }
}

function parseRepository(data: unknown, operation: string): GitHubRepository {
  if (!isRecord(data)) {
    throw new Error(`GitHub response for ${operation} did not include a repository object.`);
  }

  if (
    typeof data.id !== 'number' ||
    typeof data.name !== 'string' ||
    typeof data.full_name !== 'string' ||
    typeof data.private !== 'boolean' ||
    typeof data.html_url !== 'string'
  ) {
    throw new Error(`GitHub response for ${operation} did not match expected repository schema.`);
  }

  return {
    id: data.id,
    name: data.name,
    full_name: data.full_name,
    private: data.private,
    html_url: data.html_url,
    default_branch: typeof data.default_branch === 'string' ? data.default_branch : undefined
  };
}

function parseFileSha(data: unknown, path: string): string {
  if (Array.isArray(data) || !isRecord(data) || typeof data.sha !== 'string') {
    throw new Error(`GitHub path ${path} is not a file with a readable sha.`);
  }

  return data.sha;
}

function parseCommitFileResult(path: string, data: unknown): CommitFileResult {
  if (!isRecord(data)) {
    return { path };
  }

  const content = isRecord(data.content) ? data.content : undefined;
  const commit = isRecord(data.commit) ? data.commit : undefined;

  return {
    path,
    sha: typeof content?.sha === 'string' ? content.sha : undefined,
    commitSha: typeof commit?.sha === 'string' ? commit.sha : undefined,
    htmlUrl: typeof content?.html_url === 'string' ? content.html_url : undefined
  };
}

function getSafeErrorDetail(error: unknown, token: string, status?: number): string {
  if (status === 401) {
    return 'GitHub credentials were rejected. Check GITHUB_TOKEN.';
  }

  if (isRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return redactSecret(error.message, token);
  }

  return 'Unknown GitHub error.';
}

function isRetryableRateLimit(error: unknown): boolean {
  return getStatus(error) === 429;
}

function isStatus(error: unknown, status: number): boolean {
  return getStatus(error) === status;
}

function getStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === 'number' ? error.status : undefined;
}

function getHeader(error: unknown, headerName: string): string | undefined {
  if (!isRecord(error) || !isRecord(error.response) || !isRecord(error.response.headers)) {
    return undefined;
  }

  const headers = error.response.headers;
  const direct = headers[headerName];
  const lower = headers[headerName.toLowerCase()];

  if (typeof direct === 'string') {
    return direct;
  }

  return typeof lower === 'string' ? lower : undefined;
}

function redactSecret(value: string, token: string): string {
  let redacted = value;

  if (token.length > 0) {
    redacted = redacted.split(token).join('[REDACTED]');
  }

  return redacted.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

function encodeContent(content: string | Uint8Array): string {
  return Buffer.from(content).toString('base64');
}

function normalizeRequiredName(value: string, message: string): string {
  const trimmed = value.trim();

  if (trimmed.length === 0) {
    throw new Error(message);
  }

  return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}
