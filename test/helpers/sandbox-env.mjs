// Child-process env for tests that sandbox HOME.
//
// The host may set VULCAN_* path overrides (dragon sets VULCAN_CODE_ROOT).
// resolvePaths() prefers those over HOME, so a test that only swaps HOME would
// still read and write the host's real workspaces.yaml. sandboxEnv() copies
// process.env, sets HOME, drops the host's path overrides, then applies
// `extra`, so a test can still set one of them on purpose.
export const VULCAN_PATH_ENV_VARS = Object.freeze([
  'VULCAN_CODE_ROOT',
  'VULCAN_META_REPO',
  'VULCAN_WORKSPACES_FILE'
]);

export function sandboxEnv(home, extra = {}) {
  const env = { ...process.env, HOME: home };
  for (const k of VULCAN_PATH_ENV_VARS) delete env[k];
  // Same for the host's Multica profile (PANT-1312).
  delete env.VULCAN_MULTICA_PROFILE;
  return { ...env, ...extra };
}
