# vulcan agents provision

Create the Multica agent records a workspace is missing: one per god that pantheon-v2's `pantheon.gods.yaml` maps to a `multica_agent`.

A fresh Multica workspace (`multica setup self-host`, then a new workspace) has its runtimes online but no agents, so no ticket can be dispatched. pantheon-v2's `install/stages/40-multica.sh` only reports the god-to-agent map; this command creates the agents that are missing.

## Synopsis

```
vulcan agents provision [--gods-yaml <path> | --pantheon-home <path>] [--workspace <name>]
                        [--model <id>] [--runtime-id <id>] [--provider <name>] [--dry] [--profile <name>]
```

## What it does

1. Reads `pantheon.gods.yaml`: `--gods-yaml`, otherwise `pantheon.gods.yaml` in the pantheon-v2 checkout under `--pantheon-home` / `VULCAN_PANTHEON_HOME`. Gods whose `multica_agent` is `null` are skipped.
2. Lists the workspace's agents (`multica agent list`). Agents that already exist (archived ones don't count) are reported as `present` and never changed.
3. Picks a runtime for the missing agents: `--runtime-id` / `VULCAN_RUNTIME_ID` if given, otherwise the first online runtime from `multica runtime list` whose provider is `--provider` / `VULCAN_AGENT_PROVIDER` (default `claude`). If no runtime of that provider is online, any online runtime is used. Offline runtimes and runtimes in other workspaces are never picked.
4. Creates each missing agent with `multica agent create`, set up the same way `create-dispatch-agent` sets up a dispatch agent: `--permission-mode public_to --public-to-workspace` and a model (`--model`, otherwise `VULCAN_AGENT_MODEL`). The description is taken from the god's `role`.
5. Reads each new agent back with `multica agent get`. It counts as `created` only if the router can start it: open to the workspace, with a workspace invocation target and a model.

The command needs a model. If none is set it fails before creating anything. It also fails before creating anything if no runtime is online.

## Output and exit code

It prints one JSON report: `{ ok, gods_yaml, runtime, model, agents: [{ god, agent, status, id, detail }] }`. `status` is one of `present`, `created`, `would-create` (`--dry`) or `failed`. The command exits 0 only if every mapped agent exists afterwards (with `--dry`: if it would). A failed create or read-back is reported with its fix, and the remaining agents are still processed.

The command is idempotent: running it again reports every agent as `present`.
