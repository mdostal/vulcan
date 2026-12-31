// A fake WorkspaceAdapter used by test/workspace-sync.test.mjs to prove
// `vulcan workspace sync`'s CLI-to-ABI wiring (bin/vulcan.mjs -> w-03's
// loadAdapter() -> this module's dispatch()) independent of w-04/w-05/w-06's
// real multica/pantheon/linear/jira implementations -- per w-07's explicit
// scope, this story only has to prove the generic plumbing, not any real
// adapter's business logic. Loaded via loadAdapter's filesystem-path
// resolution (see lib/adapters/base.mjs's resolveAdapterPath): any config
// value containing '/' loads directly, so tests pass a relative/absolute
// path to this file as the CLI's `--adapter` value.
//
// CONTROLLABLE FAILURE: syncProject throws an AdapterError for exactly the
// repoSlug named by the FAKE_SYNC_ADAPTER_FAIL_SLUG env var (unset/empty ->
// never fails), letting a test drive per-project partial-failure behavior
// deterministically without needing a special slug-naming convention baked
// into this fixture itself. Set it per-subprocess-call via execFileSync's
// `env` option, mirroring test/workspace-cli.test.mjs's own env-injection
// pattern for HOME.
import { AdapterError, INTERNAL_ERROR, OPERATION_UNSUPPORTED } from '../../lib/adapters/base.mjs';

export const ABI_VERSION = 1;
export const SUPPORTED_METHODS = ['capabilities', 'syncProject'];

export async function dispatch({ method, params } = {}) {
  if (method === 'capabilities') {
    return { abi_version: ABI_VERSION, supported_methods: SUPPORTED_METHODS, fixture: 'fake-sync-adapter' };
  }

  if (method === 'syncProject') {
    const failSlug = process.env.FAKE_SYNC_ADAPTER_FAIL_SLUG;
    if (failSlug && params?.repoSlug === failSlug) {
      throw new AdapterError(
        INTERNAL_ERROR,
        `fake-sync-adapter: simulated syncProject failure for "${params.repoSlug}"`
      );
    }
    return {
      ok: true,
      alreadyExists: false,
      projectId: `fake-${params?.repoSlug}`,
      receivedParams: params
    };
  }

  throw new AdapterError(OPERATION_UNSUPPORTED, `fake-sync-adapter: unsupported method "${method}"`);
}
