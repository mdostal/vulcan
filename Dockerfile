# Vulcan one-shot runner (PANT-2113). Pantheon runs this image once per
# unprovisioned target_repo:
#
#   docker run --rm -e GH_TOKEN -e MULTICA_TOKEN ... vulcan provision <owner/repo> --json
#
# stdout is exactly one JSON document; the exit code is its `ok`. No server,
# no UI (web/, server/, src-tauri/ are left out: the UI is frozen, PANT-899 Q4),
# and no credentials in the image: they come from env vars or mounted secrets
# at run time (docs/container.md lists them).
FROM node:24-bookworm-slim

# Pinned multica CLI release (https://github.com/multica-ai/multica/releases).
ARG MULTICA_VERSION=0.14.2
ARG TARGETARCH

# Runtime tools provisioning shells out to (lib/exec.mjs run()): git, gh,
# multica. openssh-client covers a mounted SSH key as an alternative to
# GH_TOKEN for git@github.com: remotes.
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git openssh-client; \
    install -d -m 0755 /etc/apt/keyrings; \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg; \
    chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends gh; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    asset="multica-cli-${MULTICA_VERSION}-linux-${arch}.tar.gz"; \
    base="https://github.com/multica-ai/multica/releases/download/v${MULTICA_VERSION}"; \
    cd /tmp; \
    curl -fsSLO "${base}/${asset}"; \
    curl -fsSL "${base}/checksums.txt" | grep " ${asset}\$" | sha256sum -c -; \
    tar -xzf "${asset}" multica; \
    install -m 0755 multica /usr/local/bin/multica; \
    rm -f "${asset}" multica; \
    apt-get purge -y --auto-remove curl; \
    rm -rf /var/lib/apt/lists/*; \
    git --version; gh --version; multica version

WORKDIR /opt/vulcan
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY bin ./bin
COPY lib ./lib
COPY templates/update ./templates/update
# The shipped sets (ours, plain) lib/settings.mjs reads when there is no owner file.
COPY settings ./settings
# configure-branch-policy scaffolds these two into target repos
# (CANONICAL_WORKFLOWS_DIR in lib/provision.mjs).
COPY .github/workflows/ci.yml .github/workflows/promote.yml ./.github/workflows/
COPY docker/entrypoint.sh /usr/local/bin/vulcan-entrypoint

# Checkouts and the meta repo land under /work (mount a volume there to keep
# them); the run log goes to $VULCAN_HOME/runs.jsonl.
# The owner settings come in read-only at /etc/vulcan/settings.yaml, outside
# /work (vs-10, S-32): -v ~/.vulcan/settings.yaml:/etc/vulcan/settings.yaml:ro.
# With no file there, changing commands refuse unless VULCAN_SETTINGS_SET=ours|plain
# (S-30, S-31). VULCAN_CONTAINER=1 makes `settings set|init` refuse (S-33).
ENV NODE_ENV=production \
    VULCAN_CODE_ROOT=/work/code \
    VULCAN_HOME=/work/.vulcan \
    VULCAN_SETTINGS=/etc/vulcan/settings.yaml \
    VULCAN_CONTAINER=1
RUN install -d -o node -g node /work
USER node
WORKDIR /work

ENTRYPOINT ["vulcan-entrypoint"]
CMD ["--help"]
