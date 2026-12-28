# Getting the core-api caller token to the CLI

`setup-branding`, `resolve-name` and `register-mnemosyne-scope` call Pantheon
core-api with Vulcan's caller token. Vulcan looks for it in this order and
uses the first one it finds:

1. `PANTHEON_CALLER_TOKEN`: the token itself.
2. `PANTHEON_CALLER_TOKEN_FILE`: a file that holds it.
3. `PANTHEON_SECRETS_DIR`: a directory with a `caller-token` (or
   `pantheon-caller-token`) file. The vulcan container mounts the
   `pantheon-secrets-vulcan` volume here.
4. `PANTHEON_CALLER_TOKEN_REF`: a Portunus reference. Vulcan runs
   `portunus resolve --exec env VULCAN_CALLER_TOKEN={{secret:<ref>}} node -e ...`
   and reads the value from that child's stdout. The token never goes into
   argv, a file or a log.

## From a host shell (dragon)

On the host, the token is only in the `pantheon-secrets-vulcan` volume, which
only the container mounts. Store it in Portunus once:

```sh
docker run --rm -v pantheon-secrets-vulcan:/s:ro alpine cat /s/caller-token \
  | portunus drop vulcan-caller-token vulcan-caller-token --stdin
```

Then point Vulcan at it for every run:

```sh
export PANTHEON_API_URL=<core-api base URL>
export PANTHEON_CALLER_TOKEN_REF=vulcan-caller-token
vulcan import ... --pantheon-home ...
```

If the token file in the volume has another name, `ls` the volume first
(`docker run --rm -v pantheon-secrets-vulcan:/s:ro alpine ls /s`).

## With no token

The steps that need core-api fail before they change anything. For example,
`setup-branding` does not create its Multica ticket until the token resolves,
so a rerun leaves no stray tickets. The error message lists the four sources
above.
