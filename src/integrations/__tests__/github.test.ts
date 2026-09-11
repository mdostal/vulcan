import { describe, expect, it, vi } from 'vitest';

import {
  GitHubApiError,
  GitHubClient,
  type GitHubOctokit
} from '../../../src/integrations/github';

function repository(name = 'test-repo') {
  return {
    id: 123,
    name,
    full_name: `mdostal/${name}`,
    private: false,
    html_url: `https://github.com/mdostal/${name}`,
    default_branch: 'main'
  };
}

function notFoundError(): Error & { status: number } {
  return Object.assign(new Error('Not Found'), { status: 404 });
}

function rateLimitError(retryAfter: string): Error & {
  status: number;
  response: { headers: Record<string, string> };
} {
  return Object.assign(new Error('rate limited'), {
    status: 429,
    response: {
      headers: {
        'retry-after': retryAfter
      }
    }
  });
}

function badCredentialsError(token: string): Error & { status: number } {
  return Object.assign(new Error(`Bad credentials for Bearer ${token}`), { status: 401 });
}

function createOctokit(): GitHubOctokit {
  return {
    repos: {
      get: vi.fn(),
      createForAuthenticatedUser: vi.fn(),
      delete: vi.fn(),
      getContent: vi.fn(),
      createOrUpdateFileContents: vi.fn()
    }
  };
}

describe('GitHubClient', () => {
  it('creates a repository for the authenticated user when it does not already exist', async () => {
    const octokit = createOctokit();
    vi.mocked(octokit.repos.get).mockRejectedValue(notFoundError());
    vi.mocked(octokit.repos.createForAuthenticatedUser).mockResolvedValue({
      data: repository()
    });
    const client = new GitHubClient({
      token: 'ghp_test-token',
      defaultOwner: 'mdostal',
      octokit
    });

    await expect(client.createRepo('test-repo', 'test description')).resolves.toEqual(
      repository()
    );

    expect(octokit.repos.get).toHaveBeenCalledWith({ owner: 'mdostal', repo: 'test-repo' });
    expect(octokit.repos.createForAuthenticatedUser).toHaveBeenCalledWith({
      name: 'test-repo',
      description: 'test description',
      private: false,
      auto_init: true
    });
  });

  it('returns the existing repository instead of creating it again', async () => {
    const octokit = createOctokit();
    vi.mocked(octokit.repos.get).mockResolvedValue({
      data: repository()
    });
    const client = new GitHubClient({
      token: 'ghp_test-token',
      defaultOwner: 'mdostal',
      octokit
    });

    await expect(client.createRepo('test-repo')).resolves.toEqual(repository());

    expect(octokit.repos.createForAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('deletes an existing repository', async () => {
    const octokit = createOctokit();
    vi.mocked(octokit.repos.delete).mockResolvedValue({});
    const client = new GitHubClient({
      token: 'ghp_test-token',
      octokit
    });

    await expect(client.deleteRepo('mdostal', 'test-repo')).resolves.toBeUndefined();

    expect(octokit.repos.delete).toHaveBeenCalledWith({ owner: 'mdostal', repo: 'test-repo' });
  });

  it('commits files using GitHub contents API updates', async () => {
    const octokit = createOctokit();
    vi.mocked(octokit.repos.getContent).mockResolvedValue({
      data: {
        type: 'file',
        sha: 'old-sha'
      }
    });
    vi.mocked(octokit.repos.createOrUpdateFileContents).mockResolvedValue({
      data: {
        content: {
          sha: 'new-sha',
          html_url: 'https://github.com/mdostal/test-repo/blob/main/README.md'
        },
        commit: {
          sha: 'commit-sha'
        }
      }
    });
    const client = new GitHubClient({
      token: 'ghp_test-token',
      octokit
    });

    await expect(
      client.commitFiles('mdostal', 'test-repo', [
        {
          path: 'README.md',
          content: 'hello',
          message: 'Update README',
          branch: 'main'
        }
      ])
    ).resolves.toEqual([
      {
        path: 'README.md',
        sha: 'new-sha',
        commitSha: 'commit-sha',
        htmlUrl: 'https://github.com/mdostal/test-repo/blob/main/README.md'
      }
    ]);

    expect(octokit.repos.createOrUpdateFileContents).toHaveBeenCalledWith({
      owner: 'mdostal',
      repo: 'test-repo',
      path: 'README.md',
      message: 'Update README',
      content: 'aGVsbG8=',
      branch: 'main',
      sha: 'old-sha'
    });
  });

  it('retries 429 rate limits after the retry-after delay', async () => {
    const octokit = createOctokit();
    const sleep = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    vi.mocked(octokit.repos.get).mockRejectedValue(notFoundError());
    vi.mocked(octokit.repos.createForAuthenticatedUser)
      .mockRejectedValueOnce(rateLimitError('2'))
      .mockResolvedValue({
        data: repository()
      });
    const client = new GitHubClient({
      token: 'ghp_test-token',
      octokit,
      sleep,
      maxRetries: 1
    });

    await expect(client.createRepo('test-repo')).resolves.toEqual(repository());

    expect(sleep).toHaveBeenCalledWith(2000);
    expect(octokit.repos.createForAuthenticatedUser).toHaveBeenCalledTimes(2);
  });

  it('requires GITHUB_TOKEN before making API calls', async () => {
    const octokit = createOctokit();
    const client = new GitHubClient({
      token: '',
      octokit
    });

    await expect(client.createRepo('test-repo')).rejects.toThrow(
      'GITHUB_TOKEN is required to call GitHub.'
    );
    expect(octokit.repos.createForAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('redacts credentials from failed API errors', async () => {
    const token = 'ghp_secret-token';
    const octokit = createOctokit();
    vi.mocked(octokit.repos.get).mockRejectedValue(notFoundError());
    vi.mocked(octokit.repos.createForAuthenticatedUser).mockRejectedValue(
      badCredentialsError(token)
    );
    const client = new GitHubClient({
      token,
      octokit
    });

    await expect(client.createRepo('test-repo')).rejects.toMatchObject({
      name: 'GitHubApiError',
      status: 401,
      operation: 'createRepo'
    });

    try {
      await client.createRepo('test-repo');
    } catch (error) {
      expect(error).toBeInstanceOf(GitHubApiError);
      expect((error as Error).message).not.toContain(token);
      expect((error as Error).message).toContain('GitHub credentials were rejected');
    }
  });
});
