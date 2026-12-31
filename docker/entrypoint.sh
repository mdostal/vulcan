#!/bin/sh
# Container entrypoint for the Vulcan one-shot runner (PANT-2113).
# Wires run-time credentials into git, then execs the vulcan CLI. Everything
# here writes to stderr: stdout belongs to `vulcan ... --json`.
set -eu

# A read-only mounted ~/.gitconfig must not abort the run: warn and go on.
gitcfg() {
  git config --global "$@" || echo "vulcan-entrypoint: could not set git $1" >&2
}

# GH_TOKEN (or GITHUB_TOKEN): let git push/clone over HTTPS with it. Vulcan
# addresses repos as git@github.com:<owner>/<repo>.git, so rewrite that to
# HTTPS unless an SSH key is mounted (VULCAN_GIT_SSH=1 keeps SSH).
if [ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ]; then
  gh auth setup-git >&2 || echo "vulcan-entrypoint: gh auth setup-git failed" >&2
  if [ "${VULCAN_GIT_SSH:-}" != "1" ]; then
    gitcfg url."https://github.com/".insteadOf "git@github.com:"
  fi
fi

# Seed commits need an identity. A mounted ~/.gitconfig or GIT_AUTHOR_*/
# GIT_COMMITTER_* env vars win; otherwise fall back to VULCAN_GIT_NAME/EMAIL.
if [ -z "$(git config --global user.name || true)" ]; then
  gitcfg user.name "${VULCAN_GIT_NAME:-Vulcan}"
fi
if [ -z "$(git config --global user.email || true)" ]; then
  gitcfg user.email "${VULCAN_GIT_EMAIL:-vulcan@users.noreply.github.com}"
fi

exec node /opt/vulcan/bin/vulcan.mjs "$@"
