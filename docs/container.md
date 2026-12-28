# Container (one-shot runner)

Vulcan ships as a container image that Pantheon runs once per event: when a
routed story names a `target_repo` that isn't provisioned yet, Pantheon runs
the image with `provision <owner/repo> --json`, reads the one JSON document it
prints, and branches on the exit code. There is no server and no prompt; the
container exits when the plan has run.

The image (`Dockerfile`) is Node 24 slim with `git`, `gh`, `multica` (pinned
by the `MULTICA_VERSION` build arg) and `openssh-client`, plus Vulcan's `bin/`
and `lib/`. The UI (`web/`, `server/`, `src-tauri/`) is not included.

## Build

```bash
docker build -t vulcan .
docker build -t vulcan --build-arg MULTICA_VERSION=0.14.2 .   # pin another multica release
```

## Run by hand

```bash
# Usage (the default command)
docker run --rm vulcan

# Plan only: probes state, executes nothing. Works with no credentials at all.
docker run --rm vulcan provision mdostal/my-new-repo --dry --json

# Real run
docker run --rm \
  -e GH_TOKEN \
  -e MULTICA_TOKEN -e MULTICA_SERVER_URL -e MULTICA_WORKSPACE_ID \
  -v vulcan-work:/work \
  vulcan provision mdostal/my-new-repo --json
```

The entrypoint passes every argument to `vulcan`, so any command and flag from
the CLI works (`status`, `import --verify-only --json`, `--profile`, ...).

## The `--json` result

With `--json`, `provision` and `import` print exactly one JSON document on one
line to stdout. All logs and errors go to stderr.

```json
{
  "ok": false,
  "command": "provision",
  "slug": "mdostal/my-new-repo",
  "dry": false,
  "steps": [
    { "step": "create-github-repo", "ok": true, "detail": "...", "duration_ms": 1830 },
    { "step": "register-multica", "ok": false, "detail": "...", "duration_ms": 412 }
  ],
  "failed": ["register-multica"],
  "run_log": "/work/.vulcan/runs.jsonl",
  "local": "/work/code/my-new-repo",
  "url": "git@github.com:mdostal/my-new-repo.git",
  "plan": ["create-github-repo", "register-multica"],
  "meta": { "file": "...", "changed": true, "committed": true, "detail": "..." }
}
```

| Field | Meaning |
| --- | --- |
| `ok` | `true` when every executed step succeeded. A `--dry` / `--verify-only` run executes nothing and is `ok` once the plan is computed. |
| `steps` | Executed steps. On a dry run, the planned steps instead (`{ step, why, planned: true }`). |
| `failed` | Names of the steps that failed. |
| `run_log` | The run log this run was appended to (`$VULCAN_HOME/runs.jsonl`, see [Metrics](metrics.md)). |
| `error` | Present only when the run failed before any step ran (bad slug, missing Multica profile, bad flag). |

Exit code: `0` when `ok` is true, `1` otherwise, error paths included.

## Credentials

Credentials are never baked into the image. Pass them as env vars or mount
them at run time. Each one is needed only by the steps that use it; without
it the run still prints its result document, and the steps that needed it
fail.

| Credential | Used by | How to pass |
| --- | --- | --- |
| `GH_TOKEN` (or `GITHUB_TOKEN`) | Every `gh` step (create repo, branch policy, workflow PR) and git clone/push. The entrypoint runs `gh auth setup-git` and rewrites `git@github.com:` remotes to HTTPS so the token covers git too. | `-e GH_TOKEN` |
| SSH key (alternative for git) | git clone/push over `git@github.com:`. Set `VULCAN_GIT_SSH=1` to keep SSH remotes when `GH_TOKEN` is also set. | `-v ~/.ssh:/home/node/.ssh:ro` |
| `MULTICA_TOKEN`, `MULTICA_SERVER_URL`, `MULTICA_WORKSPACE_ID` | `multica` steps (register repo, project, dispatch agent). | `-e MULTICA_TOKEN -e MULTICA_SERVER_URL -e MULTICA_WORKSPACE_ID` |
| Multica profile (alternative) | Same, from a saved CLI profile. Pick it with `--profile <name>` or `VULCAN_MULTICA_PROFILE`. | `-v ~/.multica:/home/node/.multica` |
| `PANTHEON_API_URL`, `PANTHEON_CALLER_TOKEN` | Pantheon core-api base URL and Vulcan caller token for Consus decision writes (`POST /api/consus/decisions`) and Mnemosyne scope/lane calls (`GET /api/memory/scopes`, `POST /api/memory/lanes`, only with `--pantheon-home`). Alternatively mount the token file via `PANTHEON_CALLER_TOKEN_FILE` or `PANTHEON_SECRETS_DIR` (`caller-token`), or name a Portunus reference in `PANTHEON_CALLER_TOKEN_REF` (see `docs/core-api-token.md`). Vulcan never calls Consus or Mnemosyne directly; if either variable is unset, those steps fail with an error naming the missing variable. | `-e PANTHEON_API_URL -e PANTHEON_CALLER_TOKEN` |

## Other settings

| Variable | Default in the image | Purpose |
| --- | --- | --- |
| `VULCAN_CODE_ROOT` | `/work/code` | Where checkouts land. |
| `VULCAN_META_REPO` | `<code-root>/Dostal-Pantheon-Hive-v1` | Meta manifest repo (`repos.yaml`). |
| `VULCAN_HOME` | `/work/.vulcan` | Run log directory. |
| `VULCAN_GIT_NAME`, `VULCAN_GIT_EMAIL` | `Vulcan`, `vulcan@users.noreply.github.com` | Commit identity when no `~/.gitconfig` is mounted. `GIT_AUTHOR_*` / `GIT_COMMITTER_*` override it. |

The container runs as the unprivileged `node` user. Mount a volume at `/work`
to keep checkouts and the run log after the container exits.

## Image smoke test

`.github/workflows/docker.yml` builds the image on every PR into `dev` and
`main`, then smoke-tests it without credentials: `--help`, the tool versions,
a `provision --dry --json` plan against a fixture slug (one JSON document,
`ok: true`), and a failing run (non-zero exit, `ok: false`).

GitHub Actions is not used, but this workflow stays for now: it is listed
under `workflow_exceptions` in vulcan's `pantheon.gods.yaml` entry because the
Pantheon gate host does not run Docker yet. Its local equivalent is
`docker build -t vulcan . && docker run --rm vulcan --help`.
